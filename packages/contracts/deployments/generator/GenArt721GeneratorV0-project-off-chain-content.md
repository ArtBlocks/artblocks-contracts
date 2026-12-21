# Upgrade: record each project's off-chain content, and report it in `getOnChainStatus`

## Summary

`getOnChainStatus` describes a project's dependency and its Flex assets. It cannot see URLs a project script builds
or writes itself. A project that loads content from the network in its own code therefore reports its dependency as
fully on chain, and the on-chain generator viewer shows it as fully on chain.

The dependency registry now records that content per project, as a bitmask set by the registry's admin after
reviewing a rendered token, and `getOnChainStatus` returns it as a fourth field, `offChainContent`:

| Flag | Meaning                                                                |
| ---- | ---------------------------------------------------------------------- |
| 1    | IPFS or Arweave content the project does not declare as Flex assets    |
| 2    | Content from other web hosts, such as a CDN or the artist's own server |
| 4    | Live data, such as blockchain state or an API, read by design          |

A project with no record reports zero.

## Why a reviewed record

Whether a script loads anything only shows when it runs. A scan of mainnet project scripts for URLs flags 101
projects, 58 of them wrongly (links in comments, SVG namespaces, encoded data), and misses two that build their URLs
at run time. Rendering each project's first token with the network blocked and recording what it requests finds the
projects that load content; a person reviews the result before it is recorded. The tooling is in
[`scripts/project-off-chain-content`](../../scripts/project-off-chain-content/README.md).

## Affected projects

The scan rendered the first token of all 974 mainnet projects the generator supports, at block 26,680,862. Pages
that did not load in time with six rendering at once were rendered again two at a time. Six heavy pages still did not
fire their load event within three minutes. None of them requested anything in the December 2026 render survey, and
the one not in that survey has no network code, so all six are recorded as zero.

37 projects get a value:

| Value | Projects | What they load                                                                                                                                                                                                                                                                          |
| ----- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | 30       | IPFS or Arweave files by CIDs that are not Flex assets: 18 projects on the Bright Moments core (`0x7c3E…0B18`), plus Spongenuity's Portrait Lab, ABCs, Tur, PRIMAL, Whispers of Knowledge, coralCaladan++, A Staircase Home, Patches, the three Moo, Milk, Marfa projects and Intervals |
| 2     | 4        | Generative Couture (its main script, from the artist's server), Beatboxes (A-Frame's hand-control models, from cdn.aframe.io), Overture (a Unity WebGL build, from its own host), Transformations du Champ (Tone.js, from cdnjs)                                                        |
| 4     | 2        | LIFT (together) (Ethereum state, from public RPCs), send/receive (Ethereum state over RPC, and token data from the Art Blocks API)                                                                                                                                                      |
| 6     | 1        | GAMERS (ethers.js from jsDelivr; once played, sign-in, games and scores through its own server)                                                                                                                                                                                         |

The review differs from the scan's proposal for three projects, each listed with the scan's value in `scanned`:

- **GAMERS:** the scan proposed 2. Its game server is only called once the game is played, which the scan does not do.
- **send/receive:** the scan proposed 6. Its request to the Art Blocks API is a read of live data, not a file.
- **Moments - Curated Edition:** the scan proposed 2. It loads its image from its Flex asset; the artist's server is
  a last fallback, reached only when two IPFS gateways fail. It is listed with zero.

One first-pass proposal was a scanner error: Cry Me A...'s Flex asset CID is stored as `//Qm…`. The scan now strips
the slashes, matches the CID to the files the page loads, and proposes nothing.

The list, with a note for each project, is `REVIEWED_OFF_CHAIN_CONTENT.mainnet` in
[`scripts/project-off-chain-content/config.ts`](../../scripts/project-off-chain-content/config.ts).

## Change

