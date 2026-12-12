---
"@shieldedtech/moth-cli": patch
---

Read the indexer and the proof server on Node 26. midnight-js fetches through `cross-fetch`, whose node-fetch 2
cannot read any response body on Node 26, so every contract deploy, call and maintenance failed with "Invalid
response body … Premature close" or "Proof Server response could not be read", which read like a flaky server. The
CLI now gives midnight-js's indexer client Node's built-in fetch, and its proof provider undici's fetch with no
timeouts, since a proof server sends nothing until a proof is done. This holds in every copy of midnight-js the CLI
loads, a contract project's own included. If the error still appears on Node 26, it now says why and suggests Node 24.
