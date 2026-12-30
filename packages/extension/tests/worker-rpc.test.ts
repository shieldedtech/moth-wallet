import { describe, it, expect } from 'vitest';
import { Effect } from 'effect';
import { serializeHostError, deserializeHostError, jsonSafeError } from '../lib/offscreen/worker-rpc';
import { WalletError } from '@midnightntwrk/wallet-sdk-shielded/v1';
import { HOST_METHODS, FAST_LANE_METHODS, laneFor } from '../lib/offscreen/host-dispatch';

// worker-bridge.ts is deliberately not unit-tested: its `?worker` import doesn't
// resolve under vitest, and it's a thin id-correlation/relay layer covered by
// the manual pass. This file covers the two pieces that carry real logic: the
// error codec and the dispatch-map coverage.

describe('host error codec', () => {
  it('round-trips a plain Error (name/message/stack)', () => {
    const original = new Error('boom');
    const restored = deserializeHostError(serializeHostError(original)) as Error;

    expect(restored).toBeInstanceOf(Error);
    expect(restored.name).toBe('Error');
    expect(restored.message).toBe('boom');
    expect(restored.stack).toBe(original.stack);
  });

  it('preserves a WalletError-shaped error: name, own `category`, and the cause chain', () => {
    const original = new Error('Proof server not reachable at http://localhost:6300', {
      cause: new Error('ECONNREFUSED'),
    }) as Error & { category: string };
    original.name = 'ProofError';
    original.category = 'PROOF_ERROR'; // own enumerable prop, like WalletError

    const restored = deserializeHostError(serializeHostError(original)) as Error & { category?: string };

    expect(restored.name).toBe('ProofError');
    expect(restored.message).toBe('Proof server not reachable at http://localhost:6300');
    // The custom prop a raw structured clone would drop.
    expect(restored.category).toBe('PROOF_ERROR');
    expect(restored.cause).toBeInstanceOf(Error);
    expect((restored.cause as Error).message).toBe('ECONNREFUSED');
  });

  it('passes a thrown string through unchanged', () => {
    expect(deserializeHostError(serializeHostError('nope'))).toBe('nope');
  });

  it('passes a thrown plain object through unchanged', () => {
    const original = { code: 42, detail: 'nope' };
    expect(deserializeHostError(serializeHostError(original))).toEqual(original);
  });

  it('degrades a non-cloneable throw to its String() form', () => {
    const fn = () => 'unused';
    expect(serializeHostError(fn)).toBe(String(fn));
  });
});

describe('HOST_METHODS', () => {
  // Every os/* request method — the OffscreenProtocol surface minus the
  // synchronous ping and the offscreen → SW events.
  const EXPECTED = [
    'os/walletList',
    'os/walletCreate',
    'os/walletImport',
    'os/walletRemove',
    'os/walletSetActive',
    'os/walletSetLabel',
    'os/walletExportPhrase',
    'os/walletChangePassphrase',
    'os/walletSetNetwork',
    'os/walletUnlock',
    'os/syncEnsure',
    'os/syncStop',
    'os/syncCacheClear',
    'os/syncCacheReset',
    'os/balancesGet',
    'os/shieldedCoinsGet',
    'os/sendTokens',
    'os/estimateTransferFee',
    'os/preseedStatus',
    'os/preseedWarm',
    'os/registerDust',
    'os/relayRetry',
    'os/nightCoins',
    'os/requestStats',
    'os/protocolStatus',
    'os/requestStatsReset',
    'os/cardanoAccountAdd',
    'os/cardanoAccountImport',
    'os/cardanoAccountList',
    'os/cardanoAccountRemove',
    'os/cardanoAccountRename',
    'os/cardanoAccountSelect',
    'os/cardanoAddresses',
    'os/cardanoBalance',
    'os/cardanoCip30',
    'os/cardanoDescribeSigning',
    'os/cardanoDeregister',
    'os/cardanoReceiverAccounts',
    'os/cardanoRegister',
    'os/cardanoResolveReceiver',
    'os/cardanoSend',
    'os/cardanoStatus',
    'os/cardanoImportedPhrases',
    'os/cardanoUpdate',
    'os/deregisterDust',
    'os/dustRebuild',
    'os/shieldedRebuild',
    'os/transferBuild',
    'os/transferSubmit',
    'os/txHistoryGet',
    'os/txSummary',
    'os/activityGet',
    'os/signData',
    'os/deriveAppSecret',
    'os/provingProviderCheck',
    'os/provingProviderProve',
    'os/proverKeyPut',
    'os/balanceTransaction',
    'os/makeIntent',
  ];

  it('covers every request method exactly once', () => {
    expect([...HOST_METHODS].sort()).toEqual([...EXPECTED].sort());
  });

  // Each worker holds its own prover keys, so a key must reach the worker that proves with it.
  it('sends prover keys to the worker that proves', () => {
    expect(laneFor('os/proverKeyPut')).toBe(laneFor('os/provingProviderCheck'));
    expect(laneFor('os/proverKeyPut')).toBe(laneFor('os/provingProviderProve'));
  });

  it('excludes the ping and the events', () => {
    for (const excluded of [
      'os/ping',
      'os/eventBalances',
      'os/eventSyncMessage',
      'os/eventTxStage',
      'os/eventRelayState',
      'os/eventActivityChanged',
    ]) {
      expect(HOST_METHODS).not.toContain(excluded);
    }
  });
});

