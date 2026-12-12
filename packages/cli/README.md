# @shieldedtech/moth-cli

The `moth` command-line tool — single-command wallet operations for the
[Midnight Network](https://midnight.network): wallet management, token transfers, contract
deploy/call, and DUST operations. Built for DApp developers, CI pipelines, and AI coding agents.

Part of [Moth](https://github.com/shieldedtech/moth-wallet).

> **Experimental — use at your own risk.** This is unaudited software provided AS-IS with no
> warranty, for development and testing only. Do not use it with real funds on mainnet.

Every command refuses `--network mainnet` (and `config set default-network mainnet`). To run one
command on mainnet anyway, set `MOTH_ALLOW_MAINNET=1` in its environment; the warning still
prints. It is meant for testing against mainnet, not for holding funds you care about.

## Install

```bash
npm install -g @shieldedtech/moth-cli
moth --help
```

Or run without installing:

```bash
npx @shieldedtech/moth-cli --help
```

## Usage

Every command prompts for missing required inputs in a terminal, and accepts flags/env vars for
scripting. Global flags include `--network/-n` (default `devnet`), `--wallet/-w`, `--output/-o`
(`text` or `json`), and `--verbose/-v`.

Transaction commands accept `--prover server|wasm` (or `MOTH_PROVER`). Server
mode uses `--proof-server <url>`; WASM mode proves locally.

A proof server on this computer (`http://localhost:6300` by default) needs no pin.
A remote proof server, such as the one Lace runs in the TEE, needs one before a
witness is sent. Store it with `moth config set proof-server-pin '<json>'`, or
pass the same JSON in `MOTH_PROOF_SERVER_PIN`. The JSON is an `attestationHost`
plus `launchMeasurement`, `imageId`, `microcodeSvn`, `snpfwSvn`, PCR `0`–`4`,
and `applicationDiskRoothash`.

Those values come from the Temenos deploy, not from the running VM. The person
who deployed it with the `veritee` CLI already has them: `local-azure-snp/policy.json`
holds the launch measurement, image id, and both SVNs; `local-azure-snp/pcrs.json`
holds PCR 0–4; the application-disk root hash comes from packaging. `attestationHost`
is the host that serves the quote. Set `proof-server-url` to that server's `https`
address. A saved pin is ignored while the URL is still on this computer.

The extension reaches this daemon through `moth-bridge` (Chrome native messaging host
`tech.shielded.moth`). It dials the daemon Unix socket. No extra port. The extension
id and the absolute path go in the host manifest. If the host or the daemon is absent,
a remote proof server does not receive the witness.

```bash
# Create and fund a wallet
moth wallet generate --name dev
moth airdrop

# Check balances
moth balance

# Deploy a compiled contract and call a circuit
moth deploy ./managed/counter --project-dir .
moth call increment --address <contract-addr>

# Launch the interactive terminal dashboard
moth tui
```

## Commands

| Group | Commands |
| --- | --- |
| Wallet | `wallet generate`, `wallet import`, `wallet list`, `wallet use`, `wallet remove` |
| Tokens | `balance`, `transfer [amount]`, `transfer batch <file>`, `airdrop` |
| Contracts | `deploy`, `call`, `state`, `mint`, `maintenance insert-vk`, `maintenance insert-vks-batch` |
| DUST | `dust register`, `dust deregister`, `dust status` |
| Cardano (cNIGHT) | `cardano address`, `cardano balance`, `cardano status`, `cardano send`, `cardano register`, `cardano deregister`, `cardano update`, `cardano account list/add/import/use/remove` |
| Utility | `info`, `config get/set`, `tui` |

## Documentation

See the [project README](https://github.com/shieldedtech/moth-wallet#readme) for the full CLI
reference (every flag, exit codes, network configuration, and CI/agent examples).

## License

Apache-2.0 — see [LICENSE](https://github.com/shieldedtech/moth-wallet/blob/main/LICENSE).
