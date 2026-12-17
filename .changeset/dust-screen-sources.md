---
'@shieldedtech/moth-extension': patch
---

The DUST screen tells DUST generated from elsewhere apart from the wallet's own.

When some of a wallet's DUST capacity comes from NIGHT it does not hold, such as
cNIGHT registered on Cardano, the screen shows one row per source under "Total
possible", each with its own amount and status. DUST from outside the wallet is
one "Other sources" row, because several outside contributors cannot be told
apart. When this account's own Cardano stake key generates to the wallet, the
row says so and links to the Cardano screen. The caption no longer credits that
DUST to NIGHT in the wallet, "Stop generating" appears only when the wallet's
own NIGHT is registered, its dialog and result say they cover that NIGHT alone,
and the register button offers to add the wallet's NIGHT to the total. A wallet
whose DUST comes only from its own NIGHT looks as before. The new labels stay in
English in de/fr/es until someone reviews the translations.
