---
'@shieldedtech/moth-tui': patch
'@shieldedtech/moth-wallet': minor
---

The TUI's DUST screen shows where the DUST capacity comes from.

When some of a wallet's DUST capacity is generated to it from elsewhere, such as
cNIGHT registered on Cardano, the DUST screen lists the total and one row per
source, worded as the extension's DUST screen is. DUST from outside the wallet
is one "Other sources" row, which points at the Cardano screen when this
account's own Cardano stake key generates to the wallet.

In core, `dustGenerationSources` and `walletGeneratingNight` give every surface
the same per-source split of a `DustGeneration`, and
`IndexerClient.stakeKeyGeneratesTo` answers whether a Cardano stake key is
registered to a given DUST address.

`formatDustBalance` no longer drops the leading zeros of a fraction: 0.05 DUST
read as 0.5.
