// Runs ONLY inside the offscreen document. This is the single place the wallet
// SDK + ledger WASM are touched: wallet CRUD, keystore unlock, the sync engine,
// and transaction building/submission. The service worker reaches everything
// here over the offscreen messaging channel.

import { shieldedCoinRows } from '@shieldedtech/moth-wallet/wallet/shielded-coins';
import { networkStorageKey } from '@shieldedtech/moth-wallet/types/network';
import { encodeBigintJson } from '../messaging/bigint-json';
import { sameEndpoints } from '../messaging/network-endpoints';
import { relayRetry, setRelayUrl } from './relay-socket';
import { installBundledReference, hasBundledReference } from './bundled-preseed';
import { requestMeter, type MeterSnapshot } from './request-meter';
import {
  createMothBrowser,
  startWalletSync,
  buildTransferTransaction,
  estimateTransferFee as coreEstimateTransferFee,
  balanceTransaction as coreBalanceTransaction,
  summarizeConnectorTransaction,
  buildSwapIntent,
  buildDustRegistration,
  buildDustDeregistration,
  submitFinalizedTransaction,
  transactionHashOf,
  activeProtocolVersion,
  protocolStatus as coreProtocolStatus,
  deriveShieldedPublicKeys,
  deriveWalletKeys,
  clearSyncCache,
  clearDustSyncCache,
  clearShieldedSyncCache,
  clearEmptyRefCache,
  warmEmptyRefCache,
  preseedReferenceStatus,
  DustRegistrationNotYetError,
  type WarmProgress,
  signMessage,
  deriveAppSecret as coreDeriveAppSecret,
  deriveActivity,
  IdbSyncStateStore,
  createProvingProvider,
  ensureProverReady,
  resolveProverConfig,
  setWasmProvingProviderFactory,
  EMPTY_COINS,
  type SyncedWallet,
  type NetworkConfig,
  type WalletBalances,
  type WalletKeys,
  type SendRequest,
  type SwapInput,
  type SignEncoding,
  type SignedMessage,
  submitWithHealthTracking,
  dustSpendHealthTracker,
  diagnoseSubmissionFailure,
} from '@shieldedtech/moth-browser';
import { deriveAllAddressesFromSeed } from '@shieldedtech/moth-wallet/wallet/address';
// The accounts module is storage-only — no Lucid, no WASM — so it is safe to
// import for real here rather than lazily.
import {
  addDerivedCardanoAccount,
  importCardanoAccount,
  listCardanoAccounts,
  removeCardanoAccount,
  renameCardanoAccount,
  resolveCardanoAccountKey,
  setActiveCardanoAccount,
  type CardanoAccountList,
} from '@shieldedtech/moth-wallet/cardano/accounts';
import type { HistoryEntry } from '@midnightntwrk/dapp-connector-api';
import { serializeBalances } from '../messaging/balances-json';
import { serializeActivity } from '../messaging/activity-json';
import { caughtUpThisSession, waitForSyncedBalances } from './wait-synced';
import { createProofPool, type ProofPool } from './proof-pool';
import { dustHealKey } from './dust-heal';
import { logDustFeeEstimate, logDustFeePass } from './dust-fee-log';
import { estimateUnlessInFlight } from './fee-estimate';
import { NIGHT_TOKEN_ID } from '@shieldedtech/moth-wallet/types/tokens';
import type { FeeEstimate, NightCoinRow } from '../messaging/protocol';
import {
  connectorSubmission,
  forgetSubmissions,
  loadSubmissions,
  mergeSubmissions,
  recordSubmission,
  withoutUnsentRejections,
  submissionsKey,
  type PreparedSubmission,
  type SubmittedTx,
} from './submissions';
import type {
  TransferRequestDTO,
  SwapInputDTO,
  UnlockedWallet,
  ProvingKeyMaterialDTO,
  TxSummaryDTO,
  ProtocolStatusDTO,
} from './messaging';
import type { DustNotYet } from '../messaging/protocol';
import type { HostEvent, HostEventData } from './worker-rpc';

const SYNC_WAIT_MS = 60_000;

// Local (WASM) proving runs on the proof-worker pool so a transaction's proofs overlap
// (see proof-pool.ts). Installed synchronously; the worker module loads lazily because
// a `?worker` import cannot resolve under `wxt dev`, which keeps the in-thread prover.
if (!import.meta.env.DEV) {
  const pool: Promise<ProofPool> = import('./proof-worker?worker').then(({ default: ProofWorker }) =>
    createProofPool({
      spawn: () => new ProofWorker({ name: 'moth-proof-worker' }),
      // Also to the timings log, which shows only stage changes otherwise: a
      // proof stuck after "tx: proving" then says which key or step it is on.
      log: (line) => {
        console.info(line);
        emit('os/eventProofLog', line);
      },
    }),
  );
  setWasmProvingProviderFactory((keyMaterial, zkir) => ({
    check: async (preimage, keyLocation) => (await pool).provider(keyMaterial, zkir).check(preimage, keyLocation),
    prove: async (preimage, keyLocation, overwriteBindingInput) =>
      (await pool).provider(keyMaterial, zkir).prove(preimage, keyLocation, overwriteBindingInput),
  }));
}

// Events (balances / sync progress / tx stage) reach the SW through an injected
// emitter: the production worker entry wires it to postMessage; the dev inline
// fallback wires it to the offscreen messaging channel. Defaults to a no-op so a
// stray emission before wiring can't throw.
export type HostEmit = <E extends HostEvent>(event: E, data: HostEventData[E]) => void;
let emit: HostEmit = () => {};
export function setHostEmit(fn: HostEmit): void {
  emit = fn;
}

// In the dedicated worker (no `document`) sync runs at the SDK's full-throughput
// defaults (500/500/50 — see wallet-sync.ts). Only the dev inline fallback runs
// on the offscreen main thread, shared with the panel's renderer, where every
// synchronous WASM batch-apply blocks rendering; there we keep small, spaced
// batches so each apply stays short and the UI stays responsive.
const ON_MAIN_THREAD = typeof document !== 'undefined';
const MAIN_THREAD_BATCH = { size: 50, timeout: 100, spacing: 20 };

// The panel and dApp connector only read aggregate balances (shielded/unshielded/
// dust totals + sync progress), never the per-coin breakdown. `coins` — the dust
// coin list especially — grows throughout sync, so serializing, structured-
// cloning and JSON-parsing it on every ~1s emission (offscreen → SW → panel) is
// pure overhead that hitches the panel's main thread. Drop it at the boundary;
// the wallet's own state (with coins) stays intact inside the offscreen document.
function serializeForClients(balances: WalletBalances): string {
  return serializeBalances({ ...balances, coins: EMPTY_COINS });
}

// --- WalletManager, cached per network ------------------------------------

type Moth = ReturnType<typeof createMothBrowser>;
let cachedMoth: { network: string; moth: Moth } | null = null;

