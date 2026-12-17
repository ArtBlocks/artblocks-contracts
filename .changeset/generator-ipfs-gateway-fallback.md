---
"@artblocks/contracts": patch
---

`GenArt721GeneratorV0` adds an IPFS gateway fallback script to a token's document when the token's core contract is a flex contract that sets a preferred IPFS gateway. The script follows the token data. When a request for a content-addressed IPFS URL fails (from `fetch`, or the `src` of an `img`, `audio`, `video`, `source` or `script` element), it requests the same path once more from the core's preferred gateway; a CID is a hash of the content, so the retry returns the same bytes. Project scripts that hard-code a gateway that has since gone offline or restricted access render again. Documents for tokens whose core sets no preferred IPFS gateway are unchanged. The script is generated from `scripts/generator-ipfs-gateway-fallback/ipfs-gateway-fallback.js` into `contracts/generator/IpfsGatewayFallbackScript.sol`, and `GenArt721GeneratorV0ScriptyReferenceMock` emits it too. No ABI or storage layout change.
