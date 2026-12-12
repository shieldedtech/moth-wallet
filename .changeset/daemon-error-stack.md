---
"@shieldedtech/moth-wallet": patch
---

When a daemon request fails, the daemon's log now records the error's original stack as well as its message. A deploy that fails after retries wraps the SDK's error, and the cause, such as node-fetch's "Premature close", was only in that stack, which never reached the client or the log.
