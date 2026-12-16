# Upgrade: ABX FS-only dependency registry

## Summary

A dependency is on chain if and only if it has an **ABX FS file**: a gzip file on
[ABX FS](https://github.com/ArtBlocks/abxfs) whose decoded content is the dependency's script.
`DependencyRegistryV0` stores no scripts any more; it records which ABX FS file holds each one.
`GenArt721GeneratorV0` inlines that file into the token's HTML, reading it through the ABX FS
FileDataReader companion.

The AB500 libraries (the dependencies of the first 500 Curated projects) are on ABX FS as one
gzip directory, root `0x60cdc71765dc6954ebc3dcc4545d92a04d5a09ebd891bb02333d95ba0c39fa2d`.
It is on Ethereum, Ethereum Sepolia, Base, Base Sepolia, Arbitrum One and Robinhood, recorded in
`deployments/abxfs/`. ABX FS content is addressed by a CID derived from its bytes, so each file
has one CID on every chain.

This upgrade:

- puts nine CDN-only dependencies on chain;
- moves the four dependencies the registry stored itself (`p5@1.0.0`, `three@0.124.0` on mainnet,
  `tone@14.8.15`, `cannon-es@0.20.0`) to their ABX FS files. `cannon-es` is beyond the AB500 set: its
  file is the exact build the registry stored, so nothing the registry stored leaves the chain. It is
  also in version 2 of the AB500 libraries project.

## Change

### `DependencyRegistryV0`

On-chain availability:

- `updateDependencyAbxfsFileCid(bytes32 dependency, bytes32 cid)`, AdminACL only. It refuses a
  non-zero CID unless the canonical ABX FS FileStore on this chain has that file and its codec is
  `gzip` (`"ABX FS file not found"`, `"ABX FS file must be gzip"`). Zero takes the dependency off
  chain. It emits `DependencyAbxfsFileCidUpdated(bytes32 indexed, bytes32)`, the only event for
  on-chain availability.
- `getDependencyAbxfsFileCid(bytes32)`.
- `getDependencyDetailsV2` returns `DependencyDetails` with `availableOnChain = abxfsFileCid != 0`
  and `abxfsFileCid`, in place of `scriptCount`.

Removed: `addDependencyScript`, `updateDependencyScript`, `addDependencyScriptPointer`,
`updateDependencyScriptPointer`, `removeDependencyLastScript`,
`getDependencyScriptBytecodeAddress` and `getDependencyScriptBytecodeStorageVersion`.
`DependencyScriptUpdated` stays declared, so indexers keep decoding the events already on chain;
nothing emits it. `removeDependency` no longer checks a script count; deleting the
record clears its ABX FS file. `scripts/propose-add-dependency-script-transactions.ts`, the upload
tool, is deleted.

**Kept for deployed consumers.** ABX's `AbxGenerator` renderer, deployed on Ethereum and Sepolia
and immutable, reads exactly two registry selectors:

- the `getDependencyDetails(bytes32)` nine-field tuple, through a guarded call;
- `getDependencyScript(bytes32, uint256)` when `availableOnChain && scriptCount > 0`. It joins
  the strings into one `base64(gzip)` stream.

If either reverts, ABX renders `<!-- abx:unresolved -->` for the dependency, even one that has a
CDN. So both keep their ABI and now read the ABX FS file:

- `getDependencyDetails` and `getDependencyDetailsFromString` report `availableOnChain` from the
  ABX FS file, and `scriptCount` as the file's slice count.
- `getDependencyScriptCount(bytes32)` is `ceil(size / 24,576)`.
- `getDependencyScript(bytes32, i)` is
  `FileDataReader.readFileDataRangeBase64(cid, i * 24,576, …)`. 24,576 is a multiple of three, so
  the slices joined in order are exactly the base64 of the gzip file.

ABX consumers keep working unchanged, and AB500 libraries named through the Art Blocks registry
become available to them on chain.

### `GenArt721GeneratorV0`

- **Render.** For a dependency with an ABX FS file, the generator calls
  `FileDataReader.readFileDataBase64(cid, max, max)` and requires codec `gzip`. It emits the
  `<script type="text/javascript+gzip" src="data:text/javascript;base64,…">` tag, which the
  existing gunzip script inflates in the browser. Any other dependency loads from its preferred
  CDN, as before. The same path serves flex `ART_BLOCKS_DEPENDENCY_REGISTRY` assets in `<head>`.
- **ES modules are not inlined.** A `loadAsModule` dependency is reached through the import map,
  which points at `preferredCDN`, and a gzipped module cannot be loaded from a `data:` URI.
  `three@0.167.0` therefore keeps its CDN, and its CID is not set.
- `getOnChainStatus` reports a dependency on chain when the generator inlines it.
- `getDependencyScript(string)` returns the base64 gzip the generator inlines, or empty.
- `ABXFS_FILE_DATA_READER` (public constant) is the FileDataReader read.
- **Assembly in place.** The generator assembles each document itself, in the format
  ScriptyBuilderV2 builds (`<html><head>…</head><body>…</body></html>`), instead of building an
  `HTMLRequest` and calling ScriptyBuilderV2:

  - It gathers the document's parts first: literal text, and the dependency files, gunzip script
    and project script still to read.
  - It writes them in order into one buffer at the end of memory, copying FileDataReader's base64,
    the gunzip script and each project script chunk straight from return data.
  - It returns the buffer where it is, with no ABI re-encoding. For the data URI, it moves the HTML
    once (the identity precompile; MCOPY needs Cancun, and the repository compiles for Paris) and
    base64-encodes it in place, with FileDataReader's word-at-a-time encoder (`InPlaceDocument`).
  - Older cores' project script chunks are joined as they are read, without `string.concat`'s copy
    of the whole script per chunk.

  The output is byte-identical to assembly through ScriptyBuilderV2 (see "Verification").
  `scriptyBuilder`, `updateScriptyBuilder` and `ScriptyBuilderUpdated` stay for the storage layout
  and ABI, but rendering no longer reads `scriptyBuilder`.

### `AbxfsCanonical`

`contracts/libs/v0.8.x/AbxfsCanonical.sol` holds the two ABX FS addresses both contracts read,
plus the `gzip` codec token:

- `FileStore` `0x8b6077a1d6953D96687005B9408D56A655b4d155`;
- `FileDataReader` `0xD8811C01eFa6d3dC74393e5d08331CC621d1B4F8`.

ABX FS contracts are immutable or stateless and deployed through the keyless CREATE2 deployer, so
each address is the same on every chain. That is why they are constants, not settings. A different
address means different code, which is an upgrade.

FileDataReader is an ABX FS companion (ArtBlocks/abxfs#49). It returns a file's stored data for
any codec, whole or by range, raw or base64. Chunks held in the canonical SSTORE2 backend are read
directly from their SSTORE2 contracts with `EXTCODECOPY`. Each chunk is checked against the
content hash `ChunkStore` recorded for it, the same check the store applies. The generator
therefore skips the FileStore → ChunkStore → backend call chain, and its copies of every chunk.

## Storage

| Contract               | Change                                                                                                                                         | Why it is safe                                                                                                                                                             |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DependencyRegistryV0` | `Dependency.scriptBytecodeAddresses` → `DEPRECATED_scriptBytecodeAddresses`, `scriptCount` → `DEPRECATED_scriptCount`; `abxfsFileCid` appended | renames in place, nothing reordered (the `DEPRECATED_supportedCoreContracts` precedent); `Dependency` is only ever a mapping value. Old values stay in storage, never read |
| `GenArt721GeneratorV0` | none                                                                                                                                           | the ABX FS addresses are constants; `scriptyBuilder` stays in its slot, unread                                                                                             |

OpenZeppelin's `validateUpgrade` passes for the registry and both generators on each network,
against `.openzeppelin/<network>.json`.

## Rollout

Tooling: `scripts/abxfs-dependencies/` (see its README).

0. **FileDataReader** must be deployed at its canonical address on the network. Step 1 refuses
   otherwise. It is deployed from the ABX FS repo by any account, through the keyless deployer.
1. **One ProxyAdmin Safe batch** upgrades every registry and generator proxy together
   (`1_upgrade.ts`). Neither upgrade works alone:

   - the new generator reads the new registry's details and FileDataReader;
   - the deployed generator reads script chunks the new registry no longer serves.

   Until step 2, no dependency has an ABX FS file, so the dependencies inlined until now render
   from their preferred CDN. Every one of them has a CDN; the script checks this. The rehearsal
   shows that this one tag is the only change.

2. **superAdmin calls** (`2_set-abxfs-files.ts`):
   - one `updateDependencyAbxfsFileCid` per AB500 dependency (12; not the ES module);
   - zdog's preferred CDN pinned to `zdog@1.1.2`;
   - on Sepolia, the staging generator's `updateScriptyBuilder` fix. Rendering no longer reads
     `scriptyBuilder`, so the fix only corrects the recorded setting.

| Network                                                                                                       | Step 1 signer          | Step 2 signer                                                 |
| ------------------------------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------- |
| Sepolia: dev registry `0x5Fcc415B…4e9b`, dev generator `0x705E55FC…17Be`, staging generator `0xdC862938…FF27` | Safe `0xbaD99DdB…B6a8` | superAdmin `0x3c6412FE…48c4`, browser wallet via `SERVE=true` |
| Mainnet: registry `0x37861f95…DdAF`, generator `0x953D2887…c718`                                              | Safe `0x52119BB7…D2EA` | Safe `0xCF00eC2B…A283`                                        |

On Sepolia both generators read the dev registry, so one registry upgrade and one set of CIDs
covers both. The separate staging registry `0xEFA7Ef07…387f` is read by no generator and is not
upgraded.

## CIDs

Each file was checked three ways:

- its SHA-256 matches the dependency's `preferredCDN` file (zdog against the pinned 1.1.2 URL);
- the bytes read back from ABX FS gunzip to the same SHA-256 on every chain;
- the gateway serves the same bytes.

`2_set-abxfs-files.ts` re-checks the content on the target network before planning.

| Dependency                         | File                          | ABX FS file CID                                                      | gzip bytes | Set               |
| ---------------------------------- | ----------------------------- | -------------------------------------------------------------------- | ---------- | ----------------- |
| `aframe@1.2.0`                     | `aframe-1.2.0.min.js`         | `0x4b19abdc4864b0fcc271f96dd32d4a95cd7431d5353cf39eca32c014ec42344a` | 344,012    | yes               |
| `babylon@5.0.0`                    | `babylon-5.0.0.min.js`        | `0xf8ca7bcb6f5409c87668a00b6e3781a5c2bfc5d584b6956770872bf46c444dea` | 904,335    | yes               |
| `cannon-es@0.20.0`                 | `cannon-es-0.20.0.js`         | `0x36c4e11c7135163a7a447bcd8db3b908ce688a1c6b4340a8f5ae9ab3dc6dcf1a` | 37,398     | yes               |
| `fixed_cannon-es@0.20.0` (Sepolia) | `cannon-es-0.20.0.js`         | `0x36c4e11c7135163a7a447bcd8db3b908ce688a1c6b4340a8f5ae9ab3dc6dcf1a` | 37,398     | yes               |
| `p5@1.0.0`                         | `p5-1.0.0.min.js`             | `0xd51a97d197e052299e2ef11718c4185435ea3d14ec04ec3276c807dc5d1654d0` | 163,587    | yes               |
| `p5@1.9.0`                         | `p5-1.9.0.min.js`             | `0x844bec3f01d7c791ff6a3fde5fb5abcde35d9e615abbe0560df62ca0d7fe9578` | 243,275    | yes               |
| `p5@1.11.11`                       | `p5-1.11.11.min.js`           | `0x527a3ba821621d8a3ac01109cc2f5a68205fb607b2fc614bcfa27c6e19d06991` | 252,477    | yes, 2026-12-16   |
| `paper@0.12.15`                    | `paper-0.12.15.min.js`        | `0x0d5097971b2cd7c7dc59d2213bd442d2526e45f50fe3e8ca1d6ae0cc9d439826` | 83,273     | yes               |
| `processing-js@1.4.6`              | `processing-1.4.6.min.js`     | `0xa33cd228c16aba9b2a86b472f597b94337c4dd5518b5c118ea64046be9fbf35a` | 66,156     | yes               |
| `regl@2.1.0`                       | `regl-2.1.0.min.js`           | `0xbf30a9ec155317aa59f566a10586e806aedb8fd4c81d8b3e03daed11f2446ec1` | 28,736     | yes               |
| `three@0.124.0`                    | `three-0.124.0.min.js`        | `0x9c778204e85837626dd358d1bde277a92b77aa1e0b57907d5c29ab607d2ecdde` | 159,859    | yes               |
| `three@0.160.0`                    | `three-0.160.0.min.js`        | `0xb365a3d2493703623eeaa3ed28d0bdacbc12ee85e0b68027e3466f8a4a34ffd8` | 167,719    | yes               |
| `three@0.167.0`                    | `three-0.167.0.module.min.js` | `0x46fe31692681614abe4d030fbc978b11e87c651605a1da9180dc1806da1447a5` | 170,163    | **no**, ES module |
| `tone@14.8.15`                     | `tone-14.8.15.js`             | `0x327cd7e8d6b062e9405d5c5f695818adfb6d0d3f21b03184d9dbefffc23db2cd` | 79,558     | yes               |
| `tone@15.0.4`                      | `tone-15.0.4.min.js`          | `0x1c6b6962bedbe53202cbd083dd7cdb573cb37c250f1bdc7567a91dc41236f96b` | 81,840     | yes, 2026-12-16   |
| `twemoji@14.0.2`                   | `twemoji-14.0.2.min.js`       | `0x30ab39eed50b480765c45231a9e0ea677847de7a3c07f482c5e6b7c7ff3cda23` | 4,196      | yes               |
| `zdog@1.1.2`                       | `zdog-1.1.2.min.js`           | `0x5ce0603da3175336e4c7a1e92d23065245f8e80e4ed6808591f94d4bb4d25890` | 7,258      | yes               |

`cannon-es-0.20.0.js` is the exception to the CDN check: it is the build the registry itself stored, read back
from the registry and gunzipped, not its `preferredCDN` file (`deployments/abxfs/cannon-es.md`).

`p5@1.11.11` and `tone@15.0.4` came after the rollout, on Sepolia and mainnet only. Each file matches its
`preferredCDN` file and cdnjs's SRI hash, and each generator's `getDependencyScript` decodes to it. Sepolia's dev
registry registered both with their files. Mainnet registered `p5@1.11.11` with its file, and set the file on
`tone@15.0.4`, which it already listed. See
`deployments/abxfs/p5-1.11.11.md` and `deployments/abxfs/tone-15.0.4.md`.

`zdog@1.1.2`'s `preferredCDN` floats on `zdog@1` and now serves 1.1.3. Step 2 pins it to
`https://unpkg.com/zdog@1.1.2/dist/zdog.dist.min.js`, which serves the exact file on ABX FS. The
planner checks the SHA-256 before adding the call.

## Gas, RPC caps and the 2^24 execution budget

Inlining from ABX FS costs gas in the `eth_call` that renders a token, never in transaction fees.
The numbers below were measured on a mainnet fork at block 26,531,765, one live token per
dependency, through `GasProbeMock`, as the rehearsal measures them. Gas is execution gas inside the
call: a view creates no state, so all of it would count against EIP-8037's 2^24 transaction
budget. ✓/✗ marks whether the call succeeds with a 16,777,216 gas limit (see "RPC limits" for when
that limit applies). "After" is the generator as this upgrade deploys it, assembling each document
in place (see "Assembly in place").

| Dependency            | gzip bytes | `getTokenHtml` today → after | data URI today → after |
| --------------------- | ---------- | ---------------------------- | ---------------------- |
| `babylon@5.0.0`       | 904,335    | 0.9M ✓ → 27.1M ✗             | 2.4M ✓ → 54.7M ✗       |
| `aframe@1.2.0`        | 344,012    | 3.1M ✓ → 9.9M ✓              | 5.3M ✓ → 19.4M ✗       |
| `three@0.160.0`       | 167,719    | 22.8M ✗ → 20.3M ✗            | 41.5M ✗ → 29.7M ✗      |
| `p5@1.9.0`            | 243,275    | 3.2M ✓ → 7.5M ✓              | 6.3M ✓ → 14.5M ✓       |
| `p5@1.0.0`            | 163,587    | 9.5M ✓ → 4.0M ✓              | 25.4M ✗ → 8.2M ✓       |
| `three@0.124.0`       | 159,859    | 9.2M ✓ → 3.9M ✓              | 24.7M ✗ → 7.9M ✓       |
| `tone@14.8.15`        | 79,558     | 6.5M ✓ → 3.6M ✓              | 15.4M ✓ → 6.0M ✓       |
| `paper@0.12.15`       | 83,273     | 0.7M ✓ → 2.0M ✓              | 1.2M ✓ → 4.1M ✓        |
| `processing-js@1.4.6` | 66,156     | 1.8M ✓ → 2.6M ✓              | 3.1M ✓ → 4.5M ✓        |
| `regl@2.1.0`          | 28,736     | 1.1M ✓ → 1.4M ✓              | 1.9M ✓ → 2.3M ✓        |
| `twemoji@14.0.2`      | 4,196      | 2.0M ✓ → 1.2M ✓              | 5.6M ✓ → 2.3M ✓        |
| `zdog@1.1.2`          | 7,258      | 1.4M ✓ → 1.3M ✓              | 2.5M ✓ → 1.7M ✓        |

Tokens that inline nothing render cheaper too (`custom@na` 3.2M → 2.5M, `js@na` 1.7M → 1.3M,
`three@0.167.0` 7.5M → 5.8M), with no external call to ScriptyBuilderV2.

**In place against ScriptyBuilderV2.** `scripts/abxfs-dependencies/fork-compare-generators.ts`
measures the same renders with each proxy upgraded, in a snapshot, to the generator as this upgrade
first had it: assembling through ScriptyBuilderV2 (`GenArt721GeneratorV0ScriptyReferenceMock`). Both
are measured through the probe, which adds its own copy of the return data. "Direct" is what an
`eth_call` straight to the proxy needs (`eth_estimateGas`), without that copy. Mainnet, block
26,537,757:

| Dependency            | `getTokenHtml` ScriptyBuilderV2 → in place | data URI ScriptyBuilderV2 → in place | Direct, in place (html / data URI) |
| --------------------- | ------------------------------------------ | ------------------------------------ | ---------------------------------- |
| `babylon@5.0.0`       | 110.7M → 27.1M ✗                           | 249.8M → 54.7M ✗                     | 24.0M / 49.3M                      |
| `aframe@1.2.0`        | 27.5M → 9.9M ✓                             | 67.4M → 19.4M ✗                      | 9.4M / 18.5M                       |
| `three@0.160.0`       | 37.0M → 20.3M ✗                            | 76.3M → 29.7M ✗                      | 19.8M / 28.8M                      |
| `p5@1.9.0`            | 18.4M → 7.5M ✓                             | 46.6M → 14.5M ✓                      | 7.2M / 13.9M                       |
| `p5@1.0.0`            | 9.3M → 4.0M ✓                              | 25.3M → 8.2M ✓                       | 3.9M / 8.0M                        |
| `three@0.124.0`       | 9.0M → 3.9M ✓                              | 24.5M → 7.9M ✓                       | 3.7M / 7.7M                        |
| `tone@14.8.15`        | 6.4M → 3.6M ✓                              | 15.3M → 6.0M ✓                       | 3.5M / 5.9M                        |
| `paper@0.12.15`       | 4.2M → 2.0M ✓                              | 11.8M → 4.1M ✓                       | 2.0M / 4.1M                        |
| `processing-js@1.4.6` | 4.6M → 2.6M ✓                              | 11.5M → 4.5M ✓                       | 2.6M / 4.5M                        |
| `regl@2.1.0`          | 2.2M → 1.4M ✓                              | 5.4M → 2.3M ✓                        | 1.4M / 2.3M                        |
| `twemoji@14.0.2`      | 2.2M → 1.2M ✓                              | 6.2M → 2.3M ✓                        | 1.2M / 2.3M                        |
| `zdog@1.1.2`          | 1.7M → 1.3M ✓                              | 3.4M → 1.7M ✓                        | 1.3M / 1.8M                        |
| `three@0.167.0` (CDN) | 7.5M → 5.8M ✓                              | 13.7M → 7.5M ✓                       | 5.9M / 7.6M                        |
| `custom@na`           | 3.2M → 2.5M ✓                              | 5.8M → 3.3M ✓                        | 2.6M / 3.3M                        |
| `js@na`               | 1.7M → 1.3M ✓                              | 2.9M → 1.6M ✓                        | 1.3M / 1.7M                        |
| `svg@na`              | 1.6M → 1.2M ✓                              | 2.8M → 1.5M ✓                        | 1.2M / 1.6M                        |

Sepolia, block 12,252,555, dev generator (the staging generator's numbers are identical):

| Dependency             | `getTokenHtml` ScriptyBuilderV2 → in place | data URI ScriptyBuilderV2 → in place | Direct, in place (html / data URI) |
| ---------------------- | ------------------------------------------ | ------------------------------------ | ---------------------------------- |
| `three@0.160.0`        | 17.4M → 9.0M ✓                             | 40.7M → 14.9M ✓                      | 8.8M / 14.5M                       |
| `p5@1.9.0`             | 14.6M → 5.6M ✓                             | 39.1M → 11.7M ✓                      | 5.3M / 11.3M                       |
| `p5@1.0.0`             | 8.9M → 3.8M ✓                              | 24.6M → 7.9M ✓                       | 3.6M / 7.7M                        |
| `three@0.124.0`        | 8.5M → 3.6M ✓                              | 23.5M → 7.6M ✓                       | 3.5M / 7.4M                        |
| `tone@14.8.15`         | 4.0M → 2.0M ✓                              | 11.2M → 4.0M ✓                       | 2.0M / 3.9M                        |
| `p5@` (CDN)            | 4.8M → 3.9M ✓                              | 8.5M → 4.9M ✓                        | 3.9M / 5.0M                        |
| `regl@2.1.0`           | 1.8M → 1.1M ✓                              | 4.8M → 1.9M ✓                        | 1.1M / 1.9M                        |
| `babylon@6.36.0` (CDN) | 1.8M → 1.0M ✓                              | 5.0M → 1.9M ✓                        | 1.0M / 1.9M                        |

The other Sepolia check tokens render in under 1.1M either way. Every token's two outputs are
byte-identical (see "Verification").

**Where the gas goes.** Reading the bytes is cheap: FileDataReader reads all of Babylon's gzip in
2.5M, against 39.5M joining `FileStore.readChunk`. It base64-encodes them in its own frame for about
16 more gas per gzip byte (17.2M in all). Memory costs `3w + w²/512` gas for `w` words in each call
frame. Assembled through ScriptyBuilderV2, the 1.2 MB of base64 sat about five times in the
generator's frame (FileDataReader's return data, the request's ABI encoding, ScriptyBuilder's
return data and its decoding, the return value's encoding) and three more times in
ScriptyBuilder's. Assembled in place, it sits once in each frame it passes through:

- the generator's, about 2.9M for Babylon's document;
- the proxy's, which copies the return data before returning it;
- the caller's: `GasProbeMock` here, and any contract that renders on chain.

A direct `eth_call` pays only the first two. The data URI adds a base64 encoding of the whole
document, at about 16.6 gas per byte (about 20M for Babylon), and memory for its 1.6 MB.

Dependencies the registry stored before render well under their old cost (p5@1.0.0: 9.5M → 4.0M,
tone@14.8.15: 6.5M → 3.6M), although the registry held their scripts already base64-encoded and
each render now encodes the gzip bytes.

**The read path.** Three alternatives were measured against this upgrade's read path with an
earlier FileDataReader build, before its base64 encoder became word-at-a-time; full numbers are in
the PR that made this change (ArtBlocks/artblocks-contracts#2035). That read path is cheapest on
every token:

|               | Read path                                                     | Babylon `getTokenHtml` (assembled through ScriptyBuilderV2) | Compared with this read path |
| ------------- | ------------------------------------------------------------- | ----------------------------------------------------------- | ---------------------------- |
| this upgrade  | one call to FileDataReader, its return value decoded in place | 110.7M                                                      | —                            |
| a first draft | `FileStore.readChunk` per chunk                               | 242.3M                                                      | —                            |
| alternative   | the same SSTORE2 read inlined in the generator                | —                                                           | 2–23% dearer on every render |
| alternative   | a plain high-level call to FileDataReader                     | —                                                           | up to 28M more (Babylon)     |

The reader base64-encodes in its own call frame, away from the generator's growing memory.

**RPC limits.**

- **Today on mainnet** the binding limit is the RPC's `eth_call` gas cap. Alchemy documents 550M.
  publicnode and drpc allow about 50M.
- **EIP-8037** (Glamsterdam; live on Sepolia, mainnet at Glamsterdam) bounds a _transaction's_
  execution gas at 2^24 = 16,777,216. It says nothing about `eth_call`, which stays bounded by the
  RPC's own cap. The 2^24 budget binds a contract that renders a token inside a transaction.
- **Sepolia RPCs on unfixed clients.** After Amsterdam, some clients' RPC applied 2^24 to `eth_call`
  too. Each fixed that as a bug: geth in v1.17.8 (go-ethereum#35845), erigon (#24519), and reth
  (#28583, merged 2026-11-18, not yet released). On 2026-11-24 Alchemy and publicnode (both reth)
  and Tenderly still refused Sepolia `eth_call`s past 2^24, while a geth v1.17.8 node
  (`rpc.sepolia.ethpandaops.io`) ran a 24.7M-gas p5@1.0.0 data URI render.

Within 2^24, `getTokenHtml` renders every measured token that inlines up to about 344 KB of gzip
(aframe and lighter), and the data URI every token up to about 243 KB (p5@1.9.0 and lighter). Both
limits shrink by the project script's own cost.

- The `babylon@5.0.0` token (both renders), `aframe@1.2.0`'s data URI and mainnet's `three@0.160.0`
  token (from its project script, which does not fit 2^24 even today) therefore do not render in
  one `eth_call` on an RPC that still applies 2^24; they do on a fixed one. On Sepolia every check
  token fits, data URIs included (p5@1.9.0 5.6M / 11.7M, three@0.160.0 9.0M / 14.9M).
- On mainnet the binding limit stays the RPC's cap. Babylon's data URI needs 49.3M in a direct
  `eth_call`, just under publicnode's and drpc's ~50M, and its HTML 24.0M.
- The registry's indexed slices (`getDependencyScript`) and FileDataReader's range reads page any
  file in calls that each fit 2^24, for in-transaction callers and low-cap RPCs.
- A paged render API for whole tokens is a separate decision (see "Open items").

## Verification

**Unit tests:**

- `test/dependency-registry/DependencyRegistryV0.test.ts`: 135 passing.
- `test/generator/GenArt721GeneratorV0.test.ts`: 55 passing.
- `test/generator/GenArt721GeneratorV0.differential.test.ts`: 15 passing, 432 byte-for-byte
  comparisons with `GenArt721GeneratorV0ScriptyReferenceMock`.
- `test/generator/InPlaceDocument.test.ts`: 10 passing.

Mock ABX FS contracts are placed at their canonical addresses with `hardhat_setCode`. The FileStore
mock keeps its chunks as SSTORE2 code, and the FileDataReader mock implements whole-file and range
base64 reads.

The registry suite covers:

- the setter's ACL;
- refusal of a CID that is absent, carries no codec, is brotli, or is an empty gzip file;
- set and clear, and their events;
- `availableOnChain` in both getters;
- slice counts, and slices across uneven chunk boundaries that join to the file's base64;
- out-of-range slices;
- removal clearing the file;
- the absence of every removed selector from the deployed bytecode.

The generator suite covers:

- ABX FS inlining that gunzips to the library;
- the CDN fallback;
- ES module exclusion;
- flex `ART_BLOCKS_DEPENDENCY_REGISTRY` assets;
- `getDependencyScript` and `getOnChainStatus`;
- the codec guard and propagation of read failures;
- the pinned `ABXFS_FILE_DATA_READER`.

**In-place assembly against ScriptyBuilderV2.** `GenArt721GeneratorV0ScriptyReferenceMock` is the
generator as it first was in this upgrade, assembling through ScriptyBuilderV2. It is unchanged but
for its name, header and an import path, and is never deployed. The differential suite configures
both identically. It requires the same raw return data, or revert data, from `getTokenHtml`,
`getTokenHtmlBase64EncodedDataUri`, `getProjectScript` and `getDependencyScript`:

- for dependencies inlined (small and large, uneven chunks), CDN-only, without a CDN, unregistered,
  and ES modules with an ABX FS file set;
- for every project script tag type, and canvas before, after and absent;
- for flex V3 assets of every type (zero, one and many dependency registry assets, and
  `#web3call_contract#`) and a flex V2 core;
- on V0, V1, V2 and V3 cores, compressed, multi-chunk and empty scripts;
- for document lengths of every remainder modulo 3, which the data URI's padding depends on;
- with malformed return data from FileDataReader, the universal bytecode storage reader and a
  legacy core, at every exact boundary of their checks (a response one byte short of the head, an
  offset whose length word ends one byte past the data, offsets that wrap 2^256, lengths that fit
  exactly or overrun by one), and failed calls.

It also checks that the ABI is identical, that OpenZeppelin's upgrade validation passes against the
reference's storage layout, and that rendering no longer reads `scriptyBuilder`. It asserts the two
differences:

- A returned string of 2^64 bytes or more, which no contract read here returns: the ABI decoder
  panics (0x41), and the generator reverts with no data.
- Call order, when two independent calls both fail. The generator reads the ABX FS files and the
  gunzip script after discovering the project script, where the reference read them before it. With
  a gunzip read that fails and project script info that cannot be read, the generator reverts with
  "Unable to retrieve project script info" and the reference with the read's error. Either failure
  alone reverts alike.

`InPlaceDocument.test.ts` ports FileDataReader's encoder suite (every six-bit value at every
position of a step, every single bit, every length to 1,000, random inputs, every alignment). Each
case runs in place, with junk around it, against Node's base64. It also checks returned documents
and data URIs byte for byte against `abi.encode`, over dirty memory.

**Fork rehearsals** (`scripts/abxfs-dependencies/fork-verify.ts`, on Sepolia and on mainnet):

- OpenZeppelin `validateUpgrade` passes for the registry and every generator, against
  `.openzeppelin/<network>.json`.
- All 13 files are present, gzip, and decode to their SHA-256 on both networks' ABX FS.
- FileDataReader is deployed at its canonical address on both networks at the blocks used here; the
  rehearsal deploys it through the keyless deployer where it is missing.
- On sepolia the staging generator, whose ScriptyBuilder setting reverts every render today,
  renders exactly what the dev generator does from step 1 on, since the generator no longer reads
  that setting.
- The full rollout is then rendered and checked token by token, as described in the script's header
  and the PR.

**Fork comparison with ScriptyBuilderV2 assembly** (`scripts/abxfs-dependencies/fork-compare-generators.ts`).
After both rollout steps on a fork, each generator proxy is compared with a reference deployed with
the proxy's settings. Raw return or revert data must be identical for `getTokenHtml`,
`getTokenHtmlBase64EncodedDataUri` and `getProjectScript`:

- mainnet, block 26,537,757: every check token, plus token 0 of one project on each supported core
  that has a token, and of 12 projects on cores with 20 or more (238 tokens on 147 cores, 18
  dependencies, documents up to 1.3 MB); 753 comparisons, 0 differences. 235 tokens render; 3, on a core with no dependency set, revert
  alike;
- sepolia, block 12,252,555, both generators: 98 tokens on 25 cores; 640 comparisons, 0
  differences.

`getDependencyScript` matches for every AB500 dependency, and document lengths cover every
remainder modulo 3 on both networks.

**2^24 method.** The method was checked against live Sepolia. The dev generator's p5@1.0.0 token
renders `getTokenHtml` and reverts on the data URI, both through Alchemy (reth, which still applies
2^24 to `eth_call`) and on the fork with a 16,777,216 limit. A geth v1.17.8 Sepolia node renders
the same data URI.

## Open items

- **Renders over 2^24.** Babylon's renders, aframe's data URI and mainnet's three@0.160.0 token
  do not fit EIP-8037's transaction budget, and fail as `eth_call`s on RPCs whose client still
  applies it to `eth_call` (reth until its fix ships, Tenderly). Off-chain renders through a fixed
  RPC are bounded by its own cap, as on mainnet today; Babylon's data URI (49.3M direct) is just
  under the ~50M some RPCs allow.
  - A paged or multi-call render API, or pre-encoded base64 files, are decisions this PR does not
    make. The registry's indexed slices and FileDataReader's range reads already page any file.
- **FileDataReader must be deployed** on each network before step 1. At the fork blocks used for
  the measurements above it was already deployed at its canonical address on mainnet and Sepolia.
  Its address is compiled into both contracts, through `AbxfsCanonical`, so a new FileDataReader
  means new implementations.
- **ABX's `AbxGenerator`** will start inlining AB500 libraries named through the Art Blocks
  registry, because `getDependencyScript` now serves them. Its own render gas then follows the
  table above. ABX tooling reads `availableOnChain && scriptCount > 0`, which this keeps consistent.
- **`cannon-es@0.20.0`** (and `fixed_cannon-es@0.20.0` on Sepolia) stays on chain: its ABX FS file
  decodes to the exact build the registry stored (SHA-256 `31e850f1…`). The file was regzipped with
  Node's defaults like the AB500 files, so its gzip bytes differ from the registry's old copy; the
  decoded script is identical. It is still an ES module the generator emits as a classic script, as
  before this upgrade. No live project uses it; see the registry-driven rendering notes for what
  serving it as a module would take.
- **Browser check.** Render the babylon, three@0.160.0, regl and twemoji fork output in a desktop
  browser before the mainnet step 2. Headless Chrome could not run these, even from the CDN.
  `DUMP_DIR` writes the HTML.
