---
'@shieldedtech/moth-wallet': minor
'@shieldedtech/moth-cli': minor
---

`moth rewards status` shows block rewards held in escrow as well as those claimable.

Midnight holds an ADA delegator's share of a pool's rewards in escrow, keyed by its Cardano
stake key, until a delegation lock that key owns names a reward address for the pool. The
command now reads that balance for the active Cardano account (or `--account`), through the
node's `SnapshotApi_escrow_balance`, and says how to release it. On a network whose runtime
has no NIGHT staking it says so instead of failing.

In core: `readEscrowBalance`, and `RuntimeApiUnavailableError` for a runtime API the node's
runtime does not have.
