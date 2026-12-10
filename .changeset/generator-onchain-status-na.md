---
"@artblocks/contracts": patch
---

`GenArt721GeneratorV0.getOnChainStatus` reports `custom@na` and `js-legacy@na` projects as fully on chain, as it already does for `js@na` and `svg@na`. These script types load no library, but the function treated them as unregistered libraries and reported them off chain. Token documents are unchanged. No ABI or storage layout change.
