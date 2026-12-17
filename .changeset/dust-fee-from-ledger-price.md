---
'@shieldedtech/moth-wallet': patch
---

Pay the ledger's price for a transaction instead of adding a flat 0.3 DUST to it. Every fee carried a fixed 0.3 DUST on top of the ledger's price: a tNIGHT send with change on preprod paid about 0.98 tDUST against a price of 0.55, and a send with no change about 0.76 against 0.36. The fee is now the ledger's price with a margin for five blocks of price rises (about a quarter at current parameters), as other wallets on the network pay, so those sends now pay about 0.69 and 0.46. The fee follows what the transaction carries, so a batch of transfers costs more than one, and the confirm screen's quote and the amount paid still match.
