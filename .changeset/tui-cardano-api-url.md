---
'@shieldedtech/moth-wallet': minor
'@shieldedtech/moth-cli': minor
'@shieldedtech/moth-tui': minor
---

The TUI's Network screen now shows and edits the Cardano API URL, alongside the API key, and says where each comes from: the default, a value saved for this Cardano network, the older value shared by all networks, or an environment variable that outranks anything saved. Both are now saved per Cardano network, as the extension already does, because each provider serves each network at its own URL with its own key: a key saved on mainnet no longer follows you to preprod. The screen also warns, without a request, when a blockfrost.io key was issued for another network, or when a blockfrost.io key is paired with a URL off blockfrost.io, and names the URL to use. A URL that breaks the https rule is refused in the editor instead of switching Cardano off later. `moth config set` accepts the per-network keys (`blockfrost-url-mainnet`, `blockfrost-project-id-preprod` and so on) and refuses a Cardano API URL that breaks the https rule. `MOTH_BLOCKFROST_URL_<NETWORK>` joins `MOTH_BLOCKFROST_PROJECT_ID_<NETWORK>`. The shared `blockfrost-url` and `blockfrost-project-id` keys and their variables still work as a fallback. Core adds `loadCardanoSettings`, which returns the resolved config with each value's source, and `cardanoApiWarnings`.
