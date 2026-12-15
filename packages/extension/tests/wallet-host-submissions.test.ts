// What the offscreen host records about a transaction it submits, and when it
// tells the panel to re-read the feed. History decides whether a submission is
// pending, applied or rejected; the host's record only supplies the row's detail.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const core = vi.hoisted(() => {
  const entries = new Map<string, string>();
  return {
    entries,
    /** Set to hold every store write open, as a stalled IndexedDB would. */
    stalledPut: undefined as Promise<void> | undefined,
    buildDustRegistration: vi.fn(),
    buildDustDeregistration: vi.fn(),
    /** Core's preflight refusal: the registration cannot pay its own fee yet. */
    NotYet: class extends Error {
      estimate = { fee: 5n, available: 1n, secondsUntilAffordable: 60 };
    },
    deriveActivity: vi.fn(),
    startWalletSync: vi.fn(),
    buildTransferTransaction: vi.fn(),
    balanceTransaction: vi.fn(),
    summarizeConnectorTransaction: vi.fn(),
    submitFinalizedTransaction: vi.fn(),
    history: vi.fn(),
    adoptTransaction: vi.fn(),
  };
});

vi.mock('@shieldedtech/moth-browser', () => ({
  createMothBrowser: () => ({ wallets: { list: async () => [] } }),
  startWalletSync: core.startWalletSync,
  deriveWalletKeys: (seed: string) => ({ seed }),
  IdbSyncStateStore: class {
    async get(key: string) {
      return core.entries.get(key) ?? null;
    }
    async put(key: string, value: string) {
      await core.stalledPut;
      core.entries.set(key, value);
    }
    async delete(key: string) {
      core.entries.delete(key);
    }
  },
  EMPTY_COINS: { shielded: [], unshielded: [], dust: [] },
  buildTransferTransaction: core.buildTransferTransaction,
  estimateTransferFee: vi.fn(),
  balanceTransaction: core.balanceTransaction,
  summarizeConnectorTransaction: core.summarizeConnectorTransaction,
  buildSwapIntent: vi.fn(),
  designateForDust: vi.fn(),
  buildDustRegistration: core.buildDustRegistration,
  buildDustDeregistration: core.buildDustDeregistration,
  dedesignateFromDust: vi.fn(),
  submitFinalizedTransaction: core.submitFinalizedTransaction,
  transactionHashOf: (tx: { transactionHash(): string }) => tx.transactionHash(),
  activeProtocolVersion: vi.fn(async () => undefined),
  deriveShieldedPublicKeys: vi.fn(),
  clearSyncCache: vi.fn(),
  clearDustSyncCache: vi.fn(),
  clearEmptyRefCache: vi.fn(),
  warmEmptyRefCache: vi.fn(),
  preseedReferenceStatus: vi.fn(),
  DustRegistrationNotYetError: core.NotYet,
  signMessage: vi.fn(),
  deriveAppSecret: vi.fn(),
  deriveActivity: core.deriveActivity,
  createProvingProvider: vi.fn(),
  ensureProverReady: vi.fn(async () => undefined),
  resolveProverConfig: vi.fn(),
  setWasmProvingProviderFactory: vi.fn(),
  submitWithHealthTracking: (submit: () => Promise<unknown>) => submit(),
  dustSpendHealthTracker: () => ({ recordSuccess: vi.fn() }),
  diagnoseSubmissionFailure: async (_tracker: unknown, error: unknown) => error,
}));

vi.mock('./../lib/offscreen/bundled-preseed', () => ({
  installBundledReference: vi.fn(async () => false),
  hasBundledReference: vi.fn(async () => false),
}));
vi.mock('./../lib/offscreen/relay-socket', () => ({
  setRelayUrl: vi.fn(),
  relayRetry: (fn: unknown) => fn,
}));
vi.mock('@midnightntwrk/ledger-v8', () => ({}));
vi.mock('@shieldedtech/moth-wallet/wallet/address', () => ({
  deriveAllAddressesFromSeed: () => ({ nightExternal: { bech32m: { preprod: 'mn_addr_preprod1own' } } }),
}));
vi.mock('./../lib/messaging/balances-json', () => ({ serializeBalances: () => '{}' }));

// Warm the module graph at collection time, where no hook timeout applies.
import '../lib/offscreen/wallet-host';
import { loadSubmissions, type SubmittedTx } from '../lib/offscreen/submissions';

