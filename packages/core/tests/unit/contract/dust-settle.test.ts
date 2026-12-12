// A transaction sent straight after another finds the wallet's DUST held by the
// first until the dust view syncs it. These drive the real contract providers and
// batch loop over a wallet stub with that behaviour: DUST coins booked when a
// transaction is balanced, and back as change only after a sync delay.

import {describe, expect, it} from 'vitest';
import {BehaviorSubject} from 'rxjs';
import * as V2 from '@midnightntwrk/wallet-sdk/dust/v2';
import type {WalletFacade} from '@midnightntwrk/wallet-sdk/facade';
import type {UnshieldedKeystore} from '@midnightntwrk/wallet-sdk/unshielded';
import {
  createMidnightProviderFromHandlers,
  createWalletProviderFromHandlers,
  LedgerTransaction,
} from '@midnight-ntwrk/midnight-js/types';
import {
  isDustShortfall,
  makeContractWalletProviders,
  waitForDustChange,
  type ContractWalletProviderOptions,
} from '../../../src/contract/wallet-provider.js';
import {
  boundIndexerWatchToKey,
  checkKeySubmission,
  MAX_CONSECUTIVE_FAILURES,
  runInsertBatch,
  type BatchEntryResult,
} from '../../../src/contract/maintenance.js';
import {TimeoutError} from '../../../src/types/errors.js';
import {finalizedTransaction, unboundTransaction} from '../../helpers/ledger-transactions.js';

const factories = {createWalletProviderFromHandlers, createMidnightProviderFromHandlers};
const stubKeystore = {signDataAsync: async () => new Uint8Array()} as unknown as UnshieldedKeystore;

const dustShortfall = () =>
  new V2.WalletError.InsufficientFundsError({message: 'Insufficient Funds: could not balance dust', tokenType: 'dust'});

const coin = (nonce: number) => ({token: {nonce: BigInt(nonce)}});
type Coin = ReturnType<typeof coin>;

/**
 * A wallet holding `coins` DUST coins, each enough for one fee. Balancing books
 * one; the nth submitted transaction's coin comes back as fresh change
 * `syncLagMs[n]` later (never, when null or absent).
 */
async function walletWithDust(opts: {coins?: number; syncLagMs: ReadonlyArray<number | null>; releaseBeforeShortfall?: boolean}) {
  const finalized = await finalizedTransaction('v9');
  let nextNonce = 0;
  let available: Coin[] = Array.from({length: opts.coins ?? 1}, () => coin(nextNonce++));
  let pending: Coin[] = [];
  let lastBooked: Coin | undefined;
  let balances = 0;
  let submits = 0;
  let reverts = 0;
  const state$ = new BehaviorSubject<unknown>(null);
  const emit = () => state$.next({dust: {availableCoins: [...available], pendingCoins: [...pending]}});
  const release = (booked: Coin) => {
    pending = pending.filter((c) => c !== booked);
    available = [...available, coin(nextNonce++)];
    emit();
  };
  emit();
  const facade = {
    state: () => state$.asObservable(),
    adoptTransaction: (bytes: Uint8Array) => ({bytes}),
    balanceUnboundTransaction: async (handle: unknown) => {
      balances++;
      if (available.length === 0) {
        // The sync that frees the coin lands between the balancer's read and ours.
        if (opts.releaseBeforeShortfall && pending.length > 0) release(pending[0]!);
        throw dustShortfall();
      }
      lastBooked = available[0]!;
      available = available.slice(1);
      pending = [...pending, lastBooked];
      emit();
      return handle;
    },
    signRecipe: async (recipe: unknown) => recipe,
    finalizeRecipe: async () => ({serialize: () => finalized.serialize()}),
    // Releasing a transaction that was never submitted gives its booked coin back.
    revert: async () => {
      reverts++;
      if (lastBooked && pending.includes(lastBooked)) {
        pending = pending.filter((c) => c !== lastBooked);
        available = [...available, lastBooked];
        emit();
      }
    },
    submitTransaction: async () => {
      const booked = lastBooked!;
      const lag = opts.syncLagMs[submits++];
      if (lag !== null && lag !== undefined) setTimeout(() => release(booked), lag);
      return 'tx-id';
    },
  } as unknown as WalletFacade;
  return {facade, balances: () => balances, submits: () => submits, reverts: () => reverts};
}