- **`DependencyRegistryV0`**: `updateProjectOffChainContent(contractAddress, projectId, offChainContent)`, admin
  only, rejects unknown flags, and requires a supported core contract unless it clears a record.
  `getProjectOffChainContent(contractAddress, projectId)` reads it, and `ProjectOffChainContentUpdated` announces each
  change. The value is a mapping appended to the end of `DependencyRegistryStorageLib.Storage`, the struct at the
  registry's diamond storage position, so existing storage is untouched.
- **`GenArt721GeneratorV0.getOnChainStatus`** returns the registry's value as a fourth field. The first three fields
  are unchanged, so callers that decode three fields keep working (checked with viem 2.52 and ethers 5.7). The
  generator reads the new registry function, so the registry is upgraded before the generator, in the same batch.
  Token documents are unchanged.
- **`GenArt721GeneratorV0ScriptyReferenceMock`** returns the same field.

Runtime sizes: the registry grows from 18,528 to 18,954 bytes, the generator from 20,725 to 20,887.

## Verification

- **Unit tests:** the registry's admin check, unknown flags, unsupported cores, recording, changing and clearing a
  value, clearing on a core that is no longer supported, and the event; the generator returns the recorded value and
  zero without one, with the other fields unchanged.
- **Differential suite:** unchanged and passing; it compares `getOnChainStatus`, now with four fields.
- **Fork rehearsals** (local anvil forks; nothing sent). Each deploys both implementations through the factory and
  checks their code against the build, runs the upgrade batch as the impersonated ProxyAdmin owner, compares every page
  and status with the old implementations put back at the same block, then records the reviewed list with the batch
  `plan.ts` writes, executed as the impersonated superAdmin.
  - **Mainnet** (block 26,681,824; the first token of all 974 projects): every page byte-identical after the upgrade;
    the first three status fields unchanged and the fourth zero; page gas +44 to +88. Recording took 37 calls and
    2,655,478 gas. Afterwards the 37 projects report their values, every other project zero, every page is unchanged,
    and `plan.ts` verifies. Pages are compared outside ONCHAIN Flex `#web3call#` data, which is read at the current
    block: five time-based pages (DDUST, Broken Dreams, Gift of Time, Unravel, Flower Type) read the block timestamp
    there, recording mines blocks, and the same five differ between any two mainnet blocks.
  - **Sepolia** (22 check tokens on both generators): 38 pages byte-identical and 6 that revert on both; page gas +44
    to +66. Recording the Sepolia list took 21 calls and 1,507,386 gas; afterwards both generators report every value,
    no page changed, and `plan.ts` verifies.

The Sepolia list comes from a scan of all 555 Sepolia projects at block 12,385,554: 21 test projects get a value, and
the Sepolia copy of Moments is listed at zero for the same reason as on mainnet.

## Rollout

1. Deploy both implementations through the ImmutableCreate2Factory (`0x0000000000ffe8b47b3e2130213b802212439497`)
   with the zero salt.
2. The ProxyAdmin owner upgrades the registry, then each generator, in one batch.
3. The registry's superAdmin records the reviewed list with the batch `plan.ts` writes.
4. `plan.ts` run again verifies that every generator reports each listed project's value.

| Network | ProxyAdmin owner                                  | Registry superAdmin                               |
| ------- | ------------------------------------------------- | ------------------------------------------------- |
| sepolia | Safe `0xbaD99DdBa319639e0e9FB2E42935BfE5b2a1B6a8` | `0x3c6412FEE019f5c50d6F03Aa6F5045d99d9748c4`      |
| mainnet | Safe `0x52119BB73Ac8bdbE59aF0EEdFd4E4Ee6887Ed2EA` | Safe `0xCF00eC2B327BCfA2bee2D8A5Aee0A7671d08A283` |

**Rollback:** point the proxies back at the previous implementations (registry
`0x6aef863b0b7969b5600fc1128452fb97c115215b`, generator `0x2EeA3624ba1dFAC09A03935F361340D13c20bBe5`). Recorded values
stay in storage, unread, and apply again on a later upgrade.
