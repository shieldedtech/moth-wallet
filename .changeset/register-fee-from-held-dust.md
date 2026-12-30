---
'@shieldedtech/moth-wallet': minor
'@shieldedtech/moth-cli': patch
'@shieldedtech/moth-tui': patch
'@shieldedtech/moth-extension': patch
---

Registering NIGHT for DUST generation no longer waits when the wallet already holds DUST.

A registration pays its fee from the DUST its NIGHT has generated since it arrived,
which starts at zero. A wallet that deregistered and registered again, or that holds
DUST from another source, was told to wait although its DUST balance covered the fee
many times over. The wallet's own DUST now pays whatever the NIGHT cannot, so the
wait is left for a wallet without enough DUST. The wait message no longer says it
only happens to a new wallet.

In core, `estimateDustRegistration` reports such a registration as affordable, with
the new `paidFromHeldDust` set on the estimate.
