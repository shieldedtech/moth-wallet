// What an error is allowed to tell an untrusted page.
//
// The connector reduces every failure to {code, reason}, and `reason` travels
// verbatim to the dApp. describeErrorFields folds an error's structured fields
// into it, so the set of fields it will copy is a disclosure decision, not a
// formatting one — hence an allowlist, and hence these tests.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { Effect } from 'effect';
import { serializeError, deserializeError } from '@aklinker1/zero-serialize-error';
import { WalletError as ShieldedErrors } from '@midnightntwrk/wallet-sdk-shielded/v1';
import { WalletError as UnshieldedErrors } from '@midnightntwrk/wallet-sdk-unshielded-wallet/v2';
import { WalletError as DustErrors } from '@midnightntwrk/wallet-sdk-dust-wallet/v2';
import { connectorError, describeErrorFields, errorCodeFor } from '../lib/connector/errors';
import { serializeHostError, deserializeHostError, jsonSafeError } from '../lib/offscreen/worker-rpc';

class WalletError extends Error {
  readonly category: string;
  constructor(category: string, message: string, cause?: unknown) {
    super(message, { cause });
    this.name = 'WalletError';
    this.category = category;
  }
}

describe('describeErrorFields', () => {
  it('forwards the fields a dApp needs to act on', () => {
    const err = new Error('Insufficient funds for fallible segment 31897');
    Object.assign(err, { tokenType: '0'.repeat(64), amount: 31897n });
    expect(describeErrorFields(err)).toBe(`tokenType=${'0'.repeat(64)}, amount=31897`);
  });

  it('follows a cause chain that carries them', () => {
    const inner = new Error('shortfall');
    Object.assign(inner, { tokenType: 'night' });
    const outer = new Error('balancing failed', { cause: inner });
    Object.assign(outer, { amount: 5n });
    expect(describeErrorFields(outer)).toBe('amount=5, tokenType=night');
  });

  // --- disclosure boundary -------------------------------------------------
  // Each of these reproduced against the previous denylist implementation.

  it('does not forward an HTTP context hung off a cause', () => {
    const err = new WalletError('network', 'fetch failed', {
      url: 'https://user:tok@indexer.example/graphql?key=SECRET',
      status: 502,
      body: '<html>internal</html>',
    });
    expect(describeErrorFields(err)).toBe('');
  });

  it('does not forward a stack trace attached as a field', () => {
    // core/contract/deploy.ts attaches err.stack as `originalStack`.
    const err = new WalletError('wallet', 'deploy failed');
    Object.assign(err, { originalStack: 'Error: boom\n    at /Users/someone/project/deploy.ts:471:9' });
    expect(describeErrorFields(err)).toBe('');
  });

  it('does not forward a large payload', () => {
    const err = new WalletError('network', 'fetch failed');
    Object.assign(err, { responseText: 'A'.repeat(200_000) });
    expect(describeErrorFields(err)).toBe('');
  });

  it('caps an allowlisted value that arrives oversized', () => {
    const err = new Error('short');
    Object.assign(err, { tokenType: 'A'.repeat(5_000) });
    const out = describeErrorFields(err);
    expect(out.length).toBeLessThanOrEqual(200);
    expect(out.endsWith('…')).toBe(true);
  });

  it('leaves an ordinary error untouched, so existing reasons do not change', () => {
    // A plain WalletError gained "[category=WALLET_ERROR]" under the denylist,
    // which would break a dApp matching exact reason strings.
    expect(describeErrorFields(new WalletError('WALLET_ERROR', 'locked'))).toBe('');
    expect(describeErrorFields(new Error('Invalid hex data'))).toBe('');
  });

  it('ignores non-Error throwables', () => {
    // An array yielded "0=a, 1=b, length=2" under the denylist.
    expect(describeErrorFields(['a', 'b'])).toBe('');
    expect(describeErrorFields('a string')).toBe('');
    expect(describeErrorFields({ tokenType: 'night' })).toBe('');
    expect(describeErrorFields(null)).toBe('');
  });

  it('does not walk a plain-object cause', () => {
    expect(describeErrorFields(new Error('x', { cause: { tokenType: 'night' } }))).toBe('');
  });

  // The cases above hang the dangerous fields on a plain-object cause, which is
  // never walked anyway. An Error that carries them itself is what actually
  // reaches the fold, so the allowlist must hold there too.
  it('forwards only allowlisted fields from an Error that carries others itself', () => {
    const err = new WalletError('network', 'fetch failed');
    Object.assign(err, {
      url: 'https://user:tok@indexer.example/graphql?key=SECRET',
      status: 502,
      body: '<html>internal</html>',
      responseText: 'internal',
      originalStack: 'Error: boom',
      tokenType: 'night',
    });
    expect(describeErrorFields(err)).toBe('tokenType=night');
  });

  it('does not forward an HTTP context carried by an Error cause', () => {
    const cause = new Error('upstream');
    Object.assign(cause, { url: 'https://user:tok@indexer.example/graphql?key=SECRET', status: 502 });
    expect(describeErrorFields(new WalletError('network', 'fetch failed', cause))).toBe('');
  });

  it('caps the total detail across a cause chain', () => {
    const oversized = (message: string, cause?: Error) => {
      const err = new Error(message, { cause });
      Object.assign(err, { tokenType: 'T'.repeat(5_000), amount: 'A'.repeat(5_000) });
      return err;
    };
    const err = oversized('top', oversized('one', oversized('two', oversized('three'))));
    const out = describeErrorFields(err);
    expect(out).toHaveLength(513); // 512 characters plus the ellipsis
    expect(out.endsWith('…')).toBe(true);
  });

  it('bounds the depth it will walk', () => {
    let err = new Error('deepest');
    Object.assign(err, { tokenType: 'too-deep' });
    for (let i = 0; i < 5; i++) err = new Error(`level ${i}`, { cause: err });
    expect(describeErrorFields(err)).toBe('');
  });
});

