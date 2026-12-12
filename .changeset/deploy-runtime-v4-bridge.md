---
"@shieldedtech/moth-wallet": patch
---

Deploying a ledger-9 contract from a project that has no midnight-js of its own no longer fails with "expected instance of ContractMaintenanceAuthority". Moth already handled the two copies of the runtime this mixes for ledger-8 contracts (onchain-runtime-v3), and now also handles ledger 9 (onchain-runtime-v4), including a runtime installed under the project's compact-runtime.

When midnight-js is added to a contract project after the daemon or the TUI has already run a contract operation from it, the next operation now says to restart the daemon or the TUI, instead of failing with "Cannot find module '@midnight-ntwrk/midnight-js/contracts'". Node keeps treating a package it once looked for as missing until the process restarts.
