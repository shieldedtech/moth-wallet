// Balance bleed between sync engines in the offscreen host: a superseded or
// orphaned engine must never publish into the shared balances channel.
//
// syncEnsure sets `current` BEFORE awaiting the sync start, so a switch during
// that await supersedes the record, and core's `subscribe` invokes the callback
// immediately with the wallet's own balances (sync/wallet-sync.ts). The second
// suite covers the same wallet on changed endpoints, where both engines share a key.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { startWalletSync, deriveWalletKeys, walletsList, installBundledReference } = vi.hoisted(() => ({
  startWalletSync: vi.fn(),
  deriveWalletKeys: vi.fn((seed: string) => ({ seed }) as never),
  walletsList: vi.fn(async () => [] as Array<{ name: string; birthday?: number }>),
  installBundledReference: vi.fn(async (..._args: unknown[]) => false),
}));

vi.mock('@shieldedtech/moth-browser', () => ({
  createMothBrowser: () => ({ wallets: { list: walletsList } }),
  startWalletSync,
  deriveWalletKeys,
  IdbSyncStateStore: class {},
  EMPTY_COINS: { shielded: [], unshielded: [], dust: [] },
  // Inert stubs: wallet-host destructures these at module load.
  buildTransferTransaction: vi.fn(),
  estimateTransferFee: vi.fn(),
  balanceTransaction: vi.fn(),
  summarizeConnectorTransaction: vi.fn(),
  buildSwapIntent: vi.fn(),
  designateForDust: vi.fn(),
  buildDustRegistration: vi.fn(),
  buildDustDeregistration: vi.fn(),
  dedesignateFromDust: vi.fn(),
  submitFinalizedTransaction: vi.fn(),
  deriveShieldedPublicKeys: vi.fn(),
  clearSyncCache: vi.fn(),
  clearDustSyncCache: vi.fn(),
  clearEmptyRefCache: vi.fn(),
  warmEmptyRefCache: vi.fn(),
  preseedReferenceStatus: vi.fn(),
  DustRegistrationNotYetError: class extends Error {},
  signMessage: vi.fn(),
  deriveAppSecret: vi.fn(),
  deriveActivity: vi.fn(),
  createProvingProvider: vi.fn(),
  ensureProverReady: vi.fn(),
  resolveProverConfig: vi.fn(),
  submitWithHealthTracking: vi.fn(),
  dustSpendHealthTracker: { note: vi.fn() },
  diagnoseSubmissionFailure: vi.fn(),
}));

vi.mock('./../lib/offscreen/bundled-preseed', () => ({
  installBundledReference,
  hasBundledReference: vi.fn(async () => false),
}));
vi.mock('./../lib/offscreen/relay-socket', () => ({
  setRelayUrl: vi.fn(),
  relayRetry: (fn: unknown) => fn,
}));
vi.mock('@midnightntwrk/ledger-v8', () => ({}));
vi.mock('./../lib/messaging/balances-json', () => ({
  // Identify the emitting wallet by its NIGHT balance, which is all this needs.
  serializeBalances: (b: { unshielded: Record<string, bigint> }) => JSON.stringify({ night: String(b.unshielded.night) }),
}));

const NETWORK = { id: 'preprod', nodeUrl: 'https://rpc.preprod.example', indexerUrl: 'https://ix.example' } as never;

/** A controllable stand-in for core's SyncedWallet, matching the three
 *  behaviours that matter: subscribe() emits immediately, stop() kills the feed,
 *  and stop() does NOT clear the subscriber list.
 *
 *  That last one is load-bearing. Core's stop (sync/wallet-sync.ts) unsubscribes
 *  the Rx source and nothing else — `subscribers` survives for the lifetime of
 *  the document. A fake that empties the list on stop can never observe a leaked
 *  callback, which would make the leak assertion below vacuous. */