function getMoth(network: string): Moth {
  if (cachedMoth?.network !== network) {
    cachedMoth = { network, moth: createMothBrowser({ network }) };
  }
  return cachedMoth.moth;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function toRequests(dtos: TransferRequestDTO[]): SendRequest[] {
  return dtos.map((d) => ({ type: d.type, tokenId: d.tokenId, amount: BigInt(d.amount), to: d.to }));
}

function toSwapInputs(dtos: SwapInputDTO[]): SwapInput[] {
  return dtos.map((d) => ({ type: d.type, tokenId: d.tokenId, amount: BigInt(d.amount) }));
}

// Server proving gets an actionable preflight error before expensive build
// work. Local WASM proving has no remote service to check.
async function ensureProver(network: NetworkConfig): Promise<void> {
  await ensureProverReady(resolveProverConfig(network));
}

// --- Wallet CRUD ----------------------------------------------------------

export async function walletList(network: string): Promise<ReturnType<Moth['wallets']['list']>> {
  return getMoth(network).wallets.list();
}

// The setup UI generates and shows the phrase (pure JS, no WASM) before asking
// for a password, then hands it back here so the stored wallet matches it.
export async function walletCreate(
  name: string,
  passphrase: string,
  network: string,
  birthday?: number,
  mnemonic?: string,
) {
  const { mnemonic: phrase, ...info } = await getMoth(network).wallets.generate(
    name,
    passphrase,
    network,
    birthday,
    mnemonic,
  );
  return { info, mnemonic: phrase };
}

/**
 * Restore an account from whichever backup artifact the caller holds.
 *
 * Two distinct core calls, not one with a branch inside it: `import` runs the
 * BIP-39 checksum on the phrase, `importFromSeed` shape-checks the hex. Both
 * record `createdHere: false` and no birthday, which is what keeps a restored
 * account scanning from genesis — it may hold funds at any height, and seeding
 * it past its own history would hide them (ADR 0003, rule 4).
 */
export async function walletImport(
  name: string,
  secret: {mnemonic?: string; seed?: string},
  passphrase: string,
  network: string,
) {
  const wallets = getMoth(network).wallets;
  if (secret.seed !== undefined) {
    return wallets.importFromSeed(name, secret.seed, passphrase, network);
  }
  if (secret.mnemonic === undefined) {
    throw new Error('walletImport requires either a mnemonic or a seed');
  }
  return wallets.import(name, secret.mnemonic, passphrase, network);
}

export async function walletRemove(name: string, network: string): Promise<void> {
  await getMoth(network).wallets.remove(name);
}

export async function walletSetActive(name: string, network: string): Promise<void> {
  await getMoth(network).wallets.setActive(name);
}

export async function walletSetLabel(name: string, label: string, network: string): Promise<void> {
  await getMoth(network).wallets.setLabel(name, label);
}

// Reveal-phrase (Accounts screen): the original mnemonic, or the raw hex seed
// for wallets imported from hex. Passphrase-gated by the keystore decrypt —
// this never touches the unlocked session's key material.
export async function walletExportPhrase(
  name: string,
  passphrase: string,
  network: string,
  as: 'backup' | 'seed' = 'backup',
): Promise<{ kind: 'mnemonic' | 'seed'; value: string }> {
  const wallets = getMoth(network).wallets;
  // Both arms decrypt the keystore with the password just re-entered, and
  // neither touches the unlocked session's key material — the rule in
  // docs/spec/wallet-service/05-key-management.md D-KM-2 that seed export goes
  // through the keystore, not through a live session.
  if (as === 'seed') {
    return { kind: 'seed', value: await wallets.exportSeedHex(name, passphrase) };
  }
  return wallets.exportPhrase(name, passphrase);
}

export async function walletSetNetwork(
  name: string,
  fromNetwork: string,
  network: string,
  seedHex: string,
  birthday?: number,
): Promise<{ address: string; addresses: UnlockedWallet['addresses'] }> {
  // Derive first so invalid input cannot leave the wallet half-moved.
  const addresses = deriveAllAddressesFromSeed(seedHex, [network]);
  const address = addresses.nightExternal.bech32m[network];
  if (!address) throw new Error(`Cannot derive an address for network "${network}"`);

  // Sync state is NOT cleared on either side. It is keyed per network
  // (sync/<networkId>/<wallet>/<part>.dat), so both networks' caches coexist and
  // a return trip resumes from the last known good state instead of rescanning —
  // the same thing every ordinary restart does. This used to wipe both sides on
  // the grounds that "switching back must also perform a fresh scan rather than
  // revive state the user explicitly reset", which conflated switching networks
  // with resetting sync state; resetting is its own deliberate action on the
  // DUST screen. The cost of the wipe grew with dust: a return trip meant the
  // full chain walk, 78.6 min on preprod.
  //
  // `birthday` is the current tip of the network being moved TO. setNetwork
  // records it only on first arrival and only for wallets created here — an
  // imported wallet could hold funds on that chain at any height, so it keeps
  // scanning from genesis.
  await getMoth(fromNetwork).wallets.setNetwork(name, network, address, birthday);
  return { address, addresses };
}

export async function walletUnlock(name: string, passphrase: string, network: string): Promise<UnlockedWallet> {
  // The offscreen is the key-holder: Chrome recreates it at will, so the background
  // must hold a serializable seed to rebuild the WASM key bundle from (D-KM-3 opt-in).
  // One decrypt yields both the bundle and the seed; the seed is dropped after each op.
  const { unlocked, seedHex } = await getMoth(network).wallets.unlockWithSeedHex(name, passphrase);
  try {
    const shielded = deriveShieldedPublicKeys(seedHex);
    return {
      name: unlocked.name,
      label: unlocked.label,
      network: unlocked.network,
      seedHex,
      address: unlocked.address,
      addresses: unlocked.addresses,
      shieldedCoinPublicKey: shielded.coinPublicKey,
      shieldedEncryptionPublicKey: shielded.encryptionPublicKey,
    };
  } finally {
    unlocked.lock();
  }
}

// --- Sync engine (singleton) ----------------------------------------------

interface SyncRecord {
  key: string;
  /** What the engine was started against; the background's own start replaces it when its endpoints differ. */
  network: NetworkConfig;
  synced: Promise<SyncedWallet>;
  // The WASM key bundle for this sync session, derived once from the seed the
  // background threads in (Option A: core is called only with keys). Reused by
  // every op so none re-derives or holds the raw seed past derivation.
  walletKeys: WalletKeys;
  unsubscribe?: () => void;
}

let current: SyncRecord | null = null;

/** Keys for the live sync session. Ops call this after syncEnsure so they pass
 *  walletKeys — never the seed — into the keys-based core write paths. */
function activeWalletKeys(): WalletKeys {
  if (!current?.walletKeys) throw new Error('No unlocked wallet is currently synced');
  return current.walletKeys;
}

// Engine starts and stops run one at a time, so a stop reaches an engine whose start
// is still being prepared and two starts can never both register one.
let lifecycle: Promise<unknown> = Promise.resolve();

function serialized<T>(step: () => Promise<T>): Promise<T> {
  const run = lifecycle.then(step);
  lifecycle = run.catch(() => {});
  return run;
}

/** Bound on waiting out a start-then-stop round trip. Well above a slow cold start,
 *  because abandoning a healthy one leaves two engines coming up at once. */
const STOP_TIMEOUT_MS = 30_000;

export async function syncEnsure(
  seedHex: string,
  walletName: string,
  network: NetworkConfig,
  /** Set by the background's own start, whose endpoints are the saved ones. */
  opts: { authoritative?: boolean } = {},
): Promise<SyncedWallet> {
  const key = `${networkStorageKey(network)}/${walletName}`;
  const { record, started } = await serialized(async () => {
    // An op may carry endpoints read before a settings save, so only the background moves a running engine.
    if (current?.key === key && (!opts.authoritative || sameEndpoints(current.network, network))) {
      return { record: current, started: false };
    }
    const record = await startEngine(seedHex, walletName, network, key);
    return { record, started: true };
  });
  if (!started) return record.synced;

  const wallet = await record.synced.catch((err) => {
    // A later start may already have replaced this record; that session is not ours to drop.
    if (current === record) current = null;
    throw err;
  });

  // Guarded by identity: a replaced engine for the same wallet shares its key, and
  // core's subscribe emits synchronously before returning.
  const unsubscribe = wallet.subscribe((balances) => {
    if (current !== record) return;
    emit('os/eventBalances', serializeForClients(balances));
  });
  if (current === record) record.unsubscribe = unsubscribe;
  else unsubscribe();
  return wallet;
}

/** Replace whatever engine is running with a new one. Runs inside the lifecycle queue. */
async function startEngine(
  seedHex: string,
  walletName: string,
  network: NetworkConfig,
  key: string,
): Promise<SyncRecord> {
  await stopCurrent();

  // Name the socket the backoff wrapper should throttle. HTTP relay profiles
  // submit via fetch and open no node WebSocket.
  if (network.submissionTransport !== 'http') {
    setRelayUrl(network.nodeUrl.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:'));
  }

  // Put the packaged reference in place before startWalletSync looks for one.
  // Isolated custom profiles (storageKey set) never share built-in preseed caches.
  if (!network.storageKey) {
    await installBundledReference(network.id, new IdbSyncStateStore());
  }

  // Wallets created by the extension store the chain tip at creation time as
  // their birthday; it lets the first sync pre-seed at tip instead of
  // scanning from genesis. Imported wallets have none and scan everything.
  const birthday = (await getMoth(network.id).wallets.list())
    .find((wallet) => wallet.name === walletName)?.birthday;

  // Derive the key bundle once for this session (Option A derive-and-drop):
  // startWalletSync and every subsequent op take walletKeys, and the raw seed
  // is not retained beyond this call.
  const walletKeys = deriveWalletKeys(seedHex);
  let record: SyncRecord | undefined;
  const synced = startWalletSync(
    walletKeys,
    network,
    (message) => emit('os/eventSyncMessage', message),
    walletName,
    false,
    birthday,
    {
      syncStore: new IdbSyncStateStore(),
      onDustFeePass: logDustFeePass,
      // The panel re-reads its feed on sync progress, which these entries never move.
      // Guarded by identity: a replaced engine for the same wallet shares its key.
      onSubmissionVerdict: (hash) => {
        if (record && current === record) emit('os/eventActivityChanged', hash);
      },
      ...(ON_MAIN_THREAD ? { batchUpdates: MAIN_THREAD_BATCH } : {}),
    },
  );
  record = { key, network, synced, walletKeys };
  current = record;
  return record;
}

// Rebuild of a stale local dust view (registered NIGHT past the grace period
// with no generation records — see dust-heal.ts). Transaction-free: stop the
// engine, evict ONLY the dust cache, and restart; the dust sub-wallet rescans
// while the shielded/unshielded caches stay warm.
//
// This used to run automatically, on every balance emission whose dustGeneration
// showed a capacity deficit. That condition is reachable in normal operation —
// generation records take up to the ledger's 3h grace period to appear, a coin
// needs 7 days to reach its cap, and partially-registered NIGHT presents the
// same shape indefinitely — so it silently evicted a multi-megabyte cache and
// re-traversed the whole index space (10-15 minutes of visible resync) without
// resolving the condition. It is now user-initiated from the DUST screen, where
// the deficit is already displayed; shouldRepairDustView only decides whether to
// offer it (see dustView().canRebuild).
let dustRebuildInFlight = false;
let shieldedRebuildInFlight = false;

// Transaction work in flight (building/proving/balancing/submitting). The
// rebuild restarts the sync engine, which must NEVER happen underneath one of
// these — a dApp approval's fee balancing can be mid-proof.
let inFlightOps = 0;

async function trackOp<T>(run: () => Promise<T>): Promise<T> {
  inFlightOps += 1;
  try {
    return await run();
  } finally {
    inFlightOps -= 1;
  }
}

// Build the pre-seed reference for a network to chain tip, so accounts created
// afterwards start there instead of walking the chain (measured on preprod: 78.6
// min of dust sync becomes ~49s). The build IS that walk, paid once per network
// rather than once per account, and it needs no wallet keys of its own — the
// reference is an unfunded throwaway wallet.
//
// Deliberately fire-and-forget and interruptible. It runs for tens of minutes,
// far longer than a panel session, and the offscreen document is torn down when
// the extension goes idle. A killed build persists its progress, so the next
// attempt resumes rather than restarting; the reference only becomes usable once
// it actually reaches tip.
let refWarmInFlight: string | null = null;
// Last progress seen from an in-flight build, so the UI can poll it. An hour-long
// job reported as a bare "in progress" is indistinguishable from a stuck one.
let lastWarmProgress: WarmProgress | null = null;

/** Whether this network's reference is ready, and how far a build has got. */
export async function preseedStatus(
  network: NetworkConfig,
): Promise<{
  ready: boolean;
  height: number | null;
  bundled: boolean;
  building: boolean;
  applied: number;
  total: number;
}> {
  const status = await preseedReferenceStatus(network, new IdbSyncStateStore());
  return {
    ...status,
    bundled: await hasBundledReference(network.id),
    building: refWarmInFlight === network.id,
    applied: lastWarmProgress?.applied ?? 0,
    total: lastWarmProgress?.total ?? 0,
  };
}

// Re-exported so the SW can reach it over the normal host-dispatch path. The
// backoff state itself lives in the worker (installed before this module is
// imported), and both are the same module instance inside the worker bundle.
export { relayRetry };

/** Request counts for this context — see offscreen/request-meter.ts. Read-only
 *  and cheap: it prunes a bounded array and returns totals. */
export function requestStats(): MeterSnapshot {
  return requestMeter.snapshot();
}

/**
 * Where the synced wallets stand on the protocol version line, read from the
 * wallet SDK's facade state — the authority on which ledger this wallet is
 * acting on. Null when no sync session is up: the version is a fact about the
 * running wallets, not about the network configuration.
 */
export async function protocolStatus(): Promise<ProtocolStatusDTO | null> {
  if (!current) return null;
  let wallet: SyncedWallet;
  try {
    wallet = await current.synced;
  } catch {
    return null;
  }
  const status = await coreProtocolStatus(wallet.facade);
  return {
    version: Number(status.version),
    ledger: status.ledger,
    phase:
      status.phase.kind === 'settled'
        ? { kind: 'settled' }
        : {
            kind: 'crossing',
            from: Number(status.phase.from),
            to: Number(status.phase.to),
            behind: [...status.phase.behind],
          },
    wallets: {
      shielded: Number(status.wallets.shielded),
      unshielded: Number(status.wallets.unshielded),
      dust: Number(status.wallets.dust),
    },
  };
}

/** Zero the counters. The lifetime figures are kept precisely so nothing else
 *  drops them, so clearing has to be something the user asks for. */
export function resetRequestStats(): void {
  requestMeter.reset();
}


export async function preseedWarm(network: NetworkConfig): Promise<{ started: boolean }> {
  if (refWarmInFlight === network.id) return { started: false };
  refWarmInFlight = network.id;
  try {
    const states = await warmEmptyRefCache(
      network,
      (message) => emit('os/eventSyncMessage', message),
      new IdbSyncStateStore(),
      (progress) => {
        lastWarmProgress = progress;
      },
    );
    return { started: states !== null };
  } catch {
    return { started: false };
  } finally {
    refWarmInFlight = null;
  }
}

/** Evict the shielded cache and restart sync so the shielded sub-wallet rescans,
 *  keeping DUST, which is far slower to rebuild.
 *  `started: false` means a transaction was in flight and nothing was touched. */
export async function shieldedRebuild(
  seedHex: string,
  walletName: string,
  network: NetworkConfig,
): Promise<{ started: boolean }> {
  if (shieldedRebuildInFlight || inFlightOps > 0) return { started: false };
  shieldedRebuildInFlight = true;
  try {
    emit('os/eventSyncMessage', 'Rebuilding shielded coins…');
    await syncStop();
    await clearShieldedSyncCache(walletName, networkStorageKey(network), new IdbSyncStateStore());
    await syncEnsure(seedHex, walletName, network);
    return { started: true };
  } finally {
    shieldedRebuildInFlight = false;
  }
}

/** Evict the dust cache and restart sync so the dust sub-wallet rescans.
 *  `started: false` means a transaction was in flight and nothing was touched. */
export async function dustRebuild(
  seedHex: string,
  walletName: string,
  network: NetworkConfig,
): Promise<{ started: boolean }> {
  if (dustRebuildInFlight || inFlightOps > 0) return { started: false };
  dustRebuildInFlight = true;
  try {
    const store = new IdbSyncStateStore();
    const cacheKey = networkStorageKey(network);
    // Stamped for support/debugging — no longer gates anything, since the user
    // asked for this one explicitly.
    await store.put(dustHealKey(cacheKey, walletName), String(Date.now())).catch(() => {});
    emit('os/eventSyncMessage', 'Rebuilding DUST records…');
    await syncStop();
    await clearDustSyncCache(walletName, cacheKey, new IdbSyncStateStore());
    await syncEnsure(seedHex, walletName, network);
    return { started: true };
  } finally {
    dustRebuildInFlight = false;
  }
}

// Queued, so a stop fired without awaiting (locking must not wait for the WASM state
// serialization) still lands before the next start.
export function syncStop(): Promise<void> {
  return serialized(stopCurrent);
}

/** Stop and forget the running engine. Runs inside the lifecycle queue. */
async function stopCurrent(): Promise<void> {
  const target = current;
  if (!target) return;
  current = null;
  try {
    target.unsubscribe?.();
  } catch {
    /* subscription already gone */
  }
  // Unbounded on purpose: an engine that comes up after the wait below gave up
  // must still be stopped, or it keeps writing the cache the next one restores.
  const settled = target.synced.then(
    (wallet) => wallet.stop().catch(() => {}),
    () => {
      /* never finished starting */
    },
  );
  // The wait itself is bounded, because a start against an unreachable node
  // settles neither way and every caller of syncStop inherits that.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = await new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(true), STOP_TIMEOUT_MS);
    void settled.then(() => resolve(false));
  });
  clearTimeout(timer);
  if (timedOut) {
    emit(
      'os/eventSyncMessage',
      `Sync stop still pending after ${STOP_TIMEOUT_MS / 1000}s — continuing without it`,
    );
  }
}

