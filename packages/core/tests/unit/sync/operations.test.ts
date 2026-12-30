import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as Rx from 'rxjs';
import { ProtocolVersion, WalletTransaction } from '@midnightntwrk/wallet-sdk';
import type { UtxoWithMeta, WalletFacade } from '@midnightntwrk/wallet-sdk/facade';
import { SubmissionError } from '@midnightntwrk/wallet-sdk/capabilities/submission';
import { NodeClientError } from '@midnightntwrk/wallet-sdk/node-client/effect';
import {
  buildDustDeregistration,
  buildDustRegistration,
  designateForDust,
  dedesignateFromDust,
  deriveWalletKeys,
  DustRegistrationNotYetError,
  estimateDustRegistration,
  estimateTransferFee,
  listNightUtxos,
  submitFinalizedTransaction,
  type TxStage,
  type WalletKeys,
} from '../../../src/sync/operations.js';
import { deriveAllAddressesFromSeed } from '../../../src/wallet/address.js';
import { NIGHT_TOKEN_ID } from '../../../src/types/tokens.js';
import { VERIFIED_PREPROD_ADDRESS as PREPROD_ADDRESS, testSeedHex } from '../../helpers/seed.js';

let seedHex: string;
// Pre-derived key bundle (Option A). The seed-based ops derive this internally
// via their seedHex wrappers; the keys-based connector helpers take it directly.
let keys: WalletKeys;

beforeAll(async () => {
  seedHex = await testSeedHex();
  keys = deriveWalletKeys(seedHex);
});

/** A finalized handle over a stand-in ledger transaction, the shape the facade
 * returns from finalizeRecipe: the hash it carries is what moth must report. */
function finalizedHandle() {
  return WalletTransaction.adopt(
    'Finalized',
    { serialize: () => new Uint8Array(), transactionHash: () => 'tx-hash' },
    ProtocolVersion.MinSupportedVersion,
  );
}

/** A fresh faucet-funded wallet can have complete NIGHT state while the facade
 * aggregate remains unsynced because its shielded and DUST streams are empty. */
function freshWalletFacade(
  availableCoins: UtxoWithMeta[] = [],
  methods: Partial<WalletFacade> = {},
): WalletFacade {
  return {
    state: () =>
      Rx.of({
        isSynced: false,
        unshielded: {
          progress: { isStrictlyComplete: () => true },
          availableCoins,
        },
      }),
    ...methods,
  } as unknown as WalletFacade;
}

/** The shape the wallet SDK actually rejects with. Its own message is the
 * constant "Transaction submission error"; the node's verdict sits two `cause`
 * levels down, under wallet-sdk-capabilities' submission service and
 * wallet-sdk-node-client. Tests that reject with a flat Error test a case
 * production never produces. */
function sdkSubmissionFailure(nodeMessage: string): Error {
  const nodeClient = Object.assign(new Error('Transaction submission failed'), {
    _tag: 'SubmissionError',
    cause: new Error(nodeMessage),
  });
  return Object.assign(new Error('Transaction submission error'), {
    _tag: 'SubmissionError',
    cause: nodeClient,
  });
}

