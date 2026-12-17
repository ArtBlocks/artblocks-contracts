# Upgrade: token data written once

## Summary

`GenArt721GeneratorV0` copied each token's token data about a dozen times while building it: `JsonStatic`'s nested
`string.concat`, then OpenZeppelin's `Base64`, then `abi.encodePacked` into the document. EVM memory gas grows with
the square of the memory a call touches, so for a token with a large flex value most of the render's gas went to
those copies. Portraits I (core `0x00000053…3544`, project 1), whose web3call contract returns 549 KB of
parameters, reached 18.8 MB of memory and cost 895.6M gas, above what most RPC providers run for an `eth_call`.

The generator now writes the token data once, base64-encoding large values straight into the document. Portraits I
renders in 126.8M gas. Every document is byte-identical. The change is #2046.

## Change

All in `GenArt721GeneratorV0`:

- **Token data in pieces.** The token data is literal text plus its large values: flex `ONCHAIN` data and web3call
  parameters.
- **`PART_BASE64`.** A document part that base64-encodes a large value straight into the document with
  `InPlaceDocument.encodeBase64`, as ABX FS files already were.
- **Web3call parameters** are written once, into a buffer of exact length, with keys and values encoded in place.
- **Libraries.** `JsonStatic` and OpenZeppelin's `Base64` are no longer imported. The runtime drops from 20,134 to
  18,061 bytes.

No ABI or storage layout change. There is no per-project logic and no size threshold. The only behaviour change is
that a token whose render ran out of gas may now render.

## Verification

- **Differential suite:** 743 byte-for-byte comparisons with the previous generator
  (`GenArt721GeneratorV0ScriptyReferenceMock`), including flex `ONCHAIN` data and web3call parameters of every
  length mod 3, empty values, 8,000-byte values, special characters and mixed asset types.
- **All 957 mainnet projects** (fork at block 26,603,457, each implementation swapped into the proxy): the same
  render-or-revert outcome for 957/957, byte-identical pages for the 948 that render, and none using more gas. Gas
  over all 948 pages fell from 5.01B to 4.20B (−16.2%).
- **Rollout rehearsals:** on Sepolia and mainnet forks, the implementation was deployed through the factory and the
  ProxyAdmin Safe's upgrade executed. Every rendered page was compared with the previous implementation at the same
  block, because pages with live web3call values (block height, block timestamp) change between blocks under either
  implementation.

## Rollout

The same procedure as the [previous upgrade](./GenArt721GeneratorV0-onchain-status-na.md#rollout): deploy the
implementation through the ImmutableCreate2Factory (`0x0000000000ffe8b47b3e2130213b802212439497`) with the zero
salt, then the ProxyAdmin owner points each generator proxy at it. No registry step.

| Network                                                                       | Signer                 |
| ----------------------------------------------------------------------------- | ---------------------- |
| Sepolia: dev generator `0x705E55FC…17Be`, staging generator `0xdC862938…FF27` | Safe `0xbaD99DdB…B6a8` |
| Mainnet: generator `0x953D2887…c718`, ProxyAdmin `0x57050239…1232`            | Safe `0x52119BB7…D2EA` |

**Rollback:** point the proxies back at `0xD727D7898cf7F30F076E41F98D28b15B3cB7918D`.

## Rollout record

Implementation `0xb51715d1Fb063Ad9d8F1fc77FD32F130e51CF17c`, at the same address on both chains (CREATE2, all-zero
salt, initcode hash `0x18dd813b1af7bb349bbed2cebf413419a690963c05bb2e40b8cb20bdeebfa568`), built from `27ebd57b` and
verified on Etherscan and Sourcify (exact match) on both chains.

| Step                             | Network | Date       | Transaction                                                                                                             |
| -------------------------------- | ------- | ---------- | ----------------------------------------------------------------------------------------------------------------------- |
| implementation deployed          | sepolia | 2026-12-15 | [`0x65feb215…7dda`](https://sepolia.etherscan.io/tx/0x65feb21502f939bc2d6e5375b407c5200c14ebd66690798b223ed7ede37c7dda) |
| proxies upgraded (dev + staging) | sepolia | 2026-12-16 | [`0x1edd5e06…056b`](https://sepolia.etherscan.io/tx/0x1edd5e06c9531c15eac9a930a7d907a0cdf62f5e7b7bef2c4b301d2f055a056b) |
| implementation deployed          | mainnet | 2026-12-16 | [`0x55753df1…b3cb`](https://etherscan.io/tx/0x55753df18271fdac194975c9a29b419f122a256724f526a21197e0426556b3cb)         |
| proxy upgraded                   | mainnet | 2026-12-16 | [`0xe1f4bd5b…4d67`](https://etherscan.io/tx/0xe1f4bd5b41ab1c0c46cc098db9e603cf72c3d16136ab7a05a7a6d98cc19c4d67)         |

After each upgrade, the live state was forked at its current block and every check token was rendered with the new
implementation, then again with `0xD727…918D` put back in the same block:

- **Sepolia:** 16 tokens on each generator, 32/32 pages byte-identical, statuses unchanged, none using more gas.
- **Mainnet:** 58 tokens (24 heavy pages, 32 samples, Transformations du Champ), 58/58 pages byte-identical,
  statuses unchanged, none using more gas.

| Mainnet page (`getTokenHtml`, token 0)       | Before      | After       |
| -------------------------------------------- | ----------- | ----------- |
| Portraits I (`0x00000053…3544`, project 1)   | 895,608,768 | 126,815,616 |
| degenerative (`0xcfa6A2d5…dF0F1`, project 1) | 25,384,490  | 6,972,641   |
| EVENT (`0xe034bb2b…aa5D`, project 1)         | 15,989,684  | 6,916,250   |

The `.openzeppelin` manifests for both networks record the new implementation. Its storage layout and types are
identical to `0xD727…918D`'s, apart from compiler AST ids.