// The fold itself: proves the suffix reaches the reason a dApp receives, and
// that an error with nothing to add leaves the reason byte-identical.
//
// Driven through the registered `connectorRequest` handler rather than
// `dispatch`, because the fold lives in that handler's catch.

const { handlers, balanceTransaction, txSummary, transferBuild, makeIntent } = vi.hoisted(() => ({
  handlers: new Map<string, (m: unknown) => Promise<unknown>>(),
  balanceTransaction: vi.fn(),
  txSummary: vi.fn(),
  transferBuild: vi.fn(),
  makeIntent: vi.fn(),
}));

vi.mock('../lib/messaging/protocol', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/messaging/protocol')>()),
  onMessage: (key: string, fn: (m: unknown) => Promise<unknown>) => {
    handlers.set(key, fn);
  },
}));
vi.mock('../lib/background/offscreen-client', () => ({
  offscreen: {
    balanceTransaction: (...a: unknown[]) => balanceTransaction(...(a as [])),
    txSummary: (...a: unknown[]) => txSummary(...(a as [])),
    transferBuild: (...a: unknown[]) => transferBuild(...(a as [])),
    makeIntent: (...a: unknown[]) => makeIntent(...(a as [])),
  },
}));
vi.mock('../lib/background/approvals', () => ({
  requestApproval: vi.fn(async () => true),
  requestApprovalDecision: vi.fn(async () => ({ approved: true })),
  prepareApprovalPanel: vi.fn(async () => true),
  getApproval: vi.fn(),
  getPendingApproval: vi.fn(),
  resolveApproval: vi.fn(),
  hasPendingApproval: vi.fn(() => false),
  requesterKey: vi.fn(() => undefined),
  trackRequester: vi.fn(() => () => {}),
}));
vi.mock('../lib/background/sync-service', () => ({
  beginOp: vi.fn(),
  endOp: vi.fn(),
  beginTxOp: vi.fn(),
  endTxOp: vi.fn(),
  withTxOp: <T>(run: () => Promise<T>) => run(),
  hasTxOpsInFlight: vi.fn(() => false),
}));

import { registerConnectorHandlers } from '../lib/background/connector-handlers';
import { grant } from '../lib/background/permissions';
import { saveSession, type Session } from '../lib/background/session';
import { updateSettings } from '../lib/background/settings';
import { encodeBigintJson } from '../lib/messaging/bigint-json';

const ORIGIN = 'https://dapp.example';
const SESSION: Session = {
  walletName: 'alice',
  seedHex: 'ab'.repeat(32),
  address: 'mn_unshield_devnet',
  addresses: {
    zswap: { hex: '', bech32m: { devnet: 'mn_shield_devnet' } },
    nightExternal: { hex: '', bech32m: { devnet: 'mn_unshield_devnet' } },
    dust: { hex: '', bech32m: { devnet: 'mn_dust_devnet' } },
  } as unknown as Session['addresses'],
  shieldedCoinPublicKey: 'c0'.repeat(16),
  shieldedEncryptionPublicKey: 'e0'.repeat(16),
  network: 'devnet',
  unlockedAt: 1,
};