describe('DUST operations on a fresh wallet', () => {
  it('lists NIGHT UTXOs once unshielded sync is complete', async () => {
    await expect(listNightUtxos(freshWalletFacade())).resolves.toEqual([]);
  });

  it('does not wait for aggregate sync before registration', async () => {
    await expect(designateForDust(freshWalletFacade(), seedHex, 'devnet')).resolves.toBeNull();
  });

  it('builds, proves, and submits once unshielded sync is complete', async () => {
    const coin = {
      utxo: { type: NIGHT_TOKEN_ID, value: 1n },
      meta: { ctime: new Date(), registeredForDustGeneration: false },
    } as UtxoWithMeta;
    const recipe = { type: 'UNPROVEN_TRANSACTION', transaction: {} };
    const finalized = finalizedHandle();
    const registerNightUtxosForDustGeneration = vi.fn().mockResolvedValue(recipe);
    const finalizeRecipe = vi.fn().mockResolvedValue(finalized);
    // The facade resolves to an intent identifier — the submit path must
    // discard it and report the transaction hash (what history/indexer use).
    const submitTransaction = vi.fn().mockResolvedValue('tx-id');
    const stages: TxStage[] = [];
    const facade = freshWalletFacade([coin], {
      registerNightUtxosForDustGeneration,
      finalizeRecipe,
      submitTransaction,
    } as unknown as Partial<WalletFacade>);

    await expect(
      designateForDust(facade, seedHex, 'devnet', undefined, (stage) => stages.push(stage)),
    ).resolves.toBe('tx-hash');
    expect(registerNightUtxosForDustGeneration).toHaveBeenCalledWith(
      [coin],
      expect.anything(),
      expect.any(Function),
      undefined,
    );
    expect(finalizeRecipe).toHaveBeenCalledWith(recipe);
    expect(submitTransaction).toHaveBeenCalledWith(finalized);
    expect(stages).toEqual(['building', 'proving', 'submitting']);
  });

  it('builds and proves a registration without submitting it, for a caller that records it first', async () => {
    const coin = {
      utxo: { type: NIGHT_TOKEN_ID, value: 1n },
      meta: { ctime: new Date(), registeredForDustGeneration: false },
    } as UtxoWithMeta;
    const finalized = finalizedHandle();
    const submitTransaction = vi.fn();
    const stages: TxStage[] = [];
    const facade = freshWalletFacade([coin], {
      registerNightUtxosForDustGeneration: vi.fn().mockResolvedValue({ type: 'UNPROVEN_TRANSACTION', transaction: {} }),
      finalizeRecipe: vi.fn().mockResolvedValue(finalized),
      submitTransaction,
    } as unknown as Partial<WalletFacade>);

    await expect(
      buildDustRegistration(facade, seedHex, 'devnet', undefined, (stage) => stages.push(stage)),
    ).resolves.toBe(finalized);
    expect(stages).toEqual(['building', 'proving']);
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  it('builds no registration when nothing is left to register', async () => {
    await expect(buildDustRegistration(freshWalletFacade(), seedHex, 'devnet')).resolves.toBeNull();
  });

  it('treats a "Transaction Already Imported" rejection as success', async () => {
    const coin = {
      utxo: { type: NIGHT_TOKEN_ID, value: 1n },
      meta: { ctime: new Date(), registeredForDustGeneration: false },
    } as UtxoWithMeta;
    const recipe = { type: 'UNPROVEN_TRANSACTION', transaction: {} };
    const finalized = finalizedHandle();
    // The pool already holds this tx (a prior attempt landed); the node rejects
    // the resubmitted identical bytes with 1013 rather than accepting it again.
    const submitTransaction = vi
      .fn()
      .mockRejectedValue(new Error('1013: Transaction Already Imported'));
    const facade = freshWalletFacade([coin], {
      registerNightUtxosForDustGeneration: vi.fn().mockResolvedValue(recipe),
      finalizeRecipe: vi.fn().mockResolvedValue(finalized),
      submitTransaction,
    } as unknown as Partial<WalletFacade>);

    await expect(designateForDust(facade, seedHex, 'devnet')).resolves.toBe('tx-hash');
    // Not retried — the tx is already accepted, so one attempt is enough.
    expect(submitTransaction).toHaveBeenCalledTimes(1);
  });

  it('reflects a deterministic node rejection immediately, without retrying', async () => {
    const coin = {
      utxo: { type: NIGHT_TOKEN_ID, value: 1n },
      meta: { ctime: new Date(), registeredForDustGeneration: false },
    } as UtxoWithMeta;
    const recipe = { type: 'UNPROVEN_TRANSACTION', transaction: {} };
    const finalized = finalizedHandle();
    // The node evaluated the tx and rejected it — resending the same bytes only
    // yields the same verdict, so the user should see the failure at once.
    const submitTransaction = vi.fn().mockRejectedValue(new Error('1010: Invalid Transaction'));
    const facade = freshWalletFacade([coin], {
      registerNightUtxosForDustGeneration: vi.fn().mockResolvedValue(recipe),
      finalizeRecipe: vi.fn().mockResolvedValue(finalized),
      submitTransaction,
    } as unknown as Partial<WalletFacade>);

    await expect(designateForDust(facade, seedHex, 'devnet')).rejects.toThrow('Invalid Transaction');
    expect(submitTransaction).toHaveBeenCalledTimes(1);
  });

  it('resends after a transient connection failure', async () => {
    vi.useFakeTimers();
    try {
      const coin = {
        utxo: { type: NIGHT_TOKEN_ID, value: 1n },
        meta: { ctime: new Date(), registeredForDustGeneration: false },
      } as UtxoWithMeta;
      const recipe = { type: 'UNPROVEN_TRANSACTION', transaction: {} };
      const finalized = finalizedHandle();
      // First attempt never reached the node; a resend is warranted.
      const submitTransaction = vi
        .fn()
        .mockRejectedValueOnce(new Error('WebSocket is not connected'))
        .mockResolvedValueOnce('tx-id');
      const facade = freshWalletFacade([coin], {
        registerNightUtxosForDustGeneration: vi.fn().mockResolvedValue(recipe),
        finalizeRecipe: vi.fn().mockResolvedValue(finalized),
        submitTransaction,
      } as unknown as Partial<WalletFacade>);

      const promise = designateForDust(facade, seedHex, 'devnet');
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(promise).resolves.toBe('tx-hash');
      expect(submitTransaction).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  // Everything above rejects with a flat Error, which is not what the SDK
  // does — so each classifier below was passing on a message shape the send
  // path never sees. These three pin the real one.
  it('sees 1013 through the SDK wrappers and reports the submitted hash', async () => {
    const coin = {
      utxo: { type: NIGHT_TOKEN_ID, value: 1n },
      meta: { ctime: new Date(), registeredForDustGeneration: false },
    } as UtxoWithMeta;
    const recipe = { type: 'UNPROVEN_TRANSACTION', transaction: {} };
    const finalized = finalizedHandle();
    const submitTransaction = vi
      .fn()
      .mockRejectedValue(sdkSubmissionFailure('1013: Transaction Already Imported'));
    const facade = freshWalletFacade([coin], {
      registerNightUtxosForDustGeneration: vi.fn().mockResolvedValue(recipe),
      finalizeRecipe: vi.fn().mockResolvedValue(finalized),
      submitTransaction,
    } as unknown as Partial<WalletFacade>);

    await expect(designateForDust(facade, seedHex, 'devnet')).resolves.toBe('tx-hash');
    expect(submitTransaction).toHaveBeenCalledTimes(1);
  });

  it('resends when the SDK wrappers hide a dropped connection', async () => {
    vi.useFakeTimers();
    try {
      const coin = {
        utxo: { type: NIGHT_TOKEN_ID, value: 1n },
        meta: { ctime: new Date(), registeredForDustGeneration: false },
      } as UtxoWithMeta;
      const recipe = { type: 'UNPROVEN_TRANSACTION', transaction: {} };
      const finalized = finalizedHandle();
      // A relay socket that dropped during a long local-WASM proof looks
      // exactly like a node rejection from the outermost message alone.
      const submitTransaction = vi
        .fn()
        .mockRejectedValueOnce(
          sdkSubmissionFailure('Could not connect within specified time range (5s)'),
        )
        .mockResolvedValueOnce('tx-id');
      const facade = freshWalletFacade([coin], {
        registerNightUtxosForDustGeneration: vi.fn().mockResolvedValue(recipe),
        finalizeRecipe: vi.fn().mockResolvedValue(finalized),
        submitTransaction,
      } as unknown as Partial<WalletFacade>);

      const promise = designateForDust(facade, seedHex, 'devnet');
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(promise).resolves.toBe('tx-hash');
      expect(submitTransaction).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("surfaces the node's own words, not the SDK's placeholder", async () => {
    const coin = {
      utxo: { type: NIGHT_TOKEN_ID, value: 1n },
      meta: { ctime: new Date(), registeredForDustGeneration: false },
    } as UtxoWithMeta;
    const recipe = { type: 'UNPROVEN_TRANSACTION', transaction: {} };
    const finalized = finalizedHandle();
    const original = sdkSubmissionFailure('1010: Invalid Transaction: Custom error: 170');
    const facade = freshWalletFacade([coin], {
      registerNightUtxosForDustGeneration: vi.fn().mockResolvedValue(recipe),
      finalizeRecipe: vi.fn().mockResolvedValue(finalized),
      submitTransaction: vi.fn().mockRejectedValue(original),
    } as unknown as Partial<WalletFacade>);

    // Every surface renders error.message and nothing else, so the reason has
    // to be in it — a bare "Transaction submission error" is the bug.
    const failure = await designateForDust(facade, seedHex, 'devnet').catch((e) => e);
    expect(failure.message).toContain('Custom error: 170');
    expect(failure.cause).toBe(original);
  });

  it('does not wait for aggregate sync before deregistration', async () => {
    await expect(dedesignateFromDust(freshWalletFacade(), seedHex, 'devnet')).rejects.toThrow(
      'No registered NIGHT UTXOs to deregister',
    );
  });

  it('rejects an invalid DUST receiver instead of silently using the default', async () => {
    const coin = {
      utxo: { type: NIGHT_TOKEN_ID, value: 1n },
      meta: { ctime: new Date(), registeredForDustGeneration: false },
    } as UtxoWithMeta;
    const registerNightUtxosForDustGeneration = vi.fn();
    const facade = freshWalletFacade([coin], {
      registerNightUtxosForDustGeneration,
    } as unknown as Partial<WalletFacade>);

    await expect(
      designateForDust(facade, seedHex, 'devnet', 'mn_dust_devnet1notarealaddress'),
    ).rejects.toThrow('Invalid DUST address');
    expect(registerNightUtxosForDustGeneration).not.toHaveBeenCalled();
  });

  it('passes a valid DUST receiver through to the facade', async () => {
    const coin = {
      utxo: { type: NIGHT_TOKEN_ID, value: 1n },
      meta: { ctime: new Date(), registeredForDustGeneration: false },
    } as UtxoWithMeta;
    const receiver = deriveAllAddressesFromSeed(seedHex).dust.bech32m['devnet']!;
    const recipe = { type: 'UNPROVEN_TRANSACTION', transaction: {} };
    const finalized = finalizedHandle();
    const registerNightUtxosForDustGeneration = vi.fn().mockResolvedValue(recipe);
    const facade = freshWalletFacade([coin], {
      registerNightUtxosForDustGeneration,
      finalizeRecipe: vi.fn().mockResolvedValue(finalized),
      submitTransaction: vi.fn().mockResolvedValue('tx-id'),
    } as unknown as Partial<WalletFacade>);

    await expect(designateForDust(facade, seedHex, 'devnet', receiver)).resolves.toBe('tx-hash');
    const dustReceiver = registerNightUtxosForDustGeneration.mock.calls[0]![3];
    expect(dustReceiver).toBeDefined();
  });

  it('builds and proves a deregistration without submitting it', async () => {
    const coin = {
      utxo: { type: NIGHT_TOKEN_ID, value: 1n },
      meta: { ctime: new Date(), registeredForDustGeneration: true },
    } as UtxoWithMeta;
    const finalized = finalizedHandle();
    const submitTransaction = vi.fn();
    const stages: TxStage[] = [];
    const facade = freshWalletFacade([coin], {
      deregisterFromDustGeneration: vi.fn().mockResolvedValue({ type: 'UNPROVEN_TRANSACTION', transaction: {} }),
      balanceUnprovenTransaction: vi.fn().mockResolvedValue({ type: 'UNPROVEN_TRANSACTION', transaction: {} }),
      finalizeRecipe: vi.fn().mockResolvedValue(finalized),
      submitTransaction,
    } as unknown as Partial<WalletFacade>);

    await expect(
      buildDustDeregistration(facade, seedHex, 'devnet', (stage) => stages.push(stage)),
    ).resolves.toBe(finalized);
    expect(stages).toEqual(['building', 'proving']);
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  it('deregisters registered NIGHT: build, balance, finalize, submit', async () => {
    const coin = {
      utxo: { type: NIGHT_TOKEN_ID, value: 1n },
      meta: { ctime: new Date(), registeredForDustGeneration: true },
    } as UtxoWithMeta;
    const recipe = { type: 'UNPROVEN_TRANSACTION', transaction: {} };
    const balanced = { type: 'UNPROVEN_TRANSACTION', transaction: {} };
    const finalized = finalizedHandle();
    const deregisterFromDustGeneration = vi.fn().mockResolvedValue(recipe);
    const balanceUnprovenTransaction = vi.fn().mockResolvedValue(balanced);
    const finalizeRecipe = vi.fn().mockResolvedValue(finalized);
    const facade = freshWalletFacade([coin], {
      deregisterFromDustGeneration,
      balanceUnprovenTransaction,
      finalizeRecipe,
      submitTransaction: vi.fn().mockResolvedValue('tx-id'),
    } as unknown as Partial<WalletFacade>);

    const stages: TxStage[] = [];
    // The proof is the long step, so the stage shown while it runs must say so.
    finalizeRecipe.mockImplementation(async () => {
      expect(stages).toEqual(['building', 'proving']);
      return finalized;
    });
    await expect(
      dedesignateFromDust(facade, seedHex, 'devnet', (stage) => stages.push(stage)),
    ).resolves.toBe('tx-hash');
    expect(stages).toEqual(['building', 'proving', 'submitting']);
    expect(deregisterFromDustGeneration).toHaveBeenCalledWith([coin], expect.anything(), expect.any(Function));
    expect(balanceUnprovenTransaction).toHaveBeenCalledWith(recipe.transaction, { ttl: expect.any(Date) });
    expect(finalizeRecipe).toHaveBeenCalledWith(balanced);
  });
});

describe('registering NIGHT too young to pay its own fee', () => {
  const coin = {
    utxo: { type: NIGHT_TOKEN_ID, value: 10n, owner: 'owner', intentHash: 'intent', outputNo: 0 },
    meta: { ctime: new Date(0), registeredForDustGeneration: false },
  } as unknown as UtxoWithMeta;
  const offers = { stage: 'offers', protocolVersion: ProtocolVersion.MinSupportedVersion };
  const registration = { stage: 'registration', protocolVersion: ProtocolVersion.MinSupportedVersion };
  const signed = { stage: 'signed' };
  const balanced = { type: 'UNPROVEN_TRANSACTION', transaction: { stage: 'balanced' } };

  /** A wallet whose NIGHT has generated 1 of a 10-Speck fee, holding `heldDust` Specks of DUST. */
  function youngNightFacade(heldDust: bigint, methods: Record<string, unknown> = {}) {
    const mocks = {
      registerNightUtxosForDustGeneration: vi.fn().mockRejectedValue(new Error('generated dust does not cover the fee')),
      estimateRegistration: vi.fn().mockResolvedValue({
        fee: 10n,
        dustGenerationEstimations: [
          { utxo: { registeredForDustGeneration: false }, dust: { generatedNow: 1n, rate: 1n, maxCap: 100n } },
        ],
      }),
      split: vi.fn().mockResolvedValue({
        guaranteedUtxos: [{ utxo: { ...coin.utxo, ...coin.meta }, dust: {} }],
        fallibleUtxos: [],
        feePayment: 1n,
      }),
      rotateUtxos: vi.fn().mockResolvedValue(offers),
      attachDustRegistration: vi.fn().mockResolvedValue(registration),
      signRecipe: vi.fn().mockResolvedValue({ type: 'UNPROVEN_TRANSACTION', transaction: signed }),
      balanceUnprovenTransaction: vi.fn().mockResolvedValue(balanced),
      revert: vi.fn().mockResolvedValue(undefined),
      finalizeRecipe: vi.fn().mockResolvedValue(finalizedHandle()),
      submitTransaction: vi.fn().mockResolvedValue('tx-id'),
      ...methods,
    };
    const facade = {
      state: () =>
        Rx.of({
          unshielded: { progress: { isStrictlyComplete: () => true }, availableCoins: [coin] },
          dust: { balance: () => heldDust },
        }),
      clock: { now: () => new Date(1_000) },
      dust: {
        splitNightUtxosForDustRegistration: mocks.split,
        attachDustRegistration: mocks.attachDustRegistration,
        getAddress: vi.fn().mockResolvedValue('own-dust-address'),
      },
      unshielded: { rotateUtxos: mocks.rotateUtxos },
      ...mocks,
    } as unknown as WalletFacade;
    return { facade, mocks };
  }

  it('pays the rest of the fee from DUST the wallet already holds', async () => {
    const { facade, mocks } = youngNightFacade(50n);

    await expect(designateForDust(facade, seedHex, 'devnet')).resolves.toBe('tx-hash');

    expect(mocks.rotateUtxos).toHaveBeenCalledWith([coin], [], expect.anything(), expect.any(Date));
    // The NIGHT's own allowance still goes in, so held DUST pays only the remainder.
    expect(mocks.attachDustRegistration).toHaveBeenCalledWith(
      offers,
      new Date(1_000),
      expect.anything(),
      'own-dust-address',
      1n,
    );
    expect(mocks.signRecipe.mock.calls[0]![0]).toMatchObject({ transaction: registration });
    expect(mocks.balanceUnprovenTransaction).toHaveBeenCalledWith(signed, {
      ttl: expect.any(Date),
      tokenKindsToBalance: ['dust'],
    });
    expect(mocks.finalizeRecipe).toHaveBeenCalledWith(balanced);
  });

  it('reports the wait, booking nothing, when held DUST is short of what the NIGHT leaves unpaid', async () => {
    const { facade, mocks } = youngNightFacade(8n);

    const failure = await designateForDust(facade, seedHex, 'devnet').catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(DustRegistrationNotYetError);
    expect((failure as DustRegistrationNotYetError).estimate.secondsUntilAffordable).toBe(9);
    expect(mocks.rotateUtxos).not.toHaveBeenCalled();
  });

  it('releases the NIGHT and reports the wait when the balancer runs out of DUST', async () => {
    const outOfDust = Object.assign(new Error('Insufficient funds'), { _tag: 'Wallet.InsufficientFunds', tokenType: 'dust' });
    const { facade, mocks } = youngNightFacade(9n, {
      balanceUnprovenTransaction: vi.fn().mockRejectedValue(outOfDust),
    });

    await expect(designateForDust(facade, seedHex, 'devnet')).rejects.toBeInstanceOf(DustRegistrationNotYetError);
    expect(mocks.revert).toHaveBeenCalledWith(offers);
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
  });

  it('releases the NIGHT and passes on any other failure as it is', async () => {
    const failure = new Error('signer unavailable');
    const { facade, mocks } = youngNightFacade(50n, { signRecipe: vi.fn().mockRejectedValue(failure) });

    await expect(designateForDust(facade, seedHex, 'devnet')).rejects.toBe(failure);
    expect(mocks.revert).toHaveBeenCalledWith(offers);
  });

  it('estimates no wait when held DUST covers the shortfall, and the wait when it does not', async () => {
    await expect(estimateDustRegistration(youngNightFacade(50n).facade)).resolves.toMatchObject({
      affordable: true,
      paidFromHeldDust: true,
      secondsUntilAffordable: 0,
    });
    await expect(estimateDustRegistration(youngNightFacade(0n).facade)).resolves.toMatchObject({
      affordable: false,
      paidFromHeldDust: false,
      secondsUntilAffordable: 9,
    });
  });
});

describe('resending after the facade released the coins', () => {
  /** Built from the SDK's own classes, so a change to how it classifies this failure shows up here. */
  function connectionFailure(): SubmissionError {
    return new SubmissionError({
      message: 'Transaction submission error',
      cause: new NodeClientError.ConnectionError({
        message: 'Node accepted the connection but repeatedly failed to answer RPC',
      }),
    });
  }

  /** A socket that dropped mid-send: the node may hold the transaction, so the facade keeps its coins booked. */
  function droppedSocket(): SubmissionError {
    return new SubmissionError({
      message: 'Transaction submission error',
      cause: new NodeClientError.SubmissionError({
        message: 'Transaction submission failed',
        cause: new Error('1006: Abnormal Closure'),
      }),
    });
  }

  async function submitWith(submitTransaction: ReturnType<typeof vi.fn>) {
    vi.useFakeTimers();
    try {
      const facade = { submitTransaction } as unknown as WalletFacade;
      const outcome = submitFinalizedTransaction(facade, finalizedHandle()).then(
        (hash) => ({ hash }),
        (error: Error) => ({ error }),
      );
      await vi.advanceTimersByTimeAsync(15_000);
      return await outcome;
    } finally {
      vi.useRealTimers();
    }
  }

  it('does not resend a first send that provably never reached a block', async () => {
    const submitTransaction = vi.fn().mockRejectedValue(connectionFailure());

    const outcome = await submitWith(submitTransaction);

    expect(submitTransaction).toHaveBeenCalledTimes(1);
    expect('error' in outcome && outcome.error.message).toContain('repeatedly failed to answer RPC');
  });

  it('keeps resending once an earlier send may have reached the node', async () => {
    const submitTransaction = vi
      .fn()
      .mockRejectedValueOnce(droppedSocket())
      .mockRejectedValueOnce(connectionFailure())
      .mockResolvedValueOnce('tx-id');

    await expect(submitWith(submitTransaction)).resolves.toEqual({ hash: 'tx-hash' });
    expect(submitTransaction).toHaveBeenCalledTimes(3);
  });
});

describe('transfer fee estimation', () => {
  const request = {
    type: 'unshielded' as const,
    tokenId: NIGHT_TOKEN_ID,
    amount: 1_000_000n,
    to: PREPROD_ADDRESS,
  };

  it('uses the facade total-fee estimate without booking fee inputs', async () => {
    const transaction = {};
    const transferTransaction = vi.fn().mockResolvedValue({
      type: 'UNPROVEN_TRANSACTION',
      transaction,
    });
    const estimateTransactionFee = vi.fn().mockResolvedValue(125_000_000_000_000n);
    const revertTransaction = vi.fn().mockResolvedValue(undefined);
    const facade = freshWalletFacade([], {
      transferTransaction,
      estimateTransactionFee,
      revertTransaction,
    } as unknown as Partial<WalletFacade>);

    await expect(
      estimateTransferFee(facade, keys, 'preprod', [request]),
    ).resolves.toBe(125_000_000_000_000n);

    const transferOptions = transferTransaction.mock.calls[0]![1];
    expect(transferOptions).toEqual({ ttl: expect.any(Date), payFees: false });
    // The wallet holds its own keys since the SDK 2.0 upgrade; the estimate is
    // costed for the same TTL the throwaway transfer was built with.
    expect(estimateTransactionFee).toHaveBeenCalledWith(transaction, { ttl: transferOptions.ttl });
    expect(revertTransaction).toHaveBeenCalledWith(transaction);
  });

  it('reverts the temporary transfer when estimation fails', async () => {
    const transaction = {};
    const revertTransaction = vi.fn().mockResolvedValue(undefined);
    const facade = freshWalletFacade([], {
      transferTransaction: vi.fn().mockResolvedValue({
        type: 'UNPROVEN_TRANSACTION',
        transaction,
      }),
      estimateTransactionFee: vi.fn().mockRejectedValue(new Error('estimate unavailable')),
      revertTransaction,
    } as unknown as Partial<WalletFacade>);

    await expect(estimateTransferFee(facade, keys, 'preprod', [request])).rejects.toThrow(
      'estimate unavailable',
    );
    expect(revertTransaction).toHaveBeenCalledWith(transaction);
  });
});
