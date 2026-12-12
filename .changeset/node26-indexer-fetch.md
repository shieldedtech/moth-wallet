---
"@shieldedtech/moth-cli": patch
---

Read the indexer on Node 26. midnight-js's indexer client fetches through `cross-fetch`, whose node-fetch 2 cannot
read a compressed response on Node 26, so every contract deploy, call and maintenance failed with "Invalid response
body … Premature close", which read like a flaky indexer. The CLI now gives the indexer client Node's built-in fetch,
in every copy of midnight-js it loads, a contract project's own included. The proof provider keeps node-fetch, which
waits as long as a proof takes. If the error still appears on Node 26, it now says why and suggests Node 24.