export async function syncCacheClear(walletName: string, networkIds: string[]): Promise<void> {
  // syncStop writes its final state, so it must finish before deletion. Best-effort:
  // an abandoned start can still come up later and write its cache back over this.
  await syncStop();
  const store = new IdbSyncStateStore();
  for (const networkId of new Set(networkIds)) {
    await clearSyncCache(walletName, networkId, store);
    // Local submission notes follow the sync state's lifecycle: a reset must
    // not revive pending rows for a chain state the user explicitly cleared.
    await store.delete(submissionsKey(networkId, walletName)).catch(() => {});
  }
}

// Everything syncCacheClear drops, plus what it deliberately leaves alone: the
// network's pre-seed reference. A wallet-scoped clear keeps the reference because
// it is still right for the chain — but when a local chain came back from
// genesis, the reference describes the old chain and every fresh sync would be
// seeded from it. The DUST-heal stamp goes too, so the rebuild heuristic starts
// from a clean slate on the new chain.
export async function syncCacheReset(walletName: string, network: NetworkConfig): Promise<void> {
  const cacheKey = networkStorageKey(network);
  await syncCacheClear(walletName, [cacheKey]);
  const store = new IdbSyncStateStore();
  await clearEmptyRefCache(cacheKey, store);
  await store.delete(dustHealKey(cacheKey, walletName)).catch(() => {});
}

