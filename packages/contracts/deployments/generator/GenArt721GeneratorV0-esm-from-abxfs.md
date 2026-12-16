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

On mainnet, step 3 was one superAdmin Safe batch that also added `tone@15.0.4` to the registry, for
[Transformations du Champ](#transformations-du-champ).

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

## Transformations du Champ

Transformations du Champ's project script inserts two inline module scripts. One imports Tone.js from cdnjs, whose
UMD build defines a global `Tone`. The other is the main code, which imports `three` and uses `Tone`. Inserted
module scripts run in the order their imports finish loading, not the order they were inserted. With both libraries
on a CDN, Tone.js (the smaller file) usually finishes first, though the page was already blank in 4 of 36 test
loads. With `three` inlined, the main code's import resolves at once, so it runs before Tone.js arrives and throws
`Tone is not defined`, in all three browsers, every time. The off-chain generator still maps `three` to its CDN, so
only the on-chain page is affected.

Step 3 did not wait for the project. The fix goes through the registry instead of the project's own loader:

1. **Registry:** `tone@15.0.4` is registered (added with step 3 on mainnet): MIT, preferred CDN
   `https://cdnjs.cloudflare.com/ajax/libs/tone/15.0.4/Tone.min.js`. It had no ABX FS file then; since 2026-12-16
   it has one ([`tone-15.0.4.md`](../abxfs/tone-15.0.4.md)), which changes how step 2 loads it (see below).
2. **Artist:** adds it to project 0 as a flex dependency registry asset,
   `addProjectExternalAssetDependency(0, "tone@15.0.4", 3)`. Type 3 is `ART_BLOCKS_DEPENDENCY_REGISTRY`, which the
   project's core (`GenArt721CoreV3_Engine_Flex` v3.2.5) supports. Both generators then load Tone.js with a classic
   `<script src>` in the head. It runs before any module, so `Tone` is defined whichever library arrives first.
3. **Artist:** removes the project's own Tone.js loader (seven lines, 360 bytes) from the first script part with
   `updateProjectScript(0, 0, …)`, so Tone.js loads once.

Between steps 2 and 3 Tone.js loads twice, which is harmless. In the other order, the page would have no Tone.js
until the asset is added.

Tested on a mainnet fork (block 26595171) with the upgraded generator and the file set:

- Adding the asset costs 104,138 gas. The script update costs 5.17M gas and shrinks the part from 23,552 to 23,192
  bytes.
- Tokens #0, #1, #14 and #27 rendered in 27 of 27 loads with three.js from ABX FS, and in 27 of 27 with three.js
  from cdnjs, in Chromium, Firefox and WebKit, at the top level and in a sandboxed iframe, including with Tone.js's
  response delayed 2 seconds. Between steps 2 and 3, they rendered in 24 of 24.
- The on-chain page costs about 10.8M gas (`getTokenHtml`). `getOnChainStatus` reports the dependency as fully on
  chain and Tone.js as an off-chain flex dependency registry asset.

**Since `tone@15.0.4` has an ABX FS file (2026-12-16), retest before step 2.** The on-chain generator emits a flex
dependency registry asset the way it emits a project's dependency, so the asset is no longer a `<script src>` from
cdnjs. It is an inert gzip script in the head, which the gunzip script later in the body inflates and runs. The
load-order results above were measured with the CDN tag, so they do not carry over: render the page in browsers
again before the artist adds the asset. As of 2026-12-16 the asset has not been added, and the project still loads
Tone.js through its own loader.

## Rollout record

Implementation `0x23E98f269F0D638C9b2Cb3062a08A537FC433052`, at the same address on both chains (CREATE2, all-zero
salt, initcode hash `0xc4a3ad3a50996d4c819db65d4410b275ffb71dd41111f6d4d8c94f2cd2a24179`), verified on Etherscan
and Sourcify.

| Step                                          | Network | Transaction                                                                                                             |
| --------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------- |
| implementation deployed                       | sepolia | [`0x63112811…b1dc`](https://sepolia.etherscan.io/tx/0x63112811c8e059310eb8757c700e00d7c411f96b9864dd400b2b2df1a6e7b1dc) |
| proxies upgraded (dev + staging)              | sepolia | [`0x6fd0a322…1a98`](https://sepolia.etherscan.io/tx/0x6fd0a322274155883f611ab31b86ece0b40611b997a4ae80caeceb4ea6771a98) |
| `three@0.167.0` file set (dev registry)       | sepolia | [`0x49d137b7…49ee`](https://sepolia.etherscan.io/tx/0x49d137b7a7ab6a5739780d5949b47462e13b10ff26a77e2c4f45f0677a8949ee) |
| implementation deployed                       | mainnet | [`0xc803aadf…c119`](https://etherscan.io/tx/0xc803aadf07104b93d7ba6905d49583358c059893ee2d568aaa0816a86dc4c119)         |
| proxy upgraded                                | mainnet | [`0x83497717…7ad4`](https://etherscan.io/tx/0x83497717f7208677da0206fc3c881a1c06d40e3266b1bb62800e959fcb5a7ad4)         |
| `tone@15.0.4` added, `three@0.167.0` file set | mainnet | [`0xa3dfb90c…9774`](https://etherscan.io/tx/0xa3dfb90cbab79b3263f041215ecc1a75dfd9f140dfdd2dca52f6a40bff209774)         |

After each mainnet step, 40 tokens were rendered with `getTokenHtml` and compared with a fork rehearsal of the same
batches. All 40 were byte-identical, and setting the file changed only the nine documents tested from the four
`three@0.167.0` projects. Gas Wars and both Materialistic editions load three.js r167 from the page itself, with
every network request blocked, in Chromium, Firefox and WebKit. The `.openzeppelin` manifests for both networks
record the new implementation.
