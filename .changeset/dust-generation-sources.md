---
'@shieldedtech/moth-wallet': minor
'@shieldedtech/moth-cli': minor
---

Tell the wallet's own DUST generation apart from DUST generated to it from elsewhere.

A DUST address can receive generation from NIGHT the wallet does not hold:
cNIGHT registered on Cardano, or another wallet naming it as receiver. The
summary counted any generating DUST coin as the wallet's own registration, so a
wallet holding only unregistered NIGHT, with DUST arriving from Cardano, reported
itself as registered.

In core, `DustGeneration.registered` is now true only when NIGHT held by this
wallet is registered. `DustGeneration` gains `walletLimit`, the share of `limit`
the wallet's own registered NIGHT backs, and `externalLimit`, the share
generated to it from elsewhere. The two always add up to `limit`. While the
records of a fresh registration are still arriving, `externalLimit` is
understated by that registration's cap.

`moth balance` shows the DUST capacity split by source, and its JSON output
gains `balances.dustGeneration`.
