# cannon-es@0.20.0 on ABX FS

The `cannon-es@0.20.0` build that the Ethereum mainnet dependency registry
(`0x37861f95882ACDba2cCD84F5bFc4598e2ECDDdAF`) stored on chain before it became ABX FS-only. It is
stored on ABX FS so that the dependency stays on chain. It is beyond the AB500 set and was uploaded on its
own; since 2026-12-03 it is also in version 2 of the "AB500 libraries" project (see
[`AB500-libraries.md`](./AB500-libraries.md#version-2)).

- **File CID:** `0x36c4e11c7135163a7a447bcd8db3b908ce688a1c6b4340a8f5ae9ab3dc6dcf1a`, the same on all eight ABX FS networks
- **Content:** 138,369 bytes, SHA-256 `31e850f163964ecce945a2e091cfd398613d24e11b74bbdc8bae7b2db9244da6`; stored as 37,398 bytes of gzip in 2 raw chunks
- **Registry dependencies it backs:** `cannon-es@0.20.0` on mainnet; `cannon-es@0.20.0` and `fixed_cannon-es@0.20.0` on Sepolia
- **Uploaded:** 2026-12-03, by `0x8b7C193bdF2295912B3409A43b0384E14981DF65`, with `@artblocks/abxfs-cli@0.3.0`:
  `abxfs upload ./cannon-es-0.20.0.js --codec gzip --no-fastlz --chain <chain> --yes`
- **Machine-readable record:** [`cannon-es.json`](./cannon-es.json), with every transaction hash

## Source

The file is the script the mainnet registry served: its `getDependencyScript` slices, joined,
base64-decoded (37,225 bytes of gzip, SHA-256 `0e51af7cac6422a8…`) and gunzipped.
Sepolia's registry (`0x5Fcc415BCFb164C5F826B5305274749BeB684e9b`) stored the identical build as
`fixed_cannon-es@0.20.0`, read one block before its upgrade.

The decoded script is byte-identical to the registry's copy. Like the AB500 files, it was re-gzipped
with Node's `zlib` defaults, so the gzip bytes differ from the registry's.

It is an ES module (it ends in `export{CANNON}`) registered with `loadAsModule` false, as before the
upgrade; see the open items in
[`GenArt721GeneratorV0-abxfs-dependencies.md`](../generator/GenArt721GeneratorV0-abxfs-dependencies.md).

## Verification

On every chain, the file was read back through the FileStore:

- the codec is gzip, and both chunks are in the canonical raw SSTORE2 backend;
- the chunks join to the recorded size and form a single gzip member;
- the content gunzips to SHA-256 `31e850f1…`, and its keccak256 equals the file's `outputHash`.

## Uploads

| Network           | Chain ID | Transactions | Gas        | Fee (ETH) |
| ----------------- | -------- | ------------ | ---------- | --------- |
| sepolia           | 11155111 | 4            | 60,136,215 | 0.000000  |
| base-sepolia      | 84532    | 3            | 8,819,498  | 0.000053  |
| arbitrum-sepolia  | 421614   | 3            | 8,819,498  | 0.000176  |
| robinhood-testnet | 46630    | 3            | 8,819,498  | 0.000088  |
| base              | 8453     | 3            | 8,819,498  | 0.000053  |
| arbitrum-one      | 42161    | 3            | 8,871,723  | 0.000178  |
| robinhood         | 4663     | 3            | 8,841,065  | 0.000177  |
| ethereum          | 1        | 3            | 8,819,498  | 0.000674  |

Fees are gas used times the effective gas price. On Base and Robinhood they exclude the L1 data fee.
Sepolia's gas is high because of EIP-8037's state-growth pricing.
