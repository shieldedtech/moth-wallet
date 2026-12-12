// A transaction sent straight after another finds the wallet's DUST held by the
// first until the dust view syncs it. These drive the real contract providers and
// batch loop over a wallet stub with that behaviour: one DUST coin, booked when a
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
import {isDustShortfall, makeContractWalletProviders, waitForPendingDust} from '../../../src/contract/wallet-provider.js';
import {MAX_CONSECUTIVE_FAILURES, runInsertBatch, type BatchEntryResult} from '../../../src/contract/maintenance.js';
import {finalizedTransaction, unboundTransaction} from '../../helpers/ledger-transactions.js';

const factories = {createWalletProviderFromHandlers, createMidnightProviderFromHandlers};
const stubKeystore = {signDataAsync: async () => new Uint8Array()} as unknown as UnshieldedKeystore;

const dustShortfall = () =>
  new V2.WalletError.InsufficientFundsError({message: 'Insufficient Funds: could not balance dust', tokenType: 'dust'});

/**
 * A wallet holding one DUST coin. Balancing books it; once the submitted
 * transaction has been synced, `syncLagMs` later (never, when null), its change
 * is spendable again.
 */
async function walletWithOneDustCoin(syncLagMs: number | null, coins = 1) {
  const finalized = await finalizedTransaction('v9');
  let available = coins;
  let pending = 0;
  let balances = 0;
  const state$ = new BehaviorSubject<unknown>(null);
  const emit = () => state$.next({dust: {availableCoins: Array(available).fill({}), pendingCoins: Array(pending).fill({})}});
  emit();
  const facade = {
    state: () => state$.asObservable(),
    adoptTransaction: (bytes: Uint8Array) => ({bytes}),
    balanceUnboundTransaction: async (handle: unknown) => {
      balances++;
      if (available === 0) throw dustShortfall();
      available--;
      pending++;
      emit();
      return handle;
    },
    signRecipe: async (recipe: unknown) => recipe,
    finalizeRecipe: async () => ({serialize: () => finalized.serialize()}),
    revert: async () => undefined,
    submitTransaction: async () => {
      if (syncLagMs !== null) {
        setTimeout(() => {
          pending--;
          available++;
          emit();
        }, syncLagMs);
      }
      return 'tx-id';
    },
  } as unknown as WalletFacade;
  return {facade, balances: () => balances};
}

/** Balances and submits one contract transaction, as a midnight-js insert does. */
async function sendThrough(facade: WalletFacade, dustSettleTimeoutMs = 5_000) {
  const {walletProvider, midnightProvider} = makeContractWalletProviders({
    facade,
    keystore: stubKeystore,
    coinPublicKey: 'coin',
    encryptionPublicKey: 'enc',
    factories,
    dustSettleTimeoutMs,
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
    const wallet = await walletWithOneDustCoin(20);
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

  it('fails a real shortfall at once, with nothing in flight to wait for', async () => {
    const wallet = await walletWithOneDustCoin(null, 0);
    const send = await sendThrough(wallet.facade, 60_000);

    const started = Date.now();
    await expect(send()).rejects.toThrow(/could not balance dust/);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(wallet.balances()).toBe(1);
  });

  it('gives up when the earlier transaction never settles', async () => {
    const wallet = await walletWithOneDustCoin(null);
    const send = await sendThrough(wallet.facade, 50);
    await send();

    await expect(send()).rejects.toThrow(/could not balance dust/);
    expect(wallet.balances()).toBe(2);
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

describe('waitForPendingDust', () => {
  it('is false without waiting when no DUST is in flight', async () => {
    const facade = {state: () => new BehaviorSubject({dust: {pendingCoins: []}})} as unknown as WalletFacade;
    await expect(waitForPendingDust(facade, 60_000)).resolves.toBe(false);
  });
});
