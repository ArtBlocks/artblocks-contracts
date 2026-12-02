// SPDX-License-Identifier: LGPL-3.0-only
// Created By: Art Blocks Inc.

/**
 * Compares this build's GenArt721GeneratorV0, which assembles each token's HTML in place, with
 * GenArt721GeneratorV0ScriptyReferenceMock, the generator as the ABX FS dependencies upgrade left
 * it (assembling through ScriptyBuilderV2), on a fork of mainnet or sepolia after the rollout.
 *
 *   FORK_NETWORK=sepolia|mainnet FORK_RPC_URL=<that network's RPC> [FORK_BLOCK=<n>] \
 *     [FILE_DATA_READER_INITCODE=<hex file>] [SAMPLE_PER_CORE=<n>] [SAMPLE_LARGE_CORE=<n>] \
 *     [SHARD=<i>/<n>] [REPORT=<file.json>] \
 *     yarn hardhat run scripts/abxfs-dependencies/fork-compare-generators.ts
 *
 * Runs on the in-process hardhat network, forked from FORK_RPC_URL; nothing is sent to any real
 * network. Steps:
 *   0. OpenZeppelin validates the generator's storage layout against each live proxy.
 *   1. Both rollout steps, as fork-verify.ts runs them (the proxies upgraded to this build).
 *   2. For each generator proxy, a reference deployed and initialized with the proxy's settings.
 *   3. Every check token, and a sample of real tokens across every core contract the registry
 *      supports (token 0 of SAMPLE_PER_CORE projects per core, default 1, and of SAMPLE_LARGE_CORE
 *      projects, default 12, on cores with 20 or more), rendered by both: getTokenHtml,
 *      getTokenHtmlBase64EncodedDataUri and getProjectScript must return, or revert with,
 *      exactly the same bytes. So must getDependencyScript for every AB500 dependency.
 *   4. Gas of each check token on each proxy as it is now, and with the proxy upgraded (in a
 *      snapshot) to the reference: the before/after table, with whether each render fits 2^24.
 *
 * SHARD splits the sampled tokens between runs; the check tokens and step 4 run in shard 0 only.
 * REPORT writes every comparison as JSON. Exits non-zero on any difference.
 */

import { ethers, network, upgrades } from "hardhat";
import fs from "fs";
import { BigNumber, Contract } from "ethers";
import {
  readProxyOwnership,
  resolveRollout,
} from "../registry-driven-rendering/topology";
import { AB500_ABXFS_FILES, CHECK_TOKENS, CheckToken } from "./config";
import {
  CALL_GAS,
  EXECUTION_CAP,
  ensureFileDataReader,
  forkNetwork,
  impersonate,
  rollOut,
} from "./fork";

const ONE_MILLION = 1_000_000;
const RENDERS = ["getTokenHtml", "getTokenHtmlBase64EncodedDataUri"] as const;

type Outcome = { ok: boolean; data: string; gas: number };
type Token = CheckToken & { check: boolean };

const PROXY_ADMIN_ABI = ["function upgrade(address proxy, address impl)"];

function parseShard(): { index: number; count: number } {
  const shard = process.env.SHARD ?? "0/1";
  const [index, count] = shard.split("/").map(Number);
  if (!(count >= 1 && index >= 0 && index < count)) {
    throw new Error(`SHARD must be <i>/<n>, not ${shard}`);
  }
  return { index, count };
}

/** Token 0 of `count` projects spread evenly over `[first, next)`, existing tokens only. */
async function sampleCore(
  core: string,
  count: number,
  largeCount: number
): Promise<string[]> {
  const contract = new ethers.Contract(
    core,
    [
      "function nextProjectId() view returns (uint256)",
      "function startingProjectId() view returns (uint256)",
      "function ownerOf(uint256) view returns (address)",
    ],
    ethers.provider
  );
  let next: number;
  try {
    next = (await contract.nextProjectId()).toNumber();
  } catch {
    return [];
  }
  let first = 0;
  try {
    first = (await contract.startingProjectId()).toNumber();
  } catch {
    // older cores start at 0
  }
  const projects = next - first;
  if (projects <= 0) return [];
  const want = Math.min(projects, projects >= 20 ? largeCount : count);
  const picked: string[] = [];
  for (let k = 0; k < want; k++) {
    // from the newest project down, spread evenly
    let projectId = next - 1 - Math.floor((k * projects) / want);
    // a project with no token 0 yet: try the next older one, a few times
    for (let tries = 0; tries < 3 && projectId >= first; tries++) {
      const tokenId = BigNumber.from(projectId).mul(ONE_MILLION).toString();
      try {
        await contract.ownerOf(tokenId);
        if (!picked.includes(tokenId)) picked.push(tokenId);
        break;
      } catch {
        projectId--;
      }
    }
  }
  return picked;
}

