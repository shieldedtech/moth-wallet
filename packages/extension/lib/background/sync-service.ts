// Service-worker side of sync: owns the UI ports, the balances snapshot
// (storage.session) and the keepalive, and relays sync updates from the
// offscreen document out to every open port. The sync engine itself (and its
// WASM) lives in the offscreen document — see lib/offscreen/wallet-host.ts.

import { browser, type Browser } from 'wxt/browser';
import type { NetworkConfig } from '@shieldedtech/moth-browser';
import { networkStorageKey } from '@shieldedtech/moth-wallet/types/network';
import { deserializeBalances, type PanelReport, type PortEvent } from '../messaging/protocol';
import type { TxStage } from '@shieldedtech/moth-browser';
import { syncHoldsAutoLock } from './auto-lock';
import { offscreenOn, type RelayState } from '../offscreen/messaging';
import { offscreen } from './offscreen-client';
import { acquireKeepalive, releaseKeepalive } from './keepalive';
import { hasPendingApproval } from './approvals';
import { record as recordTiming } from './timings';
import { sameEndpoints } from '../messaging/network-endpoints';
import { getSession, type Session } from './session';
import { getNetworkConfig, getSettings } from './settings';

const SNAPSHOT_KEY = 'balances.snapshot';
// Which `${networkId}/${walletName}` the stored snapshot belongs to. Persisted
// beside it (not just held in module state) so it survives a service-worker
// recycle, which is exactly when the snapshot matters most.
const SNAPSHOT_OWNER_KEY = 'balances.snapshot.owner';

type Port = Browser.runtime.Port;

const ports = new Set<Port>();
// Reset per sync start so each unlock/restart reports its own first emission.
let sawBalancesSinceStart = false;
// Last relay reachability seen, replayed to each newly-connected port. In-memory
// only: it describes a live socket, so a value surviving a SW restart would be a
// claim about a connection this process has never observed.
let lastRelayState: RelayState | null = null;
let currentKey: string | null = null;
// Endpoints of the start that set currentKey: an endpoint change keeps the key, so the key alone would swallow the restart.
let currentNetwork: NetworkConfig | null = null;
// The start still in flight for currentKey. Another caller for the same target shares
// its outcome: returning early would report a sync that may yet fail, with no retry.
let pendingStart: Promise<void> | null = null;
// Operations (panel sends, dApp connector builds/submits) currently in flight.
let opsInFlight = 0;
// Sensitive wallet work (building, proving, submitting, signing) that must not
// be interrupted by a dApp-initiated network switch (MIP-0042).
let txOpsInFlight = 0;
// Panel reads currently in flight. They keep the document up like an op, but never
// defer the auto-lock: a read that hangs on an unreachable node must not hold the seed.
let readsInFlight = 0;
// The transaction stage in progress, stamped when it began: replayed to each new port
// and cleared when the last op ends, so a panel opened mid-proof can show progress.
let lastTxStage: { stage: TxStage; since: number } | null = null;
// What the auto-lock needs to know about the running sync (syncDefersAutoLock):
// whether the latest emission reported synced (null before the first), when progress
// last moved, and when this sync first deferred an expired window.
let lastBalancesSynced: boolean | null = null;
let lastProgressAt: number | null = null;
let lastProgressPct = -1;
let syncHoldSince: number | null = null;

// When the extension goes fully idle we don't just stop sync — we close the
// offscreen document too, so the worker + WASM heap exit with it and the SW
// suspends (~30s later). Auto-lock "never" keeps an unlocked wallet syncing
// instead. A short debounce absorbs port flaps (panel toggle, reload) without
// thrashing the worker/WASM init; resume from the IDB cache is cheap. See
// teardown().
const TEARDOWN_DELAY_MS = 10_000;
let teardownTimer: ReturnType<typeof setTimeout> | null = null;

// Backstop for a document that has gone quiet. Above the whole offscreen round trip,
// so the graceful path — which saves the final sync state — is the one that decides.
const STOP_TIMEOUT_MS = 45_000;

// Bumped whenever activity (re)appears — a new port, setup tab, or op. teardown()
// snapshots it before the slow syncStop and bails out of the close if it changed,
// so activity returning mid-teardown never gets its document closed underneath it.
let lifecycleEpoch = 0;

