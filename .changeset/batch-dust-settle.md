---
"@shieldedtech/moth-wallet": patch
"@shieldedtech/moth-cli": patch
---

Contract transactions sent back to back no longer fail with "could not balance dust". Each one holds the wallet's DUST until the dust view has synced it, so a verifier-key batch inserted one or two keys and stopped, and a deploy started right after a batch failed the same way. Balancing a contract transaction now waits for the wallet's DUST to change, and balances again as soon as it does, for up to two minutes. If the DUST has not come back by then, it fails with an error that says so, and nothing is submitted. A real shortfall, with nothing in flight, still fails at once.

`insert-vks-batch` reports each key and carries on past one that failed before its transaction was submitted. It stops after three such failures in a row. It also stops when a key's transaction was submitted but its outcome is unknown, because the next key would sign with the same authority counter: once it settles, rerun with `--skip-existing`. The batch's timeout (`--timeout`, two minutes by default) now applies to each key: it bounds the DUST wait, the submission and the wait for the indexer. A key that runs out of time before submitting is never submitted, and its DUST is released. `moth daemon maintenance insert-vks-batch` tells the daemon how long it will wait, and the daemon starts no key that could not finish in that time. `moth daemon maintenance insert-vks-batch` exits with status 2 when a key failed, as the in-process command does, and the daemon logs each failed key's error.
