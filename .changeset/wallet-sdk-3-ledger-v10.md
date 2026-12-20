---
'@shieldedtech/moth-wallet': minor
'@shieldedtech/moth-tui': minor
'@shieldedtech/moth-extension': minor
---

Move to `@midnightntwrk/wallet-sdk` 3.0.0-canary.20261220164936-d1581d7, which adds ledger-v10 from
`forks.v10`, with `@midnightntwrk/ledger-v10` 1.0.0-rc.0 and `@midnightntwrk/zkir-v4` 4.0.0-rc.2.
`@midnight-ntwrk/midnight-js` stays at 5.0.1, so contract deploys, calls and maintenance still
build ledger-v8 and ledger-v9 transactions.

- The shielded and DUST wallets gain their ledger-v10 variants, and moth's DUST wallet keeps its
  terminating fee loop, largest-first coin selection and projections sync on ledger-v10 too.
- Local proving proves ledger-v10 transactions with ledger-v10's circuit keys (generation 11) and
  ZKIR v4, in Node, in the browser and in the extension's proof workers.
- The protocol status, transaction summaries and the daemon's diagnostics name ledger-v10.
- The extension's chain E2E stack runs node 3.0.0-beta.1, indexer 4.5.0-rc.0 (now the
  `midnight-indexer` image) and proof server 10.0.0-rc.1.
