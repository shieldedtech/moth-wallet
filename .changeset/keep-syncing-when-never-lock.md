---
"@shieldedtech/moth-extension": patch
---

Keep syncing after the window closes when auto-lock is set to "Never lock". Closing the last Moth window used to stop the sync engine after 10 seconds, so every reopen restored the saved state and caught up again. With "Never lock", the seed already stays in memory until the browser exits, so an unlocked wallet now keeps syncing in the background and reopens caught up. Any other auto-lock setting, or a locked wallet, still stops syncing when the last window closes. A window opened while the sync is still starting now waits for that start and reports its failure, instead of showing cached balances that never update. The "Never lock" hint in Settings notes that the wallet stays connected to the indexer and sends it more requests.
