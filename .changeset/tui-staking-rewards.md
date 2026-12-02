---
'@shieldedtech/moth-tui': minor
'@shieldedtech/moth-wallet': patch
---

A Staking & rewards screen in the TUI (`r` on the dashboard).

It shows the block rewards Midnight owes the wallet, claimable now and held in escrow for its
Cardano stake key, the stake key's ADA delegation, and its NIGHT staking delegation locks with
their state. Its actions follow what applies: claim rewards (all, or an amount), delegate or move
the delegation (picking from the registered pools where they can be listed), create a lock with
or without cNIGHT, unbond and unlock locks, withdraw Cardano rewards and undelegate. Pool
operators can register a pool as a Midnight block producer from the node's signatures file, or
deactivate its registration: the unsigned transaction is written under
`~/.moth/cardano/unsigned/` for signing on another machine, and otherwise the pool's cold key is
typed into a masked field.

Core adds `poolIdHex`, a pool's cold key hash from either id form.