function broadcast(event: PortEvent): void {
  for (const port of ports) {
    try {
      port.postMessage(event);
    } catch {
      ports.delete(port);
    }
  }
}

export async function getSnapshot(): Promise<string | null> {
  const stored = await (browser.storage.session as Browser.storage.StorageArea).get(SNAPSHOT_KEY);
  return (stored[SNAPSHOT_KEY] as string | undefined) ?? null;
}

async function saveSnapshot(payload: string): Promise<void> {
  // Never write a snapshot we cannot attribute. currentKey is null while a
  // teardown is in flight — it is cleared before the slow syncStop — and the
  // engine keeps emitting balances for the seconds that stop takes. Recording
  // those under an empty owner poisons the store: the next startSync sees an
  // owner mismatch, calls clearSnapshot(), and broadcasts syncReset, which
  // blanks an OPEN panel back to "Getting things ready" and then reloads it.
  // No user action is involved and auto-lock is irrelevant, so it reads as the
  // wallet spontaneously restarting itself.
  //
  // Skipping leaves the previous, attributable snapshot in place. That is the
  // same account's data and exactly what the panel should keep rendering — the
  // outcome the owner check exists to produce. A dApp op that drives sync
  // without startSync likewise contributes nothing rather than overwriting a
  // good snapshot with an unusable one.
  if (currentKey === null) return;
  await (browser.storage.session as Browser.storage.StorageArea).set({
    [SNAPSHOT_KEY]: payload,
    [SNAPSHOT_OWNER_KEY]: currentKey,
  });
}

async function getSnapshotOwner(): Promise<string> {
  const stored = await (browser.storage.session as Browser.storage.StorageArea).get(SNAPSHOT_OWNER_KEY);
  return (stored[SNAPSHOT_OWNER_KEY] as string | undefined) ?? '';
}

export async function clearSnapshot(): Promise<void> {
  await (browser.storage.session as Browser.storage.StorageArea).remove([SNAPSHOT_KEY, SNAPSHOT_OWNER_KEY]);
  broadcast({ kind: 'syncReset' });
}

/** Start (or resume) sync for the unlocked wallet in the offscreen document. */
export async function startSync(session: Session, network: NetworkConfig): Promise<void> {
  const key = `${networkStorageKey(network)}/${session.walletName}`;
  if (currentKey === key && currentNetwork !== null && sameEndpoints(currentNetwork, network)) {
    if (pendingStart !== null) await pendingStart;
    return;
  }
  // Switching accounts/network: drop the previous account's cached snapshot
  // (and reset the panels) so its balances, coins and progress can't be shown
  // under the newly-selected account until the new sync emits its first update.
  //
  // Only when it really is a different account, though. currentKey is also null
  // after an idle teardown or a service-worker recycle, and clearing on those
  // made every cold open block on the interstitial until the SDK finished
  // restoring its caches — a multi-megabyte dust state, so tens of seconds. The
  // snapshot's own owner key distinguishes the two cases; a matching one is the
  // same account's data and is exactly what the panel should render immediately.
  if ((await getSnapshotOwner()) !== key) await clearSnapshot();
  sawBalancesSinceStart = false;
  lastBalancesSynced = null;
  lastProgressAt = Date.now();
  lastProgressPct = -1;
  syncHoldSince = null;
  currentKey = key;
  currentNetwork = network;
  const attempt = ensureEngine(session, network, key);
  pendingStart = attempt;
  try {
    await attempt;
  } finally {
    // A later start may already have replaced this one.
    if (pendingStart === attempt) pendingStart = null;
  }
}

async function ensureEngine(session: Session, network: NetworkConfig, key: string): Promise<void> {
  try {
    await offscreen.syncEnsure({ seedHex: session.seedHex, walletName: session.walletName, network });
  } catch (error) {
    // A failed ensure must remain retryable (panel reconnect, manual retry).
    if (currentKey === key) currentKey = null;
    throw error;
  }
}

