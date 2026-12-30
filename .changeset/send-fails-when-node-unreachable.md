---
'@shieldedtech/moth-wallet': patch
---

A send no longer waits forever on "submitting" when the node cannot be reached. The wallet now waits at most 30 seconds for a connection, then fails the send with a message that names the node and says the transaction was not sent, and releases the coins it had booked. The same applies to DUST registrations and to transactions a dApp submits. Once the node is reachable again, the next send goes through without restarting the wallet.
