---
"@shieldedtech/moth-extension": patch
---

Keep syncing after the window closes when auto-lock is set to "Never lock". Closing the last Moth window used to stop the sync engine after 10 seconds, so every reopen restored the saved state and caught up again. With "Never lock", the seed already stays in memory until the browser exits, so an unlocked wallet now keeps syncing in the background and reopens caught up. Any other auto-lock setting, or a locked wallet, still stops syncing when the last window closes.
