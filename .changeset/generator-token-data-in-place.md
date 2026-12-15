---
"@artblocks/contracts": patch
---

`GenArt721GeneratorV0` writes each token's token data once. Before, it built the JSON with `JsonStatic`, base64-encoded flex `ONCHAIN` data and web3call parameters with OpenZeppelin's `Base64`, and copied the result into the document, holding a large value about a dozen times in memory. Now the token data is literal text plus its large values (flex `ONCHAIN` data and web3call parameters), which are base64-encoded straight into the document as it is written, with `InPlaceDocument.encodeBase64`. Output is byte-identical. Rendering gas drops for every token, most for tokens with large flex `ONCHAIN` data or web3call parameters (Portraits I: 895.6M to 126.8M). No ABI or storage layout change. Adds the test-only `MockWeb3CallTokenParams`.
