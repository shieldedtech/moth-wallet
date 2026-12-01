---
'@shieldedtech/moth-wallet': minor
'@shieldedtech/moth-cli': minor
---

Stake ADA from the CLI.

`moth cardano delegate <pool>` delegates the account's ADA to a stake pool,
named by its `pool1…` id or by its cold key hash in hex, which is how
midnight-node and local-env name pools. A stake key that is not registered yet
is registered in the same transaction, paying its deposit. `moth cardano
delegation` shows the registration, the pool and the Cardano rewards;
`withdraw-rewards` withdraws them; `undelegate` withdraws them and deregisters
the key, refunding the deposit; `pools` lists the registered pools on networks
read through Ogmios.

The stake account is read from Ogmios or Blockfrost directly, not through
Lucid's `delegationAt`: Lucid rejects Ogmios v7's answer, and its result cannot
tell an unregistered key from one that delegates nowhere.

Text output now leaves out fields that are undefined, as JSON output does,
rather than printing "undefined".
