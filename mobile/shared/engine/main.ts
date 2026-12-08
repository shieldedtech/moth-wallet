// Moth engine: the API the Swift app calls through `window.moth.<fn>(...)`.
//
// The wallet is moth's extension worker, unmodified (see host.ts); events reach Swift on the
// `moth` script message handler.
import './polyfills';
import { deserializeActivity } from 'moth-ext/messaging/activity-json';
import { NIGHT_TOKEN_ID } from '@shieldedtech/moth-wallet/types/tokens';
import { parseNightAmount } from '@shieldedtech/moth-wallet/wallet/night-amount';
import { resolveCardanoNetwork } from '@shieldedtech/moth-wallet/cardano/network';
import { LOVELACE_FOR_REGISTRATION } from '@shieldedtech/moth-wallet/cardano/blueprint';
import { deserializeBalances } from 'moth-ext/messaging/balances-json';
import {
  addressOn,
  call,
  defaultEndpoints,
  emit,
  networkConfig,
  plainBalances,
  seedOf,
  sessionOf,
  sessions,
  setEndpointOverride,
  tipHeight,
  type EndpointOverride,
} from './host';
import { connector } from './connector';

declare global {
  interface Window {
    moth: typeof api;
  }
}

interface Transfer {
  type: 'shielded' | 'unshielded';
  tokenId: string;
  /** Base units, decimal string. */
  amount: string;
  to: string;
}

const scope = (name: string, network: string) => ({ seedHex: seedOf(name), walletName: name, network: networkConfig(network) });

function cardanoConfig(network: string, blockfrostProjectId?: string) {
  return resolveCardanoNetwork(network, blockfrostProjectId ? { blockfrostProjectId } : {});
}

function mnemonicOf(name: string): string {
  const { mnemonic } = sessionOf(name);
  if (!mnemonic) throw new Error('This wallet was imported from a seed, so it has no Cardano keys.');
  return mnemonic;
}