function fakeWallet(night: bigint) {
  const subscribers: Array<(b: unknown) => void> = [];
  let stopped = false;
  const balances = { unshielded: { night }, shielded: {}, dust: 0n, synced: true };
  return {
    wallet: {
      facade: {},
      balances,
      stop: vi.fn(async () => { stopped = true; }),
      refresh: vi.fn(async () => balances),
      subscribe: (cb: (b: unknown) => void) => {
        subscribers.push(cb);
        cb(balances); // core does this synchronously — the whole point
        return () => {
          const i = subscribers.indexOf(cb);
          if (i >= 0) subscribers.splice(i, 1);
        };
      },
    },
    /** A later sync update, as the live engine would produce. */
    push: () => { if (!stopped) for (const cb of [...subscribers]) cb(balances); },
    isStopped: () => stopped,
    /** Callbacks still registered with this engine — core leaves these in place
     *  across stop(), so anything left here outlives the wallet's turn. */
    subscriberCount: () => subscribers.length,
  };
}

// Pay the cold cost of the wallet-host module graph here, at collection time,
// where no hook timeout applies. `beforeEach` still re-imports it for a fresh
// module registry, but that re-import is ~0ms once the graph is warm — and a
// 10s `hookTimeout` is not a budget a cold graph load reliably fits on CI.
import '../lib/offscreen/wallet-host';

