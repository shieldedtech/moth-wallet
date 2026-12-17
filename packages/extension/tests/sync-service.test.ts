import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Browser } from 'wxt/browser';

// Drive sync-service's teardown logic against a mocked offscreen document. The
// deps it touches during teardown/scheduling are stubbed; the real module's
// port/op/epoch/timer state is what we exercise.
const exists = vi.fn<() => Promise<boolean>>();
const syncStop = vi.fn<() => Promise<void>>();
const close = vi.fn<() => Promise<void>>();
const syncEnsure = vi.fn<() => Promise<void>>();
vi.mock('../lib/background/offscreen-client', () => ({
  offscreen: {
    exists: () => exists(),
    syncStop: () => syncStop(),
    close: () => close(),
    syncEnsure: (...a: unknown[]) => syncEnsure(...(a as [])),
  },
}));

// registerSyncEvents subscribes through offscreenOn; capture the handlers so a
// test can emit a balances event at a chosen moment in the lifecycle.
const offscreenHandlers = new Map<string, (msg: { data: unknown }) => void>();
vi.mock('../lib/offscreen/messaging', () => ({
  offscreenOn: (event: string, fn: (msg: { data: unknown }) => void) => {
    offscreenHandlers.set(event, fn);
  },
}));

const hasPendingApproval = vi.fn<() => boolean>();
vi.mock('../lib/background/approvals', () => ({ hasPendingApproval: () => hasPendingApproval() }));

vi.mock('../lib/background/keepalive', () => ({ acquireKeepalive: vi.fn(), releaseKeepalive: vi.fn() }));

// The idle path reads auto-lock and the session. Defaults: a timeout, and locked.
const getSettings = vi.fn<() => Promise<{ autoLockMinutes: number | null }>>();
const getSession = vi.fn<() => Promise<unknown>>();
const getNetworkConfig = vi.fn<() => Promise<unknown>>();
vi.mock('../lib/background/settings', () => ({
  getSettings: () => getSettings(),
  getNetworkConfig: () => getNetworkConfig(),
}));
vi.mock('../lib/background/session', () => ({ getSession: () => getSession() }));

function resetIdleDeps(): void {
  getSettings.mockReset().mockResolvedValue({ autoLockMinutes: 60 });
  getSession.mockReset().mockResolvedValue(null);
  getNetworkConfig.mockReset().mockResolvedValue({ id: 'preprod' });
}
resetIdleDeps();

const recordTiming = vi.fn<(source: string, message: string) => Promise<void>>();
vi.mock('../lib/background/timings', () => ({
  record: (source: string, message: string) => recordTiming(source, message),
}));

const TEARDOWN_DELAY_MS = 10_000;

function fakePort() {
  const listeners: Array<() => void> = [];
  const messageListeners: Array<(msg: unknown) => void> = [];
  const port = {
    postMessage: vi.fn(),
    onDisconnect: {
      addListener: (fn: () => void) => {
        listeners.push(fn);
      },
    },
    onMessage: {
      addListener: (fn: (msg: unknown) => void) => {
        messageListeners.push(fn);
      },
    },
    sender: undefined,
  } as unknown as Browser.runtime.Port;
  return {
    port,
    disconnect: () => listeners.forEach((fn) => fn()),
    send: (msg: unknown) => messageListeners.forEach((fn) => fn(msg)),
  };
}