/**
 * Stop the current engine and make the same target eligible to start again.
 *
 * A document that never answers is unresponsive rather than slow, so it is closed —
 * Chrome does that without its cooperation, where a readiness ping only fails again.
 * A repair rather than teardown()'s exit: the caller starts syncing next.
 */
export async function stopSync(): Promise<void> {
  // Started here but not yet emitted: the engine is still restoring its caches,
  // and the dust restore is one synchronous WASM call that holds the worker for
  // minutes on preprod. It cannot answer a stop until that call returns, and it
  // has nothing to save that is not already on disk, so close it outright —
  // otherwise a network switch made from the loading screen waits out the full
  // timeout below.
  const restoring = currentKey !== null && !sawBalancesSinceStart;
  currentKey = null;
  if (!(await offscreen.exists())) return; // nothing running to stop
  if (restoring) {
    await offscreen.close().catch(() => {});
    return;
  }
  let answered = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await new Promise<void>((resolve) => {
    timer = setTimeout(resolve, STOP_TIMEOUT_MS);
    offscreen.syncStop().then(
      () => {
        answered = true;
        resolve();
      },
      // A document that cannot be reached at all is handled the same as one that
      // will not answer: close it and let the next ensure build a fresh one.
      () => resolve(),
    );
  });
  clearTimeout(timer);
  if (!answered) await offscreen.close().catch(() => {});
}

export function beginOp(): void {
  lifecycleEpoch++;
  cancelTeardown();
  opsInFlight++;
  acquireKeepalive();
}

export function endOp(): void {
  opsInFlight = Math.max(0, opsInFlight - 1);
  releaseKeepalive();
  // The host emits stage starts but no end; the end is the op settling, seen only here.
  if (opsInFlight === 0 && lastTxStage !== null) {
    lastTxStage = null;
    broadcast({ kind: 'txStage', stage: null, since: null });
  }
  maybeScheduleTeardown();
}

/** Bracket a panel read that needs the offscreen document: holds off the idle
 *  teardown like beginOp, without counting towards hasOpsInFlight. */
export function beginRead(): void {
  lifecycleEpoch++;
  cancelTeardown();
  readsInFlight++;
  acquireKeepalive();
}

export function endRead(): void {
  readsInFlight = Math.max(0, readsInFlight - 1);
  releaseKeepalive();
  maybeScheduleTeardown();
}

// Another extension's side panel covers Moth's without closing it, so the covered
// panel keeps its port. Panels report visibility so a prompt is never sent only there.
const hiddenPorts = new Set<Port>();

export function addPort(port: Port): void {
  lifecycleEpoch++;
  cancelTeardown();
  ports.add(port);
  port.onMessage.addListener((raw) => {
    const report = raw as PanelReport;
    if (report?.kind !== 'visibility') return;
    if (report.visible) hiddenPorts.delete(port);
    else hiddenPorts.add(port);
  });
  // Always send the current setup state. A reconnecting panel may still hold
  // `true` from the service-worker instance that just died, so silence is not
  // equivalent to false here.
  try {
    port.postMessage({ kind: 'setupOpen', open: setupPorts.size > 0 } satisfies PortEvent);
    // Replay the relay state for the same reason: a panel opened during an
    // outage must show it now, not after the next attempt.
    if (lastRelayState) port.postMessage({ kind: 'relayState', state: lastRelayState } satisfies PortEvent);
    // And the stage of an op still running (see lastTxStage).
    if (lastTxStage) {
      port.postMessage({ kind: 'txStage', stage: lastTxStage.stage, since: lastTxStage.since } satisfies PortEvent);
    }
  } catch {
    /* port closed */
  }
  port.onDisconnect.addListener(() => {
    ports.delete(port);
    hiddenPorts.delete(port);
    maybeScheduleTeardown();
  });
}

// --- Setup-tab presence -----------------------------------------------------
// The setup tab holds a port open while an account is being created/imported;
// panels render a waiting screen while any such port exists.

const setupPorts = new Set<Port>();

export function addSetupPort(port: Port): void {
  lifecycleEpoch++;
  cancelTeardown();
  setupPorts.add(port);
  broadcast({ kind: 'setupOpen', open: true });
  port.onDisconnect.addListener(() => {
    setupPorts.delete(port);
    if (setupPorts.size === 0) {
      broadcast({ kind: 'setupOpen', open: false });
    }
    // A setup tab holds the wallet open too — its close joins the idle check.
    maybeScheduleTeardown();
  });
}

