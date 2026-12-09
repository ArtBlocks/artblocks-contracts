# Upgrade: inline ES module dependencies from ABX FS

## Summary

Since the [ABX FS-only registry](./GenArt721GeneratorV0-abxfs-dependencies.md), a dependency is on chain
when it has an ABX FS file, and the generator inlines that file as a gzip data URI that the page's gunzip
script inflates into a classic script. An ES module cannot be loaded that way: it must be reached through an
import map, and a gzip data URI cannot be imported. So the generator never inlined a module dependency. It
mapped the module's name to its preferred CDN (see
[registry-driven rendering](./GenArt721GeneratorV0-registry-driven-rendering.md)), and `three@0.167.0`, the
only module in the mainnet registry, was the one dependency left without an ABX FS file.

This upgrade inlines a project's module dependency from ABX FS. The registry needs no change: its setter
already accepts a module's gzip file. The ABX FS file for `three@0.167.0` (`three.module.min.js`, CID
`0x46fe31692681614abe4d030fbc978b11e87c651605a1da9180dc1806da1447a5`) is already stored on every network the
AB500 libraries are on, byte-identical to cdnjs's copy.

## Affected projects

Every mainnet project whose dependency is `three@0.167.0`:

| Project                         | Artist                               | Contract                                     | Project ID |
| ------------------------------- | ------------------------------------ | -------------------------------------------- | ---------- |
| Gas Wars                        | Jack Butcher                         | `0xab00000000002ade39f58f9d8278a31574ffbe77` | 505        |
| Materialistic - Digital Edition | Anthony Hiley-Mann (MV)              | `0x96a83b48de94e130cf2aa81b28391c28ee33d253` | 9          |
| Materialistic - Curated Edition | Anthony Hiley-Mann (MV)              | `0x96a83b48de94e130cf2aa81b28391c28ee33d253` | 8          |
| Transformations du Champ        | HAL09999 x The Generative Art Museum | `0x000000b394cac6057d87df835bea27844b3e2828` | 0          |

Transformations du Champ also imports Tone.js 15.0.4 from cdnjs in its own project script. That import is the
artist's code, outside the registry, and is unchanged.

## Change

### `GenArt721GeneratorV0`

For a project whose dependency has `loadAsModule` set **and** an ABX FS file:

1. **Head:** in place of the import map, the file's gzip bytes, base64 encoded, in an inert element (the browser
   runs no script of this type):

   ```html
   <script type="application/gzip" data-module="three">H4sI…</script>
   ```

2. **Body:** right after the gunzip script, which defines `gunzipSync`, a loader (449 bytes of JavaScript) that runs
   synchronously, before the parser reaches the project script:

   ```js
   (()=>{const m={};for(const e of document.querySelectorAll("script[data-module]")){
     const b=gunzipSync(Uint8Array.from(atob(e.textContent),c=>c.charCodeAt(0)));let s="";
     for(let i=0;i<b.length;i+=32768)s+=String.fromCharCode.apply(null,b.subarray(i,i+32768));
     m[e.dataset.module]="data:text/javascript;base64,"+btoa(s)}
     const t=document.createElement("script");t.type="importmap";t.textContent=JSON.stringify({imports:m});
     document.head.appendChild(t)})()
   ```

   An import map must be in place before any module is loaded. The loader adds it while the parser is still
   ahead of the project's `<script type="module">`, so `import * as THREE from "three"` resolves to the
   inflated file. The map's target is a `data:` URI, a script source the page already uses for its gunzip
   script and inlined dependencies, so no host that renders tokens today needs anything new.

3. **The project script is unchanged.**

Without an ABX FS file, a module dependency keeps the import map pointing at its preferred CDN. Every other
token's document is unchanged byte for byte: the generator only takes this path when both conditions hold.

Also:

- `getDependencyScript` returns any dependency's ABX FS file, a module's included (it returned empty for a
  module).
- `getOnChainStatus` reports a project's module dependency as fully on chain once it has an ABX FS file. A module
  used as a flex dependency registry asset is still loaded from its CDN, and still reported as off chain.

No ABI or storage layout change. The generator grows to 19.6 KiB.

### `GenArt721GeneratorV0ScriptyReferenceMock`

The test-only reference the in-place generator is compared against byte for byte gets the same change, so the
differential suite also covers the new tags.

### Future module dependencies

A module dependency added to the registry later is inlined the same way, with no upgrade, when:

- **It is one self-contained file.** A module loaded from a `data:` URI has no location of its own, so it cannot
  resolve a relative import (`import … from "./other.js"`) or find sibling files from `import.meta.url` (workers,
  WebAssembly). `three@0.167.0` is one file. **three.js r171 and later are not:** their `three.module.min.js`
  imports `./three.core.min.js`. A later three.js needs a single-file build stored on ABX FS (the two files
  bundled into one module), or a generator change.
- **It imports nothing else by bare specifier.** The import map holds only the project's dependency.
- **It is the project's dependency.** A module used as a flex dependency registry asset is unchanged by this
  upgrade: it is still given a classic script tag pointing at its CDN.
- **Project scripts import it by the dependency's name**, e.g. `three` for `three@0.167.0`, as with the CDN import
  map.

Size scales gas and page size linearly. `three@0.167.0` (684 KB inflated) brings Gas Wars' `getTokenHtml` to about
9.1M gas and its document from 99 KB to 326 KB.

## Rollout

The order matters: if the file were set first, the registry and the data built from it would call these
projects on chain while the deployed generator still loaded three.js from its CDN.