export async function balancesGet(
  seedHex: string,
  walletName: string,
  network: NetworkConfig,
): Promise<string> {
  const wallet = await syncEnsure(seedHex, walletName, network);
  return serializeForClients(await waitForSyncedBalances(wallet, SYNC_WAIT_MS));
}

/**
 * The shielded coins, with the nonce and Merkle index spending one needs. On demand
 * and shielded-only, so the balances emission can keep dropping the coin lists.
 * `synced` tells an empty list from one sync has not filled yet.
 */
export async function shieldedCoinsGet(
  seedHex: string,
  walletName: string,
  network: NetworkConfig,
): Promise<string> {
  const wallet = await syncEnsure(seedHex, walletName, network);
  const balances = await waitForSyncedBalances(wallet, SYNC_WAIT_MS);
  return encodeBigintJson({
    synced: balances.syncProgress.shieldedSynced,
    coins: shieldedCoinRows(balances.coins),
  });
}

/**
 * Per-coin NIGHT breakdown: what is registered, and what is booked.
 *
 * The displayed NIGHT balance folds booked coins in, so "500 NIGHT" and "NIGHT
 * you can register" are different numbers and a wallet can read 500 while having
 * nothing to register. Without this, telling those apart meant opening the TUI.
 *
 * Values only — no UTXO ids, addresses or nonces. Enough to explain the balance,
 * not enough to identify a coin on chain.
 */
export async function nightCoins(
  seedHex: string,
  walletName: string,
  network: NetworkConfig,
): Promise<NightCoinRow[]> {
  const wallet = await syncEnsure(seedHex, walletName, network);
  const balances = await waitForSyncedBalances(wallet, SYNC_WAIT_MS);
  const rows: NightCoinRow[] = [];
  const push = (
    list: readonly { value: bigint; type: string; registeredForDustGeneration?: boolean; ctimeMs?: number | null }[],
    booked: boolean,
  ) => {
    for (const c of list) {
      if (c.type !== NIGHT_TOKEN_ID) continue;
      rows.push({
        valueStars: c.value.toString(),
        registered: c.registeredForDustGeneration === true,
        booked,
        ctimeMs: c.ctimeMs ?? null,
      });
    }
  };
  push(balances.coins.unshielded.available, false);
  // "Pending" for an unshielded coin means booked: reserved as an input by a
  // transaction that has not settled. That is the state that makes registration
  // report nothing to do while the balance still shows the NIGHT.
  push(balances.coins.unshielded.pending, true);
  return rows;
}

