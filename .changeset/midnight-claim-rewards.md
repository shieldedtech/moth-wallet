---
'@shieldedtech/moth-wallet': minor
'@shieldedtech/moth-cli': minor
---

Claim Midnight block rewards from the CLI.

`moth rewards status` shows what the ledger owes the wallet's unshielded address,
read from the node's `MidnightRuntimeApi_get_unclaimed_amount`, and that address
as the 32 bytes a delegation lock names. `moth rewards claim [--amount <NIGHT>]`
claims it with a ledger-9 `ClaimRewards` transaction, which mints an unshielded
NIGHT output to the address. A claim pays no fee and carries no proof, so it needs
no DUST and no synced wallet, only the node.

`@midnightntwrk/ledger-v9` 1.0.2 cannot give a claim the proof marker the node
deserializes with: `Transaction.fromRewards` returns a bound transaction, which
`prove` and `mockProve` refuse. `asProvenClaim` works around it by rewriting that
marker in the serialized header, only for the exact header it expects, and has the
ledger deserialize the result and check the claim inside is the signed one.

In core: `readClaimableRewards`, `claimBlockRewards`, `rewardsAddressOf` and
`asProvenClaim`.
