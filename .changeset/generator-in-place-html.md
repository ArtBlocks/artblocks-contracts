---
"@artblocks/contracts": patch
---

`GenArt721GeneratorV0` assembles each token's HTML itself, in one buffer, instead of through an external call to ScriptyBuilderV2. ABX FS dependency files, the gunzip script and project script chunks are copied straight from return data into their place in the document, the document is returned in place, and the data URI is base64-encoded in place (with ABX FS FileDataReader's word-at-a-time encoder, in the new `InPlaceDocument` library). Older cores' project script chunks are joined without `string.concat`'s copy per chunk. Rendering gas drops several-fold for tokens with large inlined dependencies; output is byte-identical.

No ABI or storage layout change: `scriptyBuilder`, `updateScriptyBuilder` and `ScriptyBuilderUpdated` remain, though rendering no longer reads `scriptyBuilder`. Adds test-only mocks, including `GenArt721GeneratorV0ScriptyReferenceMock` (the previous generator, kept to compare against).
