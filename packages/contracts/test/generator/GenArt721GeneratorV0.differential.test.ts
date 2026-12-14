import { expect } from "chai";
import { ethers, network, upgrades } from "hardhat";
import { BigNumber, Contract, constants } from "ethers";
import { loadFixture } from "@nomicfoundation/hardhat-network-helpers";
import { createHash } from "crypto";
import zlib from "zlib";

import {
  T_Config,
  getAccounts,
  assignDefaultConstants,
  deployAndGet,
  deployWithStorageLibraryAndGet,
  deployAndGetUniversalReader,
  deployCoreWithMinterFilter,
  deployAndGetPBAB,
} from "../util/common";
import {
  ABXFS_FILE_DATA_READER_ADDRESS,
  GZIP_CODEC,
  abxfsCid,
  installAbxfsFileDataReaderMock,
  installAbxfsFileStoreMock,
  splitIntoChunks,
} from "../util/abxfs";
import {
  getPMPInputConfig,
  getPMPInput,
  PMP_AUTH_ENUM,
  PMP_PARAM_TYPE_ENUM,
} from "../web3call/PMP/pmpTestUtils";
import { GUNZIP_SCRIPT_BASE64 } from "../../scripts/util/constants";

/**
 * GenArt721GeneratorV0 assembles each token document itself, in one buffer, and returns it in
 * place. Before, it built an HTMLRequest and assembled the document through an external call to
 * ScriptyBuilderV2. GenArt721GeneratorV0ScriptyReferenceMock is that generator, unchanged. These
 * tests configure both identically and require byte-identical raw return data from every public
 * function that changed (getTokenHtml, getTokenHtmlBase64EncodedDataUri, getProjectScript,
 * getDependencyScript, getOnChainStatus), or identical revert data, across every token shape:
 *
 * - no dependency script, and CDN-only dependencies (js@na, svg@na, js-legacy@na, an unregistered
 *   dependency);
 * - inlined gzip dependencies, small and large, split at uneven chunk boundaries;
 * - ES module dependencies (inlined through an import map from their ABX FS file);
 * - ClassicScript, Module, SpecialType and RawHtml project script tags; canvas before, after, none;
 * - flex external asset dependencies: IPFS, ARWEAVE, ONCHAIN, ART_BLOCKS_DEPENDENCY_REGISTRY
 *   (zero, one and many: inlined, CDN, no CDN, unregistered, module) and #web3call_contract#;
 * - flex ONCHAIN data and web3call parameters: empty, every length mod 3, large, many, and with
 *   characters that JSON or HTML would need escaped;
 * - V3 cores (bytecode chunks, compressed or not), flex V3 and V2 cores, and legacy V0, V1 and V2
 *   cores (string chunks); empty project scripts;
 * - malformed return data from FileDataReader, the universal bytecode storage reader, and a legacy
 *   core, and failed calls.
 *
 * Each comparison goes through CallProbeMock, which returns the raw return or revert data.
 */

const ONE_MILLION = 1_000_000;
const CALL_GAS = 29_000_000;
const DATA_URI_PREFIX = "data:text/html;base64,";

const CANVAS_TAG_TYPE = {
  NoCanvasTag: 0,
  CanvasBeforeProjectScript: 1,
  CanvasAfterProjectScript: 2,
};
const PROJECT_SCRIPT_TAG_TYPE = {
  ClassicScript: 0,
  Module: 1,
  SpecialType: 2,
  RawHtml: 3,
};
const ASSET = { IPFS: 0, ARWEAVE: 1, ONCHAIN: 2, DEPENDENCY_REGISTRY: 3 };

const b32 = (s: string) => ethers.utils.formatBytes32String(s);

function deterministicBytes(length: number, label: string): Buffer {
  const out = Buffer.alloc(length);
  let block = createHash("sha256").update(label).digest();
  for (let i = 0; i < length; i += 32) {
    block.copy(out, i, 0, Math.min(32, length - i));
    block = createHash("sha256").update(block).digest();
  }
  return out;
}

type Outcome = {
  ok: boolean;
  data: string;
  gasUsed: number;
  consumedAll: boolean;
};

interface DifferentialConfig extends T_Config {
  dependencyRegistry: Contract;
  generator: Contract;
  reference: Contract;
  probe: Contract;
  fileStore: Contract;
  // @dev not `universalReader`, which deploying an Engine or Flex core overwrites (test/util/common)
  generatorUniversalReader: Contract;
  gunzipAddress: string;
  scriptyBuilder: Contract;
}