describe('balance emissions across a mid-start wallet switch', () => {
  let host: typeof import('../lib/offscreen/wallet-host');
  let emitted: Array<{ event: string; data: unknown }>;

  beforeEach(async () => {
    vi.resetModules();
    startWalletSync.mockReset();
    walletsList.mockResolvedValue([]);
    emitted = [];
    host = await import('../lib/offscreen/wallet-host');
    host.setHostEmit((event, data) => emitted.push({ event, data }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const nights = () =>
    emitted
      .filter((e) => e.event === 'os/eventBalances')
      .map((e) => JSON.parse(String(e.data)).night as string);

  it('does not emit the superseded wallet balance after a switch', async () => {
    const treasury = fakeWallet(944n);
    const consumer = fakeWallet(942n);

    // Treasury's start hangs; the user switches before it resolves.
    let releaseTreasury!: (w: unknown) => void;
    startWalletSync.mockImplementationOnce(() => new Promise((res) => { releaseTreasury = res; }));
    const treasuryStart = host.syncEnsure('aa'.repeat(32), 'treasury', NETWORK);
    // syncEnsure awaits syncStop, the bundled reference and the wallet list
    // before it reaches startWalletSync; the switch has to land after that.
    await vi.waitFor(() => expect(startWalletSync).toHaveBeenCalledTimes(1));

    startWalletSync.mockImplementationOnce(async () => consumer.wallet);
    const consumerStart = host.syncEnsure('bb'.repeat(32), 'consumer', NETWORK);

    // Treasury comes up after the switch.
    releaseTreasury(treasury.wallet);
    await treasuryStart.catch(() => {});
    await consumerStart;
    await vi.waitFor(() => expect(treasury.wallet.stop).toHaveBeenCalled());

    expect(nights()).not.toContain('944');
  });

  it('leaves no live subscription behind for the superseded wallet', async () => {
    const treasury = fakeWallet(944n);
    const consumer = fakeWallet(942n);

    let releaseTreasury!: (w: unknown) => void;
    startWalletSync.mockImplementationOnce(() => new Promise((res) => { releaseTreasury = res; }));
    const treasuryStart = host.syncEnsure('aa'.repeat(32), 'treasury', NETWORK);
    await vi.waitFor(() => expect(startWalletSync).toHaveBeenCalledTimes(1));
    startWalletSync.mockImplementationOnce(async () => consumer.wallet);
    const consumerStart = host.syncEnsure('bb'.repeat(32), 'consumer', NETWORK);

    releaseTreasury(treasury.wallet);
    await treasuryStart.catch(() => {});
    await consumerStart;
    await vi.waitFor(() => expect(treasury.wallet.stop).toHaveBeenCalled());

    // The superseded start's handle is stored nowhere, so syncStop cannot reach
    // it and core's stop() will not clear it. Unless syncEnsure calls it on the
    // spot, the callback stays in core's subscriber list for the lifetime of the
    // offscreen document.
    expect(treasury.subscriberCount()).toBe(0);
  });

  // The user-visible window, and the reason this is not a flicker.
  //
  // syncStop blocks on the superseded start, so the stale emission always lands
  // BEFORE the new wallet's own start is even issued. What the user then looks
  // at is the new wallet's start window — a cold start scans from the birthday —
  // and for the whole of it the panel is showing the previous wallet's balance
  // under the new wallet's name. Nothing corrects it until the new engine
  // produces its first emission.
  it('publishes nothing for the new wallet while its own start is still running', async () => {
    const treasury = fakeWallet(944n);
    const consumer = fakeWallet(942n);

    let releaseTreasury!: (w: unknown) => void;
    startWalletSync.mockImplementationOnce(() => new Promise((res) => { releaseTreasury = res; }));
    const treasuryStart = host.syncEnsure('aa'.repeat(32), 'treasury', NETWORK);
    await vi.waitFor(() => expect(startWalletSync).toHaveBeenCalledTimes(1));

    // Consumer's own start is slow — this is the window that matters.
    let releaseConsumer!: (w: unknown) => void;
    startWalletSync.mockImplementationOnce(() => new Promise((res) => { releaseConsumer = res; }));
    const consumerStart = host.syncEnsure('bb'.repeat(32), 'consumer', NETWORK);

    releaseTreasury(treasury.wallet);
    await treasuryStart.catch(() => {});
    await vi.waitFor(() => expect(startWalletSync).toHaveBeenCalledTimes(2));

    // The user has switched and the new engine is still coming up. An empty
    // panel is correct here; the previous wallet's balance is not.
    expect(nights()).toEqual([]);

    releaseConsumer(consumer.wallet);
    await consumerStart;
    expect(nights()).toEqual(['942']);
  });

  // Separate defect on the same await. The rejection handler nulls `current`
  // without checking whose it is, so a superseded wallet that FAILS to start
  // tears down the session of the wallet the user actually switched to — every
  // later op then throws "No unlocked wallet is currently synced".
  //
  // Reaching it needs the rejection to land AFTER the switch has completed, and
  // syncStop normally blocks on the superseded start settling either way. The
  // one interleaving that gets past it is a start that hangs longer than
  // syncStop's own bound, STOP_TIMEOUT_MS: the wait is abandoned, the new wallet
  // becomes `current`, and only then does the old start fail. Hence fake timers.
  it('does not tear down the active session when a superseded start fails late', async () => {
    vi.useFakeTimers();
    const consumer = fakeWallet(942n);

    let failTreasury!: (e: Error) => void;
    startWalletSync.mockImplementationOnce(() => new Promise((_res, rej) => { failTreasury = rej; }));
    const treasuryStart = host.syncEnsure('aa'.repeat(32), 'treasury', NETWORK);
    void treasuryStart.catch(() => {}); // rejects much later; do not trip the unhandled-rejection guard
    await vi.waitFor(() => expect(startWalletSync).toHaveBeenCalledTimes(1));

    startWalletSync.mockImplementationOnce(async () => consumer.wallet);
    const consumerStart = host.syncEnsure('bb'.repeat(32), 'consumer', NETWORK);

    // Treasury's start never settles, so consumer is stuck in syncStop until the
    // STOP_TIMEOUT_MS bound gives up on it.
    await vi.advanceTimersByTimeAsync(30_000);
    await consumerStart;
    expect(startWalletSync).toHaveBeenCalledTimes(2);

    // Only now does the abandoned start fail — with consumer already `current`.
    failTreasury(new Error('indexer unreachable'));
    await treasuryStart.catch(() => {});

    // `current` must still be consumer's. syncEnsure short-circuits on
    // `if (current?.key === key)`, so a repeat call starts no new engine — if
    // the failed start had nulled `current`, this would be a third start.
    startWalletSync.mockImplementation(async () => fakeWallet(1n).wallet);
    await host.syncEnsure('bb'.repeat(32), 'consumer', NETWORK);
    expect(startWalletSync).toHaveBeenCalledTimes(2);
  });
});

// Same wallet and network id on both sides, so only the endpoints tell the engines apart.
describe('one engine per wallet across an endpoint change', () => {
  const OLD_ENDPOINTS = {
    id: 'undeployed',
    nodeUrl: 'ws://localhost:9954',
    indexerUrl: 'http://localhost:8088/api/v4/graphql',
    prover: { type: 'server', url: 'http://localhost:6310' },
  } as const;
  const OLD = OLD_ENDPOINTS as never;
  const NEW = { ...OLD_ENDPOINTS, indexerUrl: 'http://localhost:8098/api/v4/graphql' } as never;
  const SEED = '01'.repeat(32);

  let host: typeof import('../lib/offscreen/wallet-host');
  let emitted: Array<{ event: string; data: unknown }>;

  beforeEach(async () => {
    vi.resetModules();
    startWalletSync.mockReset();
    installBundledReference.mockClear();
    walletsList.mockResolvedValue([]);
    emitted = [];
    host = await import('../lib/offscreen/wallet-host');
    host.setHostEmit((event, data) => emitted.push({ event, data }));
  });

  const nights = () =>
    emitted
      .filter((e) => e.event === 'os/eventBalances')
      .map((e) => JSON.parse(String(e.data)).night as string);

  /** Each chain's engine reports that chain's NIGHT balance, so an emission names its engine. */
  function engines() {
    const old = fakeWallet(250n);
    const fresh = fakeWallet(209n);
    startWalletSync.mockImplementation(async (_keys: unknown, network: { indexerUrl: string }) =>
      network.indexerUrl === OLD_ENDPOINTS.indexerUrl ? old.wallet : fresh.wallet,
    );
    return { old, fresh };
  }

  it('does not leave an engine on the old endpoints running beside the restart', async () => {
    const { old, fresh } = engines();

    // A dApp balance call that read its config before the save, racing the background's restart.
    await Promise.all([
      host.syncEnsure(SEED, 'Seed 1', OLD),
      host.syncEnsure(SEED, 'Seed 1', NEW, { authoritative: true }),
    ]);
    await vi.waitFor(() => expect(old.wallet.stop).toHaveBeenCalled());

    emitted.length = 0;
    old.push();
    fresh.push();
    expect(nights()).toEqual(['209']);
  });

  it('moves a running engine to the endpoints the background restarts it with', async () => {
    const { old, fresh } = engines();

    await host.syncEnsure(SEED, 'Seed 1', OLD);
    await host.syncEnsure(SEED, 'Seed 1', NEW, { authoritative: true });

    expect(startWalletSync).toHaveBeenCalledTimes(2);
    expect(old.wallet.stop).toHaveBeenCalled();
    emitted.length = 0;
    old.push();
    fresh.push();
    expect(nights()).toEqual(['209']);
  });

  it('relays a submission verdict only from the engine that replaced the old one', async () => {
    engines();

    await host.syncEnsure(SEED, 'Seed 1', OLD);
    await host.syncEnsure(SEED, 'Seed 1', NEW, { authoritative: true });
    const [oldVerdict, freshVerdict] = startWalletSync.mock.calls.map((call) => call[6].onSubmissionVerdict);

    // Both engines share the wallet's key, so only identity tells them apart.
    oldVerdict('a'.repeat(64));
    freshVerdict('b'.repeat(64));

    expect(emitted.filter((e) => e.event === 'os/eventActivityChanged').map((e) => e.data)).toEqual(['b'.repeat(64)]);
  });

  it('lets a dApp op reuse the running engine whatever endpoints it resolved', async () => {
    const { fresh } = engines();

    await host.syncEnsure(SEED, 'Seed 1', NEW, { authoritative: true });
    // An op carrying the pre-save config must not drag the wallet back to the old chain.
    const wallet = await host.syncEnsure(SEED, 'Seed 1', OLD);

    expect(wallet).toBe(fresh.wallet);
    expect(startWalletSync).toHaveBeenCalledTimes(1);
  });

  it('stops an engine whose start was still being prepared when the stop arrived', async () => {
    const { fresh } = engines();
    let release!: () => void;
    installBundledReference.mockImplementationOnce(() => new Promise<boolean>((res) => { release = () => res(false); }));

    const start = host.syncEnsure(SEED, 'Seed 1', NEW, { authoritative: true });
    await vi.waitFor(() => expect(installBundledReference).toHaveBeenCalled());
    const stop = host.syncStop();
    release();
    await Promise.all([start, stop]);

    expect(fresh.wallet.stop).toHaveBeenCalled();
    emitted.length = 0;
    fresh.push();
    expect(nights()).toEqual([]);
  });
});
