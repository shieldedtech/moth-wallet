---
---

test: pin the Cardano registration transactions and the mainnet gates. Test-only; nothing is released.

- Register, update and deregister are checked against a recording transaction builder on a mainnet session: inputs and their redeemers, auth-token mint and burn, the attached scripts each transaction needs and no others, the validator address and the datum's stake key and DUST address, and both signers. Every network-dependent value they and the status read use is pinned to the session's network. An update with several registrations is pinned with `it.fails`: it takes the first instead of refusing.
- Importing the package root loads Lucid and CML through the Cardano datum helpers; pinned by a resolve hook over the built package.
- The CLI's `MOTH_ALLOW_MAINNET` opt-in accepts exactly `1`, prints the banner and an override line to stderr on every use, and covers `config set default-network`. The TUI onboarding opening on mainnet with no confirmation is pinned with two `it.fails`.
