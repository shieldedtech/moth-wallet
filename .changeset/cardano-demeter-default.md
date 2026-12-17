---
'@shieldedtech/moth-wallet': minor
'@shieldedtech/moth-cli': minor
'@shieldedtech/moth-tui': minor
'@shieldedtech/moth-extension': minor
---

Cardano reads and submissions now go to Demeter's Blockfrost-compatible API by default, replacing blockfrost.io. A blockfrost.io project id no longer works with the default endpoint: create a Blockfrost port at demeter.run and store its API key in the same setting. Moth recognises a blockfrost.io project id and stops with that instruction instead of sending it to another provider. Errors and settings labels now say "Cardano API", which stays true whichever provider the URL points at. The extension gains a Cardano API URL field under Settings → Cardano, stored per Cardano network, for pointing at another Blockfrost-compatible provider. The Cardano API URL must use https; plain http is accepted only for localhost and 127.0.0.1.