// The sync engine's cache restore is one long synchronous WASM call; the fast
// lane exists so the panel's first paint and a dApp approval's summary never
// queue behind it. Pin the lane split: widening it needs a deliberate decision,
// since the fast worker holds its own copy of every module-level variable.
describe('host lanes', () => {
  it('routes exactly the sync-independent methods to the fast lane', () => {
    expect([...FAST_LANE_METHODS].sort()).toEqual([
      'os/deriveAppSecret',
      'os/proverKeyPut',
      'os/provingProviderCheck',
      'os/provingProviderProve',
      'os/signData',
      'os/txSummary',
      'os/walletList',
    ]);
    expect(laneFor('os/walletList')).toBe('fast');
    expect(laneFor('os/txSummary')).toBe('fast');
  });

  // A dApp waits on these the moment the user approves, and both need only the
  // seed. On the sync lane they sat behind a cold worker's cache restore — tens of
  // seconds to minutes on preprod — and behind a wedged worker forever.
  it('answers the seed-only connector methods off the sync lane', () => {
    expect(laneFor('os/deriveAppSecret')).toBe('fast');
    expect(laneFor('os/signData')).toBe('fast');
  });

  // A dApp's proof request carries its own key material and uses the network's
  // prover; it never reads the sync session. On the sync lane it waited out a cold
  // worker's cache restore, and two joins made minutes apart were then proved
  // together, both too old for the chain to accept (Dust Dice, 2026-11-04).
  it('proves dApp transactions off the sync lane', () => {
    expect(laneFor('os/provingProviderCheck')).toBe('fast');
    expect(laneFor('os/provingProviderProve')).toBe('fast');
  });

  it('keeps everything that touches the sync session on the sync lane', () => {
    for (const method of HOST_METHODS) {
      if (!FAST_LANE_METHODS.has(method)) expect(laneFor(method), method).toBe('sync');
    }
    expect(laneFor('os/syncEnsure')).toBe('sync');
    expect(laneFor('os/balanceTransaction')).toBe('sync');
    expect(laneFor('os/requestStats')).toBe('sync'); // the meter is per-worker state
  });
});