describe('the reason a dApp receives', () => {
  beforeEach(async () => {
    fakeBrowser.reset();
    handlers.clear();
    balanceTransaction.mockReset();
    txSummary.mockReset();
    txSummary.mockResolvedValue({
      spends: [],
      receives: [],
      contractActions: 0,
      contractCalls: 0,
      contractDeploys: 0,
      maintenanceUpdates: 0,
    });
    registerConnectorHandlers();
    await updateSettings({ network: 'devnet' });
    await grant(ORIGIN, 'devnet');
    await saveSession(SESSION);
  });

  // balanceSealedTransaction, because that is the path the motivating error
  // takes: it awaits offscreen.balanceTransaction without a try/catch, so the
  // error arrives at the handler's catch with its fields intact. Paths that
  // remap through connectorError (signData does) discard them before the fold
  // ever sees them.
  async function reasonFor(err: unknown): Promise<string> {
    balanceTransaction.mockRejectedValue(err);
    const res = (await handlers.get('connectorRequest')!({
      data: { method: 'balanceSealedTransaction', paramsJson: encodeBigintJson(['00ff']) },
      sender: { origin: ORIGIN },
    })) as { ok: boolean; error: { reason: string } };
    expect(res.ok).toBe(false);
    return res.error.reason;
  }

  it('appends allowlisted detail', async () => {
    const err = new Error('Insufficient funds for fallible segment 31897');
    Object.assign(err, { tokenType: 'night', amount: 31897n });
    expect(await reasonFor(err)).toBe(
      'Insufficient funds for fallible segment 31897 [tokenType=night, amount=31897]',
    );
  });

  it('leaves a reason with nothing to add byte-identical', async () => {
    expect(await reasonFor(new WalletError('WALLET_ERROR', 'Invalid hex data'))).toBe('Invalid hex data');
  });

  // On the error itself, not on a plain-object cause: that cause is never walked,
  // so a test built on one passes whatever the allowlist says.
  it('does not let an HTTP context on the error itself into the reason', async () => {
    const err = new WalletError('network', 'fetch failed');
    Object.assign(err, { url: 'https://user:tok@indexer.example/graphql?key=SECRET', status: 502 });
    expect(await reasonFor(err)).toBe('fetch failed');
  });

  async function errorFor(err: unknown): Promise<{ code: string; reason: string }> {
    balanceTransaction.mockRejectedValue(err);
    const res = (await handlers.get('connectorRequest')!({
      data: { method: 'balanceSealedTransaction', paramsJson: encodeBigintJson(['00ff']) },
      sender: { origin: ORIGIN },
    })) as { ok: boolean; error: { code: string; reason: string } };
    expect(res.ok).toBe(false);
    return res.error;
  }

  // A dApp branches on `code`, so a failure the wallet did not classify must
  // still arrive as one of the spec's codes.
  it('reports an unclassified failure as InternalError', async () => {
    expect(await errorFor(new Error('wasm trap'))).toEqual({ code: 'InternalError', reason: 'wasm trap' });
  });

  it('keeps the code of a connector error thrown below dispatch', async () => {
    expect(await errorFor(connectorError('Disconnected', 'Wallet is locked'))).toEqual({
      code: 'Disconnected',
      reason: 'Wallet is locked',
    });
  });

  it('refuses a request whose origin cannot be determined', async () => {
    const res = await handlers.get('connectorRequest')!({
      data: { method: 'getShieldedBalances', paramsJson: encodeBigintJson([]) },
      sender: {},
    });
    expect(res).toEqual({
      ok: false,
      error: { code: 'InvalidRequest', reason: 'Could not determine request origin' },
    });
  });
});

// --- InsufficientFunds (dapp-connector-api 4.1.0) ---------------------------
// The SDK rejects with an Effect FiberFailure around its tagged error, so these
// drive that exact value through every hop before the connector handler.

describe('errorCodeFor', () => {
  it('keeps the code of an error the connector raised itself', () => {
    expect(errorCodeFor(connectorError('InvalidRequest', 'bad'))).toBe('InvalidRequest');
    expect(errorCodeFor(connectorError('Rejected', 'no'))).toBe('Rejected');
  });

  it('reads the SDK tag off the error or its name', () => {
    const tagged = Object.assign(new Error('short'), { _tag: 'Wallet.InsufficientFunds' });
    expect(errorCodeFor(tagged)).toBe('InsufficientFunds');
    // A FiberFailure rebuilt on another hop keeps only its name.
    const wrapper = new Error('short');
    wrapper.name = '(FiberFailure) Wallet.InsufficientFunds';
    expect(errorCodeFor(wrapper)).toBe('InsufficientFunds');
  });

  it('finds the tag on a cause', () => {
    const inner = Object.assign(new Error('short'), { _tag: 'Wallet.InsufficientDustForFee' });
    expect(errorCodeFor(new Error('registration failed', { cause: inner }))).toBe('InsufficientFunds');
  });

  it('does not guess from the message', () => {
    expect(errorCodeFor(new Error('Insufficient funds'))).toBe('InternalError');
    expect(errorCodeFor(Object.assign(new Error('x'), { _tag: 'Wallet.Other' }))).toBe('InternalError');
  });

  it('falls back to InternalError for anything else', () => {
    expect(errorCodeFor(undefined)).toBe('InternalError');
    expect(errorCodeFor('a string')).toBe('InternalError');
  });
});

