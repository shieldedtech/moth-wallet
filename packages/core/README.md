# @shieldedtech/moth-wallet

The isomorphic core engine of [Moth](https://github.com/shieldedtech/moth-wallet), a wallet tool
for the [Midnight Network](https://midnight.network). This package contains all wallet logic with
zero platform-specific imports: HD key derivation, encrypted keystores, network/indexer/proving
providers, background sync, and transaction building (deploy, call, transfer, mint, DUST).

The `cli`, `browser`, and `tui` packages are thin platform shells around this core.

> **Experimental — use at your own risk.** This is unaudited software provided AS-IS with no
> warranty, for development and testing only. Do not use it with real funds on mainnet.

## Install

```bash
npm install @shieldedtech/moth-wallet
```

## Usage

```typescript
import { WalletManager, FilesystemStorageAdapter } from '@shieldedtech/moth-wallet';

// WalletManager persists encrypted keystores via a StorageAdapter
// (FilesystemStorageAdapter defaults to ~/.moth).
const wallets = new WalletManager(new FilesystemStorageAdapter());

// Generate a wallet — returns its info plus the freshly generated 24-word mnemonic.
const info = await wallets.generate('dev', 'passphrase', 'preview');
console.log(info.addresses.nightExternal.bech32m.preview);

// Unlock to derive keys for signing; lock() zeroes key material from memory.
const unlocked = await wallets.unlock('dev', 'passphrase');
// ... build and submit transactions ...
unlocked.lock();
```

Key entry points exported from the package root include `WalletManager`, `generateMnemonic24`,
`startWalletSync`, `sendTokens`, `deployContract`, `callCircuit`, `queryContractState`,
`loadContractArtifact`, `IndexerClient`, `JsonRpcNodeClient`, `ProofClient`,
`createProvingProvider`, `TransactionBuilder`, and `DEFAULT_NETWORKS`.

## Modules

| Area | What it covers |
| --- | --- |
| `wallet/` | HD derivation (BIP-44 `m/44'/2400'`), keystore encryption, mnemonics, balance |
| `network/` | JSON-RPC node client, GraphQL indexer client |
| `transaction/` | Transaction builder — deploy, call, transfer, mint, DUST |
| `proof/` | Selectable proof-server and local WASM providers |
| `sync/` | Background wallet sync with genesis-reset detection |
| `contract/` | Artifact/witness loading, args parsing, state queries, maintenance |
| `storage/` | `StorageAdapter` interface + filesystem implementation |

## Bundled contracts

`contracts/` holds the contracts moth deploys itself: `moth-ft`, the token issuer behind
`deployFungibleToken` and `mintFungibleToken` (shipped in the package), and `receive-unshielded`,
a test fixture (not shipped). Each has three builds of the same source:

| Directory | Compiler | Runtime | midnight-js 7 runs it as |
| --- | --- | --- | --- |
| `<name>/ledger8/managed` | compactc 0.31.1 | compact-runtime 0.16.0 | a ledger-8 contract: deployed before the v9 fork, callable after it |
| `<name>/ledger9/managed` | compactc 0.38.0-rc.1 | compact-runtime-v1 0.23.0 | a ledger-9 contract: deployed from the v9 fork until the v10 fork, callable after it |
| `<name>/ledger10/managed` | compactc 0.38.0-rc.1 `--feature-ledger-10` | compact-runtime-v2 0.23.0 | a ledger-10 contract: deployed and called from the v10 fork on |

A deploy takes the build for the era of the network's latest block (`bundledContractForDeploy`).
A call takes the build whose verifier keys the contract holds on chain (`bundledContractForAddress`),
since midnight-js refuses to attach any other.

compactc 0.38 declares compact-runtime 0.23.0 for both of its ledgers, so midnight-js tells a
ledger-9 build from a ledger-10 one by the `onchain-runtime-version` in its
`compiler/contract-manifest.json`: 4.0 for ledger 9, 5.0 for ledger 10.

This package depends on compact-runtime-v1 and compact-runtime-v2 0.23.0, which the ledger-9 and
ledger-10 modules import as compactc wrote them, and on 0.16.0 under the alias
`compact-runtime-ledger8`, the name midnight-js gives its own ledger-8 copy. The ledger-8 modules
import the alias: their first line, as compactc wrote it, imports `@midnight-ntwrk/compact-runtime`,
and is edited to `compact-runtime-ledger8` in both `contract/index.js` and `contract/index.d.ts`.
`tests/unit/contract/bundled.test.ts` checks this.

Leave the ledger-8 builds as they are: contracts deployed from them take calls only with these exact
verifier keys. To rebuild the ledger-9 and ledger-10 builds, run compactc 0.38.0-rc.1 from the
contract's directory, so that the source map holds relative paths. It is a prerelease of
[LFDT-Minokawa/compact](https://github.com/LFDT-Minokawa/compact/releases/tag/compactc-v0.38.0-rc.1),
which the `compact` installer does not list:

```bash
compactc moth-ft.compact ledger9/managed
compactc --feature-ledger-10 moth-ft.compact ledger10/managed
```

The same source compiles to the same verifier keys, so a rebuild changes nothing on chain.

## Documentation

See the [project README](https://github.com/shieldedtech/moth-wallet#readme) for full
architecture, the security model, and end-to-end examples.

## License

Apache-2.0 — see [LICENSE](https://github.com/shieldedtech/moth-wallet/blob/main/LICENSE).
