// Wallet sync engine using WalletFacade for real balance tracking.
// Caches serialized sync state via a SyncStateStore so subsequent launches
// are fast. This module must stay free of static node:*/ws imports and
// top-level side effects so it can be bundled for the browser.
// See NOTICE for attribution.

import * as Rx from 'rxjs';
import {WalletFacade, type DefaultConfiguration, type FacadeState} from '@midnightntwrk/wallet-sdk/facade';
import {
  makeDefaultSubmissionService,
  type SubmissionService,
} from '@midnightntwrk/wallet-sdk/capabilities/submission';
import {CustomForkingShieldedWallet, ShieldedWallet} from '@midnightntwrk/wallet-sdk/shielded';
import {V1Builder} from '@midnightntwrk/wallet-sdk/shielded/v1';
import {V2Builder, Migration as ShieldedMigration} from '@midnightntwrk/wallet-sdk/shielded/v2';
import {makeIndexerChainVersionProbe} from '@midnightntwrk/wallet-sdk/capabilities';
import {coinSelectionFor, type CoinSelectionStrategy} from './coin-selection.js';
import {UnshieldedWallet, PublicKey, createKeystore} from '@midnightntwrk/wallet-sdk/unshielded';
import {InMemoryTransactionHistoryStorage, type FinalizedTx} from '@midnightntwrk/wallet-sdk';
import {WalletEntrySchema, lifecycleTransactionTraits, mergeWalletEntries} from '@midnightntwrk/wallet-sdk/facade';
import {
  networkIndexerWsUrl,
  networkStorageKey,
  resolveProverConfig,
  type NetworkConfig,
} from '../types/network.js';
import {makeHttpSubmissionService} from '../network/http-submission.js';
import {createNoDustWallet} from './no-dust-wallet.js';
import {createWalletProvingService} from '../proof/provider.js';
import {NIGHT_TOKEN_ID, formatNight} from '../types/tokens.js';
import {formatDustBalance} from '../wallet/balance-format.js';
import {ensureEmptyRefCache, preSeedNewWallet} from './preseed.js';
import {EMPTY_REF_WALLET, InMemorySyncStateStore, syncStateKey, type SyncStateStore, type WalletPart} from './sync-store.js';
import {initialDustParameters} from './ledger-routing.js';
import {spendableDust, summarizeDustGeneration, type DustGeneration} from './dust-generation.js';
import {TerminatingDustWallet, type DustFeePass, type MothDustWallet} from './dust-transacting.js';
import {dustProgressFor, overallSyncProgress, type DustPassPosition, type SubWallet} from './progress.js';
import {partsToSeed, preSeedPlan, birthdayAdmits, type SeedablePart} from './preseed-parts.js';
import {dustHistoryBefore} from './dust-history.js';
import {makeTransactionLifecycleService} from './transaction-lifecycle.js';
import {notifyOnSubmissionVerdicts} from './history-notify.js';
import {dustAddressForSeed} from '../wallet/address.js';
import {IndexerClient} from '../network/indexer-client.js';
import type {WalletKeys} from './operations.js';

// Re-exported so existing importers (core/browser barrels, CLI/TUI) keep working;
// the definitions live in the WASM-free ../types/tokens module.
export {NIGHT_TOKEN_ID, formatNight};

/**
 * A submission service that resolves as soon as the transaction is accepted
 * into the pool ('Submitted'), rather than blocking until 'Finalized' like the
 * SDK default.
 *
 * `WalletFacade.submitTransaction` always asks its submission service for
 * 'Finalized', so a send blocks the whole round-trip on block finalization
 * (12–60s+). In the extension that round-trip is a Chrome MV3 runtime message,
 * whose port can't outlive that wait — it closes, the UI sees "No response",
 * and shows a failure even though the transaction was submitted fine and lands.
 *
 * What matters for the send flow is that the transaction reached the pool;
 * inclusion/finalization is reflected afterwards through normal sync and tx
 * history. So we hand the facade a service that ignores the requested level and
 * always resolves at 'Submitted'. The facade still records the pending
 * transaction around this call (optimistic balances) and reverts it if
 * submission is rejected.
 */
function makeSubmittedOnlySubmissionService(relayURL: URL): SubmissionService<FinalizedTx> {
  const inner = makeDefaultSubmissionService<FinalizedTx>({relayURL});
  return {
    submitTransaction: ((tx: FinalizedTx) =>
      inner.submitTransaction(tx, 'Submitted')) as SubmissionService<FinalizedTx>['submitTransaction'],
    close: () => inner.close(),
  };
}

/**
 * WebSocket polyfill for Node.js (wallet SDK assumes browser WebSocket).
 * Browsers/service workers have a global WebSocket, so the `ws` package is
 * only loaded — lazily — when the global is missing.
 */
async function ensureWebSocket(): Promise<void> {
  if (typeof (globalThis as any).WebSocket !== 'undefined') return;
  // Specifier goes through a variable so bundlers can't statically follow it
  // into browser builds (browsers always have a global WebSocket anyway).
  const specifier = 'ws';
  const {WebSocket} = await import(/* @vite-ignore */ specifier);
  (globalThis as any).WebSocket = WebSocket;
}

// Suppress noisy SDK console + stdout output.
// The @polkadot/util logger writes directly to process.stdout, not console.
// Suppress known-noisy SDK log messages. Match specific strings only —
// never broad patterns like '_tag' that could swallow security-relevant errors.
const SDK_NOISE = [
  'RPC-CORE',
  'API-WS',
  'subscribeRuntimeVersion',
  'disconnected from',
  'Normal Closure',
  'Abnormal Closure',
  'Error processing tx history',
  'Wallet.Sync',
  'ws://localhost:9944',
];
function isSdkNoise(msg: string): boolean {
  return SDK_NOISE.some((pattern) => msg.includes(pattern));
}

let logSuppressionInstalled = false;

/**
 * Install console/stdout/stderr/unhandledRejection filters for SDK noise.
 * Deferred to first sync so importing this module has no side effects.
 *
 * The console half runs EVERYWHERE, including the extension's wallet worker.
 * It was Node-only for a long time, gated behind the `process` check below, so
 * the browser showed every `API-WS: disconnected … Abnormal Closure` the relay
 * produced — strings already on the curated SDK_NOISE list, filtered out of the
 * CLI and TUI but not out of the surface most users actually see.
 *
 * What CANNOT be silenced here: `WebSocket connection to '…' failed: <status>`.
 * Chrome emits that from the network stack, not from JavaScript, so no console
 * patch reaches it. That one is not benign anyway — it means the node is genuinely
 * unreachable, and the relay banner says so in the UI.
 */