/** Tabs currently holding a setup port (for focusing or cancelling). */
export function getSetupTabIds(): number[] {
  return [...setupPorts]
    .map((port) => port.sender?.tab?.id)
    .filter((id): id is number => id !== undefined);
}

export function hasOpenPorts(): boolean {
  return ports.size > 0;
}

/** Whether a Moth panel is on screen. A panel that has not reported yet counts as visible. */
export function hasVisiblePanel(): boolean {
  for (const port of ports) if (!hiddenPorts.has(port)) return true;
  return false;
}

/** Whether a transaction op is running, not counting ops waiting on an approval. */
export function hasOpsInFlight(): boolean {
  return opsInFlight > 0;
}

export function beginTxOp(): void {
  txOpsInFlight++;
}

export function endTxOp(): void {
  txOpsInFlight = Math.max(0, txOpsInFlight - 1);
}

/** Bracket a sensitive operation (build/prove/submit/sign) that blocks concurrent network switches. */
export async function withTxOp<T>(run: () => Promise<T>): Promise<T> {
  beginTxOp();
  try {
    return await run();
  } finally {
    endTxOp();
  }
}

/** Whether the wallet is building, proving, submitting, or signing a transaction. */
export function hasTxOpsInFlight(): boolean {
  return txOpsInFlight > 0;
}

/** Whether a sync the user is watching defers an expired auto-lock right now. Bounded:
 *  it needs recent progress, and the cap runs from the first deferral of this sync. */
export function syncDefersAutoLock(now = Date.now()): boolean {
  const holds = syncHoldsAutoLock({
    panelOpen: ports.size > 0,
    syncActive: currentKey !== null,
    synced: lastBalancesSynced,
    lastProgressAt,
    holdSince: syncHoldSince,
    now,
  });
  // Set once per sync and never cleared by a release, or a capped hold could start over.
  if (holds && syncHoldSince === null) syncHoldSince = now;
  return holds;
}

/** Tell every open panel the session was locked out-of-band (auto-lock). */
export function broadcastSessionLocked(): void {
  broadcast({ kind: 'sessionLocked' });
}

export function broadcastTxStage(stage: PortEvent & { kind: 'txStage' }): void {
  broadcast(stage);
}

export function broadcastApproval(id: string | null): void {
  broadcast({ kind: 'approval', id });
}

// Fully idle: nothing watching, nothing in flight, no decision pending. An
// approval popup may hold no balances port, so it's checked explicitly — don't
// tear the wallet down under a pending dApp decision.
function idle(): boolean {
  return (
    ports.size === 0 &&
    setupPorts.size === 0 &&
    opsInFlight === 0 &&
    readsInFlight === 0 &&
    !hasPendingApproval()
  );
}

function cancelTeardown(): void {
  if (teardownTimer !== null) {
    clearTimeout(teardownTimer);
    teardownTimer = null;
  }
}

// Debounced idle teardown. Re-checks idle() when the timer fires (a port/op may
// have arrived during the delay).
function maybeScheduleTeardown(): void {
  if (!idle()) return;
  cancelTeardown();
  teardownTimer = setTimeout(() => {
    teardownTimer = null;
    if (idle()) void settleIdle();
  }, TEARDOWN_DELAY_MS);
}

// The unlocked session that keeps syncing with no window open, which only auto-lock
// "never" allows: that setting already keeps the seed in memory indefinitely.
async function sessionThatKeepsSyncing(): Promise<Session | null> {
  if ((await getSettings()).autoLockMinutes !== null) return null;
  return getSession();
}

// An idle wallet exits unless it keeps syncing, in which case a service worker that
// restarted re-attaches so balance snapshots keep being saved. Exiting is the fallback,
// a start that fails included: with no window open, nothing would retry it.
async function settleIdle(): Promise<void> {
  const session = await sessionThatKeepsSyncing().catch(() => null);
  if (!idle()) return;
  if (!session) return teardown();
  try {
    if (currentKey === null) await startSync(session, await getNetworkConfig());
    else await pendingStart;
  } catch {
    // No longer idle: a panel that opened shared the start and has its failure, and
    // this check runs again when the activity ends.
    if (!idle()) return;
    void recordTiming('sync', 'idle: the background sync failed to start, exiting');
    await teardown();
  }
}

