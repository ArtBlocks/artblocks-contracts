# Upgrade: `getOnChainStatus` treats `custom@na` and `js-legacy@na` as library-free

## Summary

`getOnChainStatus` reports whether a project's dependency is fully on chain. A dependency is on chain when the
generator inlines it from its ABX FS file. Four script types load no library at all, and the registry lists them
with no CDN and no file: `js@na`, `svg@na`, `custom@na` (a complete HTML document, injected verbatim) and
`js-legacy@na`. The function special-cased only the first two. `custom@na` and `js-legacy@na` fell through to the
registry lookup and were reported off chain, although nothing is loaded for them.

The status is public. The Art Blocks on-chain generator gateway (onchain-generator.artblocks.io) shows it with each
token, so these projects were labeled as relying on libraries not yet stored on chain.

## Affected projects

Every mainnet project whose dependency is `custom@na` or `js-legacy@na`:

| Project      | Artist                      | Dependency     | Contract                                     | Project ID |
| ------------ | --------------------------- | -------------- | -------------------------------------------- | ---------- |
| SpiroFlakes  | Alexander Reben             | `custom@na`    | `0xa7d8d9ef8d8ce8992df33d8b8cf4aebabd5bd270` | 136        |
| Paramecircle | Alexander Reben (artBoffin) | `custom@na`    | `0xa7d8d9ef8d8ce8992df33d8b8cf4aebabd5bd270` | 195        |
| NimTeens     | Bryan Brinkman              | `js-legacy@na` | `0x99a9b7c1116f9ceeb1652de04d5969cce509b069` | 408        |
| Quine        | Larva Labs                  | `custom@na`    | `0xab00000000002ade39f58f9d8278a31574ffbe77` | 506        |
| send/receive | Snowfro                     | `custom@na`    | `0xababababab20053426ad1c782de9ea8444358070` | 5          |
| Overture     | Mitchell F. Chan            | `custom@na`    | `0x000000dab303a194b3f55d4702b24740ad5a2f00` | 0          |

The first five are in the AB500. With them, `getOnChainStatus` reports all 500 AB500 projects as fully on chain.
Overture also loads decentralized-storage assets, and still reports that.

## Change

`GenArt721GeneratorV0._getIsDependencyOnChain` returns true for `custom@na` and `js-legacy@na`, as it does for
`js@na` and `svg@na`. The names are listed explicitly, not matched by their `@na` suffix, so a future registry
entry is not treated as library-free by accident. The test-only reference (`GenArt721GeneratorV0ScriptyReferenceMock`)
gets the same change.

Token documents are unchanged byte for byte: the function is used only by `getOnChainStatus`. No ABI or storage
layout change. The generator's runtime grows by 47 bytes.

## Verification

- **Unit test:** `getOnChainStatus` reports all four script types as fully on chain. The test fails against the
  previous implementation.
- **Differential suite:** `js-legacy@na` is added to the token shapes; 579 byte-for-byte comparisons with the
  reference, including `getOnChainStatus`.
- **Mainnet fork** (block 26601769), with the implementation deployed through the factory and the ProxyAdmin Safe's
  upgrade:
  - 40 tokens, one per dependency across the AB500 plus recent projects, render byte-identical documents at the
    same gas.
  - `getOnChainStatus` and the registry's dependency name were read for all 957 mainnet projects before and after.
    Exactly the six projects above change, each only in `dependencyFullyOnChain` (false to true). The other 951
    are unchanged, including the 9 whose call reverts on both implementations.

## Rollout

The same procedure as the [previous upgrade](./GenArt721GeneratorV0-esm-from-abxfs.md#rollout), without a registry
step: deploy the implementation through the ImmutableCreate2Factory (`0x0000000000ffe8b47b3e2130213b802212439497`)
with the zero salt, then the ProxyAdmin owner points each generator proxy at it.

| Network                                                                       | Signer                 |
| ----------------------------------------------------------------------------- | ---------------------- |
| Sepolia: dev generator `0x705E55FC…17Be`, staging generator `0xdC862938…FF27` | Safe `0xbaD99DdB…B6a8` |
| Mainnet: generator `0x953D2887…c718`, ProxyAdmin `0x57050239…1232`            | Safe `0x52119BB7…D2EA` |

**Rollback:** point the proxies back at `0x23E98f269F0D638C9b2Cb3062a08A537FC433052`.

## Rollout record

Implementation `0xD727D7898cf7F30F076E41F98D28b15B3cB7918D`, at the same address on both chains (CREATE2, all-zero
salt, initcode hash `0xbb90eb6e0d1bc37098154c5b89d67c9d117aaf18e4bef7cb4b8d81e888fed015`).