const api = {
  async list() {
    const wallets = await call('os/walletList', { network: 'preprod' });
    return wallets.map((w) => ({ name: w.name, label: w.label ?? null, network: w.network }));
  },

  /** Creates a wallet with a fresh recovery phrase, which is returned once for backup. */
  async create(name: string, passphrase: string, network: string) {
    const birthday = await tipHeight(network);
    const { info, mnemonic } = await call('os/walletCreate', { name, passphrase, network, birthday });
    return { name: info.name, mnemonic };
  },

  async importPhrase(name: string, mnemonic: string, passphrase: string, network: string) {
    const info = await call('os/walletImport', { name, mnemonic, passphrase, network });
    return { name: info.name };
  },

  /** Imports a wallet from a hex seed (no recovery phrase, so no Cardano keys). */
  async importSeed(name: string, seed: string, passphrase: string, network: string) {
    const info = await call('os/walletImport', { name, seed: seed.trim().replace(/^0x/i, ''), passphrase, network });
    return { name: info.name };
  },

  setLabel: (name: string, label: string, network: string) => call('os/walletSetLabel', { name, label, network }),

  async remove(name: string, network: string) {
    sessions.delete(name);
    await call('os/walletRemove', { name, network });
  },

  async unlock(name: string, passphrase: string, network: string) {
    const unlocked = await call('os/walletUnlock', { name, passphrase, network });
    const backup = await call('os/walletExportPhrase', { name, passphrase, network, as: 'backup' });
    sessions.set(name, { unlocked, mnemonic: backup.kind === 'mnemonic' ? backup.value : undefined });
    return api.addresses(name, network);
  },

  addresses(name: string, network: string) {
    const { unlocked } = sessionOf(name);
    return {
      name: unlocked.name,
      unshielded: addressOn(unlocked.addresses.nightExternal, network),
      shielded: addressOn(unlocked.addresses.zswap, network),
      dust: addressOn(unlocked.addresses.dust, network),
      nightTokenId: NIGHT_TOKEN_ID,
    };
  },

  /** The recovery phrase (or hex seed, for seed-imported wallets), decrypted with the keystore passphrase. */
  exportPhrase: (name: string, passphrase: string, network: string, as: 'backup' | 'seed' = 'backup') =>
    call('os/walletExportPhrase', { name, passphrase, network, as }),

  /** This account's NIGHT coins: value, whether registered or booked, and when each arrived. */
  nightCoins: (name: string, network: string) => call('os/nightCoins', scope(name, network)),

  /** Whether `network`'s pre-seed reference is ready, and live progress while it builds. */
  preseedStatus: (network: string) => call('os/preseedStatus', { network: networkConfig(network) }),

  /** Starts building `network`'s pre-seed reference in the background. */
  preseedWarm: (network: string) => call('os/preseedWarm', { network: networkConfig(network) }),

  /** Where the wallets stand on the protocol version line (null before sync starts). */
  protocolStatus: () => call('os/protocolStatus', undefined),

  /** Request counts by host and recent failures, for diagnostics. */
  requestStats: () => call('os/requestStats', undefined),
  /** The same, as indented JSON for the diagnostics screen. */
  requestStatsJson: async () => JSON.stringify(await call('os/requestStats', undefined), null, 1),
  requestStatsReset: () => call('os/requestStatsReset', undefined),

  /** Validates a typed DUST receiver (bech32m DUST address) for a cNIGHT registration. */
  resolveDustReceiver: (input: string) => call('os/cardanoResolveReceiver', { input: input.trim() }),

  async lock(name: string) {
    sessions.delete(name);
    connector.rejectAll();
    if (sessions.size === 0) await call('os/syncStop', undefined);
  },

  /** Moves a wallet to another network; both networks' sync caches are kept. */
  async setNetwork(name: string, from: string, to: string) {
    await call('os/syncStop', undefined);
    await call('os/walletSetNetwork', { name, fromNetwork: from, network: to, seedHex: seedOf(name) });
    return api.addresses(name, to);
  },

  /** Starts sync (or joins the one running) and resolves once every cache is restored and the
   *  engine is up. That can take minutes, so Swift does not hold its busy state across it. */
  sync: (name: string, network: string) => call('os/syncEnsure', scope(name, network)),

  /** The extension's "Clear cache and resync", first half: stops sync (bounded wait) and forgets
   *  this account's sync state, pending submissions and the network's pre-seed reference.
   *  Swift then calls `sync`. */
  resetCache: (name: string, network: string) =>
    call('os/syncCacheReset', { walletName: name, network: networkConfig(network) }),

  /** Stops sync and clears this account's sync state on `network`, keeping the network's
   *  pre-seed reference: what the extension does after the indexer URL changes. */
  clearCache: (name: string, network: string) =>
    call('os/syncCacheClear', { walletName: name, networkIds: [networkConfig(network).id] }),

  /** Stops sync, keeping its cache (bounded wait). */
  stopSync: () => call('os/syncStop', undefined),

  /** Rescans shielded coins only; DUST is kept. `started` is false while a transaction is in flight. */
  rebuildShielded: (name: string, network: string) => call('os/shieldedRebuild', scope(name, network)),

  /** Rescans DUST records only. `started` is false while a transaction is in flight. */
  rebuildDust: (name: string, network: string) => call('os/dustRebuild', scope(name, network)),

  /** Sets (or, with empty values, clears) the node and indexer URLs used on `network`. */
  setEndpoints: (network: string, override: EndpointOverride) => setEndpointOverride(network, override),

  /** The preset node and indexer URLs for `network`, and the ones in use. */
  endpoints: (network: string) => {
    const { nodeUrl, indexerUrl } = networkConfig(network);
    return { defaults: defaultEndpoints(network), nodeUrl, indexerUrl };
  },

  /** Dials the node relay now instead of waiting for the next backoff step. */
  relayRetry: () => call('os/relayRetry', undefined),

  async balances(name: string, network: string) {
    return plainBalances(deserializeBalances(await call('os/balancesGet', scope(name, network))));
  },

  async activity(name: string, network: string) {
    const entries = deserializeActivity(await call('os/activityGet', scope(name, network)));
    return entries.map((e) => ({
      hash: e.hash,
      kind: e.kind,
      status: e.status,
      timestamp: e.timestamp ? e.timestamp.getTime() / 1000 : null,
      deltas: e.deltas.map((d) => ({ tokenType: d.tokenType, kind: d.kind, amount: String(d.amount) })),
      dustDelta: String(e.dustDelta),
      paidFee: e.paidFee === true,
      counterparty: e.counterparty,
      fees: e.fees === null ? null : String(e.fees),
      pending: e.pending,
    }));
  },

  estimateFee: (name: string, network: string, requests: Transfer[]) =>
    call('os/estimateTransferFee', { ...scope(name, network), requests }),

  send: (name: string, network: string, requests: Transfer[]) => call('os/sendTokens', { ...scope(name, network), requests }),

  /** `dustAddress` sends the DUST to another account; omitted, it goes to this one. */
  registerDust: (name: string, network: string, dustAddress?: string) =>
    call('os/registerDust', { ...scope(name, network), ...(dustAddress ? { dustAddress } : {}) }),

  deregisterDust: (name: string, network: string) => call('os/deregisterDust', scope(name, network)),

  /** Every account's DUST address on `network`, for choosing where DUST goes; works while they are locked. */
  receiverAccounts: (network: string) => call('os/cardanoReceiverAccounts', { network }),

  /** NIGHT typed by the user ("1.5") to STAR, as a decimal string. Throws on bad input. */
  parseNight: (text: string) => String(parseNightAmount(text)),

  // --- Cardano cNIGHT → DUST ---

  /** Lovelace a registration locks at the mapping validator; deregistering returns it. */
  cardanoRegistrationLovelace: () => String(LOVELACE_FOR_REGISTRATION),

  cardanoAddresses: (name: string, network: string) =>
    call('os/cardanoAddresses', { mnemonic: mnemonicOf(name), config: cardanoConfig(network) }),

  cardanoStatus: (name: string, network: string, projectId: string) =>
    call('os/cardanoStatus', {
      mnemonic: mnemonicOf(name),
      config: cardanoConfig(network, projectId),
      indexerUrl: networkConfig(network).indexerUrl,
    }),

  /** Registers the Cardano stake key's cNIGHT to generate DUST for `receiver`, or this wallet. */
  cardanoRegister: (name: string, network: string, projectId: string, receiver?: string) =>
    call('os/cardanoRegister', {
      mnemonic: mnemonicOf(name),
      config: cardanoConfig(network, projectId),
      receiver: receiver || api.addresses(name, network).dust,
    }),

  /** Points an existing registration's DUST at another DUST address, in one transaction. */
  cardanoUpdate: (name: string, network: string, projectId: string, receiver: string) =>
    call('os/cardanoUpdate', { mnemonic: mnemonicOf(name), config: cardanoConfig(network, projectId), receiver }),

  /** Sends ADA and/or cNIGHT (base units, decimal strings) on Cardano. */
  cardanoSend: (name: string, network: string, projectId: string, to: string, lovelace: string, cnight: string) =>
    call('os/cardanoSend', {
      mnemonic: mnemonicOf(name),
      config: cardanoConfig(network, projectId),
      request: { to, lovelace, cnight },
    }),

  cardanoDeregister: (name: string, network: string, projectId: string) =>
    call('os/cardanoDeregister', { mnemonic: mnemonicOf(name), config: cardanoConfig(network, projectId) }),

  connector,
};

window.moth = api;
// Module scripts can finish after the page's load event, so Swift waits for this instead.
emit({ event: 'ready', data: null });