// @dev skipped under coverage: the instrumented generator would be compared with the
// uninstrumented reference, and coverage's traces of these large renders exhaust its memory.
// InPlaceDocument.test.ts and GenArt721GeneratorV0.test.ts cover the same code under coverage.
describe("GenArt721GeneratorV0 against the ScriptyBuilder reference [ @skip-on-coverage ]", function () {
  // dependencies registered in the fixture
  const P5 = "p5@1.0.0"; // inlined, small gzip, uneven chunks
  const BIG = "big@1.0.0"; // inlined, large incompressible gzip
  const CDN_ONLY = "cdnonly@1.0.0";
  const MODULE = "three@0.167.0"; // ES module, inlined through an import map
  const SPECIAL = "paper@0.12.15"; // SpecialType text/paperscript, canvas after
  const NO_CDN = "nocdn@1.0.0"; // registered, no CDN, no file
  const UNREGISTERED = "unregistered@9.9.9";
  const JS_NA = "js@na";
  const SVG_NA = "svg@na";
  const CUSTOM_NA = "custom@na"; // RawHtml
  const JS_LEGACY_NA = "js-legacy@na";

  const p5Script = 'let blah = "hello";let bleh = "goodbye";';
  const p5Gzip = zlib.gzipSync(Buffer.from(p5Script));
  // random bytes do not compress: about 60 KB of gzip, 80 KB of base64
  const bigGzip = zlib.gzipSync(deterministicBytes(60_000, "big library"), {
    level: 1,
  });

  let comparisons = 0;
  const htmlLengthResidues = new Set<number>();

  async function _beforeEach(): Promise<DifferentialConfig> {
    let config: any = { accounts: await getAccounts() };
    config = await assignDefaultConstants(config);
    config.adminACL = await deployAndGet(config, "AdminACLV0");
    config.dependencyRegistry = await deployAndGet(
      config,
      "DependencyRegistryV0"
    );
    await config.dependencyRegistry.initialize(config.adminACL.address);
    config.coreRegistry = await deployAndGet(config, "CoreRegistryV1", []);
    await config.dependencyRegistry.updateCoreRegistryAddress(
      config.coreRegistry.address
    );
    await config.dependencyRegistry.addLicenseType(b32("MIT"));
    await config.dependencyRegistry.addLicenseType(b32("NA"));

    config.fileStore = await installAbxfsFileStoreMock();

    // gunzip script in bytecode storage
    const writer = await deployWithStorageLibraryAndGet(
      config,
      "BytecodeStorageV2Writer"
    );
    const receipt = await (
      await writer.writeStringToBytecodeStorage(GUNZIP_SCRIPT_BASE64)
    ).wait();
    config.gunzipAddress = receipt.events.find(
      (e: any) => e.event === "StorageContractCreated"
    ).args.storageContract;

    config.scriptyBuilder = await deployAndGet(config, "ScriptyBuilderV2");
    config.generatorUniversalReader = await deployAndGetUniversalReader(config);

    config.generator = await deployAndGet(config, "GenArt721GeneratorV0");
    config.reference = await deployAndGet(
      config,
      "GenArt721GeneratorV0ScriptyReferenceMock"
    );
    for (const g of [config.generator, config.reference]) {
      await g.initialize(
        config.dependencyRegistry.address,
        config.scriptyBuilder.address,
        config.gunzipAddress,
        config.generatorUniversalReader.address
      );
    }
    await installAbxfsFileDataReaderMock(ABXFS_FILE_DATA_READER_ADDRESS);
    config.probe = await deployAndGet(config, "CallProbeMock", []);

    const registry = config.dependencyRegistry;
    const add = (name: string, license: string, cdn: string) =>
      registry.addDependency(b32(name), b32(license), cdn, "", "");
    await add(JS_NA, "NA", "");
    await add(SVG_NA, "NA", "");
    await add(CUSTOM_NA, "NA", "");
    await add(JS_LEGACY_NA, "MIT", "");
    await add(P5, "MIT", "https://cdn.example/p5@1.0.0/p5.min.js");
    await add(BIG, "MIT", "https://cdn.example/big@1.0.0/big.min.js");
    await add(CDN_ONLY, "MIT", "https://cdn.example/cdnonly.js");
    await add(MODULE, "MIT", "https://cdn.example/three.module.min.js");
    await add(SPECIAL, "MIT", "https://cdn.example/paper-full.min.js");
    await add(NO_CDN, "MIT", "");
    await registry.updateDependencyCanvasTagType(
      b32(JS_NA),
      CANVAS_TAG_TYPE.CanvasBeforeProjectScript
    );
    await registry.updateDependencyProjectScriptTagType(
      b32(CUSTOM_NA),
      PROJECT_SCRIPT_TAG_TYPE.RawHtml,
      ""
    );
    await registry.updateDependencyLoadAsModule(b32(MODULE), true);
    await registry.updateDependencyProjectScriptTagType(
      b32(MODULE),
      PROJECT_SCRIPT_TAG_TYPE.Module,
      ""
    );
    await registry.updateDependencyProjectScriptTagType(
      b32(SPECIAL),
      PROJECT_SCRIPT_TAG_TYPE.SpecialType,
      "text/paperscript"
    );
    await registry.updateDependencyCanvasTagType(
      b32(SPECIAL),
      CANVAS_TAG_TYPE.CanvasAfterProjectScript
    );

    const setFile = async (cid: string, gzip: Buffer, sizes: number[]) => {
      const chunks = splitIntoChunks(gzip, sizes);
      await config.fileStore.setFile(cid, GZIP_CODEC, gzip.length, chunks, {
        gasLimit: 29_000_000,
      });
    };
    await setFile(abxfsCid(P5), p5Gzip, [7, 1, 3]);
    await setFile(abxfsCid(BIG), bigGzip, [33, 1, 24_575, 2]);
    await setFile(abxfsCid(MODULE), p5Gzip, [5]);
    for (const name of [P5, BIG, MODULE]) {
      await registry.updateDependencyAbxfsFileCid(b32(name), abxfsCid(name));
    }
    return config as DifferentialConfig;
  }

  // ---------------------------------------------------------------- comparison

  async function probe(
    config: DifferentialConfig,
    target: string,
    data: string
  ): Promise<Outcome> {
    const [gasUsed, ok, result] = await config.probe.probe(target, data, {
      gasLimit: CALL_GAS,
    });
    return {
      ok,
      data: result,
      gasUsed: gasUsed.toNumber(),
      // an exceptional halt consumes all the gas forwarded to it (63/64 of what is left)
      consumedAll: gasUsed.toNumber() > (CALL_GAS * 9) / 10,
    };
  }

  /** Requires both generators to return, or revert with, exactly the same bytes. */
  async function same(
    config: DifferentialConfig,
    fn: string,
    args: any[],
    label: string
  ): Promise<Outcome> {
    const data = config.generator.interface.encodeFunctionData(fn, args);
    const ours = await probe(config, config.generator.address, data);
    const theirs = await probe(config, config.reference.address, data);
    expect(
      { ok: ours.ok, data: ours.data, consumedAll: ours.consumedAll },
      `${label}: ${fn}`
    ).to.deep.equal({
      ok: theirs.ok,
      data: theirs.data,
      consumedAll: theirs.consumedAll,
    });
    comparisons++;
    return ours;
  }

  const decodeBytes = (data: string) =>
    Buffer.from(
      ethers.utils.defaultAbiCoder.decode(["bytes"], data)[0].slice(2),
      "hex"
    );

  /**
   * Compares a token's HTML, data URI, project script and project's on-chain status; checks the
   * data URI is the HTML's; and returns the HTML.
   */
  async function compareToken(
    config: DifferentialConfig,
    core: string,
    tokenId: BigNumber | number,
    label: string,
    expectSuccess = true
  ): Promise<string | undefined> {
    const html = await same(config, "getTokenHtml", [core, tokenId], label);
    const uri = await same(
      config,
      "getTokenHtmlBase64EncodedDataUri",
      [core, tokenId],
      label
    );
    const projectId = BigNumber.from(tokenId).div(ONE_MILLION);
    await same(config, "getProjectScript", [core, projectId], label);
    await same(config, "getOnChainStatus", [core, projectId], label);
    expect(html.ok, `${label}: renders`).to.equal(expectSuccess);
    if (!html.ok) return undefined;
    const htmlBytes = decodeBytes(html.data);
    expect(
      decodeBytes(uri.data).toString("latin1"),
      `${label}: data URI`
    ).to.equal(DATA_URI_PREFIX + htmlBytes.toString("base64"));
    htmlLengthResidues.add(htmlBytes.length % 3);
    return htmlBytes.toString("utf8");
  }

  async function compareDependencyScript(
    config: DifferentialConfig,
    name: string
  ) {
    return same(config, "getDependencyScript", [name], name);
  }

  // ------------------------------------------------------------- token setups

  async function registerCore(config: DifferentialConfig, core: string) {
    await config.coreRegistry
      ?.connect(config.accounts.deployer)
      .registerContract(core, b32("DUMMY_VERSION"), b32("DUMMY_TYPE"));
  }

  /** A V3 core (or V3 Engine / Engine Flex) with a minter. */
  async function deployV3(
    config: DifferentialConfig,
    coreName:
      | "GenArt721CoreV3"
      | "GenArt721CoreV3_Engine"
      | "GenArt721CoreV3_Engine_Flex"
  ) {
    const {
      genArt721Core: core,
      minterFilter,
      randomizer,
    } = await deployCoreWithMinterFilter(config, coreName, "MinterFilterV1");
    // @dev deployCoreWithMinterFilter sends randomizer.assignCoreAndRenounce without awaiting it.
    // Wait for it to land, so it cannot land after this test's snapshot is reverted (and take a
    // nonce from the next test).
    while ((await randomizer.genArt721Core()) !== core.address) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const minter = await deployAndGet(config, "MinterSetPriceV2", [
      core.address,
      minterFilter.address,
    ]);
    await minterFilter
      .connect(config.accounts.deployer)
      .addApprovedMinter(minter.address);
    await registerCore(config, core.address);
    return { core, minterFilter, minter };
  }

  /**
   * Adds a project with `scripts` as its chunks (compressed if asked) and dependency
   * `dependency`, mints its first token, and returns the project and token IDs.
   */
  async function addV3Project(
    config: DifferentialConfig,
    v3: { core: Contract; minterFilter: Contract; minter: Contract },
    scripts: string[],
    dependency: string,
    compressed = false
  ) {
    const { core, minterFilter, minter } = v3;
    const projectId = await core.nextProjectId();
    await core
      .connect(config.accounts.deployer)
      .addProject("name", config.accounts.artist.address);
    for (const script of scripts) {
      if (compressed) {
        await core
          .connect(config.accounts.artist)
          .addProjectScriptCompressed(
            projectId,
            await core.getCompressed(script)
          );
      } else {
        await core
          .connect(config.accounts.artist)
          .addProjectScript(projectId, script);
      }
    }
    await core
      .connect(config.accounts.artist)
      .updateProjectScriptType(projectId, b32(dependency));
    await minterFilter
      .connect(config.accounts.artist)
      .setMinterForProject(projectId, minter.address);
    await minter
      .connect(config.accounts.artist)
      .updatePricePerTokenInWei(projectId, 0);
    await minter.connect(config.accounts.artist).purchase(projectId);
    return { projectId, tokenId: projectId.mul(ONE_MILLION) };
  }

  /** Legacy V1 core: string chunks, dependency by override. */
  async function deployV1(config: DifferentialConfig) {
    const { genArt721Core: core, minterFilter } =
      await deployCoreWithMinterFilter(
        config,
        "GenArt721CoreV1",
        "MinterFilterV0"
      );
    const minter = await deployAndGet(config, "MinterSetPriceV2", [
      core.address,
      minterFilter.address,
    ]);
    await minterFilter
      .connect(config.accounts.deployer)
      .addApprovedMinter(minter.address);
    await registerCore(config, core.address);
    return { core, minterFilter, minter };
  }

  async function addV1Project(
    config: DifferentialConfig,
    v1: { core: Contract; minterFilter: Contract; minter: Contract },
    scripts: string[],
    dependency: string
  ) {
    const { core, minterFilter, minter } = v1;
    const projectId = await core.nextProjectId();
    await core
      .connect(config.accounts.deployer)
      .addProject("name", config.accounts.artist.address, 0, true);
    for (const script of scripts) {
      await core
        .connect(config.accounts.artist)
        .addProjectScript(projectId, script);
    }
    await minterFilter
      .connect(config.accounts.artist)
      .setMinterForProject(projectId, minter.address);
    await minter
      .connect(config.accounts.artist)
      .updatePricePerTokenInWei(projectId, 0);
    await minter.connect(config.accounts.artist).purchase(projectId);
    await config.dependencyRegistry.addProjectDependencyOverride(
      core.address,
      projectId,
      b32(dependency)
    );
    return { projectId, tokenId: projectId.mul(ONE_MILLION) };
  }

  /** Scripts whose lengths differ by one byte at a time, so documents end at every residue mod 3. */
  const residueScripts = (base: string) => [base, `${base} `, `${base}  `];

  // --------------------------------------------------------------------- tests

  describe("interface and storage", function () {
    it("has exactly the reference's ABI", async function () {
      const ours = (await ethers.getContractFactory("GenArt721GeneratorV0"))
        .interface;
      const theirs = (
        await ethers.getContractFactory(
          "GenArt721GeneratorV0ScriptyReferenceMock"
        )
      ).interface;
      const fragments = (i: typeof ours) =>
        i.fragments.map((f) => f.format("full")).sort();
      expect(fragments(ours)).to.deep.equal(fragments(theirs));
    });

    it("keeps the reference's storage layout (OpenZeppelin upgrade validation)", async function () {
      await upgrades.validateUpgrade(
        await ethers.getContractFactory(
          "GenArt721GeneratorV0ScriptyReferenceMock"
        ),
        await ethers.getContractFactory("GenArt721GeneratorV0"),
        { kind: "transparent" }
      );
    });
  });

  describe("V3 cores", function () {
    it("renders every dependency kind and project script tag identically", async function () {
      const config = await loadFixture(_beforeEach);
      const v3 = await deployV3(config, "GenArt721CoreV3");
      const script = "console.log(tokenData); console.log(blah);";
      for (const dependency of [
        P5,
        BIG,
        CDN_ONLY,
        MODULE,
        SPECIAL,
        NO_CDN,
        UNREGISTERED,
        JS_NA,
        SVG_NA,
        CUSTOM_NA,
        JS_LEGACY_NA,
      ]) {
        for (const s of residueScripts(script)) {
          const { tokenId } = await addV3Project(config, v3, [s], dependency);
          await compareToken(config, v3.core.address, tokenId, dependency);
        }
      }
      for (const name of [P5, BIG, MODULE, CDN_ONLY, NO_CDN, UNREGISTERED]) {
        await compareDependencyScript(config, name);
      }
      expect(Array.from(htmlLengthResidues).sort()).to.deep.equal([0, 1, 2]);
    });

    it("joins multi-chunk, compressed and empty project scripts identically", async function () {
      const config = await loadFixture(_beforeEach);
      const engine = await deployV3(config, "GenArt721CoreV3_Engine");
      const chunks = [
        "let a = 1;",
        "x".repeat(31),
        "y".repeat(32),
        "z".repeat(33),
        deterministicBytes(9_000, "chunk").toString("base64"),
      ];
      const cases: [string[], boolean][] = [
        [chunks, false],
        [chunks, true],
        [[chunks[4]], true],
        [[], false],
      ];
      for (const [scripts, compressed] of cases) {
        const { tokenId } = await addV3Project(
          config,
          engine,
          scripts,
          P5,
          compressed
        );
        const html = await compareToken(
          config,
          engine.core.address,
          tokenId,
          `${scripts.length} chunks${compressed ? ", compressed" : ""}`
        );
        expect(html).to.include(`<script>${scripts.join("")}</script>`);
      }
    });

    it("no longer reads scriptyBuilder: renders the same with it set to an address with no code", async function () {
      const config = await loadFixture(_beforeEach);
      const v3 = await deployV3(config, "GenArt721CoreV3");
      const { tokenId } = await addV3Project(config, v3, ["draw();"], P5);
      // the reference keeps its working ScriptyBuilderV2; only ours is pointed at nothing
      await config.generator.updateScriptyBuilder(config.accounts.user.address);
      expect(await config.generator.scriptyBuilder()).to.equal(
        config.accounts.user.address
      );
      await compareToken(config, v3.core.address, tokenId, "no ScriptyBuilder");
    });

    it("places the canvas before, after, or nowhere identically", async function () {
      const config = await loadFixture(_beforeEach);
      const v3 = await deployV3(config, "GenArt721CoreV3");
      for (const canvas of [0, 1, 2]) {
        await config.dependencyRegistry.updateDependencyCanvasTagType(
          b32(P5),
          canvas
        );
        const { tokenId } = await addV3Project(config, v3, ["draw();"], P5);
        await compareToken(
          config,
          v3.core.address,
          tokenId,
          `canvas ${canvas}`
        );
      }
    });
  });

  describe("flex cores", function () {
    it("renders every external asset dependency type identically, with zero, one and many dependency registry assets", async function () {
      const config = await loadFixture(_beforeEach);
      const flex = await deployV3(config, "GenArt721CoreV3_Engine_Flex");
      await flex.core.updateIPFSGateway("https://ipfs.io/ipfs/");
      await flex.core.updateArweaveGateway("https://arweave.net/");

      // zero assets
      let { projectId, tokenId } = await addV3Project(
        config,
        flex,
        ["draw();"],
        JS_NA
      );
      await compareToken(config, flex.core.address, tokenId, "no assets");

      // one inlined dependency registry asset
      ({ projectId, tokenId } = await addV3Project(
        config,
        flex,
        ["draw();"],
        P5
      ));
      await flex.core.addProjectExternalAssetDependency(
        projectId,
        P5,
        ASSET.DEPENDENCY_REGISTRY
      );
      await compareToken(config, flex.core.address, tokenId, "one asset");

      // many: every type, and dependency registry assets of every kind
      ({ projectId, tokenId } = await addV3Project(
        config,
        flex,
        ["draw();"],
        P5
      ));
      const assets: [string, number][] = [
        ["cidIpfsTest", ASSET.IPFS],
        ["cidArweaveTest", ASSET.ARWEAVE],
        ["1234567890123456789012345678901234567890", ASSET.ONCHAIN],
        [P5, ASSET.DEPENDENCY_REGISTRY],
        [BIG, ASSET.DEPENDENCY_REGISTRY],
        [CDN_ONLY, ASSET.DEPENDENCY_REGISTRY],
        [JS_NA, ASSET.DEPENDENCY_REGISTRY],
        [UNREGISTERED, ASSET.DEPENDENCY_REGISTRY],
        [MODULE, ASSET.DEPENDENCY_REGISTRY],
        ["", ASSET.DEPENDENCY_REGISTRY],
        [P5, ASSET.DEPENDENCY_REGISTRY],
      ];
      for (const [cid, type] of assets) {
        await flex.core.addProjectExternalAssetDependency(projectId, cid, type);
      }
      const html = await compareToken(
        config,
        flex.core.address,
        tokenId,
        "many assets"
      );
      // p5 inlined three times (twice in the head, once in the body), big once
      expect(html!.split(p5Gzip.toString("base64")).length - 1).to.equal(3);
      expect(html).to.include(bigGzip.toString("base64"));
    });

    it("renders #web3call_contract# parameters identically", async function () {
      const config = await loadFixture(_beforeEach);
      const flex = await deployV3(config, "GenArt721CoreV3_Engine_Flex");
      const { projectId, tokenId } = await addV3Project(
        config,
        flex,
        ["console.log(tokenData);"],
        P5
      );
      const delegateRegistry = await deployAndGet(
        config,
        "DelegateRegistry",
        []
      );
      const pmp = await deployAndGet(config, "PMPV0", [
        delegateRegistry.address,
      ]);
      await flex.core.addProjectAssetDependencyOnChainAtAddress(
        projectId,
        pmp.address
      );
      await compareToken(config, flex.core.address, tokenId, "web3call, empty");
      await pmp
        .connect(config.accounts.artist)
        .configureProject(flex.core.address, projectId, [
          getPMPInputConfig(
            "param1",
            PMP_AUTH_ENUM.ArtistAndTokenOwner,
            PMP_PARAM_TYPE_ENUM.String,
            0,
            constants.AddressZero,
            [],
            constants.HashZero,
            constants.HashZero
          ),
        ]);
      await pmp
        .connect(config.accounts.artist)
        .configureTokenParams(flex.core.address, tokenId, [
          getPMPInput(
            "param1",
            PMP_PARAM_TYPE_ENUM.String,
            constants.HashZero,
            false,
            `]Handle This {[,'"@#$@#%@#$%#%$%`
          ),
        ]);
      const html = await compareToken(
        config,
        flex.core.address,
        tokenId,
        "web3call, configured"
      );
      expect(html).to.include("#web3call#eyJ");
    });

    // @dev The token data's flex `data` values (ONCHAIN data, and web3call parameters) are base64
    // encoded straight into the document. These cover every length mod 3, empty values, many
    // values, large values, and content that would break unescaped JSON or HTML if it were not
    // encoded.
    const SPECIAL = `"\\</script><script>{}[],:'\n\t\u00e9\u{1F600}`;
    const exactAscii = (length: number, label: string) =>
      deterministicBytes(Math.ceil(length / 2), label)
        .toString("hex")
        .slice(0, length);
    const RESIDUE_LENGTHS = [1, 2, 3, 4, 5, 6, 31, 32, 33, 34, 63, 64, 65, 66];

    it("renders ONCHAIN data of every length and content identically", async function () {
      const config = await loadFixture(_beforeEach);
      const flex = await deployV3(config, "GenArt721CoreV3_Engine_Flex");
      await flex.core.updateIPFSGateway("https://ipfs.io/ipfs/");
      await flex.core.updateArweaveGateway("https://arweave.net/");

      // many ONCHAIN assets in one project, between assets of every other type
      const { projectId, tokenId } = await addV3Project(
        config,
        flex,
        ["draw();"],
        P5
      );
      const add = (cidOrData: string, type: number) =>
        flex.core.addProjectExternalAssetDependency(projectId, cidOrData, type);
      await add("", ASSET.ONCHAIN);
      await add("cidIpfsTest", ASSET.IPFS);
      for (const length of RESIDUE_LENGTHS) {
        await add(exactAscii(length, `onchain ${length}`), ASSET.ONCHAIN);
      }
      await add(P5, ASSET.DEPENDENCY_REGISTRY);
      await add(SPECIAL, ASSET.ONCHAIN);
      await add("cidArweaveTest", ASSET.ARWEAVE);
      await add(SPECIAL.repeat(7), ASSET.ONCHAIN);
      await add("", ASSET.ONCHAIN);
      await flex.core.addProjectExternalAssetDependencyOnChainCompressed(
        projectId,
        await flex.core.getCompressed(SPECIAL.repeat(3))
      );
      await compareToken(
        config,
        flex.core.address,
        tokenId,
        "ONCHAIN, many lengths"
      );

      // one large ONCHAIN asset of each residue
      for (const length of [8000, 8001, 8002]) {
        const { projectId, tokenId } = await addV3Project(
          config,
          flex,
          ["draw();"],
          JS_NA
        );
        await flex.core.addProjectExternalAssetDependency(
          projectId,
          exactAscii(length, `large ${length}`),
          ASSET.ONCHAIN
        );
        await compareToken(
          config,
          flex.core.address,
          tokenId,
          `ONCHAIN, ${length} bytes`
        );
      }

      // the only asset is empty ONCHAIN data
      const empty = await addV3Project(config, flex, ["draw();"], JS_NA);
      await flex.core.addProjectExternalAssetDependency(
        empty.projectId,
        "",
        ASSET.ONCHAIN
      );
      await compareToken(
        config,
        flex.core.address,
        empty.tokenId,
        "ONCHAIN, empty only"
      );
    });

    it("renders web3call parameters of every shape identically", async function () {
      const config = await loadFixture(_beforeEach);
      const flex = await deployV3(config, "GenArt721CoreV3_Engine_Flex");
      const web3call = await deployAndGet(
        config,
        "MockWeb3CallTokenParams",
        []
      );
      const { projectId, tokenId } = await addV3Project(
        config,
        flex,
        ["console.log(tokenData);"],
        P5
      );
      await flex.core.addProjectAssetDependencyOnChainAtAddress(
        projectId,
        web3call.address
      );
      const check = async (
        params: { key: string; value: string }[],
        label: string
      ) => {
        await web3call.setTokenParams(params);
        return compareToken(config, flex.core.address, tokenId, label);
      };

      // `{}`, base64 encoded
      expect(await check([], "web3call, no params")).to.include(
        '"data":"#web3call#e30="'
      );
      await check([{ key: "", value: "" }], "web3call, empty key and value");
      for (const length of RESIDUE_LENGTHS) {
        await check(
          [{ key: "k", value: exactAscii(length, `value ${length}`) }],
          `web3call, value of ${length} bytes`
        );
        await check(
          [{ key: exactAscii(length, `key ${length}`), value: "" }],
          `web3call, key of ${length} bytes, empty value`
        );
      }
      await check(
        [
          { key: SPECIAL, value: SPECIAL },
          { key: `#web3call#${SPECIAL}`, value: `{"a":"b"}` },
        ],
        "web3call, special characters"
      );
      await check(
        Array.from({ length: 40 }, (_, i) => ({
          key: exactAscii(1 + (i % 7), `many key ${i}`),
          value: exactAscii((i * 13) % 70, `many value ${i}`),
        })),
        "web3call, 40 params"
      );
      for (const length of [6000, 6001, 6002]) {
        await check(
          [
            { key: "small", value: "1" },
            { key: "large", value: exactAscii(length, `large ${length}`) },
          ],
          `web3call, a ${length}-byte value`
        );
      }

      // two web3call assets and ONCHAIN data in one project, after other assets
      const multi = await addV3Project(
        config,
        flex,
        ["console.log(tokenData);"],
        P5
      );
      await flex.core.addProjectExternalAssetDependency(
        multi.projectId,
        "cidIpfsTest",
        ASSET.IPFS
      );
      await flex.core.addProjectAssetDependencyOnChainAtAddress(
        multi.projectId,
        web3call.address
      );
      await flex.core.addProjectExternalAssetDependency(
        multi.projectId,
        SPECIAL,
        ASSET.ONCHAIN
      );
      await flex.core.addProjectAssetDependencyOnChainAtAddress(
        multi.projectId,
        web3call.address
      );
      await flex.core.addProjectExternalAssetDependency(
        multi.projectId,
        P5,
        ASSET.DEPENDENCY_REGISTRY
      );
      await web3call.setTokenParams([{ key: "a", value: SPECIAL }]);
      await compareToken(
        config,
        flex.core.address,
        multi.tokenId,
        "two web3call assets and ONCHAIN data"
      );
    });

    it("renders a V2 flex core (legacy string chunks, IPFS and Arweave assets) identically", async function () {
      const config = await loadFixture(_beforeEach);
      const randomizer = await deployAndGet(config, "BasicRandomizer", []);
      const core = await deployAndGet(config, "GenArt721CoreV2_ENGINE_FLEX", [
        config.name,
        config.symbol,
        randomizer.address,
      ]);
      await core.addMintWhitelisted(config.accounts.deployer.address);
      await registerCore(config, core.address);
      await core.updateIPFSGateway("https://ipfs.io/ipfs/");
      await core.updateArweaveGateway("https://arweave.net/");
      // @dev an index loop: this repository's TypeScript target does not iterate `entries()`
      const projectScripts = [
        ["let a = 1;", "let b = 2;", "z".repeat(4_000)],
        [],
      ];
      let rendered = 0;
      for (let i = 0; i < projectScripts.length; i++) {
        const scripts = projectScripts[i];
        const projectId = await core.nextProjectId();
        await core.addProject("name", config.accounts.artist.address, 0);
        for (const script of scripts) {
          await core.addProjectScript(projectId, script);
        }
        await core.addProjectExternalAssetDependency(projectId, "cidIpfs", 0);
        await core.addProjectExternalAssetDependency(projectId, "cidAr", 1);
        await core.mint(
          config.accounts.deployer.address,
          projectId,
          config.accounts.artist.address
        );
        await config.dependencyRegistry.addProjectDependencyOverride(
          core.address,
          projectId,
          b32(i === 0 ? P5 : JS_NA)
        );
        await compareToken(
          config,
          core.address,
          projectId.mul(ONE_MILLION),
          `V2 flex, ${scripts.length} chunks`
        );
        rendered++;
      }
      expect(rendered).to.equal(projectScripts.length);
    });
  });

  describe("legacy cores", function () {
    it("renders V0, V1 and V2 cores (string chunks, empty scripts) identically", async function () {
      const config = await loadFixture(_beforeEach);
      // V1: several chunks of uneven length, and an empty script
      const v1 = await deployV1(config);
      for (const scripts of [
        ["let a = 1;", "x".repeat(33), "", "y".repeat(5_000), "end();"],
        [],
      ]) {
        for (const dependency of [P5, BIG, JS_NA, CUSTOM_NA]) {
          const { tokenId } = await addV1Project(
            config,
            v1,
            scripts,
            dependency
          );
          await compareToken(
            config,
            v1.core.address,
            tokenId,
            `V1 ${dependency} ${scripts.length} chunks`
          );
        }
      }

      // V0: hashes array
      const v0 = await deployAndGet(config, "GenArt721", [
        config.name,
        config.symbol,
      ]);
      await v0.connect(config.accounts.deployer).addProject(0, true);
      await v0
        .connect(config.accounts.deployer)
        .updateProjectArtistAddress(0, config.accounts.artist.address);
      await v0
        .connect(config.accounts.artist)
        .updateProjectPricePerTokenInWei(0, 0);
      await v0.connect(config.accounts.artist).addProjectScript(0, "a();");
      await v0.connect(config.accounts.artist).addProjectScript(0, "b();");
      await v0.connect(config.accounts.artist).purchase(0);
      await registerCore(config, v0.address);
      // no override yet: both revert alike
      await compareToken(config, v0.address, 0, "V0, no override", false);
      await config.dependencyRegistry.addProjectDependencyOverride(
        v0.address,
        0,
        b32(P5)
      );
      await compareToken(config, v0.address, 0, "V0");

      // V2 PBAB
      const { pbabToken, pbabMinter } = await deployAndGetPBAB(config);
      const projectId = await pbabToken.nextProjectId();
      await pbabToken
        .connect(config.accounts.deployer)
        .addProject("name", config.accounts.artist.address, 0);
      for (const script of ["one();", "two();", "three();"]) {
        await pbabToken
          .connect(config.accounts.artist)
          .addProjectScript(projectId, script);
      }
      await pbabMinter
        .connect(config.accounts.artist)
        ["purchase(uint256)"](projectId);
      await registerCore(config, pbabToken.address);
      await config.dependencyRegistry.addProjectDependencyOverride(
        pbabToken.address,
        projectId,
        b32(SPECIAL)
      );
      await compareToken(
        config,
        pbabToken.address,
        projectId.mul(ONE_MILLION),
        "V2 PBAB"
      );
    });
  });

  describe("failures", function () {
    it("reverts identically for an unsupported core, a missing token and a failed or non-gzip read", async function () {
      const config = await loadFixture(_beforeEach);
      const v3 = await deployV3(config, "GenArt721CoreV3");
      const { tokenId } = await addV3Project(config, v3, ["draw();"], P5);
      const unsupported = await deployV3(config, "GenArt721CoreV3");
      await config.coreRegistry
        ?.connect(config.accounts.deployer)
        .unregisterContract(unsupported.core.address);
      await compareToken(
        config,
        unsupported.core.address,
        0,
        "unsupported core",
        false
      );
      await compareToken(
        config,
        v3.core.address,
        tokenId.add(5),
        "no token",
        false
      );

      // the FileDataReader's own failure (chunks shorter than the recorded size), forwarded
      await config.fileStore.setFile(
        abxfsCid(P5),
        GZIP_CODEC,
        p5Gzip.length + 1,
        splitIntoChunks(p5Gzip, [7])
      );
      await compareToken(config, v3.core.address, tokenId, "read fails", false);
      await compareDependencyScript(config, P5);
      // a file that is no longer gzip
      await config.fileStore.setFile(
        abxfsCid(P5),
        constants.HashZero,
        p5Script.length,
        [Buffer.from(p5Script)]
      );
      const outcome = await compareToken(
        config,
        v3.core.address,
        tokenId,
        "not gzip",
        false
      );
      expect(outcome).to.equal(undefined);
      await compareDependencyScript(config, P5);
    });

    // @dev The generator makes the reference's calls in the reference's order, except that it reads
    // the large parts (ABX FS files, the gunzip script, project script chunks) after discovering the
    // project script, where the reference read the ABX FS files and the gunzip script before it.
    // Only two independent failures can tell the orders apart.
    it("reverts alike on any one failure, and on two surfaces the one it reaches first", async function () {
      const config = await loadFixture(_beforeEach);
      // a "core" that answers tokenIdToHash only: not flex, and its script info cannot be read
      const core = await (
        await ethers.getContractFactory("RawResponseMock")
      ).deploy();
      await core.setSelectorResponse(
        ethers.utils.id("tokenIdToHash(uint256)").slice(0, 10),
        false,
        ethers.utils.hexZeroPad("0x01", 32)
      );
      await registerCore(config, core.address);
      await config.dependencyRegistry.addProjectDependencyOverride(
        core.address,
        0,
        b32(JS_NA)
      );
      const tokenId = 7;
      await compareToken(
        config,
        core.address,
        tokenId,
        "no script info",
        false
      );

      // a gunzip read that fails (an address with no code), on a token that is otherwise fine
      const v3 = await deployV3(config, "GenArt721CoreV3");
      const good = await addV3Project(config, v3, ["draw();"], JS_NA);
      const noCode = config.accounts.user.address;
      for (const g of [config.generator, config.reference]) {
        await g.updateGunzipScriptBytecodeAddress(noCode);
      }
      await compareToken(
        config,
        v3.core.address,
        good.tokenId,
        "gunzip read fails",
        false
      );

      // both at once: the generator surfaces the script info failure, the reference the read's
      const data = config.generator.interface.encodeFunctionData(
        "getTokenHtml",
        [core.address, tokenId]
      );
      const ours = await probe(config, config.generator.address, data);
      const theirs = await probe(config, config.reference.address, data);
      const gunzipRead = await probe(
        config,
        config.generatorUniversalReader.address,
        new ethers.utils.Interface([
          "function readFromBytecode(address)",
        ]).encodeFunctionData("readFromBytecode", [noCode])
      );
      expect(gunzipRead.ok).to.be.false;
      expect(ours.ok).to.be.false;
      expect(theirs.ok).to.be.false;
      expect(
        ethers.utils.defaultAbiCoder.decode(
          ["string"],
          `0x${ours.data.slice(10)}`
        )[0]
      ).to.equal("Unable to retrieve project script info");
      expect(theirs.data).to.equal(gunzipRead.data);
      expect(ours.data).to.not.equal(theirs.data);
    });

    describe("malformed return data", function () {
      const abi = ethers.utils.defaultAbiCoder;
      const word = (n: BigNumber | number | string) =>
        ethers.utils.hexZeroPad(BigNumber.from(n).toHexString(), 32).slice(2);
      const MAX = constants.MaxUint256;

      /**
       * Exact boundaries of decoding a returned `string`: [label, response, decodes]. The length
       * word at the last word of the data, and one byte past it; offsets that wrap past 2^256
       * when the length word is added, and the largest offset the decoder allows; lengths that
       * fit exactly, and one byte past. Past a boundary, both generators revert with no data
       * (none halts, which would consume all gas).
       */
      const stringBoundaries: [string, string, boolean][] = [
        ["offset at the last word, empty", `0x${word(0x20)}${word(0)}`, true],
        [
          "offset 0x40 at the last word, empty",
          `0x${word(0x40)}${word(0)}${word(0)}`,
          true,
        ],
        ["offset one past the last word", `0x${word(0x21)}${word(0)}`, false],
        [
          "offset 2^256 - 0x20 (wraps)",
          `0x${word(MAX.sub(0x1f))}${word(0)}`,
          false,
        ],
        ["offset 2^256 - 1 (wraps)", `0x${word(MAX)}${word(0)}`, false],
        [
          "offset 2^64 - 1",
          `0x${word(BigNumber.from(2).pow(64).sub(1))}${word(0)}`,
          false,
        ],
        ["length exactly fits", `0x${word(0x20)}${word(3)}414243`, true],
        ["length one past", `0x${word(0x20)}${word(4)}414243`, false],
      ];

      /** A V1 token (no bytecode chunks) and a V3 token, both on p5. */
      async function tokens(config: DifferentialConfig) {
        const v1 = await deployV1(config);
        const legacy = await addV1Project(config, v1, ["a();", "b();"], P5);
        const v3 = await deployV3(config, "GenArt721CoreV3");
        const modern = await addV3Project(config, v3, ["c();"], P5);
        return {
          legacy: { core: v1.core.address, tokenId: legacy.tokenId },
          modern: {
            core: v3.core.address,
            tokenId: modern.tokenId,
            chunk: await v3.core.projectScriptBytecodeAddressByIndex(
              modern.projectId,
              0
            ),
          },
        };
      }

      it("handles every FileDataReader response alike", async function () {
        const config = await loadFixture(_beforeEach);
        const { legacy } = await tokens(config);
        // replace the FileDataReader with a mock that returns whatever it is told
        const raw = await (
          await ethers.getContractFactory("RawResponseMock")
        ).deploy();
        await network.provider.send("hardhat_setCode", [
          ABXFS_FILE_DATA_READER_ADDRESS,
          await ethers.provider.getCode(raw.address),
        ]);
        const reader = raw.attach(ABXFS_FILE_DATA_READER_ADDRESS);
        const selector = ethers.utils
          .id("readFileDataBase64(bytes32,uint256,uint256)")
          .slice(0, 10);
        const base64 = p5Gzip.toString("base64");
        const canonical = abi.encode(
          ["string", "bytes32", "bytes32", "string"],
          ["text/javascript", GZIP_CODEC, constants.HashZero, base64]
        );
        const b64Hex = Buffer.from(base64).toString("hex");
        const head = `0x${word(0x80)}${GZIP_CODEC.slice(2)}${word(0)}`;
        // [label, reverts, response, renders]
        const responses: [string, boolean, string, boolean][] = [
          ["canonical", false, canonical, true],
          [
            // base64 at a later offset, with junk before it: still well formed
            "noncanonical offset",
            false,
            `0x${word(0x80)}${GZIP_CODEC.slice(2)}${word(0)}${word(
              0xc0
            )}${"ff".repeat(64)}${word(base64.length)}${b64Hex}`,
            true,
          ],
          ["empty", false, "0x", false],
          ["short head", false, `0x${word(0x80)}${GZIP_CODEC.slice(2)}`, false],
          // exact boundaries: the head needs 0x80 bytes, and the length word must fit
          ["0x60 bytes", false, head, false],
          ["0x7f bytes", false, `${head}${"00".repeat(31)}`, false],
          ["0x80 bytes, offset 0x60", false, `${head}${word(0x60)}`, false],
          [
            "offset at the last word, empty base64",
            false,
            `${head}${word(0x80)}${word(0)}`,
            true,
          ],
          [
            "offset one past the last word",
            false,
            `${head}${word(0x80)}${"00".repeat(31)}`,
            false,
          ],
          [
            "length exactly fits",
            false,
            `${head}${word(0x80)}${word(3)}414243`,
            true,
          ],
          [
            "length one past",
            false,
            `${head}${word(0x80)}${word(4)}414243`,
            false,
          ],
          ["offset past the data", false, `${head}${word(0x80)}`, false],
          ["huge offset", false, `${head}${word(MAX)}${word(1)}`, false],
          [
            "length past the data",
            false,
            `${head}${word(0x80)}${word(33)}${"61".repeat(32)}`,
            false,
          ],
          ["huge length", false, `${head}${word(0x80)}${word(MAX)}`, false],
          [
            "not gzip",
            false,
            abi.encode(
              ["string", "bytes32", "bytes32", "string"],
              ["text/javascript", b32("br"), constants.HashZero, base64]
            ),
            false,
          ],
          [
            "malformed and not gzip",
            false,
            `0x${word(0x80)}${word(0)}${word(0)}${word(0x80)}`,
            false,
          ],
          ["reverts with data", true, `0xdeadbeef${"00".repeat(40)}`, false],
          ["reverts with no data", true, "0x", false],
        ];
        for (const [label, reverts, response, renders] of responses) {
          await reader.setSelectorResponse(selector, reverts, response);
          await compareToken(
            config,
            legacy.core,
            legacy.tokenId,
            `FileDataReader: ${label}`,
            renders
          );
          await compareDependencyScript(config, P5);
        }
      });

      it("handles every universal bytecode storage reader response alike, except a length of 2^64 or more", async function () {
        const config = await loadFixture(_beforeEach);
        const { legacy, modern } = await tokens(config);
        const raw = await (
          await ethers.getContractFactory("RawResponseMock")
        ).deploy();
        for (const g of [config.generator, config.reference]) {
          await g.updateUniversalBytecodeStorageReader(raw.address);
        }
        const readCall = (address: string) =>
          new ethers.utils.Interface([
            "function readFromBytecode(address)",
          ]).encodeFunctionData("readFromBytecode", [address]);
        const gunzip = await config.generatorUniversalReader.readFromBytecode(
          config.gunzipAddress
        );
        const chunk = await config.generatorUniversalReader.readFromBytecode(
          modern.chunk
        );
        const canonical = (s: string) => abi.encode(["string"], [s]);
        const gunzipHex = Buffer.from(gunzip).toString("hex");
        await raw.setResponse(readCall(modern.chunk), false, canonical(chunk));

        // gunzip script: read as a high-level call (ABI decoder) reads it
        const gunzipResponses: [string, boolean, string, boolean][] = [
          ["canonical", false, canonical(gunzip), true],
          [
            "noncanonical offset",
            false,
            `0x${word(0x40)}${"ff".repeat(32)}${word(
              gunzip.length
            )}${gunzipHex}`,
            true,
          ],
          ["empty", false, "0x", false],
          ["short", false, `0x${"00".repeat(31)}`, false],
          [
            "offset past 2^64",
            false,
            `0x${word(BigNumber.from(2).pow(64))}${word(0)}`,
            false,
          ],
          ["offset past the data", false, `0x${word(0x20)}`, false],
          ["length past the data", false, `0x${word(0x20)}${word(2)}61`, false],
          ["reverts with data", true, "0xdeadbeef", false],
          ...stringBoundaries.map(
            ([label, response, decodes]) =>
              [label, false, response, decodes] as [
                string,
                boolean,
                string,
                boolean,
              ]
          ),
        ];
        for (const [label, reverts, response, ok] of gunzipResponses) {
          await raw.setResponse(
            readCall(config.gunzipAddress),
            reverts,
            response
          );
          for (const t of [legacy, modern]) {
            await compareToken(
              config,
              t.core,
              t.tokenId,
              `gunzip: ${label}`,
              ok
            );
          }
        }

        // the one known difference: a length of 2^64 or more, which the ABI decoder refuses with
        // Panic(0x41) and the generator with no data
        await raw.setResponse(
          readCall(config.gunzipAddress),
          false,
          `0x${word(0x20)}${word(BigNumber.from(2).pow(64))}`
        );
        const data = config.generator.interface.encodeFunctionData(
          "getTokenHtml",
          [legacy.core, legacy.tokenId]
        );
        const ours = await probe(config, config.generator.address, data);
        const theirs = await probe(config, config.reference.address, data);
        expect(ours.ok).to.be.false;
        expect(theirs.ok).to.be.false;
        expect(ours.data).to.equal("0x");
        expect(theirs.data).to.equal(
          `0x4e487b71${word(0x41)}` // Panic(0x41)
        );

        // V3 project script chunks: read as AddressChunks reads them
        await raw.setResponse(
          readCall(config.gunzipAddress),
          false,
          canonical(gunzip)
        );
        const chunkHex = Buffer.from(chunk).toString("hex");
        const chunkResponses: [string, boolean, string, boolean][] = [
          ["canonical", false, canonical(chunk), true],
          [
            // AddressChunks ignores the offset word
            "offset ignored",
            false,
            `0x${word(0x1234)}${word(chunk.length)}${chunkHex}`,
            true,
          ],
          ["short (halts)", false, `0x${word(0x20)}`, false],
          [
            "length past the data (halts)",
            false,
            `0x${word(0x20)}${word(64)}61`,
            false,
          ],
          ["reverts with data (no data)", true, "0xdeadbeef", false],
        ];
        for (const [label, reverts, response, ok] of chunkResponses) {
          await raw.setResponse(readCall(modern.chunk), reverts, response);
          await compareToken(
            config,
            modern.core,
            modern.tokenId,
            `V3 chunk: ${label}`,
            ok
          );
        }
      });

      it("handles every legacy core response alike", async function () {
        const config = await loadFixture(_beforeEach);
        // a "legacy core" that answers as told
        const core = await (
          await ethers.getContractFactory("RawResponseMock")
        ).deploy();
        await registerCore(config, core.address);
        const projectId = 7;
        const tokenId = projectId * ONE_MILLION + 3;
        await config.dependencyRegistry.addProjectDependencyOverride(
          core.address,
          projectId,
          b32(P5)
        );
        const iface = new ethers.utils.Interface([
          "function tokenIdToHash(uint256) view returns (bytes32)",
          "function projectScriptInfo(uint256) view returns (string, uint256)",
          "function projectScriptByIndex(uint256, uint256) view returns (string)",
        ]);
        await core.setResponse(
          iface.encodeFunctionData("tokenIdToHash", [tokenId]),
          false,
          abi.encode(["bytes32"], [ethers.utils.id("hash")])
        );
        const setInfo = (count: number) =>
          core.setResponse(
            iface.encodeFunctionData("projectScriptInfo", [projectId]),
            false,
            abi.encode(["string", "uint256"], ["", count])
          );
        const setChunk = (i: number, reverts: boolean, response: string) =>
          core.setResponse(
            iface.encodeFunctionData("projectScriptByIndex", [projectId, i]),
            reverts,
            response
          );
        await setInfo(3);
        await setChunk(0, false, abi.encode(["string"], ["first();"]));
        await setChunk(2, false, abi.encode(["string"], ["x".repeat(40)]));
        const responses: [string, boolean, string, boolean][] = [
          ["canonical", false, abi.encode(["string"], ["second();"]), true],
          ["empty string", false, abi.encode(["string"], [""]), true],
          [
            "noncanonical offset",
            false,
            `0x${word(0x60)}${"ee".repeat(64)}${word(3)}616263`,
            true,
          ],
          ["empty", false, "0x", false],
          ["offset past the data", false, `0x${word(0x40)}${word(0)}`, false],
          [
            "length past the data",
            false,
            `0x${word(0x20)}${word(5)}6162`,
            false,
          ],
          [
            "reverts with data",
            true,
            `0x08c379a0${word(0x20)}${word(2)}6869${"00".repeat(30)}`,
            false,
          ],
          ...stringBoundaries.map(
            ([label, response, decodes]) =>
              [label, false, response, decodes] as [
                string,
                boolean,
                string,
                boolean,
              ]
          ),
        ];
        for (const [label, reverts, response, ok] of responses) {
          await setChunk(1, reverts, response);
          await compareToken(
            config,
            core.address,
            tokenId,
            `legacy chunk: ${label}`,
            ok
          );
        }
        // an empty script, and a script info call that fails
        await setInfo(0);
        await compareToken(config, core.address, tokenId, "legacy, no chunks");
        await core.setResponse(
          iface.encodeFunctionData("projectScriptInfo", [projectId]),
          true,
          "0x"
        );
        await compareToken(
          config,
          core.address,
          tokenId,
          "legacy, no info",
          false
        );
      });
    });
  });

  after(function () {
    console.log(
      `      ${comparisons} byte-for-byte comparisons with the ScriptyBuilder reference`
    );
  });
});