function installLogSuppression(): void {
  if (logSuppressionInstalled) return;
  logSuppressionInstalled = true;

  // Node-only streams: the @polkadot/util logger writes directly to stdout there,
  // bypassing console entirely. No equivalent in a browser worker.
  if (typeof process !== 'undefined' && typeof process.stdout?.write === 'function') {
    const origStdoutWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = (chunk: any, ...rest: any[]) => {
      if (typeof chunk === 'string' && isSdkNoise(chunk)) return true;
      return (origStdoutWrite as any)(chunk, ...rest);
    };

    // Also intercept stderr — SDK sync errors go through stderr as unhandled rejections
    const origStderrWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = (chunk: any, ...rest: any[]) => {
      if (typeof chunk === 'string' && isSdkNoise(chunk)) return true;
      return (origStderrWrite as any)(chunk, ...rest);
    };
  }

  const origConsoleError = console.error;
  const origConsoleWarn = console.warn;
  const origConsoleLog = console.log;
  // Check all args for noise (SDK sometimes passes objects as later arguments)
  // Known Effect _tag values from the wallet SDK that are safe to suppress.
  const KNOWN_NOISE_TAGS = new Set(['Wallet.Sync', 'ApiDisconnected', 'WebSocketError']);

  function argsAreNoise(args: any[]): boolean {
    return args.some((a) => {
      if (typeof a === 'string') return isSdkNoise(a);
      // Effect errors: only suppress known-safe _tag values, not arbitrary ones
      if (a && typeof a === 'object' && typeof a._tag === 'string') {
        return KNOWN_NOISE_TAGS.has(a._tag) || isSdkNoise(a._tag);
      }
      // Stringified objects — check the string representation
      try {
        return isSdkNoise(String(a));
      } catch {
        return false;
      }
    });
  }
  console.error = (...args: any[]) => {
    if (argsAreNoise(args)) return;
    origConsoleError.apply(console, args);
  };
  console.warn = (...args: any[]) => {
    if (argsAreNoise(args)) return;
    origConsoleWarn.apply(console, args);
  };
  console.log = (...args: any[]) => {
    if (argsAreNoise(args)) return;
    origConsoleLog.apply(console, args);
  };

  // Suppress unhandled rejections from SDK sync retries — these are non-fatal
  // and the SDK handles reconnection internally. Node-only: a browser worker has
  // no process, and its equivalent (an 'unhandledrejection' event) is not
  // intercepted here because a swallowed rejection in the worker would hide
  // failures the extension has no other channel to report.
  if (typeof process === 'undefined' || typeof process.on !== 'function') return;
  process.on('unhandledRejection', (reason: any) => {
    const tag = reason?._tag ?? '';
    const msg = reason?.message ?? String(reason ?? '');
    if (tag === 'Wallet.Sync' || isSdkNoise(msg) || isSdkNoise(tag)) {
      // Silently swallowed — SDK will retry
      return;
    }
    // Re-throw non-SDK rejections so they're visible
    origConsoleError.call(console, 'Unhandled rejection:', reason);
  });
}

// `additionalFeeOverhead` is not a margin on a computed fee — it IS the fee.
// Balancing prices a proof-erased transaction before proving, and on preprod the
// ledger answers 1 speck whether the transaction carries one transfer or two, so
// this constant covers what the proofs weigh. See
// docs/upstream-issues/dust-fee-priced-before-proving.md.
const DUST_COST_PARAMETERS = {
  additionalFeeOverhead: 300_000_000_000_000n,
  feeBlocksMargin: 5,
};

export type {DustGeneration} from './dust-generation.js';

export interface SyncProgress {
  /** 0.0 to 1.0: the average of the sub-wallets still syncing, below 1 until synced. */
  percentage: number;
  /** Estimated seconds remaining, from the slowest sub-wallet, or null if unknown */
  etaSeconds: number | null;
  /** Which sub-wallets are synced */
  shieldedSynced: boolean;
  unshieldedSynced: boolean;
  dustSynced: boolean;
  /** The slowest sub-wallet, which the estimate waits on; null once synced. */
  slowest: SubWallet | null;
}

/** Per-sub-wallet sync progress as raw applied/total indices (mirrors midnight-wallet-cli). */
export interface SubWalletSyncProgress {
  applied: number;
  total: number;
}

export interface ShieldedCoinInfo {
  value: bigint;
  type: string;
  /** Coin nonce. With `type`, `value` and `mtIndex` it is the `QualifiedShieldedCoinInfo` a circuit spends. */
  nonce?: string;
  /** Index in the global commitment tree. Absent for a pending coin, which is not in the tree yet. */
  mtIndex?: bigint;
  /** Coin commitment, which identifies the coin in the commitment tree. */
  commitment?: string;
}

/**
 * One SDK shielded coin, kept whole. An available coin's `coin` is a
 * `QualifiedShieldedCoinInfo` and carries `mt_index`; a pending one's does not.
 */
export function shieldedCoinInfo(c: {
  coin?: {value?: bigint; type?: string; nonce?: string; mt_index?: bigint};
  commitment?: string;
}): ShieldedCoinInfo {
  return {
    value: c.coin?.value ?? 0n,
    type: c.coin?.type ?? '',
    nonce: c.coin?.nonce,
    mtIndex: c.coin?.mt_index,
    commitment: c.commitment,
  };
}

export interface UnshieldedCoinInfo {
  value: bigint;
  type: string;
  registeredForDustGeneration: boolean;
  /** When this UTXO was created, epoch ms — null if the SDK reported none.
   *  Powers the "register promptly" guidance in dust registration UX: a
   *  devnet defect (docs/upstream-issues/dust-ledger-wedge-*.md) has been
   *  triggered by registering NIGHT that sat unregistered for minutes, never
   *  by registering within seconds of it arriving. */
  ctimeMs: number | null;
}

export interface DustCoinInfo {
  generatedNow: bigint;
  maxCap: bigint;
  /** Specks per second this coin generates while its backing NIGHT is unspent. */
  rate: bigint;
  /**
   * The SDK's own cap-reached time: creation time plus the whole time-to-cap,
   * whatever the coin already holds, and a spend resets the creation time. Use
   * `secondsUntilFull` for a countdown; this is kept only as reported state.
   */
  maxCapReachedAt: Date;
  /** Set when the underlying NIGHT UTXO has been deregistered. */
  dtime: Date | null;
}

export interface WalletCoinDetails {
  shielded: {available: ShieldedCoinInfo[]; pending: ShieldedCoinInfo[]};
  unshielded: {available: UnshieldedCoinInfo[]; pending: UnshieldedCoinInfo[]};
  dust: {available: DustCoinInfo[]; pending: DustCoinInfo[]};
}

export interface SubWalletProgress {
  shielded: SubWalletSyncProgress;
  unshielded: SubWalletSyncProgress;
  dust: SubWalletSyncProgress;
}

export interface WalletBalances {
  shielded: Record<string, bigint>;
  unshielded: Record<string, bigint>;
  dust: bigint;
  dustGeneration: DustGeneration | null;
  syncProgress: SyncProgress;
  synced: boolean;
  /** Per-coin breakdown (matches midnight-wallet-cli's WalletStateView). */
  coins: WalletCoinDetails;
  /** Per-sub-wallet sync progress as raw applied/total. */
  subProgress: SubWalletProgress;
}

export const EMPTY_COINS: WalletCoinDetails = {
  shielded: {available: [], pending: []},
  unshielded: {available: [], pending: []},
  dust: {available: [], pending: []},
};

export const EMPTY_SUB_PROGRESS: SubWalletProgress = {
  shielded: {applied: 0, total: 0},
  unshielded: {applied: 0, total: 0},
  dust: {applied: 0, total: 0},
};

export interface SyncedWallet {
  facade: WalletFacade;
  balances: WalletBalances;
  stop: () => Promise<void>;
  refresh: () => Promise<WalletBalances>;
  /** Subscribe to progressive balance updates. Returns unsubscribe function. */
  subscribe: (cb: (balances: WalletBalances) => void) => () => void;
}

// ---------------------------------------------------------------------------
// Sync state cache — SyncStateStore-backed, per wallet + network
// ---------------------------------------------------------------------------

