---
"@artblocks/contracts": minor
---

`GenArt721GeneratorV0` inlines a project's ES module dependency from ABX FS. When a dependency has `loadAsModule` set and an ABX FS file, the generator writes the file's gzip bytes inert in the head (`<script type="application/gzip" data-module="<name>">`) in place of the import map that pointed at the dependency's CDN, and adds a small loader after the gunzip script. The loader inflates the module with the page's `gunzipSync`, maps the module's name to it as a `data:text/javascript;base64,` URI in an import map, and does so before the parser reaches the project's module script, which is unchanged. A module dependency without an ABX FS file keeps its CDN import map, and every other token's document is byte-identical.

`getDependencyScript` returns any dependency's ABX FS file, including a module's. `getOnChainStatus` reports a project's ES module dependency as fully on chain once it has an ABX FS file; an ES module used as a flex dependency registry asset is still loaded from its CDN and reported as off chain. No ABI or storage layout change.
