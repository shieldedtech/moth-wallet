---
"@shieldedtech/moth-wallet": patch
"@shieldedtech/moth-cli": patch
---

Contract transactions sent back to back no longer fail with "could not balance dust". Each one holds the wallet's DUST until the dust view has synced it, so a verifier-key batch inserted one or two keys and stopped, and a deploy started right after a batch failed the same way. Balancing a contract transaction now waits, for up to three minutes, for DUST held by an earlier transaction to come back as change, and then tries again. A real shortfall, with nothing in flight, still fails at once.

`insert-vks-batch` reports each key and carries on past a failed one, stopping only after three failures in a row. `moth daemon maintenance insert-vks-batch` now exits with status 2 when a key failed, as the in-process command does, and the daemon logs each failed key's error.
