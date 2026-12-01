---
'@shieldedtech/moth-wallet': minor
'@shieldedtech/moth-cli': minor
'@shieldedtech/moth-tui': patch
---

Cardano works against midnight-node's local-env devnet.

Midnight `local` now pairs with Lucid's `Custom` Cardano network. The devnet is
read through Kupo and Ogmios (`localhost:1442` and `localhost:1337` by default)
rather than Blockfrost, so it needs no project id. Lucid's slot config for
`Custom` is read from Ogmios when a session opens. Protocol parameters are read
by moth too, because Lucid's Kupmios provider rejects the Ogmios v7 that
local-env runs. Registration finality counts down that network's own 5 seconds
instead of 12 hours, from the block time Kupo reports.

local-env compiles its contracts on every start, so its scripts are not bundled.
Point moth at the blueprint it writes with `--cardano-blueprint`,
`MOTH_CARDANO_BLUEPRINT` or `moth config set cardano-blueprint
<runtime-values/plutus-local.json>`. Each validator's hash is checked against its
code. Public networks refuse a blueprint and keep the scripts the bridge
watches.

In core, `CardanoNetwork` gains `Custom`, and `CardanoNetworkConfig` gains
`kupoUrl`, `ogmiosUrl`, `finalitySeconds` and `blueprint`; `blockfrostUrl` and
`explorerUrl` become optional, and `explorerTxUrl` and `explorerAddressUrl` return
`undefined` without an explorer. `loadCardanoConfig` takes a host that can read
files. New: `usesKupmios`, `scanUtxosWithUnit`, `parseCardanoBlueprint`,
`blueprintValidator`, `loadCustomSlotConfig` and `ogmiosProtocolParameters`.
The CLI adds `--kupo-url`, `--ogmios-url` and `--cardano-blueprint` to the
`cardano` commands, and `kupo-url`, `ogmios-url` and `cardano-blueprint` config
keys, which apply to `local` only.