/** The value the SDK's promise API rejects with for a typed failure. */
async function sdkRejection(failure: Error): Promise<unknown> {
  return Effect.runPromise(Effect.fail(failure)).then(
    () => {
      throw new Error('expected a rejection');
    },
    (err: unknown) => err,
  );
}

/** A thrown value as the service worker receives it: worker postMessage, then the @webext-core JSON hop. */
function acrossHops(err: unknown): unknown {
  const fromWorker = deserializeHostError(structuredClone(serializeHostError(err)));
  return deserializeError(JSON.parse(JSON.stringify(serializeError(jsonSafeError(fromWorker)))));
}

const TOKEN = '00'.repeat(32);
const REQUESTS = {
  balanceSealedTransaction: { offscreen: balanceTransaction, params: ['00ff'] },
  balanceUnsealedTransaction: { offscreen: balanceTransaction, params: ['00ff'] },
  makeTransfer: {
    offscreen: transferBuild,
    params: [[{ kind: 'unshielded', type: TOKEN, value: 5n, recipient: 'mn_addr_devnet1x' }]],
  },
  makeIntent: {
    offscreen: makeIntent,
    params: [[{ kind: 'shielded', type: TOKEN, value: 5n }], [], { intentId: 'random', payFees: true }],
  },
} as const;
type FundedMethod = keyof typeof REQUESTS;

describe('the code a dApp receives', () => {
  beforeEach(async () => {
    fakeBrowser.reset();
    handlers.clear();
    for (const { offscreen } of Object.values(REQUESTS)) offscreen.mockReset();
    txSummary.mockReset();
    txSummary.mockResolvedValue({ spends: [], receives: [], contractActions: 0 });
    registerConnectorHandlers();
    await updateSettings({ network: 'devnet' });
    await grant(ORIGIN, 'devnet');
    await saveSession(SESSION);
  });

  async function errorFor(method: FundedMethod, offscreenFailure: unknown): Promise<{ code: string; reason: string }> {
    const { offscreen, params } = REQUESTS[method];
    offscreen.mockRejectedValue(offscreenFailure);
    const res = (await handlers.get('connectorRequest')!({
      data: { method, paramsJson: encodeBigintJson(params) },
      sender: { origin: ORIGIN },
    })) as { ok: boolean; error: { code: string; reason: string } };
    expect(res.ok).toBe(false);
    return res.error;
  }

  it.each(Object.keys(REQUESTS) as FundedMethod[])('%s reports a shortfall as InsufficientFunds', async (method) => {
    const shortfall = new ShieldedErrors.InsufficientFundsError({
      message: 'Insufficient funds for fallible segment 1',
      tokenType: TOKEN,
      amount: 5n,
    });
    expect(await errorFor(method, acrossHops(await sdkRejection(shortfall)))).toEqual({
      code: 'InsufficientFunds',
      reason: `Insufficient funds for fallible segment 1 [tokenType=${TOKEN}, amount=5]`,
    });
  });

  it('does the same for the unshielded wallet', async () => {
    const shortfall = new UnshieldedErrors.InsufficientFundsError({
      message: 'Insufficient funds',
      tokenType: TOKEN,
      amount: 7n,
    });
    expect(await errorFor('makeTransfer', acrossHops(await sdkRejection(shortfall)))).toEqual({
      code: 'InsufficientFunds',
      reason: `Insufficient funds [tokenType=${TOKEN}, amount=7]`,
    });
  });

  it('does the same for a DUST fee the wallet cannot pay', async () => {
    const shortfall = new DustErrors.InsufficientFundsError({
      message: 'Insufficient Funds: could not balance dust',
      tokenType: 'dust',
    });
    expect(await errorFor('balanceUnsealedTransaction', acrossHops(await sdkRejection(shortfall)))).toEqual({
      code: 'InsufficientFunds',
      reason: 'Insufficient Funds: could not balance dust [tokenType=dust]',
    });
  });

  it('leaves other wallet failures as InternalError', async () => {
    const other = new ShieldedErrors.OtherWalletError({ message: 'Balancing guaranteed section failed' });
    expect(await errorFor('balanceSealedTransaction', acrossHops(await sdkRejection(other)))).toEqual({
      code: 'InternalError',
      reason: 'Balancing guaranteed section failed',
    });
  });

  it('keeps a malformed request InvalidRequest', async () => {
    const res = (await handlers.get('connectorRequest')!({
      data: { method: 'makeTransfer', paramsJson: encodeBigintJson([[]]) },
      sender: { origin: ORIGIN },
    })) as { ok: boolean; error: { code: string } };
    expect(res.error.code).toBe('InvalidRequest');
    expect(transferBuild).not.toHaveBeenCalled();
  });
});
