---
'@shieldedtech/moth-extension': patch
---

Auto-lock no longer waits for the activity feed to load. Reading the feed
counted as a transaction in progress, and the auto-lock waits for those, so
a read stuck on an unreachable node kept the wallet unlocked past its
auto-lock time. The read still keeps the wallet's background document open
until it finishes.
