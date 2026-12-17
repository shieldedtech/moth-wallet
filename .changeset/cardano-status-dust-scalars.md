---
'@shieldedtech/moth-cli': minor
---

`cardano status` reports DUST generation as readable scalars — `dustCurrent`, `dustMax` and `dustRatePerDay` (formatted DUST, null until the indexer has observed the registration) — replacing the raw `dustGeneration` object, which text output rendered as `[object Object]`. The text formatter now also renders any nested object as JSON instead of `[object Object]`, in both key-value and table output.
