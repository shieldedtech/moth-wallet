---
'@shieldedtech/moth-wallet': minor
'@shieldedtech/moth-extension': minor
---

Implement MIP-0042 wallet network management (`networkManagementVersion: 1`).

Adds `addNetwork`, selector-based and zero-argument `connect`, and `onNetworkChange` on the Midnight dApp connector initial API, along with custom network profiles, origin-scoped `profileId` handles, profile-scoped permissions, genesis-hash verification, DUST-free network support (`dust: false`), and MIP-0042 HTTP transaction submission (`submitUrl`).