let defaultStore: SyncStateStore | null = null;

/**
 * Resolve the sync-state store: explicit option → Node filesystem store
 * (legacy ~/.moth layout, loaded lazily so browser bundles never pull in
 * node:fs) → volatile in-memory store.
 */
export async function resolveSyncStore(explicit?: SyncStateStore): Promise<SyncStateStore> {
  if (explicit) return explicit;
  if (defaultStore) return defaultStore;
  let store: SyncStateStore;
  if (typeof process !== 'undefined' && process.versions?.node) {
    // Specifier goes through a variable so bundlers can't statically follow
    // the node:fs-backed store into browser builds.
    const specifier = './node-sync-store.js';
    const mod = await import(/* @vite-ignore */ specifier);
    store = new mod.NodeSyncStateStore();
  } else {
    store = new InMemorySyncStateStore();
  }
  defaultStore = store;
  return store;
}

function loadCachedState(
  store: SyncStateStore,
  walletName: string,
  networkId: string,
  part: WalletPart
): Promise<string | null> {
  return store.get(syncStateKey(networkId, walletName, part));
}

function saveCachedState(
  store: SyncStateStore,
  walletName: string,
  networkId: string,
  part: WalletPart,
  state: string
): Promise<void> {
  return store.put(syncStateKey(networkId, walletName, part), state);
}

