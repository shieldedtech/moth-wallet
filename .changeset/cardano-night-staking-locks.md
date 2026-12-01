---
'@shieldedtech/moth-wallet': minor
'@shieldedtech/moth-cli': minor
---

NIGHT staking delegation locks from the CLI, on local-env.

`moth cardano lock --pool <pool>` creates a lock at midnight-reserve-contracts'
`night_staking`, owned by the account's stake key. It names a pool registered for
Midnight, read as a reference input from the NIGHT registration set, and the
Midnight address its rewards are paid to (by default this wallet's unshielded
address, from an `mn_addr…` address or 32 bytes of hex). With `--cnight` it locks
cNIGHT; without it, it only names where the account's ADA delegation is paid.
`moth cardano locks` lists them; `unbond` starts a cNIGHT lock's unbonding delay;
`unlock` takes a lock off the address, at once without cNIGHT, and with cNIGHT
once the delay has passed, returning it to the lock's return address (`--wait`
waits for the delay).

In core: `createDelegationLock`, `listDelegationLocks`, `unbondDelegationLock`,
`unlockDelegationLock`, `findPoolRegistration` and `midnightRewardAddressBytes`;
`CardanoNetworkConfig.staking` carries the deployment's lock deposit and
unbonding delay, compiled into the script and so not readable from the chain.
Only local-env's network has them.
