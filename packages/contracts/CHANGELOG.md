# @artblocks/contracts

## 1.8.0

### Minor Changes

- 66997f0: `GenArt721GeneratorV0` inlines a project's ES module dependency from ABX FS. When a dependency has `loadAsModule` set and an ABX FS file, the generator writes the file's gzip bytes inert in the head (`<script type="application/gzip" data-module="<name>">`) in place of the import map that pointed at the dependency's CDN, and adds a small loader after the gunzip script. The loader inflates the module with the page's `gunzipSync`, maps the module's name to it as a `data:text/javascript;base64,` URI in an import map, and does so before the parser reaches the project's module script, which is unchanged. A module dependency without an ABX FS file keeps its CDN import map, and every other token's document is byte-identical.

  `getDependencyScript` returns any dependency's ABX FS file, including a module's. `getOnChainStatus` reports a project's ES module dependency as fully on chain once it has an ABX FS file; an ES module used as a flex dependency registry asset is still loaded from its CDN and reported as off chain. No ABI or storage layout change.

### Patch Changes

- 3548f5f: `GenArt721GeneratorV0.getOnChainStatus` reports `custom@na` and `js-legacy@na` projects as fully on chain, as it already does for `js@na` and `svg@na`. These script types load no library, but the function treated them as unregistered libraries and reported them off chain. Token documents are unchanged. No ABI or storage layout change.

## 1.7.0

### Minor Changes

- cc544c7: ABX FS-only dependency registry. A dependency is on chain if and only if it has an ABX FS file: `DependencyRegistryV0` stores no scripts, and `GenArt721GeneratorV0` inlines each dependency's gzip ABX FS file, read through the ABX FS FileDataReader.

  ABI changes:

  - Removed from `IDependencyRegistryV0` / `DependencyRegistryV0`: `addDependencyScript`, `updateDependencyScript`, `addDependencyScriptPointer`, `updateDependencyScriptPointer`, `removeDependencyLastScript`, `getDependencyScriptBytecodeAddress` and `getDependencyScriptBytecodeStorageVersion`.
  - `DependencyScriptUpdated` stays declared, so indexers keep decoding the events already on chain; nothing emits it.
  - `getDependencyDetailsV2`'s `DependencyDetails` replaces `scriptCount` with `abxfsFileCid`; `availableOnChain` means the dependency has an ABX FS file.

  Added: `updateDependencyAbxfsFileCid` (refuses a CID that is not a gzip file on the chain's ABX FS), `getDependencyAbxfsFileCid`, the `DependencyAbxfsFileCidUpdated` event, `GenArt721GeneratorV0.ABXFS_FILE_DATA_READER`, and the `IAbxfsFileStore` and `IAbxfsFileDataReader` interfaces.

  Kept with the same ABI for deployed consumers (ABX's renderer): `getDependencyDetails` (`availableOnChain` from the ABX FS file, `scriptCount` = slice count), `getDependencyScriptCount`, and `getDependencyScript`, which now serves the ABX FS file as base64 slices of 24,576 bytes that concatenate to the file's base64.

### Patch Changes

- 85e3094: `GenArt721GeneratorV0` assembles each token's HTML itself, in one buffer, instead of through an external call to ScriptyBuilderV2. ABX FS dependency files, the gunzip script and project script chunks are copied straight from return data into their place in the document, the document is returned in place, and the data URI is base64-encoded in place (with ABX FS FileDataReader's word-at-a-time encoder, in the new `InPlaceDocument` library). Older cores' project script chunks are joined without `string.concat`'s copy per chunk. Rendering gas drops several-fold for tokens with large inlined dependencies; output is byte-identical.

  No ABI or storage layout change: `scriptyBuilder`, `updateScriptyBuilder` and `ScriptyBuilderUpdated` remain, though rendering no longer reads `scriptyBuilder`. Adds test-only mocks, including `GenArt721GeneratorV0ScriptyReferenceMock` (the previous generator, kept to compare against).

## 1.6.0

### Minor Changes

- 46dd050: Add `FormPaletteBindingHooks`, a combined transfer hook, PostParams configure hook and PostParams read-augment hook that binds one token of a palette project to one token of a form project, 1:1, while both are held by the same wallet. Either token changing hands breaks the pairing and re-renders the form token. Palette projects are registered by the form project's artist, on any core contract, with an immutable SSTORE2-backed palette list; the hook resolves which entry each palette token receives and injects it as `paletteData` on both sides, so neither art script derives a palette and neither needs updating when a collection is added. Adds the `IFormPaletteBindingHooks` interface, whose `Bound`, `Unbound` and `PaletteProjectRegistered` events downstream indexers need.
- 3e09f8d: Add `MinterSetPricePMPV0`, a shared set price minter that can configure a token's post-mint params (PMPs) in the same transaction as the mint, and lets a project's artist require specific PMP keys to be configured during every mint via the new `RequiredPMPLib`. Adds the `ISharedMinterRequiredPMPV0` interface, whose `ProjectRequiredPMPKeysUpdated` event downstream indexers need.

## 1.5.0

### Minor Changes

- 0109423: Add `MintTimeAndTransferCountHooks`, a shared reference combined hook that records mint timestamp and post-mint transfer count, injects them (plus live seconds since mint) into PostParams, and optionally writes `transferCount` as an Address-auth PMP so transfers emit `TokenParamsConfigured`.

## 1.4.0

### Minor Changes

- 4b5167e: Core v3.3: per-project transfer hooks on the V3 Engine (v3.3.0) and Engine Flex (v3.3.1) cores, with the `ITransferHook` interface, the `AbstractTransferHook` base, and the `OwnerHistoryTransferHook` reference implementation. Adds the `ProjectTransferHookUpdated` and `ProjectTransferHookLocked` events and the `FIELD_PROJECT_TRANSFER_HOOK` / `FIELD_PROJECT_TRANSFER_HOOK_LOCKED` `ProjectUpdated` fields, which downstream indexers need.

## 1.3.2

### Patch Changes

- 713e914: Updated PMPV0 with improved provenance event data

## 1.3.1

### Patch Changes

- e03afaf: gas efficiency updates to PMPV0

## 1.3.0

### Minor Changes

- bc4019a: post mint parameters and associated contracts

## 1.2.1

### Patch Changes

- 1558134: update latest on-chain dependency registry and on-chain generator source

## 1.2.0

### Minor Changes

- 210229a: release smart contract updates, including v3.2 core contracts

## 1.1.0

### Minor Changes

- 574a9445: Updated shared minter suite interfaces and events