// Full exit: stop the sync engine (awaits its final sync-state save to IDB),
// then close the offscreen document — the worker + WASM heap die with it, and
// with nothing left pinging the SW, Chrome suspends it.
//
// The stop MUST finish before the close, or we'd kill the process mid
// cache-write. syncStop is unconditional (not gated on currentKey): a dApp op
// can start a worker-side sync without ever going through startSync, and that
// sync still needs its final save. Because the stop takes seconds, we snapshot
// the lifecycle epoch first and — unless forced — abort the close if activity
// returned meanwhile (a reconnecting panel or a dApp op bumps the epoch),
// leaving its freshly (re)started sync alive in the open document instead of
// closing it underneath. lockNow passes { force: true }: locking must drop key
// material even with the panel open on the lock screen.
export async function teardown(opts?: { force?: boolean }): Promise<void> {
  const epoch = lifecycleEpoch;
  currentKey = null; // next startSync must re-ensure the (possibly recreated) doc
  if (!(await offscreen.exists())) return; // already gone — nothing to stop or close
  await offscreen.syncStop().catch(() => {});
  if (!opts?.force && (epoch !== lifecycleEpoch || !idle())) return;
  await offscreen.close();
}

// Called once at service-worker startup. Chrome may have terminated the
// previous SW instance while the offscreen document was still open (any >30s
// gap in event traffic does it); this instance then starts with an empty ports
// set that nothing ever prunes to zero — so without this check a wallet whose
// panel closed during the gap would keep syncing, seed in worker memory, with
// no window open, even where auto-lock is not "never". Scheduling the normal
// debounced teardown covers it: a surviving panel reconnects its port within ~1s
// (see usePanelEvents), which cancels the timer, and settleIdle() decides.
export function reconcileStartup(): void {
  maybeScheduleTeardown();
}

/** Wire once from the background entrypoint: fan offscreen updates out to ports. */
export function registerSyncEvents(): void {
  offscreenOn('os/eventBalances', ({ data }) => {
    // First emission only: it is the moment the panel can finally render, so it
    // is the number the "why is unlock slow" question is actually about. Later
    // emissions arrive ~1s apart and would drown the timeline.
    if (!sawBalancesSinceStart) {
      sawBalancesSinceStart = true;
      void recordTiming('marker', 'first balances emission (panel can render)');
    }
    try {
      const balances = deserializeBalances(data);
      const percentage = balances.syncProgress?.percentage ?? -1;
      if (balances.synced !== lastBalancesSynced || percentage !== lastProgressPct) lastProgressAt = Date.now();
      lastBalancesSynced = balances.synced === true;
      lastProgressPct = percentage;
    } catch {
      /* an unreadable payload leaves the previous answer standing */
    }
    void saveSnapshot(data);
    broadcast({ kind: 'balances', data });
  });
  offscreenOn('os/eventSyncMessage', ({ data }) => {
    void recordTiming('sync', data);
    broadcast({ kind: 'syncMessage', message: data });
  });
  offscreenOn('os/eventProofLog', ({ data }) => {
    void recordTiming('proof', data);
  });
  offscreenOn('os/eventTxStage', ({ data }) => {
    void recordTiming('tx', `tx: ${data}`);
    const since = Date.now();
    lastTxStage = { stage: data, since };
    broadcast({ kind: 'txStage', stage: data, since });
  });
  offscreenOn('os/eventActivityChanged', ({ data }) => {
    broadcast({ kind: 'activityChanged', hash: data });
  });
  offscreenOn('os/eventRelayState', ({ data }) => {
    // Cached like the balances snapshot: the panel mounts long after the relay
    // first failed, and a state that only arrives on change would leave it
    // blank until the next attempt an entire minute later.
    lastRelayState = data;
    broadcast({ kind: 'relayState', state: data });
  });
}