// The offscreen → service worker hop is JSON. @webext-core serializes an Error
// by spreading its own enumerable props, so one bigint field fails the whole
// reply — and the SDK error a dApp most needs carries `amount` as a bigint.
describe('jsonSafeError', () => {
  /** What @webext-core puts on the wire for an Error. */
  const wire = (err: unknown) => {
    const e = err as Error;
    return { name: e.name, message: e.message, stack: e.stack ?? '', ...(e as object) };
  };

  it("lets the SDK's InsufficientFundsError survive the hop", () => {
    const err = new WalletError.InsufficientFundsError({
      message: 'Insufficient funds for fallible segment 31897',
      tokenType: 'night',
      amount: 31897n,
    });

    // Without it, the reply cannot be serialized at all.
    expect(() => JSON.stringify(wire(err))).toThrow(/BigInt/);

    const safe = jsonSafeError(err) as Error & { tokenType: string; amount: string };
    expect(() => JSON.stringify(wire(safe))).not.toThrow();
    expect(safe).toBeInstanceOf(Error);
    expect(safe.message).toBe('Insufficient funds for fallible segment 31897');
    expect(safe.tokenType).toBe('night');
    expect(safe.amount).toBe('31897'); // decimal string, as every bigint crosses this channel
  });

  it('keeps the name, stack and tag so nothing downstream changes', () => {
    const err = new WalletError.InsufficientFundsError({
      message: 'short',
      tokenType: 'night',
      amount: 1n,
    });
    const safe = jsonSafeError(err) as Error & { _tag: string };
    expect(safe.name).toBe(err.name);
    expect(safe.stack).toBe(err.stack);
    expect(safe._tag).toBe('Wallet.InsufficientFunds');
  });

  it('converts a bigint nested in a field', () => {
    const err = new Error('nested');
    Object.assign(err, { detail: { amounts: [1n, 2n] } });
    expect(() => JSON.stringify(wire(jsonSafeError(err)))).not.toThrow();
  });

  it('converts a bigint on a cause', () => {
    const inner = new Error('inner');
    Object.assign(inner, { amount: 5n });
    const err = new Error('outer', { cause: inner });
    const safe = jsonSafeError(err) as Error & { cause: { amount: string } };
    expect(safe.cause.amount).toBe('5');
    expect(() => JSON.stringify(wire(safe))).not.toThrow();
  });

  it('leaves an error with no bigints alone', () => {
    const err = new Error('plain');
    Object.assign(err, { category: 'WALLET_ERROR' });
    const safe = jsonSafeError(err) as Error & { category: string };
    expect(safe.message).toBe('plain');
    expect(safe.category).toBe('WALLET_ERROR');
  });

  it('passes a non-Error throwable through', () => {
    expect(jsonSafeError('a string')).toBe('a string');
    expect(jsonSafeError(7n)).toBe('7');
  });
});

// The SDK's promise API rejects with Effect's FiberFailure, whose only own
// field is its name: the tagged error, with `_tag`, `tokenType` and `amount`,
// sits behind a symbol that no hop carries.
describe('FiberFailure unwrapping', () => {
  const shortfall = () =>
    new WalletError.InsufficientFundsError({ message: 'Insufficient funds', tokenType: 'night', amount: 3n });

  async function rejectionOf(effect: Effect.Effect<unknown, unknown>): Promise<Error> {
    return Effect.runPromise(effect).then(
      () => {
        throw new Error('expected a rejection');
      },
      (err: Error) => err,
    );
  }

  it('hands the worker codec the tagged failure, not the wrapper', async () => {
    const wrapper = await rejectionOf(Effect.fail(shortfall()));
    expect(wrapper.name).toBe('(FiberFailure) Wallet.InsufficientFunds');
    expect(Object.keys(wrapper)).toEqual(['name']);

    const restored = deserializeHostError(structuredClone(serializeHostError(wrapper))) as Error &
      Record<string, unknown>;
    expect(restored.name).toBe('Wallet.InsufficientFunds');
    expect(restored.message).toBe('Insufficient funds');
    expect(restored._tag).toBe('Wallet.InsufficientFunds');
    expect(restored.tokenType).toBe('night');
    expect(restored.amount).toBe(3n);
  });

  it('unwraps on the inline dev path too, which goes straight to jsonSafeError', async () => {
    const safe = jsonSafeError(await rejectionOf(Effect.fail(shortfall()))) as Error & Record<string, unknown>;
    expect(safe._tag).toBe('Wallet.InsufficientFunds');
    expect(safe.amount).toBe('3');
  });

  it('finds the failure when a finalizer also failed', async () => {
    const wrapper = await rejectionOf(Effect.fail(shortfall()).pipe(Effect.ensuring(Effect.die(new Error('cleanup')))));
    const restored = deserializeHostError(serializeHostError(wrapper)) as Error & Record<string, unknown>;
    expect(restored._tag).toBe('Wallet.InsufficientFunds');
  });

  it('leaves a defect wrapped, since it has no typed failure to hand over', async () => {
    const wrapper = await rejectionOf(Effect.die(new Error('boom')));
    const restored = deserializeHostError(serializeHostError(wrapper)) as Error;
    expect(restored.name).toBe(wrapper.name);
    expect(restored.message).toBe('boom');
  });
});
