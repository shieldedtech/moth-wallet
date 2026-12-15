---
'@shieldedtech/moth-wallet': minor
'@shieldedtech/moth-cli': minor
'@shieldedtech/moth-tui': minor
'@shieldedtech/moth-extension': minor
---

Cardano reads and submissions now go to Demeter's Blockfrost-compatible API by default, replacing blockfrost.io. A blockfrost.io project id no longer works with the default endpoint: create a Blockfrost port at demeter.run and store its API key in the same setting. The extension gains a Demeter API URL field under Settings → Cardano, stored per Cardano network, for pointing at another Blockfrost-compatible provider.
