---
"@shieldedtech/moth-cli": minor
---

`MOTH_ALLOW_MAINNET=1` lets one command run on mainnet. Every command still refuses `--network mainnet` by default; with the variable set in its environment, the refusal becomes a warning for that process and the "not for real funds" banner still prints. This matches the opt-in the extension and iOS app ask for (developer mode and a real-funds confirmation). Moth remains unaudited and is not for production use.
