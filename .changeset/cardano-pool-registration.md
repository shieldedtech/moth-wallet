---
'@shieldedtech/moth-wallet': minor
'@shieldedtech/moth-cli': minor
---

Register a Cardano stake pool as a Midnight block producer from the CLI, on local-env.

`moth cardano register-pool --pool <pool> --signatures <file>` builds a Create in
midnight-reserve-contracts' `night_registration` set from the signatures file
`midnight-node night-registration-signatures` writes: it finds the node's anchors in
the cross-chain key and pool lists (one or two), mints the registration token and
carries the delegation certificate the Create requires, from the wallet's stake key,
which also becomes the node's owner. The reward address defaults to the wallet's own
unshielded address; `--fixed-cost` sets the pool's fixed cost in NIGHT.
`moth cardano deregister-pool --pool <pool>` builds the Deactivate.

Both must be signed by the pool's cold key. moth prints the built transaction, as
JSON and as a `cardano-cli` envelope, before asking for it, so it can be signed on an
offline machine instead. The key is read from a hidden prompt or a stdin pipe, never a
flag or the environment, and refused unless it hashes to the pool id.

The hidden prompt now handles a paste that arrives in one chunk with its newline.

In core: `buildPoolRegistration`, `buildPoolDeregistration`, `signPoolRegistration`,
`parseColdKey` and `parseNodeSignatures`.