// --- Transactions ---------------------------------------------------------

// Transfer construction books wallet inputs, even for a fee-only estimate.
// Keep estimates and submissions on one lane so multiple panels (or a rapid
// edit followed by Send) can never compete for the same facade state.
let transferOperationQueue: Promise<unknown> = Promise.resolve();

function enqueueTransferOperation<T>(operation: () => Promise<T>): Promise<T> {
  const run = transferOperationQueue.then(operation);
  transferOperationQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

// Every fee-paying submission funnels through here (or through the inline
// try/catch in registerDust, which needs to special-case a preflight bail-out
// that never reaches the node). A run of InvalidDustSpendProof rejections
// covers two unrelated conditions — a transient race, and a wedged devnet dust
// ledger that only a chain reset clears — and they cannot be told apart from
// one rejection alone. See core/sync/dust-ledger-health.ts and the upstream
// report it backs (docs/upstream-issues). A success clears the streak; only a
// persistent run with the chain still advancing is surfaced as
// DustLedgerWedgedError instead of the raw rejection.
function submitTracked<T>(network: NetworkConfig, walletName: string, submit: () => Promise<T>): Promise<T> {
  return submitWithHealthTracking(submit, {network, walletName});
}

// Best effort: a bookkeeping failure must never fail or report an error for the
// submission it describes.
async function noteSubmitted(networkId: string, walletName: string, tx: SubmittedTx): Promise<boolean> {
  try {
    await recordSubmission(new IdbSyncStateStore(), networkId, walletName, tx);
    return true;
  } catch {
    return false;
  }
}

/** The transaction's hash, or null for one the ledger cannot hash; such a transaction is submitted unrecorded. */
function hashOrNull(transaction: Parameters<typeof transactionHashOf>[0]): string | null {
  try {
    return transactionHashOf(transaction);
  } catch {
    return null;
  }
}

/** How long a submission waits on its feed record before going ahead without it. */
const RECORD_WAIT_MS = 1_000;

/**
 * Wait for `work` at most `ms`, resolving whether it settled in that time; past
 * it, `work` carries on in the background. `work` must not reject.
 */
function settledWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    void work.then(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

/**
 * Submit `transaction` with its feed record written first, so the row carries
 * its recipient and amount while it is pending and if it is rejected. A
 * submission that failed before history recorded it was never sent, so its
 * record is dropped rather than left to show as pending. Both writes are given
 * a bounded wait, so a stalled store cannot hold a send or its error.
 *
 * `send` defaults to a health-tracked submission; a caller that tracks the
 * whole operation itself passes a plain one.
 */
async function submitRecorded(
  wallet: SyncedWallet,
  network: NetworkConfig,
  walletName: string,
  transaction: Parameters<typeof submitFinalizedTransaction>[1],
  record: (hash: string) => SubmittedTx,
  send?: () => Promise<string>,
): Promise<string> {
  const cacheKey = networkStorageKey(network);
  const submitOpts = network.submissionTransport === 'http' ? { retry: false } : undefined;
  const doSend =
    send ??
    (() =>
      network.dust === false
        ? submitFinalizedTransaction(wallet.facade, transaction, submitOpts)
        : submitTracked(network, walletName, () => submitFinalizedTransaction(wallet.facade, transaction, submitOpts)));
  const hash = hashOrNull(transaction);
  if (hash) {
    const write = noteSubmitted(cacheKey, walletName, record(hash));
    if (!(await settledWithin(write, RECORD_WAIT_MS))) {
      // The feed may be read before this lands, and nothing else would tell the panel it has.
      void write.then((saved) => {
        if (saved && current?.key === `${cacheKey}/${walletName}`) emit('os/eventActivityChanged', hash);
      });
    }
  }
  try {
    return await doSend();
  } catch (error) {
    if (hash) await settledWithin(forgetIfNeverSent(wallet, cacheKey, walletName, hash), RECORD_WAIT_MS);
    throw error;
  }
}

async function forgetIfNeverSent(
  wallet: SyncedWallet,
  networkId: string,
  walletName: string,
  hash: string,
): Promise<void> {
  try {
    const entries = await wallet.facade.getAllFromTxHistory();
    if (entries.some((entry) => entry.hash === hash)) return;
    await forgetSubmissions(new IdbSyncStateStore(), networkId, walletName, [hash]);
    emit('os/eventActivityChanged', hash);
  } catch {
    /* best effort: a record left behind shows as pending until it goes stale */
  }
}

// What balancing or building learned about a connector transaction, kept until
// the dApp asks for it to be submitted. Keyed by the wallet and network that
// prepared it as well as its hash, so another wallet submitting the same bytes
// gets none of it. Bounded, oldest out first.
const PREPARED_MAX = 50;
const preparedSubmissions = new Map<string, PreparedSubmission>();
function preparedKey(network: NetworkConfig, walletName: string, hash: string): string {
  return `${networkStorageKey(network)}/${walletName}/${hash}`;
}
function rememberPrepared(
  network: NetworkConfig,
  walletName: string,
  transaction: Parameters<typeof transactionHashOf>[0],
  prepared: PreparedSubmission,
): void {
  const hash = hashOrNull(transaction);
  if (!hash) return;
  const key = preparedKey(network, walletName, hash);
  preparedSubmissions.delete(key);
  preparedSubmissions.set(key, prepared);
  for (const oldest of preparedSubmissions.keys()) {
    if (preparedSubmissions.size <= PREPARED_MAX) break;
    preparedSubmissions.delete(oldest);
  }
}

/** The feed record for a DUST registration or deregistration; history's entry cannot tell the two apart. */
function dustSubmission(dustAction: NonNullable<SubmittedTx['dustAction']>): (hash: string) => SubmittedTx {
  return (hash) => ({ hash, transactionHash: hash, submittedAt: Date.now(), kind: 'dust', dustAction });
}

export function sendTokens(
  seedHex: string,
  walletName: string,
  network: NetworkConfig,
  requests: TransferRequestDTO[],
): Promise<{ txHash: string }> {
  return enqueueTransferOperation(() => trackOp(async () => {
    await ensureProver(network);
    const wallet = await syncEnsure(seedHex, walletName, network);
    const finalized = await buildTransferTransaction(
      wallet.facade,
      activeWalletKeys(),
      network.id,
      toRequests(requests),
      (stage) => emit('os/eventTxStage', stage),
      network.dust === false ? { payFees: false } : undefined,
    );
    emit('os/eventTxStage', 'submitting');
    // The activity feed's pending row is single-output. Record the rich detail
    // only for a lone output; a batch records a plain pending send (the applied
    // chain entry supplies every delta once it lands).
    const single = requests.length === 1 ? requests[0] : undefined;
    const txHash = await submitRecorded(wallet, network, walletName, finalized, (hash) => ({
      hash,
      transactionHash: hash,
      submittedAt: Date.now(),
      kind: 'send',
      to: single?.to,
      tokenType: single?.tokenId,
      tokenKind: single?.type,
      amount: single?.amount,
      outputs: requests.length,
    }));
    return { txHash };
  }));
}

export function estimateTransferFee(
  seedHex: string,
  walletName: string,
  network: NetworkConfig,
  requests: TransferRequestDTO[],
): Promise<FeeEstimate> {
  if (network.dust === false) return Promise.resolve({ fee: '0' });
  return enqueueTransferOperation(() => trackOp(async () => {
    const wallet = await syncEnsure(seedHex, walletName, network);
    return estimateUnlessInFlight(wallet.balances.coins, async () => {
      const fee = await coreEstimateTransferFee(
        wallet.facade,
        activeWalletKeys(),
        network.id,
        toRequests(requests),
      );
      logDustFeeEstimate(fee, requests.length);
      return fee;
    });
  }));
}

// Register the wallet's unshielded NIGHT for DUST generation. The core op
// auto-selects every currently-unregistered NIGHT UTXO. Finalizing proves the
// recipe, so preflight the proof server like the transfer path. Returns a null
// txHash when there was nothing left to register (all NIGHT already registered).
// `dustAddress` directs the generated DUST to another wallet's DUST address;
// omitted, it goes to this wallet's own (the core throws on an invalid one).
export async function registerDust(
  seedHex: string,
  walletName: string,
  network: NetworkConfig,
  dustAddress?: string,
): Promise<{ txHash: string | null; notYet?: DustNotYet }> {
  if (network.dust === false) throw new Error('This network operates without DUST');
  return trackOp(async () => {
    await ensureProver(network);
    const wallet = await syncEnsure(seedHex, walletName, network);
    let txHash: string | null = null;
    try {
      const finalized = await buildDustRegistration(
        wallet.facade,
        seedHex,
        network.id,
        dustAddress,
        (stage) => emit('os/eventTxStage', stage),
      );
      if (finalized) {
        emit('os/eventTxStage', 'submitting');
        // Recorded before it is sent, so a refusal by the node still has a row in the feed.
        const submitOpts = network.submissionTransport === 'http' ? { retry: false } : undefined;
        txHash = await submitRecorded(wallet, network, walletName, finalized, dustSubmission('register'), () =>
          submitFinalizedTransaction(wallet.facade, finalized, submitOpts));
      }
      dustSpendHealthTracker(network.id, walletName).recordSuccess();
    } catch (e) {
      // Returned rather than rethrown: the panel needs the figures to render a
      // localized wait, and an Error crossing this channel arrives as a bare
      // string. Everything else still throws and surfaces as a failure.
      if (e instanceof DustRegistrationNotYetError) {
        return {
          txHash: null,
          notYet: {
            feeSpecks: e.estimate.fee.toString(),
            availableSpecks: e.estimate.available.toString(),
            secondsUntilAffordable: e.estimate.secondsUntilAffordable,
          },
        };
      }
      // A DustRegistrationNotYetError never reached the node — it is a preflight
      // bail-out — so it must not count toward the wedge streak; only what falls
      // through here does.
      throw await diagnoseSubmissionFailure(dustSpendHealthTracker(network.id, walletName), e, {network});
    }
    return { txHash };
  });
}

// Deregister every registered NIGHT UTXO from DUST generation. The transaction
// is balanced and proven (fees are paid from existing DUST), so preflight the
// proof server too. The core throws when nothing is registered.
export async function deregisterDust(
  seedHex: string,
  walletName: string,
  network: NetworkConfig,
): Promise<{ txHash: string }> {
  if (network.dust === false) throw new Error('This network operates without DUST');
  return trackOp(async () => {
    await ensureProver(network);
    const wallet = await syncEnsure(seedHex, walletName, network);
    const txHash = await submitTracked(network, walletName, async () => {
      const finalized = await buildDustDeregistration(
        wallet.facade,
        seedHex,
        network.id,
        (stage) => emit('os/eventTxStage', stage),
      );
      emit('os/eventTxStage', 'submitting');
      const submitOpts = network.submissionTransport === 'http' ? { retry: false } : undefined;
      return submitRecorded(wallet, network, walletName, finalized, dustSubmission('deregister'), () =>
        submitFinalizedTransaction(wallet.facade, finalized, submitOpts));
    });
    return { txHash };
  });
}

// The connector's transaction builders start the sync engine themselves when
// nothing has yet, and a dApp can connect and ask for a transaction in the same
// second. A DUST spend made by a part-synced wallet is rejected by the node as
// InvalidDustSpendProof, so these wait until every sub-wallet has caught up.
//
// Not the facade's live `synced`: that also needs the indexer connection, so a
// wallet that caught up and then lost the connection would hold every approved
// request for the full wait and then fail it. Once caught up this session, the
// builders work from the state the wallet already has, as they did before.
async function connectorWallet(seedHex: string, walletName: string, network: NetworkConfig): Promise<SyncedWallet> {
  const wallet = await syncEnsure(seedHex, walletName, network);
  await waitForSyncedBalances(wallet, SYNC_WAIT_MS, caughtUpThisSession);
  return wallet;
}

export async function transferBuild(
  seedHex: string,
  walletName: string,
  network: NetworkConfig,
  requests: TransferRequestDTO[],
  payFees: boolean,
): Promise<{ txHex: string }> {
  return trackOp(async () => {
    await ensureProver(network);
    const wallet = await connectorWallet(seedHex, walletName, network);
    const finalized = await buildTransferTransaction(
      wallet.facade,
      activeWalletKeys(),
      network.id,
      toRequests(requests),
      (stage) => emit('os/eventTxStage', stage),
      { payFees: network.dust === false ? false : payFees },
    );
    const single = requests.length === 1 ? requests[0] : undefined;
    rememberPrepared(network, walletName, finalized, {
      spends: single ? [{ kind: single.type, tokenId: single.tokenId, amount: single.amount }] : [],
      transfer: { to: single?.to, outputs: requests.length },
    });
    return { txHex: toHex(finalized.serialize()) };
  });
}

/** The protocol version the live sync session is acting at, when one is up for
 *  this network. The approval prompt can run before any wallet is synced, and
 *  then the summary decides the ledger version from the bytes alone. */
async function activeVersionIfSynced(network: NetworkConfig) {
  if (!current?.key.startsWith(`${networkStorageKey(network)}/`)) return undefined;
  try {
    return await activeProtocolVersion((await current.synced).facade);
  } catch {
    return undefined;
  }
}

// What balancing a dApp-supplied transaction would take from the wallet, for the
// approval prompt that precedes balanceTransaction below. Reads the transaction's
// own per-segment imbalances, so it needs neither keys nor a synced wallet, and
// never books or spends anything.
export async function txSummary(network: NetworkConfig, txHex: string, sealed: boolean): Promise<TxSummaryDTO> {
  const summary = summarizeConnectorTransaction(fromHex(txHex), sealed, await activeVersionIfSynced(network));
  const dto = (entries: typeof summary.spends) =>
    entries.map((entry) => ({ kind: entry.kind, tokenId: entry.tokenId, amount: entry.amount.toString() }));
  return {
    spends: dto(summary.spends),
    receives: dto(summary.receives),
    contractActions: summary.contractActions,
    contractCalls: summary.contractCalls,
    contractDeploys: summary.contractDeploys,
    maintenanceUpdates: summary.maintenanceUpdates,
  };
}

/** What balancing will take from the wallet, for the feed row; empty when the transaction cannot be read. */
async function connectorSpends(
  network: NetworkConfig,
  txHex: string,
  sealed: boolean,
): Promise<PreparedSubmission['spends']> {
  try {
    const summary = summarizeConnectorTransaction(fromHex(txHex), sealed, await activeVersionIfSynced(network));
    return summary.spends.map((spend) => ({ kind: spend.kind, tokenId: spend.tokenId, amount: spend.amount.toString() }));
  } catch {
    return [];
  }
}

// Balance a dApp-supplied transaction (connector balance*Transaction). Needs a
// synced wallet (to source balancing inputs) and the proof server (the balancing
// segment is proven), so it preflights both like the transfer path.
export async function balanceTransaction(
  seedHex: string,
  walletName: string,
  network: NetworkConfig,
  txHex: string,
  sealed: boolean,
  payFees: boolean,
): Promise<{ txHex: string }> {
  return trackOp(async () => {
    await ensureProver(network);
    const wallet = await connectorWallet(seedHex, walletName, network);
    // Read before balancing: a balanced transaction has no deficits left to report.
    const spends = await connectorSpends(network, txHex, sealed);
    const effectivePayFees = network.dust === false ? false : payFees;
    const finalized = await coreBalanceTransaction(
      wallet.facade,
      activeWalletKeys(),
      network.id,
      fromHex(txHex),
      sealed,
      (stage) => emit('os/eventTxStage', stage),
      { tokenKindsToBalance: effectivePayFees ? 'all' : ['shielded', 'unshielded'] },
    );
    rememberPrepared(network, walletName, finalized, { spends });
    return { txHex: toHex(finalized.serialize()) };
  });
}

// Build a swap intent (connector makeIntent). Needs a synced wallet to source
// the offered inputs and the proof server, since the intent is returned sealed.
export async function makeIntent(
  seedHex: string,
  walletName: string,
  network: NetworkConfig,
  inputs: SwapInputDTO[],
  outputs: TransferRequestDTO[],
  payFees: boolean,
): Promise<{ txHex: string }> {
  return trackOp(async () => {
    await ensureProver(network);
    const wallet = await connectorWallet(seedHex, walletName, network);
    const intent = await buildSwapIntent(
      wallet.facade,
      activeWalletKeys(),
      network.id,
      toSwapInputs(inputs),
      toRequests(outputs),
      (stage) => emit('os/eventTxStage', stage),
      { payFees: network.dust === false ? false : payFees },
    );
    return { txHex: toHex(intent.serialize()) };
  });
}

export async function transferSubmit(
  seedHex: string,
  walletName: string,
  network: NetworkConfig,
  txHex: string,
): Promise<void> {
  return trackOp(async () => {
    const wallet = await syncEnsure(seedHex, walletName, network);
    // The hex carries no protocol version; the facade reads it with the ledger it is acting at.
    const transaction = wallet.facade.adoptTransaction(fromHex(txHex), 'Finalized');
    try {
      await submitRecorded(wallet, network, walletName, transaction, (hash) =>
        connectorSubmission(hash, preparedSubmissions.get(preparedKey(network, walletName, hash)), Date.now()));
    } finally {
      const hash = hashOrNull(transaction);
      if (hash) preparedSubmissions.delete(preparedKey(network, walletName, hash));
    }
  });
}

// --- Transaction history ---------------------------------------------------

// Applied history is on-chain, so it is reported as `finalized`. The SDK gives
// one coarse status per entry, not per-segment data, so we surface it as the
// transaction's guaranteed section (segment 0). Moth only ever creates
// single-section transfers, so SUCCESS/FAILURE is exact for those;
// PARTIAL_SUCCESS (only reachable via external contract calls with fallible
// sections) reports the guaranteed section as applied. The SDK also records a
// transaction the wallet submitted itself, as `pending` until the chain applies
// it and `rejected` if it never does; those map onto the connector's own words.
function toHistoryEntry(entry: {
  hash: string;
  status?: 'SUCCESS' | 'FAILURE' | 'PARTIAL_SUCCESS';
  lifecycle?: { status: 'pending' | 'finalized' | 'rejected' };
}): HistoryEntry {
  if (entry.lifecycle?.status === 'pending') return { txHash: entry.hash, txStatus: { status: 'pending' } };
  if (entry.lifecycle?.status === 'rejected') return { txHash: entry.hash, txStatus: { status: 'discarded' } };
  return {
    txHash: entry.hash,
    txStatus: { status: 'finalized', executionStatus: { 0: entry.status === 'FAILURE' ? 'Failure' : 'Success' } },
  };
}

// Signing needs only the seed + network id (no sync engine), so this is
// deliberately independent of syncEnsure.
export function signData(
  seedHex: string,
  network: NetworkConfig,
  data: string,
  encoding: SignEncoding,
): SignedMessage {
  return signMessage(seedHex, network.id, data, encoding);
}

// Deterministic per-(origin, domain) app secret. Like signData, this needs
// only the seed (no sync engine). `origin` is passed in by the background from
// the connection session — never from DApp params — so a site can only derive
// secrets under its own origin. See specs/003-derive-app-secret.
export async function deriveAppSecret(
  seedHex: string,
  origin: string,
  domain: string,
): Promise<{ secret: string }> {
  return { secret: await coreDeriveAppSecret(seedHex, origin, domain) };
}

// `material` is null for the ledger's own circuits: the local prover reads those from the
// SDK's key source, and a proof server holds them itself.
function connectorKeyMaterialProvider(keyLocation: string, material: ProvingKeyMaterialDTO | null) {
  const read = async (requested: string, value: Uint8Array | undefined): Promise<Uint8Array> => {
    if (requested !== keyLocation || value === undefined) {
      throw new Error(`Missing key material for circuit "${requested}"`);
    }
    return value;
  };
  return {
    getZKIR: (requested: string) => read(requested, material?.zkir),
    getProverKey: (requested: string) => read(requested, material?.proverKey),
    getVerifierKey: (requested: string) => read(requested, material?.verifierKey),
  };
}

/** Execute the low-level provider returned by connector getProvingProvider. */
export async function provingProviderCheck(
  network: NetworkConfig,
  serializedPreimage: Uint8Array,
  keyLocation: string,
  keyMaterial: ProvingKeyMaterialDTO | null,
): Promise<(bigint | undefined)[]> {
  const provider = createProvingProvider(
    resolveProverConfig(network),
    connectorKeyMaterialProvider(keyLocation, keyMaterial),
  );
  return provider.check(serializedPreimage, keyLocation);
}

export async function provingProviderProve(
  network: NetworkConfig,
  serializedPreimage: Uint8Array,
  keyLocation: string,
  keyMaterial: ProvingKeyMaterialDTO | null,
  overwriteBindingInput?: bigint,
): Promise<Uint8Array> {
  const provider = createProvingProvider(
    resolveProverConfig(network),
    connectorKeyMaterialProvider(keyLocation, keyMaterial),
  );
  return provider.prove(serializedPreimage, keyLocation, overwriteBindingInput);
}

export async function txHistoryGet(
  seedHex: string,
  walletName: string,
  network: NetworkConfig,
  pageNumber: number,
  pageSize: number,
): Promise<HistoryEntry[]> {
  if (pageSize <= 0) return [];
  const wallet = await syncEnsure(seedHex, walletName, network);
  await waitForSyncedBalances(wallet, SYNC_WAIT_MS);
  const entries = await wallet.facade.getAllFromTxHistory();
  // Newest first. Entries can lack a timestamp (older/partial records) — sort
  // those to the end while keeping their relative order otherwise stable.
  const sorted = [...entries].sort((a, b) => (b.timestamp?.getTime() ?? 0) - (a.timestamp?.getTime() ?? 0));
  const start = Math.max(0, pageNumber) * pageSize; // pageNumber is 0-based
  return sorted.slice(start, start + pageSize).map(toHistoryEntry);
}

// The wallet's own unshielded address, memoized: deriveAllAddressesFromSeed
// walks every role × network through the WASM encoders, which is too much to
// repeat at the activity feed's refresh cadence (one fetch per applied batch).
let cachedOwnAddress: { key: string; address: string } | null = null;
function ownUnshieldedAddress(seedHex: string, networkId: string): string {
  const key = `${networkId}/${seedHex}`;
  if (cachedOwnAddress?.key !== key) {
    cachedOwnAddress = {
      key,
      address: deriveAllAddressesFromSeed(seedHex, [networkId]).nightExternal.bech32m[networkId] ?? '',
    };
  }
  return cachedOwnAddress.address;
}

// The panel's activity feed. Unlike the connector's txHistoryGet this does NOT
// wait for sync: history is restored from its persisted cache when the engine
// starts, so the feed shows what's known immediately and fills in as sync
// applies newer transactions. Locally-submitted transactions merge in as
// pending rows until the indexer reports them applied.
export async function activityGet(
  seedHex: string,
  walletName: string,
  network: NetworkConfig,
): Promise<string> {
  const wallet = await syncEnsure(seedHex, walletName, network);
  const entries = await wallet.facade.getAllFromTxHistory();
  const ownAddress = ownUnshieldedAddress(seedHex, network.id);

  const store = new IdbSyncStateStore();
  const cacheKey = networkStorageKey(network);
  const submissions = await loadSubmissions(store, cacheKey, walletName);
  const { entries: merged, prune } = mergeSubmissions(
    deriveActivity(withoutUnsentRejections(entries, submissions), ownAddress),
    submissions,
    Date.now(),
  );
  if (prune.length > 0) {
    await forgetSubmissions(store, cacheKey, walletName, prune).catch(() => {});
  }
  return serializeActivity(merged);
}


// ---------------------------------------------------------------------------
// Cardano accounts
//
// Storage lives here, in the offscreen document, because that is where the
// wallet's IndexedDB adapter is. Key material does NOT: the background resolves
// which phrase to sign with from its session, and passes it in per call.
// ---------------------------------------------------------------------------

export async function cardanoAccountList(network: string, walletName: string): Promise<CardanoAccountList> {
  return listCardanoAccounts(getMoth(network).storage, walletName);
}

export async function cardanoAccountAdd(
  network: string,
  walletName: string,
  label?: string,
): Promise<CardanoAccountList> {
  const { list } = await addDerivedCardanoAccount(getMoth(network).storage, walletName, label);
  return list;
}

export async function cardanoAccountImport(
  network: string,
  walletName: string,
  mnemonic: string,
  passphrase: string,
  label?: string,
): Promise<{ list: CardanoAccountList; id: string }> {
  const { list, account } = await importCardanoAccount(
    getMoth(network).storage,
    walletName,
    mnemonic,
    passphrase,
    label,
  );
  return { list, id: account.id };
}

export async function cardanoAccountSelect(
  network: string,
  walletName: string,
  id: string,
): Promise<CardanoAccountList> {
  return setActiveCardanoAccount(getMoth(network).storage, walletName, id);
}

export async function cardanoAccountRemove(
  network: string,
  walletName: string,
  id: string,
): Promise<CardanoAccountList> {
  return removeCardanoAccount(getMoth(network).storage, walletName, id);
}

export async function cardanoAccountRename(
  network: string,
  walletName: string,
  id: string,
  label: string,
): Promise<CardanoAccountList> {
  return renameCardanoAccount(getMoth(network).storage, walletName, id, label);
}

/**
 * Decrypt every imported Cardano phrase for a wallet.
 *
 * Called once at unlock, while the passphrase is in hand, so the background can
 * hold the plaintexts in its memory-only session for as long as the wallet is
 * unlocked — the same lifetime as the wallet's own key material. Without this,
 * using an imported account would mean re-prompting for the passphrase on every
 * Cardano transaction.
 */
export async function cardanoImportedPhrases(
  network: string,
  walletName: string,
  passphrase: string,
): Promise<Record<string, string>> {
  const storage = getMoth(network).storage;
  const { accounts } = await listCardanoAccounts(storage, walletName);
  const out: Record<string, string> = {};
  for (const account of accounts) {
    if (account.kind !== 'imported') continue;
    try {
      const key = await resolveCardanoAccountKey(storage, walletName, account, null, passphrase);
      out[account.id] = key.mnemonic;
    } catch {
      // A phrase that will not decrypt is a broken account, not a broken
      // unlock. It surfaces when that account is selected.
    }
  }
  return out;
}


/**
 * Midnight accounts that can be named as a DUST receiver, with the coin public
 * key a Cardano registration datum needs.
 *
 * Derived from each account's PUBLIC shielded address, so no account has to be
 * unlocked — the wallet holding the cNIGHT is usually not the one being paid.
 * Lives offscreen because the decode needs the ledger WASM, which must not be
 * bundled into the side panel.
 */
export async function cardanoReceiverAccounts(
  network: string,
): Promise<Array<{
  name: string;
  label: string;
  shieldedAddress: string;
  dustAddress: string;
  dustAddressBytes: string;
}>> {
  const { dustAddressBytes } = await import(
    '@shieldedtech/moth-wallet/cardano/registration'
  );
  const wallets = await getMoth(network).wallets.list();
  return wallets.flatMap((w) => {
    // Keyed by the network being asked about, not the account's home network.
    // The same DUST key encodes differently per network, and using w.network
    // handed out a preview encoding while the wallet was on preprod.
    const shielded = w.addresses?.zswap?.bech32m?.[network];
    if (!shielded) return [];
    try {
      return [{
        name: w.name,
        label: w.label ?? w.name,
        shieldedAddress: shielded,
        // Empty for an account last written before the manager persisted it;
        // it fills in on that account's next unlock.
        dustAddress: w.addresses?.dust?.bech32m?.[network] ?? '',
        // The datum value: this account's DUST address, serialized.
        dustAddressBytes: (() => {
          const bech32 = w.addresses?.dust?.bech32m?.[network];
          try { return bech32 ? dustAddressBytes(bech32) : ''; } catch { return ''; }
        })(),
      }];
    } catch {
      // An address that will not decode is simply not offered as a receiver.
      return [];
    }
  });
}


/**
 * Turn whatever the user pasted into the DUST address bytes a registration takes.
 * Offscreen because the bech32 decode needs the ledger WASM.
 */
export async function cardanoResolveReceiver(input: string): Promise<{ dustAddressBytes: string }> {
  const { resolveDustReceiver } = await import('@shieldedtech/moth-wallet/cardano/receiver');
  return { dustAddressBytes: resolveDustReceiver(input) };
}
