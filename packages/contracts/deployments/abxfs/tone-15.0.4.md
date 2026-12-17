# tone@15.0.4 on ABX FS

Tone.js 15.0.4, the minified build cdnjs serves at the dependency's preferred CDN URL, stored on ABX FS so that the
on-chain generator inlines it. Mainnet already registered `tone@15.0.4` without a file (MIT, cdnjs `Tone.min.js`);
this file was set on it. On Sepolia it was registered with the same record and this file. Both networks give it
`CanvasBeforeProjectScript`, as the backfill does every `tone` version. On mainnet, Transformations du Champ uses it
as a flex dependency registry asset; see
[`GenArt721GeneratorV0-esm-from-abxfs.md`](../generator/GenArt721GeneratorV0-esm-from-abxfs.md#transformations-du-champ).

- **File CID:** `0x1c6b6962bedbe53202cbd083dd7cdb573cb37c250f1bdc7567a91dc41236f96b`, the same on Sepolia and
  Ethereum
- **Content:** 343,235 bytes, SHA-256 `bc8ecacdc8918bfb15e746edad6e85cde75b94d811bc4c756f466ba5be3bc86a`; stored as
  81,840 bytes of gzip in 4 raw chunks
- **Source:** `https://cdnjs.cloudflare.com/ajax/libs/tone/15.0.4/Tone.min.js`. The bytes match cdnjs's SRI hash
  (`sha512-D49pMb6JRUrT0chc8X9r…`) and the file it serves.
- **Uploaded:** Sepolia 2026-12-15, Ethereum 2026-12-16, by `0x8b7C193bdF2295912B3409A43b0384E14981DF65`, with
  `@artblocks/abxfs-cli@0.9.0`, content only:
  `abxfs upload ./tone-15.0.4.min.js --codec gzip --no-fastlz --chain <chain> --yes`
- **Machine-readable record:** [`tone-15.0.4.json`](./tone-15.0.4.json), with every transaction hash

## Verification

On both networks, after the registry set the file, each generator's `getDependencyScript("tone@15.0.4")` was read:
its base64 decodes to the gzip file, which gunzips to the cdnjs bytes (SHA-256 `bc8ecacd…`).

## Uploads

| Network  | Chain ID | Transactions | Gas         | Fee (ETH) |
| -------- | -------- | ------------ | ----------- | --------- |
| sepolia  | 11155111 | 6            | 130,410,584 | 0.000135  |
| ethereum | 1        | 4            | 19,001,172  | 0.003077  |

Fees are gas used times the effective gas price. Sepolia's gas is high because of EIP-8037's state-growth pricing.
