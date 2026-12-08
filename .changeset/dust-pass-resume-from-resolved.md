---
'@shieldedtech/moth-wallet': patch
---

A synced wallet no longer re-reads the chain's DUST spends on every sync pass.

The DUST projections sync runs a pass every 5 seconds. Each pass re-checks the
wallet's coins for spends, and its first lookup started at block zero. The
lookup sends only a short nullifier prefix, for anonymity, so every pass
downloaded about 1 in 256 of every DUST spend ever made. A mainnet wallet left
open used about 15 GB a day.

The first lookup now starts at the block the previous pass checked every coin
through. Spends up to that block are already in the wallet, and coins a pass
finds are newer than it. Measured against the same wallet, traffic fell from
about 10 MB a minute to about 50 KB a minute.
