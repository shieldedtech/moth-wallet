---
'@shieldedtech/moth-wallet': minor
'@shieldedtech/moth-cli': minor
'@shieldedtech/moth-tui': minor
'@shieldedtech/moth-extension': minor
---

Move to `@midnightntwrk/wallet-sdk` 3.0.0-rc.0, which adds ledger-v10 from `forks.v10`, with
`@midnightntwrk/ledger-v10` 1.0.0-rc.0 and `@midnightntwrk/zkir-v4` 4.0.0-rc.2, and to
`@midnightntwrk/midnight-js` 7.0.0-rc.1, which builds ledger-v10 contract transactions.

- The shielded and DUST wallets gain their ledger-v10 variants, and moth's DUST wallet keeps its
  terminating fee loop, largest-first coin selection and projections sync on ledger-v10 too.
- Local proving proves ledger-v10 transactions with ledger-v10's circuit keys (generation 11) and
  ZKIR v4, in Node, in the browser and in the extension's proof workers.
- Contract deploys, calls and maintenance updates run on ledger-v10 from the v10 fork, and on
  ledger-v8 and ledger-v9 for contracts deployed before it. A maintenance update is built with the
  ledger the chain runs.
- The bundled `moth-ft` and `receive-unshielded` contracts gain a ledger-10 build, and their ledger-9
  builds are recompiled with compactc 0.38.0-rc.1, since midnight-js 7 refuses compactc 0.36's
  runtime. `moth-ft`'s ledger-9 `mintShielded` verifier key changes with it, so a `moth-ft` deployed
  on ledger 9 by an earlier moth no longer takes a shielded `mint` from this one; deploy a new one.
- A contract project with its own midnight-js needs `@midnightntwrk/midnight-js` 7 and contracts
  compiled with compactc 0.38 (or 0.31 for ledger 8). A project still on the retired
  `@midnight-ntwrk/midnight-js` is refused with how to move it.
- The dApp connector's proof server path sends a ledger-v10 proof preimage in ledger-v10's framing.
- The CLI hands its fetches to midnight-js's indexer and proof server clients under their new
  `@midnightntwrk` scope.
- The protocol status, transaction summaries and the daemon's diagnostics name ledger-v10.
- The extension's chain E2E stack runs node 3.0.0-beta.1, indexer 4.5.0-rc.0 (now the
  `midnight-indexer` image) and proof server 10.0.0-rc.1.