describe('sync-service teardown', () => {
  // Fresh module state per test — sync-service keeps ports/opsInFlight/epoch/timer
  // in module scope, and there's no reset hook.
  let sync: typeof import('../lib/background/sync-service');

  beforeEach(async () => {
    vi.resetModules();
    exists.mockReset().mockResolvedValue(true);
    syncStop.mockReset().mockResolvedValue(undefined);
    close.mockReset().mockResolvedValue(undefined);
    syncEnsure.mockReset().mockResolvedValue(undefined);
    hasPendingApproval.mockReset().mockReturnValue(false);
    recordTiming.mockReset().mockResolvedValue(undefined);
    resetIdleDeps();
    sync = await import('../lib/background/sync-service');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('tears down after the debounce when idle: syncStop then close', async () => {
    vi.useFakeTimers();
    const { port, disconnect } = fakePort();
    sync.addPort(port);
    disconnect(); // last port gone → schedules the debounced teardown

    await vi.advanceTimersByTimeAsync(TEARDOWN_DELAY_MS);

    expect(syncStop).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('aborts the close when a port arrives during the (slow) syncStop', async () => {
    let releaseStop!: () => void;
    syncStop.mockImplementation(() => new Promise<void>((resolve) => (releaseStop = resolve)));

    const done = sync.teardown();
    await Promise.resolve(); // let teardown pass exists() and reach the syncStop await
    expect(syncStop).toHaveBeenCalledTimes(1);

    sync.addPort(fakePort().port); // activity returns mid-stop → bumps the epoch
    releaseStop();
    await done;

    expect(close).not.toHaveBeenCalled();
  });

  // The regression. A stop against an unreachable node never settled, and every
  // caller inherited the hang — the settings save, the idle teardown, the lock.
  it('closes a document that never answers the stop', async () => {
    vi.useFakeTimers();
    syncStop.mockImplementation(() => new Promise<void>(() => {}));

    const stopped = sync.stopSync();
    await vi.advanceTimersByTimeAsync(45_000);
    await stopped;

    expect(close).toHaveBeenCalledTimes(1);
  });

  it('leaves the document alone when the engine answers the stop', async () => {
    await sync.stopSync();

    expect(syncStop).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
  });

  // Switching network from the loading screen. The worker is inside the
  // synchronous dust restore and cannot answer the stop for minutes.
  it('closes an engine still restoring its caches without waiting for the stop', async () => {
    syncStop.mockImplementation(() => new Promise<void>(() => {}));
    await sync.startSync({ seedHex: 'ab'.repeat(32), walletName: 'Account-1' } as never, { id: 'preprod' } as never);

    await sync.stopSync();

    expect(syncStop).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('asks an engine that has emitted balances to stop, so it saves its state', async () => {
    sync.registerSyncEvents();
    await sync.startSync({ seedHex: 'ab'.repeat(32), walletName: 'Account-1' } as never, { id: 'preprod' } as never);
    offscreenHandlers.get('os/eventBalances')?.({ data: '{"dust":"1"}' });

    await sync.stopSync();

    expect(syncStop).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
  });

  it('closes a document that cannot be reached at all', async () => {
    syncStop.mockRejectedValue(new Error('Offscreen document did not become ready'));

    await sync.stopSync();

    expect(close).toHaveBeenCalledTimes(1);
  });

  it('force-closes even while a port is open (lock)', async () => {
    sync.addPort(fakePort().port); // not idle

    await sync.teardown({ force: true });

    expect(syncStop).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  // A feed read left pending when the panel closed used to count as an op, so an
  // unreachable node kept the auto-lock deferred for as long as the read hung (#355).
  it('a panel read keeps the document up without deferring the auto-lock', async () => {
    vi.useFakeTimers();
    const { port, disconnect } = fakePort();
    sync.addPort(port);
    sync.beginRead();
    disconnect();

    expect(sync.hasOpsInFlight()).toBe(false);
    await vi.advanceTimersByTimeAsync(TEARDOWN_DELAY_MS * 2);
    expect(close).not.toHaveBeenCalled();

    sync.endRead();
    await vi.advanceTimersByTimeAsync(TEARDOWN_DELAY_MS);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('does nothing when no document exists', async () => {
    exists.mockResolvedValue(false);

    await sync.teardown();

    expect(syncStop).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it('explicitly clears stale setup state when a panel reconnects', () => {
    const { port } = fakePort();

    sync.addPort(port);

    expect(port.postMessage).toHaveBeenCalledWith({ kind: 'setupOpen', open: false });
  });

  it('reports a reattached setup tab to a connecting panel', () => {
    sync.addSetupPort(fakePort().port);
    const { port } = fakePort();

    sync.addPort(port);

    expect(port.postMessage).toHaveBeenCalledWith({ kind: 'setupOpen', open: true });
  });

  it('notifies an open panel when cached balances are reset', async () => {
    const { port } = fakePort();
    sync.addPort(port);

    await sync.clearSnapshot();

    expect(port.postMessage).toHaveBeenCalledWith({ kind: 'syncReset' });
  });

  // A fresh SW instance (the previous one was terminated) starts with an empty
  // ports set: reconcileStartup must close a leftover offscreen document unless
  // a surviving panel reconnects during the debounce.
  it('reconcileStartup tears down a leftover document when nothing reattaches', async () => {
    vi.useFakeTimers();
    sync.reconcileStartup();

    await vi.advanceTimersByTimeAsync(TEARDOWN_DELAY_MS);

    expect(syncStop).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('reconcileStartup spares the document when a port reconnects within the debounce', async () => {
    vi.useFakeTimers();
    sync.reconcileStartup();
    sync.addPort(fakePort().port); // panel reconnects ~1s after the SW restart

    await vi.advanceTimersByTimeAsync(TEARDOWN_DELAY_MS);

    expect(syncStop).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  // An approval can be raised without a port or an op, so it does not cancel the timer.
  it('does not exit when an approval is raised during the debounce', async () => {
    vi.useFakeTimers();
    const { port, disconnect } = fakePort();
    sync.addPort(port);
    disconnect();
    hasPendingApproval.mockReturnValue(true);

    await vi.advanceTimersByTimeAsync(TEARDOWN_DELAY_MS);

    expect(getSettings).not.toHaveBeenCalled();
    expect(syncStop).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it('does not exit when a window opens while the idle check reads the settings', async () => {
    let answer: (settings: { autoLockMinutes: number | null }) => void = () => {};
    getSettings.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    vi.useFakeTimers();
    const { port, disconnect } = fakePort();
    sync.addPort(port);
    disconnect();
    await vi.advanceTimersByTimeAsync(TEARDOWN_DELAY_MS);

    sync.addPort(fakePort().port);
    answer({ autoLockMinutes: 60 });
    await vi.advanceTimersByTimeAsync(0);

    expect(syncStop).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  describe('with auto-lock set to never', () => {
    const session = { seedHex: 'ab'.repeat(32), walletName: 'Account-2' };

    beforeEach(() => {
      getSettings.mockResolvedValue({ autoLockMinutes: null });
      getSession.mockResolvedValue(session);
    });

    it('keeps an unlocked wallet syncing after its last window closes', async () => {
      vi.useFakeTimers();
      const { port, disconnect } = fakePort();
      sync.addPort(port);
      disconnect();

      await vi.advanceTimersByTimeAsync(TEARDOWN_DELAY_MS);

      expect(syncStop).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
    });

    it('still exits once the wallet is locked', async () => {
      getSession.mockResolvedValue(null);
      vi.useFakeTimers();
      const { port, disconnect } = fakePort();
      sync.addPort(port);
      disconnect();

      await vi.advanceTimersByTimeAsync(TEARDOWN_DELAY_MS);

      expect(syncStop).toHaveBeenCalledTimes(1);
      expect(close).toHaveBeenCalledTimes(1);
    });

    it('exits when the settings cannot be read', async () => {
      getSettings.mockRejectedValue(new Error('storage unavailable'));
      vi.useFakeTimers();
      const { port, disconnect } = fakePort();
      sync.addPort(port);
      disconnect();

      await vi.advanceTimersByTimeAsync(TEARDOWN_DELAY_MS);

      expect(close).toHaveBeenCalledTimes(1);
    });

    // A restarted service worker has no currentKey, so balance emissions from the
    // still-running engine would not be saved until it re-attaches.
    it('reconcileStartup re-attaches to the running sync instead of closing it', async () => {
      vi.useFakeTimers();
      sync.reconcileStartup();

      await vi.advanceTimersByTimeAsync(TEARDOWN_DELAY_MS);

      expect(syncEnsure).toHaveBeenCalledTimes(1);
      expect(syncEnsure).toHaveBeenCalledWith(expect.objectContaining({ walletName: 'Account-2' }));
      expect(close).not.toHaveBeenCalled();
    });

    // Nothing retries a failed re-attach with no window open, and the engine it
    // leaves behind saves no snapshots, so it exits like every other failure.
    it('exits and records it when the re-attach fails', async () => {
      syncEnsure.mockRejectedValue(new Error('Offscreen document did not become ready'));
      vi.useFakeTimers();
      sync.reconcileStartup();

      await vi.advanceTimersByTimeAsync(TEARDOWN_DELAY_MS);

      expect(syncEnsure).toHaveBeenCalledTimes(1);
      expect(recordTiming).toHaveBeenCalledWith('sync', expect.stringContaining('failed to start'));
      expect(syncStop).toHaveBeenCalledTimes(1);
      expect(close).toHaveBeenCalledTimes(1);
    });

    it('exits when the network settings cannot be read for the re-attach', async () => {
      getNetworkConfig.mockRejectedValue(new Error('storage unavailable'));
      vi.useFakeTimers();
      sync.reconcileStartup();

      await vi.advanceTimersByTimeAsync(TEARDOWN_DELAY_MS);

      expect(syncEnsure).not.toHaveBeenCalled();
      expect(close).toHaveBeenCalledTimes(1);
    });

    // A panel that opens during the re-attach shares it. An early return told the panel
    // its sync had started, so the failure reached nobody and nothing retried it.
    it('gives a panel that opened during a failed re-attach the failure, and keeps its document', async () => {
      let failEnsure: (error: Error) => void = () => {};
      syncEnsure.mockReturnValue(new Promise<void>((_, reject) => (failEnsure = reject)));
      vi.useFakeTimers();
      sync.reconcileStartup();
      await vi.advanceTimersByTimeAsync(TEARDOWN_DELAY_MS);

      sync.addPort(fakePort().port);
      const panelStart = sync.startSync(session as never, { id: 'preprod' } as never);
      const panelFails = expect(panelStart).rejects.toThrow('did not become ready');
      failEnsure(new Error('Offscreen document did not become ready'));
      await panelFails;
      await vi.advanceTimersByTimeAsync(0);

      expect(syncEnsure).toHaveBeenCalledTimes(1);
      expect(recordTiming).not.toHaveBeenCalledWith('sync', expect.stringContaining('exiting'));
      expect(syncStop).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
    });

    // The reverse order: the panel's own start is still in flight when the panel
    // closes, so the idle check waits it out instead of taking it for a running sync.
    it('exits when a start still in flight at the idle check fails with no window open', async () => {
      let failEnsure: (error: Error) => void = () => {};
      syncEnsure.mockReturnValue(new Promise<void>((_, reject) => (failEnsure = reject)));
      vi.useFakeTimers();
      const { port, disconnect } = fakePort();
      sync.addPort(port);
      const panelStart = sync.startSync(session as never, { id: 'preprod' } as never);
      const panelFails = expect(panelStart).rejects.toThrow('did not become ready');
      disconnect();
      await vi.advanceTimersByTimeAsync(TEARDOWN_DELAY_MS);
      expect(close).not.toHaveBeenCalled();

      failEnsure(new Error('Offscreen document did not become ready'));
      await panelFails;
      await vi.advanceTimersByTimeAsync(0);

      expect(syncEnsure).toHaveBeenCalledTimes(1);
      expect(recordTiming).toHaveBeenCalledWith('sync', expect.stringContaining('failed to start'));
      expect(syncStop).toHaveBeenCalledTimes(1);
      expect(close).toHaveBeenCalledTimes(1);
    });

    it('does not re-ensure a sync this worker already started', async () => {
      vi.useFakeTimers();
      await sync.startSync(session as never, { id: 'preprod' } as never);
      const { port, disconnect } = fakePort();
      sync.addPort(port);
      disconnect();

      await vi.advanceTimersByTimeAsync(TEARDOWN_DELAY_MS);

      expect(syncEnsure).toHaveBeenCalledTimes(1);
      expect(close).not.toHaveBeenCalled();
    });
  });
});

// The cached snapshot is what lets a reopened panel render immediately instead
// of sitting on the interstitial while the SDK restores its caches (a
// multi-megabyte dust state). It must survive a restart of the same account and
// must not survive an account switch.
describe('sync-service snapshot reuse', () => {
  const SNAPSHOT = 'balances.snapshot';
  const OWNER = 'balances.snapshot.owner';
  const session = { seedHex: 'ab'.repeat(32), walletName: 'Account-2' } as never;
  const network = { id: 'preprod' } as never;

  let sync: typeof import('../lib/background/sync-service');
  let storage: {
    get(k: string): Promise<Record<string, unknown>>;
    set(v: Record<string, unknown>): Promise<void>;
    remove(k: string): Promise<void>;
  };

  beforeEach(async () => {
    vi.resetModules();
    syncEnsure.mockReset().mockResolvedValue(undefined);
    exists.mockReset().mockResolvedValue(true);
    hasPendingApproval.mockReset().mockReturnValue(false);
    sync = await import('../lib/background/sync-service');
    const { browser } = await import('wxt/browser');
    storage = browser.storage.session as unknown as typeof storage;
    // Session storage outlives the test, so an owner written by a sibling would
    // otherwise decide the outcome of a test that relies on there being none.
    await storage.remove(OWNER);
    await storage.set({ [SNAPSHOT]: '{"dust":"1"}' });
  });

  it('keeps the snapshot when the same account restarts (idle teardown, SW recycle)', async () => {
    await storage.set({ [OWNER]: 'preprod/Account-2' });

    await sync.startSync(session, network);

    expect((await storage.get(SNAPSHOT))[SNAPSHOT]).toBe('{"dust":"1"}');
    expect(syncEnsure).toHaveBeenCalledTimes(1);
  });

  it('drops the snapshot when the account differs', async () => {
    await storage.set({ [OWNER]: 'preprod/Account-1' });

    await sync.startSync(session, network);

    expect((await storage.get(SNAPSHOT))[SNAPSHOT]).toBeUndefined();
  });

  it('drops an unattributable snapshot', async () => {
    // No owner recorded — e.g. written by a dApp-initiated sync that never went
    // through startSync. Not safe to show under a named account.
    await sync.startSync(session, network);

    expect((await storage.get(SNAPSHOT))[SNAPSHOT]).toBeUndefined();
  });
});

// The panel blanks to "Getting things ready" and reloads itself, with no user
// action and regardless of auto-lock. Reported against 0.10.11.
//
// The path: teardown() clears currentKey before the slow syncStop, and the
// engine keeps emitting balances for the seconds that stop takes. Those
// emissions used to be saved with an empty owner, so the NEXT startSync saw a
// mismatch, called clearSnapshot() and broadcast syncReset — which is what
// empties the panel.
describe('sync-service snapshot ownership during teardown', () => {
  const SNAPSHOT = 'balances.snapshot';
  const OWNER = 'balances.snapshot.owner';
  const session = { seedHex: 'ab'.repeat(32), walletName: 'Account-2' } as never;
  const network = { id: 'preprod' } as never;

  let sync: typeof import('../lib/background/sync-service');
  let storage: {
    get(k: string): Promise<Record<string, unknown>>;
    set(v: Record<string, unknown>): Promise<void>;
    remove(k: string | string[]): Promise<void>;
  };

  beforeEach(async () => {
    vi.resetModules();
    offscreenHandlers.clear();
    syncEnsure.mockReset().mockResolvedValue(undefined);
    exists.mockReset().mockResolvedValue(true);
    syncStop.mockReset().mockResolvedValue(undefined);
    close.mockReset().mockResolvedValue(undefined);
    hasPendingApproval.mockReset().mockReturnValue(false);
    sync = await import('../lib/background/sync-service');
    const { browser } = await import('wxt/browser');
    storage = browser.storage.session as unknown as typeof storage;
    // Session storage outlives the test. Without this, an owner a sibling wrote
    // would satisfy the owner assertions below whatever this test's code did.
    await storage.remove([SNAPSHOT, OWNER]);
    sync.registerSyncEvents();
  });

  const emitBalances = async (payload: string) => {
    offscreenHandlers.get('os/eventBalances')?.({ data: payload });
    await Promise.resolve();
    await Promise.resolve();
  };

  it('records the owner while an account is active', async () => {
    await sync.startSync(session, network);
    await emitBalances('{"dust":"1"}');
    expect((await storage.get(OWNER))[OWNER]).toBe('preprod/Account-2');
  });

  it('does not overwrite a good owner with balances arriving after teardown', async () => {
    await sync.startSync(session, network);
    await emitBalances('{"dust":"1"}');

    // teardown() nulls currentKey up front; the engine is still emitting.
    await sync.teardown({ force: true });
    await emitBalances('{"dust":"2"}');

    // The owner must still attribute the snapshot to the account that produced
    // it. An empty owner here is what blanks the panel on the next start.
    expect((await storage.get(OWNER))[OWNER]).toBe('preprod/Account-2');
  });

  it('so the same account restarting keeps its snapshot', async () => {
    await sync.startSync(session, network);
    await emitBalances('{"dust":"1"}');
    await sync.teardown({ force: true });
    await emitBalances('{"dust":"2"}');

    await sync.startSync(session, network);

    // Survived: no clearSnapshot(), so no syncReset, so the panel keeps
    // rendering instead of falling back to the loading screen.
    expect((await storage.get(SNAPSHOT))[SNAPSHOT]).toBe('{"dust":"1"}');
  });
});

// A transaction stage is state, not just an event: a WASM proof runs for
// minutes, and a panel opened (or a dApp approval closed) mid-way has to learn
// that the wallet is working, and since when. The background therefore keeps
// the live stage, replays it to each new port, and clears it when the op ends.
describe('sync-service transaction stage', () => {
  let sync: typeof import('../lib/background/sync-service');

  beforeEach(async () => {
    vi.resetModules();
    exists.mockReset().mockResolvedValue(true);
    syncStop.mockReset().mockResolvedValue(undefined);
    close.mockReset().mockResolvedValue(undefined);
    hasPendingApproval.mockReset().mockReturnValue(false);
    offscreenHandlers.clear();
    sync = await import('../lib/background/sync-service');
    sync.registerSyncEvents();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const emitStage = (stage: string) => offscreenHandlers.get('os/eventTxStage')!({ data: stage });

  it('stamps each stage with when it began and broadcasts it', () => {
    vi.useFakeTimers({ now: 1_000 });
    const { port } = fakePort();
    sync.addPort(port);

    emitStage('proving');

    expect(port.postMessage).toHaveBeenCalledWith({ kind: 'txStage', stage: 'proving', since: 1_000 });
  });

  it('replays the stage in progress to a port that connects mid-op', () => {
    vi.useFakeTimers({ now: 5_000 });
    sync.beginOp();
    emitStage('proving');
    vi.setSystemTime(65_000);

    const { port } = fakePort();
    sync.addPort(port);

    expect(port.postMessage).toHaveBeenCalledWith({ kind: 'txStage', stage: 'proving', since: 5_000 });
  });

  it('clears the stage for every port when the last op ends, and not before', () => {
    vi.useFakeTimers();
    const { port } = fakePort();
    sync.addPort(port);
    sync.beginOp();
    sync.beginOp(); // a second, overlapping op (a dApp request during a send)
    emitStage('submitting');

    sync.endOp();
    expect(port.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'txStage', stage: null }));

    sync.endOp();
    expect(port.postMessage).toHaveBeenCalledWith({ kind: 'txStage', stage: null, since: null });

    // Nothing to replay any more.
    const { port: late } = fakePort();
    sync.addPort(late);
    expect(late.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'txStage' }));
  });

  it('does not broadcast a clear when no stage was ever reported', () => {
    vi.useFakeTimers();
    const { port } = fakePort();
    sync.addPort(port);

    sync.beginOp();
    sync.endOp();

    expect(port.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'txStage' }));
  });
});

// syncDefersAutoLock feeds the auto-lock: a panel watching an engine that is still
// progressing and not yet synced defers the lock; stall, completion, panel close or
// the cap release it, and the cap runs from the first deferral of each sync.
// Opening another extension's side panel hides Moth's without closing it, so the
// port stays open. A dApp prompt was then sent only to the hidden panel and the
// request waited until the user opened Moth themselves (Brave + 1AM, 2026-11-04).
describe('sync-service panel visibility', () => {
  let sync: typeof import('../lib/background/sync-service');

  beforeEach(async () => {
    vi.resetModules();
    hasPendingApproval.mockReset().mockReturnValue(false);
    sync = await import('../lib/background/sync-service');
  });

  it('a panel covered by another panel keeps its port but is not visible', () => {
    const panel = fakePort();
    sync.addPort(panel.port);
    expect(sync.hasVisiblePanel()).toBe(true);

    panel.send({ kind: 'visibility', visible: false });
    expect(sync.hasOpenPorts()).toBe(true);
    expect(sync.hasVisiblePanel()).toBe(false);

    panel.send({ kind: 'visibility', visible: true });
    expect(sync.hasVisiblePanel()).toBe(true);
  });

  it('one visible panel is enough, and a closed hidden panel is forgotten', () => {
    const covered = fakePort();
    const shown = fakePort();
    sync.addPort(covered.port);
    sync.addPort(shown.port);
    covered.send({ kind: 'visibility', visible: false });
    expect(sync.hasVisiblePanel()).toBe(true);

    shown.send({ kind: 'visibility', visible: false });
    expect(sync.hasVisiblePanel()).toBe(false);

    shown.disconnect();
    covered.disconnect();
    expect(sync.hasOpenPorts()).toBe(false);
    expect(sync.hasVisiblePanel()).toBe(false);
  });

  it('ignores other messages on the port', () => {
    const panel = fakePort();
    sync.addPort(panel.port);
    panel.send({ kind: 'something-else' });
    panel.send(null);
    expect(sync.hasVisiblePanel()).toBe(true);
  });
});

describe('sync-service syncDefersAutoLock', () => {
  const session = { seedHex: 'ab'.repeat(32), walletName: 'Account-2' } as never;
  const network = { id: 'preprod' } as never;
  const MIN = 60_000;
  let sync: typeof import('../lib/background/sync-service');

  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers({ now: Date.parse('2026-07-17T12:00:00Z') });
    offscreenHandlers.clear();
    syncEnsure.mockReset().mockResolvedValue(undefined);
    exists.mockReset().mockResolvedValue(true);
    syncStop.mockReset().mockResolvedValue(undefined);
    close.mockReset().mockResolvedValue(undefined);
    hasPendingApproval.mockReset().mockReturnValue(false);
    sync = await import('../lib/background/sync-service');
    sync.registerSyncEvents();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const emitBalances = (synced: boolean, percentage: number) =>
    offscreenHandlers.get('os/eventBalances')!({ data: JSON.stringify({ synced, coins: {}, syncProgress: { percentage } }) });

  it('is false with no panel, and false with a panel but no engine', async () => {
    expect(sync.syncDefersAutoLock()).toBe(false);
    sync.addPort(fakePort().port);
    expect(sync.syncDefersAutoLock()).toBe(false);
  });

  it('defers from sync start (restoring, nothing emitted) until the engine reports synced', async () => {
    sync.addPort(fakePort().port);
    await sync.startSync(session, network);
    expect(sync.syncDefersAutoLock()).toBe(true);

    vi.advanceTimersByTime(2 * MIN);
    emitBalances(false, 0.4);
    expect(sync.syncDefersAutoLock()).toBe(true);

    emitBalances(true, 1);
    expect(sync.syncDefersAutoLock()).toBe(false);
  });

  it('releases when the panel closes even mid-sync (the idle teardown takes over)', async () => {
    const { port, disconnect } = fakePort();
    sync.addPort(port);
    await sync.startSync(session, network);
    emitBalances(false, 0.4);

    disconnect();

    expect(sync.syncDefersAutoLock()).toBe(false);
  });

  it('releases a sync that stops reporting progress, and resumes deferring when it moves again', async () => {
    sync.addPort(fakePort().port);
    await sync.startSync(session, network);
    emitBalances(false, 0.4);

    vi.advanceTimersByTime(2 * MIN);
    emitBalances(false, 0.4); // same percentage: not progress
    vi.advanceTimersByTime(1 * MIN + 1);
    expect(sync.syncDefersAutoLock()).toBe(false);

    emitBalances(false, 0.41);
    expect(sync.syncDefersAutoLock()).toBe(true);
  });

  it('never defers past the cap, even with steady progress, and does not restart the cap on release', async () => {
    sync.addPort(fakePort().port);
    await sync.startSync(session, network);
    let pct = 0.1;
    for (let minute = 0; minute < 30; minute++) {
      emitBalances(false, (pct += 0.01));
      expect(sync.syncDefersAutoLock()).toBe(true);
      vi.advanceTimersByTime(MIN);
    }
    emitBalances(false, (pct += 0.01));
    expect(sync.syncDefersAutoLock()).toBe(false);
    vi.advanceTimersByTime(MIN);
    emitBalances(false, (pct += 0.01));
    expect(sync.syncDefersAutoLock()).toBe(false);
  });

  it('starts a fresh cap for a new sync', async () => {
    sync.addPort(fakePort().port);
    await sync.startSync(session, network);
    for (let minute = 0; minute < 31; minute++) {
      emitBalances(false, 0.1 + minute * 0.01);
      sync.syncDefersAutoLock();
      vi.advanceTimersByTime(MIN);
    }
    expect(sync.syncDefersAutoLock()).toBe(false);

    await sync.startSync({ seedHex: 'cd'.repeat(32), walletName: 'Account-3' } as never, network);

    expect(sync.syncDefersAutoLock()).toBe(true);
  });
});

describe('startSync after an endpoint change', () => {
  const session = { seedHex: 'ab'.repeat(32), walletName: 'Seed 1' } as never;
  const before = {
    id: 'undeployed',
    nodeUrl: 'ws://localhost:9954',
    indexerUrl: 'http://localhost:8088/api/v4/graphql',
    prover: { type: 'server', url: 'http://localhost:6310' },
  };
  const after = { ...before, indexerUrl: 'http://localhost:8098/api/v4/graphql' };
  let sync: typeof import('../lib/background/sync-service');

  beforeEach(async () => {
    vi.resetModules();
    syncEnsure.mockReset().mockResolvedValue(undefined);
    syncStop.mockReset().mockResolvedValue(undefined);
    exists.mockReset().mockResolvedValue(true);
    hasPendingApproval.mockReset().mockReturnValue(false);
    sync = await import('../lib/background/sync-service');
  });

  it('starts the newer endpoints when the previous restart registered after their stop', async () => {
    // The next save's stop lands while the previous start is still reading the snapshot owner.
    const previous = sync.startSync(session, before as never);
    await sync.stopSync();
    await previous;
    await vi.waitFor(() => expect(syncEnsure).toHaveBeenCalledTimes(1));

    await sync.startSync(session, after as never);

    expect(syncEnsure).toHaveBeenCalledTimes(2);
    expect(syncEnsure).toHaveBeenLastCalledWith(expect.objectContaining({ network: after }));
  });

  it('still treats a repeat start with the same endpoints as a no-op', async () => {
    await sync.startSync(session, after as never);
    await sync.startSync(session, { ...after } as never);

    expect(syncEnsure).toHaveBeenCalledTimes(1);
  });
});

describe('sync-service activity fan-out', () => {
  let sync: typeof import('../lib/background/sync-service');

  beforeEach(async () => {
    vi.resetModules();
    offscreenHandlers.clear();
    exists.mockReset().mockResolvedValue(true);
    syncStop.mockReset().mockResolvedValue(undefined);
    close.mockReset().mockResolvedValue(undefined);
    syncEnsure.mockReset().mockResolvedValue(undefined);
    hasPendingApproval.mockReset().mockReturnValue(false);
    sync = await import('../lib/background/sync-service');
    sync.registerSyncEvents();
  });

  it('relays a host activity change to every open panel port', () => {
    const { port } = fakePort();
    sync.addPort(port);

    offscreenHandlers.get('os/eventActivityChanged')?.({ data: 'a'.repeat(64) });

    expect(port.postMessage).toHaveBeenCalledWith({ kind: 'activityChanged', hash: 'a'.repeat(64) });
  });
});

// A second caller used to return at once while the first start was still in flight,
// as if the sync had started, so its failure reached nobody and nothing retried it.
describe('startSync with a start already in flight', () => {
  const session = { seedHex: 'ab'.repeat(32), walletName: 'Account-1' } as never;
  const network = { id: 'preprod' };
  const NOT_READY = 'Offscreen document did not become ready';
  let sync: typeof import('../lib/background/sync-service');
  let ensure: { resolve: () => void; reject: (error: Error) => void };

  beforeEach(async () => {
    vi.resetModules();
    exists.mockReset().mockResolvedValue(true);
    syncStop.mockReset().mockResolvedValue(undefined);
    close.mockReset().mockResolvedValue(undefined);
    hasPendingApproval.mockReset().mockReturnValue(false);
    // The first ensure stays pending until the test settles it; later ones succeed.
    syncEnsure.mockReset().mockResolvedValue(undefined);
    syncEnsure.mockReturnValueOnce(new Promise<void>((resolve, reject) => (ensure = { resolve, reject })));
    sync = await import('../lib/background/sync-service');
  });

  /** Starts a sync and returns once its ensure is in flight. */
  async function startInFlight(): Promise<{ done: Promise<void> }> {
    const done = sync.startSync(session, network as never);
    await vi.waitFor(() => expect(syncEnsure).toHaveBeenCalledTimes(1));
    return { done };
  }

  it('gives a second caller for the same target the failure of the first', async () => {
    const first = await startInFlight();
    const second = sync.startSync(session, { ...network } as never);
    const firstFails = expect(first.done).rejects.toThrow(NOT_READY);
    const secondFails = expect(second).rejects.toThrow(NOT_READY);

    ensure.reject(new Error(NOT_READY));

    await firstFails;
    await secondFails;
    expect(syncEnsure).toHaveBeenCalledTimes(1);
  });

  it('keeps a second caller waiting until the first start has succeeded', async () => {
    const first = await startInFlight();
    let secondSettled = false;
    const second = sync.startSync(session, { ...network } as never).then(() => {
      secondSettled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(secondSettled).toBe(false);

    ensure.resolve();

    await first.done;
    await second;
    expect(syncEnsure).toHaveBeenCalledTimes(1);
  });

  it('starts afresh when a caller retries after the shared failure', async () => {
    const first = await startInFlight();
    const firstFails = expect(first.done).rejects.toThrow(NOT_READY);
    ensure.reject(new Error(NOT_READY));
    await firstFails;

    await sync.startSync(session, network as never);

    expect(syncEnsure).toHaveBeenCalledTimes(2);
  });

  // A stop abandons the start in flight, so the restart that follows must not share it.
  it('does not share a start that was stopped', async () => {
    const first = await startInFlight();
    const firstFails = expect(first.done).rejects.toThrow('closed');
    await sync.stopSync();

    await sync.startSync(session, network as never);

    expect(syncEnsure).toHaveBeenCalledTimes(2);
    ensure.reject(new Error('message channel closed'));
    await firstFails;
  });
});
