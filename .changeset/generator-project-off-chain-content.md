---
"@artblocks/contracts": minor
---

`DependencyRegistryV0` records, per project, the content a project loads from off chain when its token renders beyond what its dependency and Flex assets declare: a bitmask (1: IPFS or Arweave content not declared as Flex assets, 2: other web hosts, 4: live data, by design) set by the registry's admin with `updateProjectOffChainContent` after reviewing a rendered token, read with `getProjectOffChainContent`, and announced by `ProjectOffChainContentUpdated`. The value is appended to the registry's diamond storage struct. `GenArt721GeneratorV0.getOnChainStatus` returns it as a fourth field, `offChainContent`; the first three fields are unchanged, so callers that decode three fields keep working. Token documents are unchanged. `scripts/project-off-chain-content/` scans rendered tokens with the network blocked to propose values, and plans and verifies the registry calls from a reviewed list.