const NETWORK = { id: 'preprod', nodeUrl: 'https://rpc.preprod.example', indexerUrl: 'https://ix.example' } as never;
const SEED = 'aa'.repeat(32);
const WALLET = 'alice';
const HASH = 'a'.repeat(64);
const REQUEST = { type: 'unshielded' as const, tokenId: '0'.repeat(64), amount: '120', to: 'mn_addr1recipient' };

function finalizedTx(hash = HASH) {
  return { transactionHash: () => hash, serialize: () => new Uint8Array([0xbb]) };
}

describe('wallet-host submission records', () => {
  let host: typeof import('../lib/offscreen/wallet-host');
  let activityChanges: unknown[];

  const recorded = (): Promise<SubmittedTx[]> =>
    loadSubmissions(
      {
        get: async (key: string) => core.entries.get(key) ?? null,
        put: async () => undefined,
        delete: async () => undefined,
      },
      'preprod',
      WALLET,
    );

  /** The sync option through which core reports history's pending and rejected entries. */
  const historyRecorded = (hash: string) => core.startWalletSync.mock.calls[0]![6].onSubmissionVerdict(hash);

  beforeEach(async () => {
    vi.resetModules();
    core.entries.clear();
    core.stalledPut = undefined;
    for (const mock of Object.values(core)) if (vi.isMockFunction(mock)) mock.mockReset();
    core.history.mockResolvedValue([]);
    core.adoptTransaction.mockReturnValue(finalizedTx());
    core.startWalletSync.mockResolvedValue({
      facade: { getAllFromTxHistory: core.history, adoptTransaction: core.adoptTransaction },
      balances: { synced: true },
      stop: vi.fn(async () => undefined),
      subscribe: () => () => undefined,
    });
    activityChanges = [];
    host = await import('../lib/offscreen/wallet-host');
    host.setHostEmit((event, data) => {
      if (event === 'os/eventActivityChanged') activityChanges.push(data);
    });
  });

  it('tells the panel when history records a submission as pending or rejected', async () => {
    await host.syncEnsure(SEED, WALLET, NETWORK);

    historyRecorded(HASH);

    expect(activityChanges).toEqual([HASH]);
  });

  describe('sendTokens', () => {
    it('has the record in place before the transaction is sent', async () => {
      core.buildTransferTransaction.mockResolvedValue(finalizedTx());
      let atSubmit: SubmittedTx[] = [];
      core.submitFinalizedTransaction.mockImplementation(async () => {
        atSubmit = await recorded();
        return 'facade-id';
      });

      await expect(host.sendTokens(SEED, WALLET, NETWORK, [REQUEST])).resolves.toEqual({ txHash: 'facade-id' });

      expect(atSubmit).toEqual([
        expect.objectContaining({ hash: HASH, transactionHash: HASH, kind: 'send', to: REQUEST.to, amount: '120' }),
      ]);
      expect(await recorded()).toHaveLength(1);
    });

    it('keeps the record of a rejected send history knows about, and rethrows', async () => {
      core.buildTransferTransaction.mockResolvedValue(finalizedTx());
      core.submitFinalizedTransaction.mockRejectedValue(new Error('1010: Invalid Transaction'));
      core.history.mockResolvedValue([{ hash: HASH, lifecycle: { status: 'rejected' } }]);

      await expect(host.sendTokens(SEED, WALLET, NETWORK, [REQUEST])).rejects.toThrow('1010: Invalid Transaction');

      expect(await recorded()).toEqual([expect.objectContaining({ hash: HASH, amount: '120' })]);
    });

    it('drops the record of a send that failed before history recorded it', async () => {
      core.buildTransferTransaction.mockResolvedValue(finalizedTx());
      core.submitFinalizedTransaction.mockRejectedValue(new Error('no relay connection'));

      await expect(host.sendTokens(SEED, WALLET, NETWORK, [REQUEST])).rejects.toThrow('no relay connection');

      expect(await recorded()).toEqual([]);
      expect(activityChanges).toEqual([HASH]);
    });
  });

  describe('DUST registration and deregistration', () => {
    const refused = { hash: HASH, lifecycle: { status: 'rejected' } };

    /** What the feed read hands to derivation: the history entries the filter let through. */
    async function feedEntries(): Promise<unknown> {
      core.deriveActivity.mockReturnValue([]);
      await host.activityGet(SEED, WALLET, NETWORK);
      return core.deriveActivity.mock.calls.at(-1)![0];
    }

    it('has the registration recorded before it is sent', async () => {
      core.buildDustRegistration.mockResolvedValue(finalizedTx());
      let atSubmit: SubmittedTx[] = [];
      core.submitFinalizedTransaction.mockImplementation(async () => {
        atSubmit = await recorded();
        return HASH;
      });

      await expect(host.registerDust(SEED, WALLET, NETWORK)).resolves.toEqual({ txHash: HASH });

      expect(atSubmit).toEqual([
        expect.objectContaining({ hash: HASH, transactionHash: HASH, kind: 'dust', dustAction: 'register' }),
      ]);
    });

    it('keeps a registration the node refused in the feed', async () => {
      core.buildDustRegistration.mockResolvedValue(finalizedTx());
      core.submitFinalizedTransaction.mockRejectedValue(new Error('1010: Invalid Transaction'));
      core.history.mockResolvedValue([refused]);

      await expect(host.registerDust(SEED, WALLET, NETWORK)).rejects.toThrow('1010: Invalid Transaction');

      expect(await recorded()).toEqual([expect.objectContaining({ hash: HASH, kind: 'dust' })]);
      expect(await feedEntries()).toEqual([refused]);
    });

    it('keeps a deregistration the node refused in the feed', async () => {
      core.buildDustDeregistration.mockResolvedValue(finalizedTx());
      core.submitFinalizedTransaction.mockRejectedValue(new Error('1010: Invalid Transaction'));
      core.history.mockResolvedValue([refused]);

      await expect(host.deregisterDust(SEED, WALLET, NETWORK)).rejects.toThrow('1010: Invalid Transaction');

      expect(await recorded()).toEqual([expect.objectContaining({ hash: HASH, kind: 'dust' })]);
      expect(await feedEntries()).toEqual([refused]);
    });

    it('records a deregistration before it is sent and returns its hash', async () => {
      core.buildDustDeregistration.mockResolvedValue(finalizedTx());
      let atSubmit: SubmittedTx[] = [];
      core.submitFinalizedTransaction.mockImplementation(async () => {
        atSubmit = await recorded();
        return HASH;
      });

      await expect(host.deregisterDust(SEED, WALLET, NETWORK)).resolves.toEqual({ txHash: HASH });

      expect(atSubmit).toEqual([expect.objectContaining({ hash: HASH, kind: 'dust', dustAction: 'deregister' })]);
    });

    it('leaves a registration that cannot pay its fee yet out of the feed', async () => {
      core.buildDustRegistration.mockRejectedValue(new core.NotYet('not yet'));
      // The estimate that costed it left a rejection in history, as any reverted build does.
      core.history.mockResolvedValue([refused]);

      await expect(host.registerDust(SEED, WALLET, NETWORK)).resolves.toEqual({
        txHash: null,
        notYet: { feeSpecks: '5', availableSpecks: '1', secondsUntilAffordable: 60 },
      });

      expect(core.submitFinalizedTransaction).not.toHaveBeenCalled();
      expect(await recorded()).toEqual([]);
      expect(await feedEntries()).toEqual([]);
    });

    it('records nothing when there is nothing left to register', async () => {
      core.buildDustRegistration.mockResolvedValue(null);

      await expect(host.registerDust(SEED, WALLET, NETWORK)).resolves.toEqual({ txHash: null });

      expect(core.submitFinalizedTransaction).not.toHaveBeenCalled();
      expect(await recorded()).toEqual([]);
    });
  });

  describe('a transaction the ledger cannot hash', () => {
    const unhashable = () => ({
      transactionHash: () => {
        throw new Error('no hash');
      },
      serialize: () => new Uint8Array([0xbb]),
    });

    it('is sent without a record', async () => {
      core.buildTransferTransaction.mockResolvedValue(unhashable());
      core.submitFinalizedTransaction.mockResolvedValue('facade-id');

      await expect(host.sendTokens(SEED, WALLET, NETWORK, [REQUEST])).resolves.toEqual({ txHash: 'facade-id' });

      expect(await recorded()).toEqual([]);
    });

    it('reports its failed send without touching the records', async () => {
      core.buildTransferTransaction.mockResolvedValue(unhashable());
      core.submitFinalizedTransaction.mockRejectedValue(new Error('no relay connection'));

      await expect(host.sendTokens(SEED, WALLET, NETWORK, [REQUEST])).rejects.toThrow('no relay connection');

      expect(core.history).not.toHaveBeenCalled();
      expect(activityChanges).toEqual([]);
    });

    it('is submitted for a dApp without a record', async () => {
      core.adoptTransaction.mockReturnValue(unhashable());
      core.submitFinalizedTransaction.mockResolvedValue('facade-id');

      await host.transferSubmit(SEED, WALLET, NETWORK, 'bb');

      expect(core.submitFinalizedTransaction).toHaveBeenCalledTimes(1);
      expect(await recorded()).toEqual([]);
    });
  });

  describe('with a stalled store', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('sends once the bounded wait on the record is over', async () => {
      core.stalledPut = new Promise(() => undefined);
      core.buildTransferTransaction.mockResolvedValue(finalizedTx());
      core.submitFinalizedTransaction.mockResolvedValue('facade-id');
      await host.syncEnsure(SEED, WALLET, NETWORK);
      vi.useFakeTimers();

      const sent = host.sendTokens(SEED, WALLET, NETWORK, [REQUEST]);
      await vi.advanceTimersByTimeAsync(999);
      expect(core.submitFinalizedTransaction).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      await expect(sent).resolves.toEqual({ txHash: 'facade-id' });
    });

    it('tells the panel when a record that missed the wait lands after the feed was read', async () => {
      let release!: () => void;
      core.stalledPut = new Promise<void>((resolve) => { release = resolve; });
      const refused = { hash: HASH, lifecycle: { status: 'rejected' } };
      core.history.mockResolvedValue([refused]);
      core.deriveActivity.mockReturnValue([]);
      core.buildTransferTransaction.mockResolvedValue(finalizedTx());
      core.submitFinalizedTransaction.mockRejectedValue(new Error('1010: Invalid Transaction'));
      await host.syncEnsure(SEED, WALLET, NETWORK);
      vi.useFakeTimers();

      const sent = expect(host.sendTokens(SEED, WALLET, NETWORK, [REQUEST])).rejects.toThrow('1010');
      await vi.advanceTimersByTimeAsync(2_000);
      await sent;
      // The panel reads on the verdict, while the record is still unwritten: the rejection is hidden.
      await host.activityGet(SEED, WALLET, NETWORK);
      expect(core.deriveActivity.mock.calls.at(-1)![0]).toEqual([]);
      expect(activityChanges).toEqual([]);

      release();
      await vi.advanceTimersByTimeAsync(0);

      expect(activityChanges).toEqual([HASH]);
      await host.activityGet(SEED, WALLET, NETWORK);
      expect(core.deriveActivity.mock.calls.at(-1)![0]).toEqual([refused]);
    });

    it('still reports a failed send', async () => {
      core.stalledPut = new Promise(() => undefined);
      core.buildTransferTransaction.mockResolvedValue(finalizedTx());
      core.submitFinalizedTransaction.mockRejectedValue(new Error('no relay connection'));
      await host.syncEnsure(SEED, WALLET, NETWORK);
      vi.useFakeTimers();

      const sent = expect(host.sendTokens(SEED, WALLET, NETWORK, [REQUEST])).rejects.toThrow('no relay connection');
      await vi.advanceTimersByTimeAsync(2_000);

      await sent;
    });
  });

  describe('activityGet', () => {
    it('drops the record of a submission unseen for longer than the pending window', async () => {
      const stale: SubmittedTx = { hash: HASH, submittedAt: Date.now() - 25 * 60 * 60 * 1000, kind: 'send' };
      const fresh: SubmittedTx = { hash: 'f'.repeat(64), submittedAt: Date.now(), kind: 'send' };
      core.entries.set('activity/preprod/alice/submissions.json', JSON.stringify([stale, fresh]));
      core.deriveActivity.mockReturnValue([]);

      await host.activityGet(SEED, WALLET, NETWORK);

      expect((await recorded()).map((tx) => tx.hash)).toEqual([fresh.hash]);
    });

    it('leaves out a rejection the wallet never submitted, as a fee estimate records', async () => {
      const estimate = { hash: 'e'.repeat(64), lifecycle: { status: 'rejected' } };
      const failedSend = { hash: HASH, lifecycle: { status: 'rejected' } };
      core.history.mockResolvedValue([estimate, failedSend]);
      core.buildTransferTransaction.mockResolvedValue(finalizedTx());
      core.submitFinalizedTransaction.mockRejectedValue(new Error('1010: Invalid Transaction'));
      await host.sendTokens(SEED, WALLET, NETWORK, [REQUEST]).catch(() => undefined);
      core.deriveActivity.mockReturnValue([]);

      await host.activityGet(SEED, WALLET, NETWORK);

      expect(core.deriveActivity).toHaveBeenCalledWith([failedSend], expect.anything());
    });
  });

  describe('connector transactions', () => {
    const DAPP_TX_HEX = '0a';
    const BALANCED_HEX = 'bb';

    beforeEach(() => {
      core.summarizeConnectorTransaction.mockReturnValue({
        spends: [{ kind: 'unshielded', tokenId: REQUEST.tokenId, amount: 100n }],
        receives: [],
        contractActions: 0,
      });
      core.balanceTransaction.mockResolvedValue(finalizedTx());
      core.submitFinalizedTransaction.mockResolvedValue('facade-id');
    });

    it('reads what balancing covers off the transaction the dApp supplied', async () => {
      await host.balanceTransaction(SEED, WALLET, NETWORK, DAPP_TX_HEX, true, true);

      expect(core.summarizeConnectorTransaction.mock.calls[0]!.slice(0, 2)).toEqual([new Uint8Array([0x0a]), true]);
      expect(core.summarizeConnectorTransaction.mock.invocationCallOrder[0]).toBeLessThan(
        core.balanceTransaction.mock.invocationCallOrder[0]!,
      );
    });

    it('still balances a transaction it cannot summarize', async () => {
      core.summarizeConnectorTransaction.mockImplementation(() => {
        throw new Error('unreadable');
      });

      await expect(host.balanceTransaction(SEED, WALLET, NETWORK, DAPP_TX_HEX, true, true)).resolves.toEqual({
        txHex: 'bb',
      });
    });

    it('records the prepared detail on submit and uses it only once', async () => {
      await host.balanceTransaction(SEED, WALLET, NETWORK, DAPP_TX_HEX, true, true);

      await host.transferSubmit(SEED, WALLET, NETWORK, BALANCED_HEX);
      expect(await recorded()).toEqual([
        expect.objectContaining({ hash: HASH, kind: 'send', amount: '100', tokenKind: 'unshielded' }),
      ]);

      await host.transferSubmit(SEED, WALLET, NETWORK, BALANCED_HEX);
      const [again] = await recorded();
      expect(again?.hash).toBe(HASH);
      expect(again?.amount).toBeUndefined();
    });

    it('records the recipient of a transfer the wallet built for the dApp', async () => {
      core.buildTransferTransaction.mockResolvedValue(finalizedTx());
      await host.transferBuild(SEED, WALLET, NETWORK, [REQUEST], true);

      await host.transferSubmit(SEED, WALLET, NETWORK, BALANCED_HEX);

      expect(await recorded()).toEqual([
        expect.objectContaining({ hash: HASH, to: REQUEST.to, amount: '120', outputs: 1 }),
      ]);
    });

    it('keeps what one wallet prepared from another wallet submitting the same bytes', async () => {
      core.buildTransferTransaction.mockResolvedValue(finalizedTx());
      await host.transferBuild(SEED, WALLET, NETWORK, [REQUEST], true);

      await host.transferSubmit('bb'.repeat(32), 'bob', NETWORK, BALANCED_HEX);

      const bobs = JSON.parse(core.entries.get('activity/preprod/bob/submissions.json') ?? '[]') as SubmittedTx[];
      expect(bobs).toEqual([expect.objectContaining({ hash: HASH, kind: 'send' })]);
      expect(bobs[0]?.to).toBeUndefined();
      expect(bobs[0]?.amount).toBeUndefined();

      // Alice's own detail is still hers to use.
      await host.transferSubmit(SEED, WALLET, NETWORK, BALANCED_HEX);
      expect(await recorded()).toEqual([expect.objectContaining({ hash: HASH, to: REQUEST.to, amount: '120' })]);
    });

    it('forgets the oldest prepared detail once it holds fifty', async () => {
      const hashOf = (i: number) => i.toString(16).padStart(64, '0');
      for (let i = 0; i <= 50; i++) {
        core.buildTransferTransaction.mockResolvedValueOnce(finalizedTx(hashOf(i)));
        await host.transferBuild(SEED, WALLET, NETWORK, [REQUEST], true);
      }

      core.adoptTransaction.mockReturnValueOnce(finalizedTx(hashOf(0))).mockReturnValueOnce(finalizedTx(hashOf(50)));
      await host.transferSubmit(SEED, WALLET, NETWORK, BALANCED_HEX);
      await host.transferSubmit(SEED, WALLET, NETWORK, BALANCED_HEX);

      const rows = await recorded();
      expect(rows.find((tx) => tx.hash === hashOf(0))?.to).toBeUndefined();
      expect(rows.find((tx) => tx.hash === hashOf(50))?.to).toBe(REQUEST.to);
    });

    it('records a bare send for a transaction it never prepared', async () => {
      await host.transferSubmit(SEED, WALLET, NETWORK, BALANCED_HEX);

      const [row] = await recorded();
      expect(row).toMatchObject({ hash: HASH, kind: 'send' });
      expect(row?.amount).toBeUndefined();
    });
  });
});