// Store-based (async) — keeps the browser (IndexedDB) path working; the Node
// filesystem cache is a concrete SyncStateStore behind resolveSyncStore. v8's
// sync fs-based readWalletCacheState/pre-seed bridge is re-expressed against
// this async store in preseed.ts rather than reintroduced here.
async function evictCachedState(
  store: SyncStateStore,
  walletName: string,
  networkId: string,
  part: WalletPart
): Promise<void> {
  try {
    await store.delete(syncStateKey(networkId, walletName, part));
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------
// URL helpers
// ---------------------------------------------------------------------------

function toWsUrl(url: string): string {
  return url.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:');
}

// ---------------------------------------------------------------------------
// Wallet sync
// ---------------------------------------------------------------------------

/** Tuning for how the SDK groups sync events into synchronous WASM applies. */
export interface BatchUpdatesOptions {
  /** Max events applied per batch. Bigger = faster sync, longer main-thread blocks. */
  size?: number;
  /** Max ms to wait for a full batch before emitting a partial one. */
  timeout?: number;
  /** Min ms between consecutive batches — lets the event loop breathe. */
  spacing?: number;
}

export interface WalletSyncOptions {
  /** Where serialized sync state is cached. Defaults to the filesystem store in Node, in-memory elsewhere. */
  syncStore?: SyncStateStore;
  /**
   * Event-batching overrides. Defaults favour throughput (size 500), which is
   * right for Node CLIs; UI hosts that share a thread with rendering should
   * pass smaller batches so each synchronous WASM apply stays short.
   */
  batchUpdates?: BatchUpdatesOptions;
  /**
   * Called for each pass of the DUST fee-balancing loop, for both the fee
   * preview and the real spend — they share `computeBalancingRecipe`. The
   * converged pass carries the fee the transaction will actually pay, which is
   * otherwise observable only on chain.
   */
  onDustFeePass?: (pass: DustFeePass) => void;
  /**
   * Which shielded coin to spend first when balancing a transaction. Default
   * `smallest-first`, the SDK's own rule.
   */
  coinSelection?: CoinSelectionStrategy;
  /**
   * Called with a transaction's hash when history records it as submitted and
   * pending, or as rejected. Sync applies nothing for either, so a host that
   * re-reads history on sync progress needs this to show them.
   */
  onSubmissionVerdict?: (hash: string) => void;
}

/** The shielded wallet class, with the SDK's defaults or another coin-selection rule. */
function shieldedWalletClass(walletCfg: Parameters<typeof ShieldedWallet>[0], strategy: CoinSelectionStrategy | undefined) {
  if (strategy === undefined || strategy === 'smallest-first') return ShieldedWallet(walletCfg);
  // Mirrors ShieldedWallet(), which offers no way to change the rule.
  return CustomForkingShieldedWallet(
    {...walletCfg, chainVersionProbe: walletCfg.chainVersionProbe ?? makeIndexerChainVersionProbe(walletCfg)},
    {builder: new V1Builder().withDefaults().withCoinSelection(() => coinSelectionFor(strategy)), configuration: walletCfg},
    {
      builder: new V2Builder()
        .withDefaults()
        .withCoinSelection(() => coinSelectionFor(strategy))
        .withMigration(() => ShieldedMigration.makeCrossLedgerMigration()),
      configuration: walletCfg,
    }
  );
}

/**
 * Bring up the WalletFacade (shielded + unshielded + dust) and start syncing.
 * Takes `walletKeys` (the per-role seeds derived once at unlock — Option A, the
 * master seed is never threaded here). Pre-seed of brand-new wallets derives the
 * bundle up front (see preseed.ts) and calls this directly.
 *
 * The SDK's forking wallets run ledger-v8 below the chain's fork version and
 * ledger-v9 from it, and cross on their own; seeds are what lets them, because
 * each ledger version derives its own key objects from the same seed.
 */
/** A sub-wallet's own fraction, for the progress line. `done` wins over the
 *  counters, and 0/0 without it is a sub-wallet that has not reported yet. */
function subPct(sub: {applied: number; total: number}, done: boolean): string {
  if (done) return '100%';
  return sub.total > 0 ? `${Math.round(Math.min(1, sub.applied / sub.total) * 100)}%` : '0%';
}

export async function startWalletSync(
  keys: WalletKeys,
  network: NetworkConfig,
  onProgress?: (msg: string) => void,
  walletName?: string,
  isNewWallet?: boolean,
  /** Chain tip index at wallet creation time. Skips scanning blocks before this index on first sync. */
  birthday?: number,
  options?: WalletSyncOptions
): Promise<SyncedWallet> {
  installLogSuppression();
  await ensureWebSocket();
  const store = await resolveSyncStore(options?.syncStore);

  onProgress?.('Deriving keys...');

  const name = walletName ?? 'default';
  const cacheKey = networkStorageKey(network);
  const dustEnabled = network.dust !== false;

  // MIP-0042: verify pinned chain identity before using any saved profile state.
  if (network.genesisHash) {
    const foundHash = await new IndexerClient(network.indexerUrl).getGenesisHash();
    if (foundHash !== network.genesisHash.toLowerCase()) {
      throw new Error(
        `Indexer at ${network.indexerUrl} serves a different chain (first block ${foundHash.slice(0, 12)}…) than saved (${network.genesisHash.slice(0, 12)}…)`,
      );
    }
  }

  // Option A: the per-role seeds arrive pre-derived; the master seed was dropped at unlock.
  const keystore = createKeystore({kind: 'schnorr', secret: keys.unshielded}, network.id);

  const indexerHttpUrl = network.indexerUrl;
  const indexerWsUrl = networkIndexerWsUrl(network);
  const relayURL = new URL(
    network.submissionTransport === 'http' ? network.nodeUrl : toWsUrl(network.nodeUrl),
  );
  const prover = resolveProverConfig(network);

  // Transaction history follows the same cache lifecycle as the sub-wallet
  // states below: restore from the store so history survives restarts, sync
  // only fills in what happened since.
  const loadedHistory = await loadHistoryStorage(store, name, cacheKey, onProgress);
  const txHistoryStorage = options?.onSubmissionVerdict
    ? notifyOnSubmissionVerdicts(loadedHistory, options.onSubmissionVerdict)
    : loadedHistory;

  // Resolved once so the wallets built here, outside the facade's factories, are
  // handed the same `forks` the facade presets: where the chain hands over to
  // ledger-v9 is a fact about the chain, and every component must read one value.
  const walletCfg = WalletFacade.resolveConfiguration<DefaultConfiguration>({
    networkId: network.id,
    indexerClientConnection: {indexerHttpUrl, indexerWsUrl},
    relayURL,
    // Shared transaction history storage for all sub-wallets.
    txHistoryStorage,
    costParameters: DUST_COST_PARAMETERS,
    // A fresh DUST wallet starts at the ledger-v9 fork instead of replaying the
    // ledger-v8 DUST history: about 8x faster on preprod (29 min to under 4 for
    // a funded wallet), with an identical end state. Networks restarted DUST at
    // that fork, so no pre-fork DUST UTXO survives it; what is lost is only the
    // DUST side of pre-fork transaction history (the fee rows of a restored
    // wallet's old contract calls). A restore from a cached state, a chain
    // without the fork, or a failed timeline search starts as it would without
    // this. Shielded and unshielded still read ledger-v8.
    skipLedgerV8DustHistory: true,
    batchUpdates: {
      size: options?.batchUpdates?.size ?? 500,
      timeout: options?.batchUpdates?.timeout ?? 500,
      spacing: options?.batchUpdates?.spacing ?? 50,
    },
  });

  // --- Pre-seed: fill in whichever sub-wallet caches are missing ---
  //
  // Per-part, not all-or-nothing. This used to gate on the SHIELDED cache alone,
  // as a proxy for "this wallet has no state yet". That proxy broke exactly where
  // it mattered most: a DUST rebuild evicts the dust cache and nothing else, so
  // shielded was still present, the gate was false, and dust walked all 1.4M
  // events from genesis — 78.6 min on preprod — with a perfectly good reference
  // sitting unused. "Rebuild records" is what a user reaches for when dust looks
  // wrong, so the narrow, careful-looking operation was the slowest to recover
  // while a full indexer-change wipe was fast.
  //
  // Mixed heights are fine, and are tested rather than assumed: the sub-wallets
  // carry independent cursors, so dust can restore at the reference's height
  // while shielded and unshielded resume at tip and each catches up on its own
  // stream. Measured on preview: dust rewound to the reference (64,771) alongside
  // shielded at tip (64,982) reached fully synced in 1.0s with identical balances.
  const cached = {
    shielded: await loadCachedState(store, name, cacheKey, 'shielded'),
    unshielded: await loadCachedState(store, name, cacheKey, 'unshielded'),
    dust: dustEnabled ? await loadCachedState(store, name, cacheKey, 'dust') : 'no-dust',
  };
  // The reference wallet is what pre-seeding copies from, so it never pre-seeds
  // itself: buildEmptyRefCache syncs it from here while its own build is the
  // in-flight reference, and looking one up would await that build forever.
  // Isolated custom profiles (storageKey set) do not share built-in preseed caches.
  const missingParts: SeedablePart[] =
    name === EMPTY_REF_WALLET || network.storageKey ? [] : partsToSeed(cached);

  if (missingParts.length > 0) {
    onProgress?.('Pre-seed: looking for a reference...');
    try {
      const emptyRef = await ensureEmptyRefCache(network, onProgress, store);
      if (emptyRef) {
        // Seeding a wallet past its own history would hide funds, so a part is only
        // seeded when that is impossible: a birthday at or after the reference height
        // proves it for every part; without one, the indexer can prove it for dust
        // alone (see preSeedPlan). Shielded and unshielded then scan from genesis,
        // which is quick, while dust — the hour — starts at the reference.
        let dustHistory = null;
        if (!birthdayAdmits(birthday, emptyRef.height) && missingParts.includes('dust')) {
          onProgress?.('Pre-seed: checking for DUST history before the reference...');
          dustHistory = await dustHistoryBefore(
            new IndexerClient(indexerHttpUrl),
            indexerHttpUrl,
            dustAddressForSeed(keys.dust, network.id),
            emptyRef.height
          );
        }
        const plan = preSeedPlan({missing: missingParts, birthday, referenceHeight: emptyRef.height, dustHistory});
        if (plan.kind === 'none') {
          onProgress?.(`Pre-seed: ${plan.reason}`);
        } else {
          const preSeeded = preSeedNewWallet(keys, network.id, emptyRef);
          if (preSeeded) {
            const allowed: SeedablePart[] = plan.kind === 'all' ? plan.parts : ['dust'];
            // Only where absent: a cached part is at least as far along as the
            // reference, and after a DUST rebuild the others must be left alone.
            const seeded: string[] = [];
            if (allowed.includes('shielded') && !cached.shielded) {
              await saveCachedState(store, name, network.id, 'shielded', preSeeded.shielded);
              seeded.push('shielded');
            }
            if (allowed.includes('unshielded') && !cached.unshielded) {
              await saveCachedState(store, name, network.id, 'unshielded', preSeeded.unshielded);
              seeded.push('unshielded');
            }
            if (allowed.includes('dust') && !cached.dust && preSeeded.dust) {
              await saveCachedState(store, name, network.id, 'dust', preSeeded.dust);
              seeded.push('dust');
            }
            onProgress?.(
              seeded.length > 0
                ? `Pre-seed complete — ${seeded.join(' + ')} at chain tip${plan.kind === 'dust-only' ? ' (no DUST history before the reference; shielded and unshielded scan from genesis)' : ''}`
                : 'Pre-seed: nothing to seed, every sub-wallet already cached'
            );
          }
        }
      }
    } catch (err) {
      onProgress?.(`Pre-seed failed, will sync from genesis: ${err}`);
    }
  }

  // A restored snapshot carries no key material and sits on whichever variant
  // wrote it; facade.start() below hands it both ledger versions' keys from the
  // seeds. A fresh wallet asks the chain which side to begin on.

  // --- Shielded wallet: try restore from cache ---
  onProgress?.('Starting shielded wallet...');
  const Shielded = shieldedWalletClass(walletCfg, options?.coinSelection);
  let shieldedWallet: ShieldedWallet | undefined;
  let restoredFromCache = false;
  const savedShielded = await loadCachedState(store, name, cacheKey, 'shielded');
  if (savedShielded) {
    try {
      onProgress?.('Restoring shielded state from cache...');
      shieldedWallet = Shielded.restore(savedShielded);
      restoredFromCache = true;
    } catch {
      onProgress?.('Shielded cache corrupted, syncing from genesis...');
      await evictCachedState(store, name, cacheKey, 'shielded');
    }
  }
  shieldedWallet ??= await Shielded.startWithSeed(keys.shielded);

  // --- Unshielded wallet: try restore from cache ---
  onProgress?.('Starting unshielded wallet...');
  const Unshielded = UnshieldedWallet(walletCfg);
  let unshieldedWallet: UnshieldedWallet | undefined;
  const savedUnshielded = await loadCachedState(store, name, cacheKey, 'unshielded');
  if (savedUnshielded) {
    try {
      onProgress?.('Restoring unshielded state from cache...');
      unshieldedWallet = Unshielded.restore(savedUnshielded);
    } catch {
      onProgress?.('Unshielded cache corrupted, syncing from genesis...');
      await evictCachedState(store, name, cacheKey, 'unshielded');
    }
  }
  if (!unshieldedWallet) {
    unshieldedWallet = await Unshielded.startWithPublicKey(PublicKey.fromKeyStore(keystore));
  }

  // --- Dust wallet: try restore from cache ---
  onProgress?.('Starting dust wallet...');
  // Where the running projections pass has got to; null until one reports.
  const dustPosition = new Rx.BehaviorSubject<DustPassPosition | null>(null);
  let dustWallet: MothDustWallet | ReturnType<typeof createNoDustWallet> | undefined;
  if (!dustEnabled) {
    dustWallet = createNoDustWallet(walletCfg, keys.dust);
  } else {
    // The SDK's dust wallet, but with moth's fee-balancing loop, which pays from the
    // largest coin first and reports each pass to the fee log
    // (sync/dust-transacting.ts, sync/dust-coin-selection.ts).
    const Dust = TerminatingDustWallet(walletCfg, {
      onPass: options?.onDustFeePass,
      onProjectionsPosition: (position) => dustPosition.next(position),
    });
    const savedDust = await loadCachedState(store, name, cacheKey, 'dust');
    if (savedDust) {
      try {
        onProgress?.('Restoring dust state from cache...');
        dustWallet = Dust.restore(savedDust);
      } catch {
        onProgress?.('Dust cache corrupted, syncing from genesis...');
        await evictCachedState(store, name, cacheKey, 'dust');
      }
    }
    // DUST generation parameters default to the ledger's initial ones.
    dustWallet ??= await Dust.startWithSeed(keys.dust);
  }

  if (restoredFromCache) {
    onProgress?.('Sync state restored from cache — catching up...');
  }

  // --- WalletFacade ---
  onProgress?.('Initializing wallet facade...');
  const savedLifecycle = await loadCachedState(store, name, cacheKey, 'pending');
  const facade = await WalletFacade.init({
    configuration: walletCfg,
    // The SDK defaults to a proof server. Supply the service explicitly so WASM
    // mode, and the browser's in-worker prover, route by protocol version too.
    provingService: (cfg) => createWalletProvingService(prover, cfg.forks),
    // HTTP relay profiles submit over HTTP with MIP-0042 outcome semantics;
    // Substrate WS profiles resolve at 'Submitted' so sends don't block on finalization.
    submissionService: (cfg) =>
      network.submissionTransport === 'http'
        ? makeHttpSubmissionService(network.nodeUrl)
        : makeSubmittedOnlySubmissionService(cfg.relayURL),
    // Seeded with the records the last session saved, so the coins its
    // transactions booked are released if they failed while it was down.
    transactionLifecycleService: (cfg, {clock}) =>
      makeTransactionLifecycleService(savedLifecycle, lifecycleTransactionTraits(cfg.forks.v9), cfg, clock),
    shielded: () => shieldedWallet!,
    unshielded: () => unshieldedWallet!,
    dust: () => dustWallet as MothDustWallet,
  });

  await facade.start(keys);
  onProgress?.('Syncing with network...');

  // Subscribe to progressive state updates — don't block on full sync.
  // Emit partial balances immediately so the UI shows shielded/unshielded
  // balances as soon as those sub-wallets are ready, while dust keeps scanning.
  const emptySyncProgress: SyncProgress = {
    percentage: 0,
    etaSeconds: null,
    slowest: null,
    shieldedSynced: false,
    unshieldedSynced: false,
    dustSynced: false,
  };
  let latestBalances: WalletBalances = {
    shielded: {},
    unshielded: {},
    dust: 0n,
    dustGeneration: null,
    syncProgress: emptySyncProgress,
    synced: false,
    coins: EMPTY_COINS,
    subProgress: EMPTY_SUB_PROGRESS,
  };
  let emissionCount = 0;
  const subscribers: Array<(b: WalletBalances) => void> = [];
  const syncStartTime = Date.now();
  let lastProgressPct = 0;
  const progressBaseline: ProgressBaseline = {value: null};

  let hasSavedCache = false;
  let lastCacheSaveTime = 0;
  // The pass position rides along so a hop is shown even when no state changed.
  const subscription = Rx.combineLatest([facade.state(), dustPosition])
    .pipe(Rx.auditTime(1000))
    .subscribe({
      next: ([s, position]: [FacadeState, DustPassPosition | null]) => {
        emissionCount++;
        // Captured before lastProgressPct is overwritten below; comparing against
        // the updated value made the percent-change branch always false.
        const prevPct = Math.round(lastProgressPct * 100);
        const balances = extractBalancesPartial(s, syncStartTime, lastProgressPct, progressBaseline, latestBalances, position);
        latestBalances = balances;
        lastProgressPct = balances.syncProgress.percentage;

        const nightTotal = (balances.unshielded[NIGHT_TOKEN_ID] ?? 0n) + (balances.shielded[NIGHT_TOKEN_ID] ?? 0n);
        const pct = Math.round(balances.syncProgress.percentage * 100);
        const eta = balances.syncProgress.etaSeconds;
        const etaStr = eta !== null ? formatEta(eta) : '';
        const slowest = balances.syncProgress.slowest;
        const slowestLabel = slowest ? ` (waiting on ${slowest})` : '';

        if (
          emissionCount % 50 === 0 ||
          emissionCount <= 3 ||
          balances.synced ||
          pct !== prevPct
        ) {
          // DUST is denominated in SPECKS (10^15 per DUST); NIGHT in STARS
          // (10^6). formatNight was being applied to both, so every DUST figure
          // ever logged was wrong by a factor of 10^9 — and plausibly wrong,
          // which is worse. formatDustBalance has existed and been exported the
          // whole time; this line simply predates it.
          //
          // The progress line names the sub-wallet the estimate waits on, and
          // keeps balances off it: "syncing 27% — NIGHT: 8378" read as "NIGHT is
          // 27% synced". Balances belong on the synced line, once.
          onProgress?.(
            balances.synced
              ? `● synced — NIGHT: ${formatNight(nightTotal)}, DUST: ${formatDustBalance(balances.dust)}`
              : `○ syncing ${pct}%${slowestLabel} — shielded ${subPct(balances.subProgress.shielded, balances.syncProgress.shieldedSynced)}, unshielded ${subPct(balances.subProgress.unshielded, balances.syncProgress.unshieldedSynced)}, dust ${subPct(balances.subProgress.dust, balances.syncProgress.dustSynced)}${etaStr ? ` (${etaStr} remaining)` : ''}`
          );
        }

        for (const cb of subscribers) {
          try {
            cb(balances);
          } catch {
            /* subscriber error */
          }
        }

        // Save sync cache every 60s so progress survives ctrl-C / crashes
        const cacheNow = Date.now();
        if (cacheNow - lastCacheSaveTime > 60_000) {
          lastCacheSaveTime = cacheNow;
          saveCache(store, facade, txHistoryStorage, name, cacheKey).catch(() => {});
        }

        if (balances.synced && !hasSavedCache) {
          hasSavedCache = true;
          saveCache(store, facade, txHistoryStorage, name, cacheKey).catch(() => {});
        }
      },
      error: (err: any) => {
        onProgress?.(`Sync error: ${err}`);
      },
    });

  // Wait briefly for the first emission so we have something to return.
  const first = await firstEmission(facade.state(), 5_000);
  if (first) latestBalances = extractBalancesPartial(first);

  const refresh = async (): Promise<WalletBalances> => {
    return latestBalances;
  };

  const subscribe = (cb: (b: WalletBalances) => void): (() => void) => {
    subscribers.push(cb);
    // Emit current state immediately
    cb(latestBalances);
    return () => {
      const idx = subscribers.indexOf(cb);
      if (idx >= 0) subscribers.splice(idx, 1);
    };
  };

  const stop = async () => {
    subscription.unsubscribe();
    dustPosition.complete();
    await saveCache(store, facade, txHistoryStorage, name, cacheKey).catch(() => {});
    await facade.stop().catch(() => {});
  };

  // `balances` is exposed as a getter so callers (notably the daemon's
  // `getBalances`) always read the live snapshot. A plain property
  // would freeze the reference at the moment startWalletSync returned —
  // every subsequent sync update reassigns `latestBalances` to a new
  // object, so a snapshotted property would never reflect any of them.
  return {
    facade,
    get balances(): WalletBalances {
      return latestBalances;
    },
    stop,
    refresh,
    subscribe,
  };
}

/**
 * The first value an observable emits, or undefined after `timeoutMs` without one.
 *
 * The facade's state replays its current value synchronously on subscribe, so a
 * hand-rolled subscription whose handler reaches back for the subscription it is
 * created by trips over its own `const` before it is initialized. firstValueFrom
 * owns the subscription itself and needs no such reference.
 */
export async function firstEmission<T>(source: Rx.Observable<T>, timeoutMs: number): Promise<T | undefined> {
  return Rx.firstValueFrom(
    source.pipe(
      Rx.timeout(timeoutMs),
      Rx.catchError(() => Rx.EMPTY),
    ),
    {defaultValue: undefined},
  );
}

/**
 * Restore the shared transaction history storage from its cached serialization,
 * mirroring the sub-wallet restore path: use the cache when it decodes, evict
 * and start empty when it doesn't (sync rebuilds it from the indexer).
 */
async function loadHistoryStorage(
  store: SyncStateStore,
  walletName: string,
  networkId: string,
  onProgress?: (msg: string) => void
) {
  const saved = await loadCachedState(store, walletName, networkId, 'history');
  if (saved) {
    try {
      onProgress?.('Restoring transaction history from cache...');
      return InMemoryTransactionHistoryStorage.restore(saved, WalletEntrySchema, mergeWalletEntries);
    } catch {
      onProgress?.('Transaction history cache corrupted, rebuilding from sync...');
      await evictCachedState(store, walletName, networkId, 'history');
    }
  }
  return new InMemoryTransactionHistoryStorage(WalletEntrySchema, mergeWalletEntries);
}

async function saveCache(
  store: SyncStateStore,
  facade: WalletFacade,
  history: {serialize(): Promise<string>},
  walletName: string,
  networkId: string
): Promise<void> {
  try {
    const [sh, un, du, hi, lc] = await Promise.all([
      facade.shielded.serializeState().catch(() => null),
      facade.unshielded.serializeState().catch(() => null),
      facade.dust.serializeState().catch(() => null),
      history.serialize().catch(() => null),
      facade.transactionLifecycleService.serializeState().catch(() => null),
    ]).catch(() => [null, null, null, null, null]);
    if (sh) await saveCachedState(store, walletName, networkId, 'shielded', sh);
    if (un) await saveCachedState(store, walletName, networkId, 'unshielded', un);
    if (du) await saveCachedState(store, walletName, networkId, 'dust', du);
    if (hi) await saveCachedState(store, walletName, networkId, 'history', hi);
    if (lc) await saveCachedState(store, walletName, networkId, 'pending', lc);
  } catch {
    /* best effort */
  }
}

/**
 * Where a sync session started, for the ETA.
 *
 * A resumed sync begins part-way through — dust restores from cache constantly —
 * and an estimate built from cumulative percentage over session elapsed reads
 * that as an impossibly fast rate. Held per session rather than per module: the
 * daemon and TUI sync several wallets in one process, and a shared baseline
 * would give each of them the others' starting point.
 */
export interface ProgressBaseline {
  value: {fraction: number; elapsedMs: number} | null;
}

/** Exported for tests. */
export function extractBalancesPartial(
  state: FacadeState,
  syncStartTime = 0,
  prevPct = 0,
  baseline?: ProgressBaseline,
  /**
   * The last snapshot, carried forward where this emission says nothing.
   *
   * A facade emission is not always a complete picture: a sub-wallet's slice can
   * be absent or throw mid-read, and treating that as "zero of everything" made
   * the TUI alternate about once a second between the real figures and
   * `synced · 0 / 0` with no balance. Progress does not go backwards inside a
   * session, so the previous value is a better answer than a default.
   */
  previous?: WalletBalances,
  /** Where the running DUST projections pass has got to, shown until the wallet reports a total. */
  dustPosition: DustPassPosition | null = null,
): WalletBalances {
  let shielded: Record<string, bigint> = {};
  let unshielded: Record<string, bigint> = {};
  let dust = 0n;
  let dustGeneration: DustGeneration | null = null;
  let synced = false;

  // Per-sub-wallet sync status
  let shieldedSynced = false;
  let unshieldedSynced = false;
  let dustSynced = false;

  // Per-coin breakdown
  const coins: WalletCoinDetails = {
    shielded: {available: [], pending: []},
    unshielded: {available: [], pending: []},
    dust: {available: [], pending: []},
  };

  // Whether each coin list was actually read from this emission. An unread list
  // is a gap to carry over; a read one that is empty may be real.
  const coinsRead = {shielded: false, unshielded: false, dust: false};

  // Per-sub-wallet raw sync progress (applied/total)
  const subProgress: SubWalletProgress = {
    shielded: {applied: 0, total: 0},
    unshielded: {applied: 0, total: 0},
    dust: {applied: 0, total: 0},
  };

  try {
    synced = state.isSynced === true;
  } catch {
    /* */
  }

  // Coins and progress read separately: they come from different parts of the
  // emission, and a throw in the coin loop used to skip the progress assignment
  // below it, leaving {applied: 0, total: 0} — which `fraction()` reads as
  // COMPLETE, so a mid-sync wallet rendered as "synced · 0 / 0".
  try {
    const sb = state.shielded?.balances;
    if (sb && typeof sb === 'object') shielded = sb as Record<string, bigint>;
    // Kept whole: the nonce and Merkle index are what spending a coin needs, and
    // nothing outside the wallet can reconstruct them. The SDK leaves coins booked
    // by a pending transaction out of availableCoins.
    for (const c of state.shielded?.availableCoins ?? []) coins.shielded.available.push(shieldedCoinInfo(c));
    for (const c of state.shielded?.pendingCoins ?? []) coins.shielded.pending.push(shieldedCoinInfo(c));
    coinsRead.shielded = Array.isArray(state.shielded?.availableCoins);
  } catch {
    /* shielded coins not ready */
  }

  try {
    // Sub-progress — v4 SDK exposes a SyncProgress on `progress`. The abstractions package
    // defines: appliedIndex, highestRelevantWalletIndex, highestIndex, highestRelevantIndex.
    const sp = state.shielded?.progress;
    const shApplied = sp?.appliedIndex ?? 0n;
    const shTotal = sp?.highestRelevantWalletIndex ?? 0n;
    subProgress.shielded = {applied: Number(shApplied), total: Number(shTotal)};
    if (typeof sp?.isStrictlyComplete === 'function') {
      shieldedSynced = sp.isStrictlyComplete();
    } else if (shTotal > 0n && shApplied >= shTotal) {
      shieldedSynced = true;
    }
  } catch {
    /* shielded not ready */
  }

  try {
    const ub = state.unshielded?.balances;
    // Clone: we fold booked (pending) inputs into the displayed balance below
    // and must not mutate the SDK's own state object.
    if (ub && typeof ub === 'object') unshielded = { ...(ub as Record<string, bigint>) };
    // Per-coin breakdown
    for (const c of state.unshielded?.availableCoins ?? []) {
      coins.unshielded.available.push({
        value: c.utxo?.value ?? 0n,
        type: c.utxo?.type ?? '',
        registeredForDustGeneration: c.meta?.registeredForDustGeneration === true,
        ctimeMs: c.meta?.ctime ? c.meta.ctime.getTime() : null,
      });
    }
    for (const c of state.unshielded?.pendingCoins ?? []) {
      const value = c.utxo?.value ?? 0n;
      const type = c.utxo?.type ?? '';
      coins.unshielded.pending.push({
        value,
        type,
        registeredForDustGeneration: c.meta?.registeredForDustGeneration === true,
        ctimeMs: c.meta?.ctime ? c.meta.ctime.getTime() : null,
      });
      // Count booked inputs toward the displayed balance. A send or DUST
      // registration reserves its own NIGHT UTxOs (moved available→pending)
      // while the transaction is in flight, then they settle back to the
      // wallet on apply — so leaving them out flashes the balance down to zero
      // mid-registration. Unshielded pending holds ONLY these booked inputs,
      // never incoming coins, so this can't over-count receipts.
      unshielded[type] = (unshielded[type] ?? 0n) + value;
    }
    coinsRead.unshielded = Array.isArray(state.unshielded?.availableCoins);
    // v4 SDK unshielded SyncProgress: { appliedId, highestTransactionId, isConnected }
    const up = state.unshielded?.progress;
    const unApplied = up?.appliedId ?? 0n;
    const unTotal = up?.highestTransactionId ?? 0n;
    subProgress.unshielded = {applied: Number(unApplied), total: Number(unTotal)};
    if (typeof up?.isStrictlyComplete === 'function') {
      unshieldedSynced = up.isStrictlyComplete();
    } else if (unTotal > 0n && unApplied >= unTotal) {
      unshieldedSynced = true;
    } else if (synced) {
      unshieldedSynced = true;
    }
  } catch {
    /* unshielded not ready */
  }

  try {
    const d = state.dust?.balance?.(new Date());
    if (typeof d === 'bigint') dust = d;
    // Dust sub-wallet synced check
    if (synced) dustSynced = true;
    // Per-coin breakdown — dust coins carry max-cap + dtime
    for (const c of state.dust?.availableCoins ?? []) {
      coins.dust.available.push({
        generatedNow: c.generatedNow ?? 0n,
        maxCap: c.maxCap ?? 0n,
        rate: c.rate ?? 0n,
        maxCapReachedAt: c.maxCapReachedAt instanceof Date ? c.maxCapReachedAt : new Date(c.maxCapReachedAt ?? 0),
        dtime: c.dtime ? (c.dtime instanceof Date ? c.dtime : new Date(c.dtime)) : null,
      });
    }
    for (const c of state.dust?.pendingCoins ?? []) {
      coins.dust.pending.push({
        generatedNow: c.generatedNow ?? 0n,
        maxCap: c.maxCap ?? 0n,
        rate: c.rate ?? 0n,
        maxCapReachedAt: c.maxCapReachedAt instanceof Date ? c.maxCapReachedAt : new Date(c.maxCapReachedAt ?? 0),
        dtime: c.dtime ? (c.dtime instanceof Date ? c.dtime : new Date(c.dtime)) : null,
      });
    }
    coinsRead.dust = Array.isArray(state.dust?.availableCoins);
    // Booked fee inputs count toward the displayed balance for the same reason
    // booked NIGHT inputs do above; see spendableDust.
    dust = spendableDust(dust, coins.dust.pending);
    // v4 SDK dust SyncProgress shares the abstractions shape with shielded
    const dp = state.dust?.progress;
    const duApplied = dp?.appliedIndex ?? 0n;
    const duTotal = dp?.highestRelevantWalletIndex ?? 0n;
    subProgress.dust = dustProgressFor({applied: Number(duApplied), total: Number(duTotal)}, dustPosition);
    if (typeof dp?.isStrictlyComplete === 'function') {
      dustSynced = dp.isStrictlyComplete();
    } else if (duTotal > 0n && duApplied >= duTotal) {
      dustSynced = true;
    } else if (synced) {
      dustSynced = true;
    }
  } catch {
    /* dust not ready */
  }

  // Carry forward progress this emission did not report. Progress within a
  // session only moves forward, so a part that reported 498,519/498,519 a second
  // ago has not become 0/0 — the emission simply said nothing about it. Applied
  // per part, because emissions are routinely partial in exactly this way, and
  // before the overall figure is taken, so the percentage never sees the gap.
  if (previous) {
    const carried = new Set<SubWallet>();
    for (const part of ['shielded', 'unshielded', 'dust'] as const) {
      const now = subProgress[part];
      const before = previous.subProgress[part];
      if (now.total === 0 && before.total > 0) {
        subProgress[part] = before;
        carried.add(part);
      } else if (now.applied === 0 && before.applied > now.applied && now.total === before.total) {
        subProgress[part] = {applied: before.applied, total: now.total};
        carried.add(part);
      }
    }
    // An emission that said nothing about a part's progress has no verdict on
    // it either: a connected 0/0 reads as strictly complete.
    if (carried.has('shielded')) shieldedSynced = false;
    if (carried.has('unshielded')) unshieldedSynced = false;
    if (carried.has('dust')) dustSynced = false;
    // A sub-wallet that was strictly complete does not stop being complete. Held
    // before the overall figure, which no longer counts an unconfirmed 0/0 as done:
    // a dropped connection would otherwise read an empty wallet's side as 0%.
    shieldedSynced = shieldedSynced || previous.syncProgress.shieldedSynced;
    unshieldedSynced = unshieldedSynced || previous.syncProgress.unshieldedSynced;
    dustSynced = dustSynced || previous.syncProgress.dustSynced;
  }

  // Overall progress: the slowest sub-wallet, clamped below 100% until actually
  // synced. Arithmetic lives in ./progress.ts so it is unit-testable without WASM.
  const {percentage, etaSeconds, slowest, slowestFraction} = overallSyncProgress({
    shielded: subProgress.shielded,
    unshielded: subProgress.unshielded,
    dust: subProgress.dust,
    shieldedSynced,
    unshieldedSynced,
    dustSynced,
    synced,
    elapsedMs: syncStartTime > 0 ? Date.now() - syncStartTime : 0,
    baseline: baseline?.value ?? undefined,
  });

  // percentage/etaSeconds already account for `synced` (see overallSyncProgress);
  // this only reconciles the per-sub-wallet flags with the facade's own verdict.
  if (synced) {
    shieldedSynced = true;
    unshieldedSynced = true;
    dustSynced = true;
  }

  // Booked inputs count as registered NIGHT here for the same reason they count
  // toward the balance above; summarizeDustGeneration explains the rest.
  try {
    const params = initialDustParameters(state.activeProtocolVersion);
    const registeredNight = [...state.unshielded.availableCoins, ...state.unshielded.pendingCoins]
      .filter((c) => c.utxo?.type === NIGHT_TOKEN_ID && c.meta?.registeredForDustGeneration === true)
      .map((c) => ({value: c.utxo?.value ?? 0n, ctime: c.meta?.ctime ?? null}));
    const dustCoins = [...state.dust.availableCoins, ...state.dust.pendingCoins].map((c) => ({
      maxCap: c.maxCap,
      dtime: c.dtime ?? null,
      generatedNow: c.generatedNow,
    }));
    dustGeneration = summarizeDustGeneration({
      balance: dust,
      registeredNight,
      dustCoins,
      params,
      now: new Date(),
    });
  } catch {
    /* dust generation info not available */
  }

  // Carry forward the rest of what this emission did not report, for the same
  // reason as the progress above.
  if (previous) {
    // Same reasoning for the balances themselves: an empty map here means this
    // emission carried none, not that the wallet was emptied.
    if (Object.keys(shielded).length === 0 && Object.keys(previous.shielded).length > 0) shielded = previous.shielded;
    if (Object.keys(unshielded).length === 0 && Object.keys(previous.unshielded).length > 0) unshielded = previous.unshielded;
    if (dust === 0n && previous.dust > 0n) dust = previous.dust;
    coins.shielded = carryCoins(coins.shielded, previous.coins.shielded, coinsRead.shielded);
    coins.unshielded = carryCoins(coins.unshielded, previous.coins.unshielded, coinsRead.unshielded);
    coins.dust = carryCoins(coins.dust, previous.coins.dust, coinsRead.dust);
  }

  // First usable sample is the session's starting point. Captured after the
  // fraction is known and only once, so the rate below is measured over work
  // this session actually did. It is the slowest sub-wallet's, as the ETA is.
  if (baseline && baseline.value === null && !synced && slowestFraction > 0 && slowestFraction < 0.995) {
    baseline.value = {fraction: slowestFraction, elapsedMs: syncStartTime > 0 ? Date.now() - syncStartTime : 0};
  }

  const syncProgress: SyncProgress = {percentage, etaSeconds, slowest, shieldedSynced, unshieldedSynced, dustSynced};
  return {shielded, unshielded, dust, dustGeneration, syncProgress, synced, coins, subProgress};
}

/**
 * One sub-wallet's coin list after an emission, given the last one.
 *
 * Not read at all (slice missing, or it threw first) is a gap, whatever the last
 * list held, pending-only included. Read but empty right after a list with
 * spendable coins is also treated as a gap, since emissions do that mid-read.
 * After a pending-only list it is not: that is what a confirmed sweep of the last
 * coin looks like, and carrying it would leave a landed transaction "in flight".
 * All pending and none available is news, not a gap, so it is kept as read.
 */
function carryCoins<T>(
  now: {available: T[]; pending: T[]},
  before: {available: T[]; pending: T[]},
  read: boolean,
): {available: T[]; pending: T[]} {
  if (!read) return before.available.length > 0 || before.pending.length > 0 ? before : now;
  if (now.available.length === 0 && now.pending.length === 0 && before.available.length > 0) return before;
  return now;
}

function extractBalances(state: FacadeState): WalletBalances {
  const partial = extractBalancesPartial(state);
  return {
    ...partial,
    synced: true,
    syncProgress: {percentage: 1, etaSeconds: 0, slowest: null, shieldedSynced: true, unshieldedSynced: true, dustSynced: true},
  };
}

function formatEta(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m < 60) return `${m}m ${s}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

/**
 * Clear cached sync state for a wallet on a specific network.
 * Useful after a devnet genesis reset or corrupted state.
 */
export async function clearSyncCache(walletName: string, networkId: string, store?: SyncStateStore): Promise<void> {
  const resolved = await resolveSyncStore(store);
  await evictCachedState(resolved, walletName, networkId, 'shielded');
  await evictCachedState(resolved, walletName, networkId, 'unshielded');
  await evictCachedState(resolved, walletName, networkId, 'dust');
  await evictCachedState(resolved, walletName, networkId, 'history');
  await evictCachedState(resolved, walletName, networkId, 'pending');
}

/**
 * Remove every artifact a wallet leaves behind so re-creating a wallet under
 * the same name never silently inherits stale state from a previous seed:
 *   - the serialized sync state held in the SyncStateStore (the `.dat` entries;
 *     IndexedDB in the extension, the fs-backed store under the daemon/CLI/TUI),
 *     cleared via clearSyncCache so this works in the browser too; and
 *   - on node only, the per-wallet `~/.moth/sync/<network>/<name>/` directory
 *     and the matching daemon `.sock` file, which live outside the store.
 *
 * Best-effort: missing artifacts are ignored. The node-only fs work is behind a
 * dynamic import so this module keeps its "no static node:* imports" invariant
 * (see the file header) and stays browser-bundleable.
 */
export async function removeWalletSyncArtifacts(
  walletName: string,
  networkId: string,
  store?: SyncStateStore,
): Promise<void> {
  // Store-backed state — browser-safe, and on node this unlinks the .dat files.
  await clearSyncCache(walletName, networkId, store);

  // The daemon/CLI also leave a directory + socket on disk that the store
  // abstraction does not own. Skip entirely outside node (e.g. the extension).
  if (typeof process === 'undefined' || !process.versions?.node) return;
  try {
    const {rmSync, unlinkSync} = await import(/* @vite-ignore */ 'node:fs');
    const {join} = await import(/* @vite-ignore */ 'node:path');
    // Same root as the daemon's socket path (daemon/index.ts). Through a variable
    // for the same reason as node-sync-store below: home.ts imports node:os.
    const homeSpecifier = '../storage/home.js';
    const {mothHome} = await import(/* @vite-ignore */ homeSpecifier);
    const cacheBase = join(mothHome(), 'sync');
    try {
      rmSync(join(cacheBase, networkId, walletName), {recursive: true, force: true});
    } catch {
      /* directory absent or already gone */
    }
    try {
      unlinkSync(join(cacheBase, networkId, `${walletName}.sock`));
    } catch {
      /* socket absent or already cleaned by the daemon's shutdown */
    }
  } catch {
    /* node fs/path/os unavailable — nothing on disk to clean */
  }
}

/**
 * Clear ONLY the shielded sub-wallet's cached state. The next sync start rescans
 * shielded coins from the chain and keeps DUST, which is far slower to rebuild.
 * The repair for a stale shielded view, e.g. a cursor left pointing at a renumbered
 * event ("values inserted non-linearly into zswap commitment tree"), which retrying
 * replays forever.
 */
export async function clearShieldedSyncCache(
  walletName: string,
  networkId: string,
  store?: SyncStateStore
): Promise<void> {
  const resolved = await resolveSyncStore(store);
  await evictCachedState(resolved, walletName, networkId, 'shielded');
}

/**
 * Clear ONLY the dust sub-wallet's cached state, keeping the (much larger)
 * shielded/unshielded caches. The next sync start rebuilds the dust view from
 * the chain — the targeted repair for a dust view that stopped ingesting
 * generation records for newer NIGHT UTXOs.
 */
export async function clearDustSyncCache(
  walletName: string,
  networkId: string,
  store?: SyncStateStore
): Promise<void> {
  const resolved = await resolveSyncStore(store);
  await evictCachedState(resolved, walletName, networkId, 'dust');
}