/** Balances and submits one contract transaction, as a midnight-js insert does. */
async function sendThrough(
  facade: WalletFacade,
  settleMs = 5_000,
  hooks: Pick<ContractWalletProviderOptions, 'beforeSubmit'> = {},
) {
  const {walletProvider, midnightProvider} = makeContractWalletProviders({
    facade,
    keystore: stubKeystore,
    coinPublicKey: 'coin',
    encryptionPublicKey: 'enc',
    factories,
    dustSettleDeadline: () => Date.now() + settleMs,
    ...hooks,
  });
  const unbound = await unboundTransaction('v9');
  return async () => {
    const balanced = await walletProvider.balanceTx(LedgerTransaction.seal('v9', 'Unbound', unbound));
    return midnightProvider.submitTx(balanced);
  };
}

const entries = (n: number) => Array.from({length: n}, (_, i) => ({circuitId: `c${i}`, verifierKeyPath: `/keys/c${i}.verifier`}));

describe('contract balancing right after another transaction', () => {
  it('waits for the dust change and goes on, key after key', async () => {
    const wallet = await walletWithDust({syncLagMs: [20, 20, 20, 20]});
    const send = await sendThrough(wallet.facade);
    const progress: BatchEntryResult[] = [];

    const result = await runInsertBatch({
      contractAddress: 'addr',
      entries: entries(4),
      existing: new Set(),
      insert: async () => ({txHash: await send(), blockHeight: 1}),
      onProgress: (e) => progress.push(e),
    });

    expect(result).toMatchObject({total: 4, inserted: 4, failed: 0});
    expect(progress.map((e) => `${e.circuitId}:${e.status}`)).toEqual(['c0:inserted', 'c1:inserted', 'c2:inserted', 'c3:inserted']);
    // Every key after the first met the previous one's DUST still booked.
    expect(wallet.balances()).toBe(7);
  });

  // Waiting for every booking to clear would sit out the slow one, with a coin
  // that covers the fee already back.
  it('balances as soon as one coin comes back, while another is still booked', async () => {
    const wallet = await walletWithDust({coins: 2, syncLagMs: [null, 20]});
    const send = await sendThrough(wallet.facade, 2_000);
    await send();
    await send();

    const started = Date.now();
    await send();
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(wallet.submits()).toBe(3);
  });

  it('balances again when the coin came back just before the wallet was read', async () => {
    const wallet = await walletWithDust({syncLagMs: [null], releaseBeforeShortfall: true});
    const send = await sendThrough(wallet.facade, 60_000);
    await send();

    await send();
    expect(wallet.balances()).toBe(3);
    expect(wallet.submits()).toBe(2);
  });

  // One coin back before the first read, another still booked: the returned coin is
  // part of what the wallet shows when first read, so only a comparison with the coins
  // before the attempt sees it.
  it('balances again when one of two booked coins came back before the wallet was read', async () => {
    const wallet = await walletWithDust({coins: 2, syncLagMs: [null, null], releaseBeforeShortfall: true});
    const send = await sendThrough(wallet.facade, 500);
    await send();
    await send();

    const started = Date.now();
    await send();
    expect(Date.now() - started).toBeLessThan(400);
    expect(wallet.submits()).toBe(3);
  });

  it('fails a real shortfall at once, with nothing in flight to wait for', async () => {
    const wallet = await walletWithDust({coins: 0, syncLagMs: []});
    const send = await sendThrough(wallet.facade, 60_000);

    const started = Date.now();
    await expect(send()).rejects.toThrow(/could not balance dust/);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(wallet.balances()).toBe(1);
  });

  it('gives up at the deadline with its own error, and submits nothing', async () => {
    const wallet = await walletWithDust({syncLagMs: [null]});
    const send = await sendThrough(wallet.facade, 50);
    await send();

    const error = await send().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TimeoutError);
    expect((error as Error).message).toMatch(/had not come back by the deadline.*Nothing was submitted/);
    expect(wallet.submits()).toBe(1);
  });

  it('does not balance again when signing fails', async () => {
    const wallet = await walletWithDust({syncLagMs: []});
    (wallet.facade as any).signRecipe = async () => {
      throw new Error('signer: could not balance dust');
    };
    const send = await sendThrough(wallet.facade);

    await expect(send()).rejects.toThrow(/signer/);
    expect(wallet.balances()).toBe(1);
  });

  it('refuses to submit when the pre-submit check throws', async () => {
    const wallet = await walletWithDust({syncLagMs: []});
    const send = await sendThrough(wallet.facade, 5_000, {
      beforeSubmit: () => {
        throw new Error('abandoned');
      },
    });

    await expect(send()).rejects.toThrow(/abandoned/);
    expect(wallet.submits()).toBe(0);
  });

  // Left booked, a refused transaction's DUST would starve the keys after it.
  it('releases the DUST of a transaction the pre-submit check refuses', async () => {
    const wallet = await walletWithDust({syncLagMs: []});
    let refuse = true;
    const send = await sendThrough(wallet.facade, 200, {
      beforeSubmit: () => {
        if (refuse) throw new Error('abandoned');
      },
    });

    await expect(send()).rejects.toThrow(/abandoned/);
    expect(wallet.reverts()).toBe(1);
    refuse = false;
    await expect(send()).resolves.toBe('tx-id');
  });
});

