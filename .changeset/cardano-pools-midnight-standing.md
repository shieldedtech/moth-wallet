---
'@shieldedtech/moth-wallet': minor
'@shieldedtech/moth-cli': minor
'@shieldedtech/moth-tui': minor
---

Stake pools are listed with their Midnight standing.

`moth cardano pools` and the TUI's pool picker (Staking & rewards, delegate and lock) show
each pool's margin, which Midnight's reward split takes from the Cardano certificate, its
Cardano fixed cost in ADA, which ADA delegators pay on Cardano, its Midnight fixed cost in
NIGHT per Cardano epoch, from its registration, whether the NIGHT registration set on Cardano
holds an active registration for it, and whether Midnight admitted that registration, as
decided for the latest Cardano epoch Midnight has decided. In the picker, pools that are not
candidates are dimmed.

In core: `listMidnightPools`, `readPoolRegistrations`, `readAdmittedPools` and
`withCardanoReader`, a session without a wallet for reading the chain.