1. **Implementation:** deploy the new `GenArt721GeneratorV0` implementation through the
   ImmutableCreate2Factory (`0x0000000000ffe8b47b3e2130213b802212439497`), zero salt, as before.
2. **Upgrade:** the ProxyAdmin owner points each generator proxy at it (`ProxyAdmin.upgrade(proxy, impl)`).
   Output is unchanged until step 3.
3. **File:** the superAdmin sets `three@0.167.0`'s file with
   `updateDependencyAbxfsFileCid(three@0.167.0, 0x46fe…47a5)`. The subgraph, Hasura and the creator dashboards
   pick it up from the registry's event.

| Network                                                                       | Step 2 signer          | Step 3 signer                 |
| ----------------------------------------------------------------------------- | ---------------------- | ----------------------------- |
| Sepolia: dev generator `0x705E55FC…17Be`, staging generator `0xdC862938…FF27` | Safe `0xbaD99DdB…B6a8` | superAdmin `0x3c6412FE…48c4`  |
| Mainnet: generator `0x953D2887…c718`, ProxyAdmin `0x57050239…1232`            | Safe `0x52119BB7…D2EA` | Safe `0xCF00eC2B…A283`        |

**Rollback:** setting the file back to zero (`updateDependencyAbxfsFileCid(three@0.167.0, 0)`) returns the four
projects to the CDN import map at once, without an upgrade. The previous implementation
(`0x8f0f5581…e44a` on mainnet) remains deployed.

## Verification

- **Unit tests:** the module path (inert file in the head, no CDN import map, the loader between the gunzip
  script and the unchanged project script), the CDN path for a module without a file, `getDependencyScript`,
  `getOnChainStatus` for a project's module and for a module flex asset. One test runs the generated loader
  against a minimal DOM and checks that the import map's `data:` URI decodes to exactly the library's bytes.
- **Differential suite:** 567 byte-for-byte comparisons with the reference, which carries the same change.
  They include `getOnChainStatus` for every token shape, for a project's module dependency and a module flex asset.
- **Mainnet fork** (block 26588567): 32 tokens, one per dependency across the AB500 (p5, three r124 and r160,
  Babylon, regl, Tone, Paper, Processing, A-Frame, Zdog, Twemoji, `js@na`, `svg@na`, `custom@na`,
  `js-legacy@na`) plus recent projects.
  - After the upgrade, all 32 documents are byte-identical to before. Each costs 370 to 1,015 more gas to
    render (measured at block 26593819; at most 0.1%, for a 7.8 KB document; 0.001% for the largest). The cost
    comes from one more document part and two checks of dependency details the generator has already read. There
    are no additional calls.
  - After the file is set, 31 of 32 are still byte-identical; the one that changes is Gas Wars.
  - All eight tokens tested from the four affected projects change as described.
  - `getOnChainStatus` reports Gas Wars' dependency as fully on chain. Its `getTokenHtml` costs about 9.1M gas.
- **Browsers:** each affected token's page before (three.js from cdnjs) and after (three.js from ABX FS, with
  every network request blocked), in Chromium 153, Firefox 150 and WebKit 26.4, at the top level and in a
  sandboxed `allow-scripts` iframe, screenshots compared pixel for pixel:
  - Gas Wars and Materialistic - Digital Edition: identical in every case (24 of 24 each, two tokens).
  - Materialistic - Curated Edition: no errors; the differences are small regions that also differ between two
    runs of the CDN page against itself, so the piece itself is not frame-deterministic.
  - Transformations du Champ: **blank after the change** (see below).

## Before step 3: Transformations du Champ

Transformations du Champ's project script inserts two inline module scripts: one imports Tone.js from cdnjs, whose
UMD build defines a global `Tone`; the other is the main code, which imports `three` and uses `Tone`. Inserted
module scripts run in the order their imports finish loading, not the order they were inserted. With both
libraries on a CDN, Tone.js (the smaller file) has usually finished first. With `three` inlined, the main code's
import resolves at once, so it runs before Tone.js arrives and throws `Tone is not defined` (the same in all three
browsers, every time).

Setting `three@0.167.0`'s file switches all four projects at once, so step 3 waits until the project's script is
updated. The project is not locked (28 of 128 minted), so the artist can still update it. The fix is one line at
the start of the main code, which imports Tone.js from the same URL:

```js
import 'https://cdnjs.cloudflare.com/ajax/libs/tone/15.0.4/Tone.min.js';
```

A module's static imports are evaluated before its own code, so the main code always runs after Tone.js has
defined `Tone`, whichever file arrives first. The browser fetches and evaluates a module URL once per page, so
Tone.js still loads once. (An inline script fires no `load` event, so the main code cannot wait on the Tone.js
script's `load` event.)

The fix was tested on a mainnet fork (block 26593819):

- The artist's `updateProjectScript(0, 0, …)` succeeds, using 5.26M gas. Only the script's first part changes; it
  grows from 23,552 to 23,625 bytes.
- Tokens #0, #1, #14 and #27 were rendered with three.js from cdnjs and from ABX FS, in Chromium, Firefox and
  WebKit, at the top level and in a sandboxed iframe. The patched page rendered in 51 of 51 loads, including with
  Tone.js's response delayed 2 seconds.
- In Chromium, where the piece draws the same frame on every load, the patched page is pixel-identical to
  today's page whenever today's page rendered.
- The race already affects today's page: it was blank in 4 of 36 loads with no delay added, and in 3 of 3 with
  Tone.js delayed.

Steps 1 and 2 can ship before then: until step 3, every document is byte-identical to today's.