describe('runInsertBatch', () => {
  it('goes on past a failed key and reports it', async () => {
    const progress: string[] = [];
    const result = await runInsertBatch({
      contractAddress: 'addr',
      entries: entries(4),
      existing: new Set(['c3']),
      insert: async (circuitId) => {
        if (circuitId === 'c1') throw new Error('proof server unreachable');
        return {txHash: `tx-${circuitId}`, blockHeight: 1};
      },
      onProgress: (e) => progress.push(`${e.circuitId}:${e.status}`),
    });

    expect(progress).toEqual(['c0:inserted', 'c1:failed', 'c2:inserted', 'c3:skipped-existing']);
    expect(result).toMatchObject({inserted: 2, failed: 1, skipped: 1});
    expect(result.entries[1]!.error).toBe('proof server unreachable');
  });

  it(`stops after ${MAX_CONSECUTIVE_FAILURES} failures in a row and marks the rest not attempted`, async () => {
    const attempted: string[] = [];
    const result = await runInsertBatch({
      contractAddress: 'addr',
      entries: entries(6),
      existing: new Set(),
      insert: async (circuitId) => {
        attempted.push(circuitId);
        throw new Error('prover down');
      },
    });

    expect(attempted).toEqual(['c0', 'c1', 'c2']);
    expect(result).toMatchObject({total: 6, inserted: 0, failed: 6});
    expect(result.entries[3]!.error).toMatch(/not attempted/);
  });

  // The next key would sign with the same authority counter as one that may still land.
  it('stops when a submitted key fails, since its transaction may still land', async () => {
    const attempted: string[] = [];
    const result = await runInsertBatch({
      contractAddress: 'addr',
      entries: entries(4),
      existing: new Set(),
      insert: async (circuitId, _path, attempt) => {
        attempted.push(circuitId);
        if (circuitId === 'c1') {
          attempt.submitted = true;
          throw new Error('indexer watch failed');
        }
        return {txHash: `tx-${circuitId}`, blockHeight: 1};
      },
    });

    expect(attempted).toEqual(['c0', 'c1']);
    expect(result).toMatchObject({inserted: 1, failed: 3});
    expect(result.entries[1]!.error).toMatch(/indexer watch failed.*may still land/);
    expect(result.entries[2]!.error).toMatch(/not attempted: the transaction for c1 may still land/);
  });

  it('abandons a key that runs out of time before submitting, and goes on', async () => {
    const lateSubmitAllowed: boolean[] = [];
    const result = await runInsertBatch({
      contractAddress: 'addr',
      entries: entries(2),
      existing: new Set(),
      keyTimeoutMs: 30,
      insert: async (circuitId, _path, attempt) => {
        if (circuitId === 'c0') {
          await new Promise((r) => setTimeout(r, 80));
          // What the providers' pre-submit check reads for this key.
          lateSubmitAllowed.push(!attempt.abandoned);
          throw new Error('not submitted');
        }
        return {txHash: 'tx-c1', blockHeight: 1};
      },
    });
    await new Promise((r) => setTimeout(r, 100));

    expect(result.entries.map((e) => `${e.circuitId}:${e.status}`)).toEqual(['c0:failed', 'c1:inserted']);
    expect(result.entries[0]!.error).toMatch(/took longer than/);
    expect(lateSubmitAllowed).toEqual([false]);
  });

  it('stops when a key runs out of time after submitting', async () => {
    const result = await runInsertBatch({
      contractAddress: 'addr',
      entries: entries(3),
      existing: new Set(),
      keyTimeoutMs: 30,
      insert: async (_circuitId, _path, attempt) => {
        attempt.submitted = true;
        return new Promise(() => {});
      },
    });

    expect(result.entries.map((e) => e.status)).toEqual(['failed', 'failed', 'failed']);
    expect(result.entries[0]!.error).toMatch(/took longer than.*may still land/);
    expect(result.entries[1]!.error).toMatch(/not attempted/);
  });

  it('refuses a submission past the key deadline, before its timer fires', async () => {
    const result = await runInsertBatch({
      contractAddress: 'addr',
      entries: entries(1),
      existing: new Set(),
      keyTimeoutMs: 20,
      insert: async () => {
        // Block the event loop past the deadline, so the timer has not run yet.
        const until = Date.now() + 40;
        while (Date.now() < until);
        checkKeySubmission();
        return {txHash: 'tx', blockHeight: 1};
      },
    });

    expect(result.entries[0]).toMatchObject({status: 'failed'});
    expect(result.entries[0]!.error).toMatch(/ran out of time before its transaction was submitted/);
    expect(result.entries[0]!.error).not.toMatch(/may still land/);
  });

  it("bounds the indexer watch by the key's remaining time", async () => {
    const seen: Array<number | undefined> = [];
    const publicData = {watchForTxData: async (_txId: unknown, options?: {maxWaitMs?: number}) => seen.push(options?.maxWaitMs)};
    boundIndexerWatchToKey(publicData);
    await publicData.watchForTxData('outside');
    await runInsertBatch({
      contractAddress: 'addr',
      entries: entries(1),
      existing: new Set(),
      keyTimeoutMs: 10_000,
      insert: async () => {
        await publicData.watchForTxData('tx');
        return {txHash: 'tx', blockHeight: 1};
      },
    });

    expect(seen[0]).toBeUndefined();
    expect(seen[1]).toBeGreaterThan(9_000);
    expect(seen[1]).toBeLessThanOrEqual(10_000);
  });

  it('stops on a submitted key whose failure says "already defined"', async () => {
    const attempted: string[] = [];
    const result = await runInsertBatch({
      contractAddress: 'addr',
      entries: entries(3),
      existing: new Set(),
      insert: async (circuitId, _path, attempt) => {
        attempted.push(circuitId);
        attempt.submitted = true;
        throw new Error('watch failed', {cause: new Error('operation already defined')});
      },
    });

    expect(attempted).toEqual(['c0']);
    expect(result.entries.map((e) => e.status)).toEqual(['failed', 'failed', 'failed']);
  });

  it("skips a key midnight-js finds already defined before building anything", async () => {
    const result = await runInsertBatch({
      contractAddress: 'addr',
      entries: entries(2),
      existing: new Set(),
      insert: async (circuitId) => {
        if (circuitId === 'c0') throw new Error(`Circuit 'c0' is already defined for contract at address 'addr'`);
        return {txHash: 'tx', blockHeight: 1};
      },
    });

    expect(result.entries.map((e) => `${e.circuitId}:${e.status}`)).toEqual(['c0:skipped-existing', 'c1:inserted']);
  });

  it("keeps the DUST timeout's explanation rather than the shortfall under it", async () => {
    const result = await runInsertBatch({
      contractAddress: 'addr',
      entries: entries(1),
      existing: new Set(),
      insert: async () => {
        throw new Error('balanceTx failed', {cause: new TimeoutError('DUST had not come back. Nothing was submitted.', dustShortfall())});
      },
    });

    expect(result.entries[0]!.error).toBe('DUST had not come back. Nothing was submitted.');
  });

  it('starts no key that could not finish before the caller stops waiting', async () => {
    const attempted: string[] = [];
    const result = await runInsertBatch({
      contractAddress: 'addr',
      entries: entries(3),
      existing: new Set(),
      keyTimeoutMs: 50,
      batchDeadline: Date.now() + 70,
      insert: async (circuitId) => {
        attempted.push(circuitId);
        await new Promise((r) => setTimeout(r, 30));
        return {txHash: 'tx', blockHeight: 1};
      },
    });

    expect(attempted).toEqual(['c0']);
    expect(result.entries.map((e) => e.status)).toEqual(['inserted', 'failed', 'failed']);
    expect(result.entries[1]!.error).toMatch(/not attempted: the batch would outlast the caller's wait/);
  });

  it('reports every key once, even when the progress callback throws', async () => {
    const result = await runInsertBatch({
      contractAddress: 'addr',
      entries: entries(6),
      existing: new Set(),
      insert: async (circuitId) => {
        if (circuitId === 'c0') return {txHash: 'tx-c0', blockHeight: 1};
        throw new Error('prover down');
      },
      onProgress: () => {
        throw new Error('log full');
      },
    });

    expect(result.entries.map((e) => e.circuitId)).toEqual(['c0', 'c1', 'c2', 'c3', 'c4', 'c5']);
    expect(result).toMatchObject({inserted: 1, failed: 5});
  });
});

describe('isDustShortfall', () => {
  it("knows the dust balancer's error, bare, wrapped or as text", () => {
    expect(isDustShortfall(dustShortfall())).toBe(true);
    expect(isDustShortfall(new Error('submit failed', {cause: dustShortfall()}))).toBe(true);
    expect(isDustShortfall(new Error('Wallet.InsufficientFunds: Insufficient Funds: could not balance dust'))).toBe(true);
  });

  it('leaves other shortfalls and errors alone', () => {
    expect(isDustShortfall(new V2.WalletError.InsufficientFundsError({message: 'Insufficient Funds: could not balance shielded', tokenType: 'shielded'}))).toBe(false);
    expect(isDustShortfall(new Error('proof server unreachable'))).toBe(false);
  });
});

describe('waitForDustChange', () => {
  const facadeOf = (state$: BehaviorSubject<unknown>) => ({state: () => state$.asObservable()}) as unknown as WalletFacade;

  it('is idle at once when nothing changed and no DUST is in flight', async () => {
    const state$ = new BehaviorSubject<unknown>({dust: {pendingCoins: [], availableCoins: []}});
    await expect(waitForDustChange(facadeOf(state$), undefined, Date.now() + 60_000)).resolves.toBe('idle');
  });

  it('is changed at once when the coins differ from before the attempt', async () => {
    const state$ = new BehaviorSubject<unknown>({dust: {pendingCoins: [coin(2)], availableCoins: [coin(3)]}});
    const before = {pending: 2, key: 'before the attempt'};
    await expect(waitForDustChange(facadeOf(state$), before, Date.now() + 60_000)).resolves.toBe('changed');
  });

  it('returns when one of two bookings clears', async () => {
    const state$ = new BehaviorSubject<unknown>({dust: {pendingCoins: [coin(1), coin(2)], availableCoins: []}});
    setTimeout(() => state$.next({dust: {pendingCoins: [coin(2)], availableCoins: [coin(3)]}}), 10);
    await expect(waitForDustChange(facadeOf(state$), undefined, Date.now() + 60_000)).resolves.toBe('changed');
  });

  it('times out when nothing changes', async () => {
    const state$ = new BehaviorSubject<unknown>({dust: {pendingCoins: [coin(1)], availableCoins: []}});
    await expect(waitForDustChange(facadeOf(state$), undefined, Date.now() + 20)).resolves.toBe('timeout');
  });
});
