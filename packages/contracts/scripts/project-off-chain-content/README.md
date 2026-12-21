# Recording what projects load from off chain

`GenArt721GeneratorV0.getOnChainStatus` describes a project's dependency and its Flex assets.
It cannot see URLs a project script builds or writes itself, so a project that loads content
from the network in its own code still reports its dependency as fully on chain. The
dependency registry records that content per project, and `getOnChainStatus` returns it as
its fourth field, `offChainContent`:

| Flag | Meaning                                                                |
| ---- | ---------------------------------------------------------------------- |
| 1    | IPFS or Arweave content the project does not declare as Flex assets    |
| 2    | Content from other web hosts, such as a CDN or the artist's own server |
| 4    | Live data, such as blockchain state or an API, read by design          |

A project with no record reports zero. The registry's superAdmin sets values with
`DependencyRegistryV0.updateProjectOffChainContent`.

## Why a reviewed list, not a rule

Whether a script loads anything only shows when it runs. Scanning scripts for URLs does not
work: on mainnet (December 2026) a URL scan flags 101 projects, 58 of them wrongly (links in
comments, SVG namespaces, encoded data), and misses two that build their URLs at run time.
Rendering each token with the network blocked and recording what it asks for finds the
projects that load content; a person then reviews the result.

## Steps

1. **Scan.** Renders the first token of every project the generator supports, through the
   generator, in headless Chromium with the network blocked, and records every request. Needs
   an RPC that allows `eth_call` far above the block gas limit, and Chromium
   (`npx playwright-core install chromium`, or `CHROMIUM_EXECUTABLE_PATH`).

   ```
   npx hardhat run scripts/project-off-chain-content/scan.ts --network mainnet
   ```

   It proposes flags from what each page requested, leaving out what the project's dependency
   and Flex assets account for, and lists where the proposal differs from `config.ts`. The scan
   is cached in `deployments/generator/rollout-baselines/`; `REFRESH_SCAN=true` runs it again.

2. **Review.** Check each proposal and record the result in `REVIEWED_OFF_CHAIN_CONTENT` in
   `config.ts`. The scan cannot tell an API read over GET from a file on a web host, it does
   not see requests a page makes only after a click or a key press, and it flags a fallback the
   page only reaches when its declared content fails to load. Where the review settles on
   another value, record the scan's proposal as `scanned`, so later scans stay quiet until it
   changes; a project the review clears is listed with zero and a note.

   Pages that do not load in time are listed at the end of the report. Rescan them with
   `SCAN_ONLY`, fewer `SCAN_PAGES` and a longer `SCAN_LOAD_TIMEOUT_MS`; the results replace
   their entries in the cached scan.

3. **Plan.** Compares the list with the registry, simulates each `updateProjectOffChainContent`
   call as the superAdmin, and writes a Safe Transaction Builder batch to
   `deployments/generator/safe-txs/`. A scanned project the list no longer names is cleared.

   ```
   npx hardhat run scripts/project-off-chain-content/plan.ts --network mainnet
   ```

4. **Verify.** After the batch executes, run the plan again. With nothing to change, it checks
   that every generator reading the registry reports each listed project's value.

Run the scan when projects are released, and again for a project whose script or assets
change.