async function main() {
  const { networkName, environment, forkBlock } = await forkNetwork();
  const shard = parseShard();
  const samplePerCore = Number(process.env.SAMPLE_PER_CORE ?? 1);
  const sampleLargeCore = Number(process.env.SAMPLE_LARGE_CORE ?? 12);
  console.log(
    `Forked ${networkName} at block ${forkBlock}; shard ${shard.index}/${shard.count}.\n`
  );

  const rollout = await resolveRollout(environment);
  const generators = rollout.generators;

  console.log("0. OpenZeppelin storage layout validation");
  for (const g of generators) {
    await upgrades.validateUpgrade(
      g.address,
      await ethers.getContractFactory("GenArt721GeneratorV0")
    );
    console.log(`   ok  GenArt721GeneratorV0 at ${g.address} [${g.label}]`);
  }

  console.log("\n1. Rollout (both steps)");
  await ensureFileDataReader();
  const newImplementation = await rollOut(
    environment,
    networkName,
    rollout.registries.map((r) => r.address)
  );

  console.log("\n2. References, initialized with each proxy's settings");
  const probe = await (
    await ethers.getContractFactory("CallProbeMock")
  ).deploy();
  const referenceFactory = await ethers.getContractFactory(
    "GenArt721GeneratorV0ScriptyReferenceMock"
  );
  const pairs: { label: string; proxy: Contract; reference: Contract }[] = [];
  for (const g of generators) {
    const proxy = await ethers.getContractAt("GenArt721GeneratorV0", g.address);
    const reference = await referenceFactory.deploy();
    const settings = [
      await proxy.dependencyRegistry(),
      await proxy.scriptyBuilder(),
      await proxy.gunzipScriptBytecodeAddress(),
      await proxy.universalBytecodeStorageReader(),
    ];
    await (await reference.initialize(...settings)).wait();
    pairs.push({ label: g.label, proxy, reference });
    console.log(
      `   ${g.label}: reference ${reference.address} (registry ${settings[0]}, scriptyBuilder ${settings[1]})`
    );
  }

  async function call(target: string, data: string): Promise<Outcome> {
    const [gasUsed, ok, result] = await probe.probe(target, data, {
      gasLimit: CALL_GAS,
    });
    return { ok, data: result, gas: gasUsed.toNumber() };
  }

  // tokens: check tokens, then the sample (deduplicated, sharded)
  const checkTokens: Token[] = CHECK_TOKENS[networkName].map((t) => ({
    ...t,
    check: true,
  }));
  const seen = new Set(
    checkTokens.map((t) => `${t.core.toLowerCase()}:${t.tokenId}`)
  );
  const sampled: Token[] = [];
  const registry = await ethers.getContractAt(
    "DependencyRegistryV0",
    rollout.registries[0].address
  );
  const cores: string[] = await registry.getSupportedCoreContracts();
  for (const core of cores) {
    for (const tokenId of await sampleCore(
      core,
      samplePerCore,
      sampleLargeCore
    )) {
      const key = `${core.toLowerCase()}:${tokenId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      let dependency = "?";
      try {
        dependency = await registry.getDependencyNameAndVersionForProject(
          core,
          BigNumber.from(tokenId).div(ONE_MILLION)
        );
      } catch {
        // no dependency: renders revert alike
      }
      sampled.push({ dependency, core, tokenId, check: false });
    }
  }
  const tokens: Token[] = [
    ...(shard.index === 0 ? checkTokens : []),
    ...sampled.filter((_, i) => i % shard.count === shard.index),
  ];
  console.log(
    `\n3. ${tokens.length} tokens (${shard.index === 0 ? checkTokens.length : 0} check tokens, ` +
      `${tokens.length - (shard.index === 0 ? checkTokens.length : 0)} sampled of ${sampled.length} ` +
      `from ${cores.length} supported cores) on ${pairs.length} generator(s)`
  );

  type Row = {
    generator: string;
    token: Token;
    identical: boolean;
    renders: boolean;
    htmlLength?: number;
    gas: Record<string, number>;
    difference?: string;
  };
  const rows: Row[] = [];
  let comparisons = 0;
  let differences = 0;
  const residues = new Set<number>();
  const started = Date.now();
  // @dev an index loop: this repository's TypeScript target does not iterate `entries()`
  for (let ti = 0; ti < tokens.length; ti++) {
    const token = tokens[ti];
    const tokenStarted = Date.now();
    for (const pair of pairs) {
      const row: Row = {
        generator: pair.label,
        token,
        identical: true,
        renders: false,
        gas: {},
      };
      const projectId = BigNumber.from(token.tokenId).div(ONE_MILLION);
      for (const [fn, args] of [
        ...RENDERS.map((r) => [r, [token.core, token.tokenId]] as const),
        ["getProjectScript", [token.core, projectId]] as const,
      ]) {
        const data = pair.proxy.interface.encodeFunctionData(fn, args as any);
        const ours = await call(pair.proxy.address, data);
        const theirs = await call(pair.reference.address, data);
        comparisons++;
        row.gas[fn] = ours.gas;
        if (ours.ok !== theirs.ok || ours.data !== theirs.data) {
          row.identical = false;
          row.difference = `${fn}: ok ${ours.ok}/${theirs.ok}, ${ours.data.length}/${theirs.data.length} hex chars`;
        }
        if (fn === "getTokenHtml" && ours.ok) {
          row.renders = true;
          row.htmlLength = ethers.utils.hexDataLength(
            ethers.utils.defaultAbiCoder.decode(["bytes"], ours.data)[0]
          );
          residues.add(row.htmlLength % 3);
        }
      }
      if (!row.identical) {
        differences++;
        console.log(
          `   DIFF ${pair.label} ${token.dependency} ${token.core} ${token.tokenId}: ${row.difference}`
        );
      }
      rows.push(row);
    }
    // a token whose state is slow to fetch from the fork's RPC (e.g. a long script in storage)
    const tokenSeconds = Math.round((Date.now() - tokenStarted) / 1000);
    if (tokenSeconds >= 60) {
      console.log(
        `   (${token.dependency} ${token.core} ${token.tokenId} took ${tokenSeconds}s)`
      );
    }
    if ((ti + 1) % 10 === 0 || ti + 1 === tokens.length) {
      console.log(
        `   ${ti + 1}/${tokens.length} tokens, ${comparisons} comparisons, ${differences} differences ` +
          `(${Math.round((Date.now() - started) / 1000)}s)`
      );
    }
  }
  const rendering = rows.filter((r) => r.renders).length;
  console.log(
    `   ${rendering}/${rows.length} renders succeed; the rest revert, alike. ` +
      `Document lengths mod 3 seen: ${Array.from(residues).sort().join(", ")}`
  );

  console.log("\n   getDependencyScript");
  for (const pair of pairs) {
    for (const entry of AB500_ABXFS_FILES) {
      const data = pair.proxy.interface.encodeFunctionData(
        "getDependencyScript",
        [entry.dependency]
      );
      const ours = await call(pair.proxy.address, data);
      const theirs = await call(pair.reference.address, data);
      comparisons++;
      if (ours.ok !== theirs.ok || ours.data !== theirs.data) {
        differences++;
        console.log(
          `   DIFF ${pair.label} getDependencyScript(${entry.dependency})`
        );
      }
    }
  }
  console.log(
    `   ${comparisons} comparisons with the reference, ${differences} differences`
  );

  // 4. gas before (the proxy running the reference) and after (this build)
  if (shard.index === 0) {
    console.log(
      "\n4. Gas of the check tokens: the reference behind each proxy, then this build"
    );
    const before = new Map<string, Record<string, number>>();
    const snapshot = await network.provider.send("evm_snapshot", []);
    const referenceImplementation = await referenceFactory.deploy();
    for (const pair of pairs) {
      const ownership = await readProxyOwnership(pair.proxy.address);
      const owner = await impersonate(ownership.owner);
      await (
        await new ethers.Contract(
          ownership.proxyAdmin,
          PROXY_ADMIN_ABI,
          owner
        ).upgrade(pair.proxy.address, referenceImplementation.address)
      ).wait();
      for (const token of checkTokens) {
        const gas: Record<string, number> = {};
        for (const fn of RENDERS) {
          const outcome = await call(
            pair.proxy.address,
            pair.proxy.interface.encodeFunctionData(fn, [
              token.core,
              token.tokenId,
            ])
          );
          gas[fn] = outcome.ok ? outcome.gas : NaN;
        }
        before.set(`${pair.label}:${token.core}:${token.tokenId}`, gas);
      }
    }
    await network.provider.send("evm_revert", [snapshot]);

    const fits = async (
      pair: { proxy: Contract },
      token: Token,
      fn: string
    ) => {
      try {
        await (pair.proxy as any)[fn](token.core, token.tokenId, {
          gasLimit: EXECUTION_CAP,
        });
        return "yes";
      } catch {
        return "no";
      }
    };
    const m = (gas: number) =>
      Number.isNaN(gas) ? "reverts" : `${(gas / 1e6).toFixed(1)}M`;
    // the gas limit a direct eth_call to the proxy needs: without the probe's copy of the return
    // data, which the table's measurements include (as GasProbeMock's do)
    const direct = async (
      pair: { proxy: Contract },
      token: Token,
      fn: string
    ) => {
      try {
        return m(
          (
            await (pair.proxy as any).estimateGas[fn](
              token.core,
              token.tokenId,
              {
                gasLimit: CALL_GAS,
              }
            )
          ).toNumber()
        );
      } catch {
        return "reverts";
      }
    };
    console.log(
      "| Generator | Dependency | Token | getTokenHtml before → after | data URI before → after | Direct eth_call after (html / data URI) | Fits 2^24 after (html / data URI) | Identical |"
    );
    console.log("|---|---|---|---|---|---|---|---|");
    for (const pair of pairs) {
      for (const token of checkTokens) {
        const b = before.get(`${pair.label}:${token.core}:${token.tokenId}`)!;
        const row = rows.find(
          (r) => r.generator === pair.label && r.token === token
        )!;
        const a = row.gas;
        const after = (fn: string) => (row.renders ? a[fn] : NaN);
        console.log(
          `| ${pair.label} | ${token.dependency} | \`${token.core.slice(0, 10)}…\` ${token.tokenId} | ` +
            `${m(b.getTokenHtml)} → ${m(after("getTokenHtml"))} | ` +
            `${m(b.getTokenHtmlBase64EncodedDataUri)} → ${m(after("getTokenHtmlBase64EncodedDataUri"))} | ` +
            `${row.renders ? `${await direct(pair, token, "getTokenHtml")} / ${await direct(pair, token, "getTokenHtmlBase64EncodedDataUri")}` : "-"} | ` +
            `${row.renders ? `${await fits(pair, token, "getTokenHtml")} / ${await fits(pair, token, "getTokenHtmlBase64EncodedDataUri")}` : "-"} | ` +
            `${row.identical ? "yes" : "NO"} |`
        );
      }
    }
  }

  if (process.env.REPORT) {
    fs.writeFileSync(
      process.env.REPORT,
      JSON.stringify(
        {
          network: networkName,
          forkBlock,
          shard,
          generatorImplementation: newImplementation,
          comparisons,
          differences,
          rows: rows.map((r) => ({
            generator: r.generator,
            dependency: r.token.dependency,
            core: r.token.core,
            tokenId: r.token.tokenId,
            check: r.token.check,
            identical: r.identical,
            renders: r.renders,
            htmlLength: r.htmlLength,
            gas: r.gas,
            difference: r.difference,
          })),
        },
        null,
        2
      )
    );
  }

  if (differences > 0) {
    throw new Error(`${differences} difference(s) from the reference`);
  }
  console.log(`\nAll ${comparisons} comparisons identical on ${networkName}.`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
