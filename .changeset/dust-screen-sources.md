---
'@shieldedtech/moth-extension': patch
---

The DUST screen tells DUST generated from elsewhere apart from the wallet's own.

When some of a wallet's DUST capacity comes from NIGHT it does not hold, such as
cNIGHT registered on Cardano, the screen shows one row per source under "Total
possible", each with its own amount and status. The source is named "cNIGHT on
Cardano", with a link to the Cardano screen, only when this account's own stake
key made the registration; otherwise it reads "Other sources". The caption no
longer credits that DUST to NIGHT in the wallet, "Stop generating" appears only
when the wallet's own NIGHT is registered and says it covers that NIGHT alone,
and the register button offers to add the wallet's NIGHT to the total. A wallet
whose DUST comes only from its own NIGHT looks as before. The new labels stay in
English in de/fr/es until someone reviews the translations.
