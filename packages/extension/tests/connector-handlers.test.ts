import { encodeBigintJson } from '../lib/messaging/bigint-json';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import type { WalletBalances } from '@shieldedtech/moth-browser';
import { DEFAULT_NETWORKS, resolveProverConfig } from '@shieldedtech/moth-wallet/types/network';

// Wallet/ledger work is delegated to the offscreen document — mock that surface
// so these tests exercise the connector's gating/dispatch logic, not WASM.
const balancesGet = vi.fn<() => Promise<string>>();
const transferBuild = vi.fn();
const transferSubmit = vi.fn();
const txHistoryGet = vi.fn();
const signData = vi.fn();
const balanceTransaction = vi.fn();
const txSummary = vi.fn();
const makeIntent = vi.fn();
const provingProviderCheck = vi.fn();
const provingProviderProve = vi.fn();
const proverKeyPut = vi.fn();
vi.mock('../lib/background/offscreen-client', () => ({
  offscreen: {
    balancesGet: (...a: unknown[]) => balancesGet(...(a as [])),
    transferBuild: (...a: unknown[]) => transferBuild(...(a as [])),
    transferSubmit: (...a: unknown[]) => transferSubmit(...(a as [])),
    txHistoryGet: (...a: unknown[]) => txHistoryGet(...(a as [])),
    signData: (...a: unknown[]) => signData(...(a as [])),
    balanceTransaction: (...a: unknown[]) => balanceTransaction(...(a as [])),
    txSummary: (...a: unknown[]) => txSummary(...(a as [])),
    makeIntent: (...a: unknown[]) => makeIntent(...(a as [])),
    provingProviderCheck: (...a: unknown[]) => provingProviderCheck(...(a as [])),
    provingProviderProve: (...a: unknown[]) => provingProviderProve(...(a as [])),
    deriveAppSecret: (...a: unknown[]) => deriveAppSecret(...(a as [])),
    shieldedCoinsGet: (...a: unknown[]) => shieldedCoinsGet(...(a as [])),
    proverKeyPut: (...a: unknown[]) => proverKeyPut(...(a as [])),
  },
}));
const deriveAppSecret = vi.fn();
const shieldedCoinsGet = vi.fn();

const requestApproval = vi.fn<() => Promise<boolean>>();
const releaseRequester = vi.fn();
const trackRequester = vi.fn<(requester?: string) => () => void>(() => releaseRequester);
const preparedPanel = Promise.resolve(true);
const prepareApprovalPanel = vi.fn<(tabId?: number) => Promise<boolean>>(() => preparedPanel);
vi.mock('../lib/background/approvals', () => ({
  requestApproval: (...a: unknown[]) => requestApproval(...(a as [])),
  requestApprovalDecision: async (...a: unknown[]) => ({ approved: await requestApproval(...(a as [])) }),
  prepareApprovalPanel: (tabId?: number) => prepareApprovalPanel(tabId),
  getApproval: vi.fn(),
  getPendingApproval: vi.fn(),
  resolveApproval: vi.fn(),
  hasPendingApproval: vi.fn(() => false),
  trackRequester: (requester?: string) => trackRequester(requester),
}));

// beginOp/endOp only bracket in-flight ops (keepalive + idle teardown); stub
// them so these dispatch tests don't drive the real sync engine or schedule a
// teardown timer. Kept referenceable to assert dispatch brackets every request.
const beginOp = vi.fn();
const endOp = vi.fn();
vi.mock('../lib/background/sync-service', () => ({
  beginOp: () => beginOp(),
  endOp: () => endOp(),
  beginTxOp: vi.fn(),
  endTxOp: vi.fn(),
  withTxOp: <T>(run: () => Promise<T>) => run(),
  hasTxOpsInFlight: vi.fn(() => false),
}));

import { dispatch } from '../lib/background/connector-handlers';
import { getLastActivity, getLastUserActivity } from '../lib/background/auto-lock';
import { grant, isAllowed } from '../lib/background/permissions';
import { saveSession, type Session } from '../lib/background/session';
import { updateSettings } from '../lib/background/settings';
import { serializeBalances } from '../lib/messaging/protocol';
import { CONNECT_CAN, CONNECT_CANT } from '../components/screens/Approval';
import {
  EXTENSION_METHODS,
  IMPLEMENTED_METHODS,
  PROVING_PROVIDER_METHODS,
  type ConnectorMethod,
} from '../lib/connector/constants';

const ORIGIN = 'https://dapp.example';

// Every method a page can reach except the two that work before a grant:
// hintUsage asks for one, and getConnectionStatus reports whether there is one.
// Derived from the constants so a newly added method is gated by default.
const UNGATED = new Set<ConnectorMethod>(['hintUsage', 'getConnectionStatus']);
const GATED_METHODS = [...IMPLEMENTED_METHODS, ...EXTENSION_METHODS, ...PROVING_PROVIDER_METHODS].filter(
  (method) => !UNGATED.has(method),
);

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

function sampleBalances(): WalletBalances {
  return {
    shielded: { ['0'.repeat(64)]: 500n },
    unshielded: { ['0'.repeat(64)]: 42n },
    dust: 999n,
    dustGeneration: { limit: 5_000n } as WalletBalances['dustGeneration'],
    synced: true,
  } as unknown as WalletBalances;
}

/** What the offscreen summary reports for a dApp tx one NIGHT short. */
const NIGHT_SPEND = {
  spends: [{ kind: 'unshielded', tokenId: '0'.repeat(64), amount: '1000000' }],
  receives: [],
  contractActions: 0,
  contractCalls: 0,
  contractDeploys: 0,
  maintenanceUpdates: 0,
};

async function connect() {
  await grant(ORIGIN, 'devnet');
  await saveSession(SESSION);
}

describe('connector dispatch', () => {
  beforeEach(async () => {
    fakeBrowser.reset();
    balancesGet.mockReset();
    transferBuild.mockReset();
    transferSubmit.mockReset();
    txHistoryGet.mockReset();
    signData.mockReset();
    deriveAppSecret.mockReset();
    shieldedCoinsGet.mockReset();
    balanceTransaction.mockReset();
    txSummary.mockReset();
    makeIntent.mockReset();
    provingProviderCheck.mockReset();
    provingProviderProve.mockReset();
    trackRequester.mockClear();
    releaseRequester.mockReset();
    proverKeyPut.mockReset();
    requestApproval.mockReset();
    prepareApprovalPanel.mockClear();
    beginOp.mockReset();
    endOp.mockReset();
    // Pin the wallet's network so these tests don't depend on DEFAULT_SETTINGS
    // (which defaults to mainnet); the fixtures below are keyed to devnet.
    await updateSettings({ network: 'devnet' });
  });

  it('allows mainnet (the default network)', async () => {
    await updateSettings({ network: 'mainnet' });
    await grant(ORIGIN, 'mainnet');
    await saveSession({ ...SESSION, network: 'mainnet' });
    expect(await dispatch(ORIGIN, 'connect', ['mainnet'])).toEqual({ connectionId: expect.any(String) });
    expect(requestApproval).not.toHaveBeenCalled();
  });

  it('rejects an unknown network', async () => {
    await expect(dispatch(ORIGIN, 'connect', ['nonexistent'])).rejects.toMatchObject({ code: 'InvalidRequest' });
  });

  it('authorizes the standard proving-provider handshake', async () => {
    await connect();
    await expect(dispatch(ORIGIN, 'getProvingProvider', [])).resolves.toBe(true);
  });

  it('rejects an unknown method as InvalidRequest', async () => {
    await expect(dispatch(ORIGIN, 'bogus' as never, [])).rejects.toMatchObject({ code: 'InvalidRequest' });
  });

  it('hintUsage prompts for approval when not yet connected, then grants', async () => {
    await saveSession(SESSION); // unlocked but not granted
    requestApproval.mockResolvedValue(true);

    await expect(dispatch(ORIGIN, 'hintUsage', [['getShieldedBalances']])).resolves.toBeUndefined();
    expect(requestApproval).toHaveBeenCalledTimes(1);
    expect(await isAllowed(ORIGIN)).toBe(true);
  });

  it('hintUsage skips the prompt when already connected', async () => {
    await connect();
    await expect(dispatch(ORIGIN, 'hintUsage', [['getShieldedBalances']])).resolves.toBeUndefined();
    expect(requestApproval).not.toHaveBeenCalled();
  });

  it('hintUsage rejects when the user declines approval', async () => {
    await saveSession(SESSION);
    requestApproval.mockResolvedValue(false);
    await expect(dispatch(ORIGIN, 'hintUsage', [['getShieldedBalances']])).rejects.toMatchObject({ code: 'Rejected' });
    expect(await isAllowed(ORIGIN)).toBe(false);
  });

  it('reports connection status', async () => {
    expect(await dispatch(ORIGIN, 'getConnectionStatus', [])).toEqual({ status: 'disconnected' });
    await connect();
    expect(await dispatch(ORIGIN, 'getConnectionStatus', [])).toEqual({ status: 'connected', networkId: 'devnet' });
  });

  it('returns the proof-server configuration once connected', async () => {
    await connect();
    const config = (await dispatch(ORIGIN, 'getConfiguration', [])) as {
      networkId: string;
      indexerWsUri: string;
      proverServerUri?: string;
    };
    expect(config.networkId).toBe('devnet');
    expect(config.indexerWsUri).toMatch(/^wss?:\/\//);
    const prover = resolveProverConfig(DEFAULT_NETWORKS.devnet!);
    expect(config.proverServerUri).toBe(prover.type === 'server' ? prover.url : undefined);
  });

  it('omits the deprecated proof-server URI when WASM proving is selected', async () => {
    await connect();
    await updateSettings({
      customEndpoints: {
        nodeUrl: DEFAULT_NETWORKS.devnet!.nodeUrl,
        indexerUrl: DEFAULT_NETWORKS.devnet!.indexerUrl,
        prover: {type: 'wasm'},
      },
    });

    await expect(dispatch(ORIGIN, 'getConfiguration', [])).resolves.not.toHaveProperty('proverServerUri');
  });

  it('forwards low-level proving-provider operations to the selected wallet prover', async () => {
    await connect();
    const serializedPreimage = new Uint8Array([1, 2, 3]);
    const keyMaterial = {
      zkir: new Uint8Array([4]),
      proverKey: new Uint8Array([5]),
      verifierKey: new Uint8Array([6]),
    };
    provingProviderCheck.mockResolvedValue([7n, undefined]);
    provingProviderProve.mockResolvedValue(new Uint8Array([8, 9]));

    await expect(
      dispatch(ORIGIN, 'provingProviderCheck', [serializedPreimage, 'counter.increment', keyMaterial]),
    ).resolves.toEqual([7n, undefined]);
    expect(provingProviderCheck).toHaveBeenCalledWith(expect.objectContaining({
      serializedPreimage,
      keyLocation: 'counter.increment',
      keyMaterial,
      network: expect.objectContaining({prover: expect.objectContaining({type: 'server'})}),
    }));

    await expect(
      dispatch(ORIGIN, 'provingProviderProve', [serializedPreimage, 'counter.increment', keyMaterial, 42n]),
    ).resolves.toEqual(new Uint8Array([8, 9]));
    expect(provingProviderProve).toHaveBeenCalledWith(expect.objectContaining({overwriteBindingInput: 42n}));
  });

  // A midnight-js 5 dApp's key provider serves its contract's circuits only; the page leaves the
  // ledger's own circuits (a shielded output the contract creates, say) to the wallet.
  it("proves the ledger's own circuits without key material from the dApp", async () => {
    await connect();
    const serializedPreimage = new Uint8Array([1, 2, 3]);
    provingProviderProve.mockResolvedValue(new Uint8Array([8, 9]));

    await expect(
      dispatch(ORIGIN, 'provingProviderProve', [serializedPreimage, 'midnight/zswap/output', null]),
    ).resolves.toEqual(new Uint8Array([8, 9]));
    expect(provingProviderProve).toHaveBeenCalledWith(
      expect.objectContaining({keyLocation: 'midnight/zswap/output', keyMaterial: null}),
    );
  });

  it("refuses a contract circuit sent without the dApp's key material", async () => {
    await connect();
    const contractCircuit = `contract:${'ab'.repeat(32)}/mint?vk=${'cd'.repeat(32)}`;

    await expect(
      dispatch(ORIGIN, 'provingProviderProve', [new Uint8Array([1]), contractCircuit, null]),
    ).rejects.toMatchObject({code: 'InvalidRequest'});
    expect(provingProviderProve).not.toHaveBeenCalled();
  });

  // A prover key the page has sent before travels as its hash, scoped to the page's origin.
  it('forwards a prover key named by its hash, with the origin that sent it', async () => {
    await connect();
    const keyMaterial = {zkir: new Uint8Array([4]), verifierKey: new Uint8Array([6]), proverKeySha256: 'ef'.repeat(32)};
    provingProviderProve.mockResolvedValue(new Uint8Array([8, 9]));

    await dispatch(ORIGIN, 'provingProviderProve', [new Uint8Array([1]), 'counter.increment', keyMaterial]);

    expect(provingProviderProve).toHaveBeenCalledWith(expect.objectContaining({origin: ORIGIN, keyMaterial}));
  });

  it('forwards a chunk of a prover key with the origin that sent it', async () => {
    await connect();
    proverKeyPut.mockResolvedValue(true);
    const chunk = new Uint8Array([1, 2, 3]);

    await expect(dispatch(ORIGIN, 'proverKeyPut', ['ef'.repeat(32), 'upload-1', 0, 1, chunk])).resolves.toBe(true);

    expect(proverKeyPut).toHaveBeenCalledWith({
      origin: ORIGIN,
      sha256: 'ef'.repeat(32),
      uploadId: 'upload-1',
      index: 0,
      count: 1,
      chunk,
    });
  });

  it('refuses a prover key hash that is not a lowercase hex SHA-256', async () => {
    await connect();

    await expect(
      dispatch(ORIGIN, 'proverKeyPut', ['EF'.repeat(32), 'upload-1', 0, 1, new Uint8Array([1])]),
    ).rejects.toMatchObject({code: 'InvalidRequest'});
    await expect(
      dispatch(ORIGIN, 'provingProviderProve', [
        new Uint8Array([1]),
        'counter.increment',
        {zkir: new Uint8Array([4]), verifierKey: new Uint8Array([6]), proverKeySha256: 'nope'},
      ]),
    ).rejects.toMatchObject({code: 'InvalidRequest'});
    expect(proverKeyPut).not.toHaveBeenCalled();
    expect(provingProviderProve).not.toHaveBeenCalled();
  });

  it('refuses a prover key chunk from an origin that is not connected', async () => {
    await expect(
      dispatch(ORIGIN, 'proverKeyPut', ['ef'.repeat(32), 'upload-1', 0, 1, new Uint8Array([1])]),
    ).rejects.toBeTruthy();
    expect(proverKeyPut).not.toHaveBeenCalled();
  });

  it('exposes the shielded public keys from the session', async () => {
    await connect();
    const res = (await dispatch(ORIGIN, 'getShieldedAddresses', [])) as {
      shieldedAddress: string;
      shieldedCoinPublicKey: string;
      shieldedEncryptionPublicKey: string;
    };
    expect(res.shieldedAddress).toBe('mn_shield_devnet');
    expect(res.shieldedCoinPublicKey).toBe(SESSION.shieldedCoinPublicKey);
    expect(res.shieldedEncryptionPublicKey).toBe(SESSION.shieldedEncryptionPublicKey);
  });

  it('connect prompts for approval when not yet allowed, then grants', async () => {
    await saveSession(SESSION);
    requestApproval.mockResolvedValue(true);

    const connection = dispatch(ORIGIN, 'connect', ['devnet']);
    expect(prepareApprovalPanel).toHaveBeenCalledWith(undefined);
    expect(await connection).toEqual({ connectionId: expect.any(String) });
    expect(requestApproval).toHaveBeenCalledTimes(1);
    expect(await isAllowed(ORIGIN)).toBe(true);
  });

  it('connect skips the prompt when already allowed and unlocked', async () => {
    await connect();
    expect(await dispatch(ORIGIN, 'connect', ['devnet'])).toEqual({ connectionId: expect.any(String) });
    expect(requestApproval).not.toHaveBeenCalled();
  });

  it('rejects connect when the user declines approval', async () => {
    await saveSession(SESSION);
    requestApproval.mockResolvedValue(false);
    await expect(dispatch(ORIGIN, 'connect', ['devnet'])).rejects.toMatchObject({ code: 'Rejected' });
    expect(await isAllowed(ORIGIN)).toBe(false);
  });

  it('returns shielded balances from the offscreen snapshot', async () => {
    await connect();
    balancesGet.mockResolvedValue(serializeBalances(sampleBalances()));
    const shielded = (await dispatch(ORIGIN, 'getShieldedBalances', [])) as Record<string, bigint>;
    expect(shielded['0'.repeat(64)]).toBe(500n);
  });

  // The balances snapshot blanks its coin lists, so the coins come from their own
  // offscreen call; reading them off the snapshot would always answer "none".
  it('returns shielded coins with their spend fields, bigints intact', async () => {
    await connect();
    requestApproval.mockResolvedValue(true);
    shieldedCoinsGet.mockResolvedValue(
      encodeBigintJson({
        synced: true,
        coins: [{ type: 'aa', value: 5n, nonce: 'bb', mt_index: 7n, commitment: 'cc', status: 'available' }],
      }),
    );
    const res = (await dispatch(ORIGIN, 'getShieldedCoins', [])) as {
      synced: boolean;
      coins: Array<{ value: bigint; mt_index: bigint | null }>;
    };
    expect(res.synced).toBe(true);
    expect(res.coins[0]).toMatchObject({ value: 5n, mt_index: 7n, nonce: 'bb' });
    expect(balancesGet).not.toHaveBeenCalled();
    expect(shieldedCoinsGet).toHaveBeenCalledWith(
      expect.objectContaining({ seedHex: SESSION.seedHex, walletName: SESSION.walletName }),
    );
  });

  // The list shows the site every coin, nonces included, so it is asked for each
  // time and nothing is read until the user allows it.
  it('asks before sharing shielded coins, and reads none when declined', async () => {
    await connect();
    requestApproval.mockResolvedValue(false);
    await expect(dispatch(ORIGIN, 'getShieldedCoins', [], 7, '7/0/doc-1')).rejects.toMatchObject({ code: 'Rejected' });
    expect(requestApproval).toHaveBeenCalledWith('shieldedCoins', ORIGIN, {}, 7, preparedPanel, '7/0/doc-1');
    expect(shieldedCoinsGet).not.toHaveBeenCalled();
  });

  it('coalesces concurrent balance methods into one offscreen snapshot', async () => {
    await connect();
    let resolveSnapshot!: (value: string) => void;
    balancesGet.mockReturnValue(
      new Promise<string>((resolve) => {
        resolveSnapshot = resolve;
      }),
    );

    const reads = Promise.all([
      dispatch(ORIGIN, 'getShieldedBalances', []),
      dispatch(ORIGIN, 'getUnshieldedBalances', []),
      dispatch(ORIGIN, 'getDustBalance', []),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(balancesGet).toHaveBeenCalledTimes(1);

    resolveSnapshot(serializeBalances(sampleBalances()));
    await expect(reads).resolves.toEqual([
      { ['0'.repeat(64)]: 500n },
      { ['0'.repeat(64)]: 42n },
      { cap: 5_000n, balance: 999n },
    ]);
    expect(balancesGet).toHaveBeenCalledTimes(1);
  });

  it('returns paginated tx history once connected', async () => {
    await connect();
    const entries = [{ txHash: 'aa', txStatus: { status: 'finalized', executionStatus: { 0: 'Success' } } }];
    txHistoryGet.mockResolvedValue(entries);
    const res = await dispatch(ORIGIN, 'getTxHistory', [0, 10]);
    expect(res).toEqual(entries);
    expect(txHistoryGet).toHaveBeenCalledWith(
      expect.objectContaining({ pageNumber: 0, pageSize: 10, walletName: 'alice' }),
    );
  });

  // The connect screen once said a site could not see balances or history while
  // these reads were served without a prompt. Gate them behind approval,
  // or keep them listed under what a connected site can do.
  it('serves balances and history without a prompt, as the connect screen says', async () => {
    await connect();
    requestApproval.mockClear();
    balancesGet.mockResolvedValue(serializeBalances(sampleBalances()));
    txHistoryGet.mockResolvedValue([]);
    await dispatch(ORIGIN, 'getShieldedBalances', []);
    await dispatch(ORIGIN, 'getUnshieldedBalances', []);
    await dispatch(ORIGIN, 'getTxHistory', [0, 10]);
    expect(requestApproval).not.toHaveBeenCalled();
    expect(CONNECT_CAN).toContain('approval_canSeeBalances');
    expect(CONNECT_CANT as readonly string[]).not.toContain('approval_canSeeBalances');
  });

  it('rejects getTxHistory with invalid paging as InvalidRequest', async () => {
    await connect();
    await expect(dispatch(ORIGIN, 'getTxHistory', [0, 0])).rejects.toMatchObject({ code: 'InvalidRequest' });
    expect(txHistoryGet).not.toHaveBeenCalled();
  });

  it('signs data after approval, naming the scheme', async () => {
    await connect();
    requestApproval.mockResolvedValue(true);
    const signed = { data: 'hi', scheme: 'schnorr_bip340', signature: 'ab', verifyingKey: 'cd' };
    signData.mockResolvedValue(signed);
    const res = await dispatch(ORIGIN, 'signData', ['hi', { encoding: 'text', keyType: 'unshielded' }]);
    expect(res).toEqual(signed);
    expect(requestApproval).toHaveBeenCalledWith(
      'signData',
      ORIGIN,
      { encoding: 'text', message: 'hi' },
      undefined,
      preparedPanel,
      undefined,
    );
    expect(signData).toHaveBeenCalledWith(expect.objectContaining({ data: 'hi', encoding: 'text' }));
  });

  // Dust Dice asks for a seat secret on every table page. The prompt must be tied
  // to the page document that asked, so a reload or close can drop it.
  it('derives an app secret after approval, naming the requesting page on the prompt', async () => {
    await connect();
    requestApproval.mockResolvedValue(true);
    deriveAppSecret.mockResolvedValue({ secret: 'ab'.repeat(32) });
    const res = await dispatch(ORIGIN, 'deriveAppSecret', ['dust-dice-seat:1'], 7, '7/0/doc-1');
    expect(res).toEqual({ secret: 'ab'.repeat(32) });
    expect(requestApproval).toHaveBeenCalledWith(
      'deriveAppSecret',
      ORIGIN,
      { domain: 'dust-dice-seat:1' },
      7,
      preparedPanel,
      '7/0/doc-1',
    );
    // The origin the secret is bound to is the sender's, never a parameter.
    expect(deriveAppSecret).toHaveBeenCalledWith({ seedHex: SESSION.seedHex, origin: ORIGIN, domain: 'dust-dice-seat:1' });
  });

  // A page that goes away while its request awaits other work (here the summary shown
  // on the prompt) must still have that prompt refused, so the page counts until the end.
  it('counts a page\'s request as in flight from entry until it settles', async () => {
    await connect();
    let finishSummary!: (summary: unknown) => void;
    txSummary.mockReturnValue(new Promise((resolve) => (finishSummary = resolve)));
    requestApproval.mockResolvedValue(false);

    const pending = dispatch(ORIGIN, 'balanceSealedTransaction', ['abcd'], 7, '7/0/doc-1');
    expect(trackRequester).toHaveBeenCalledWith('7/0/doc-1');
    await vi.waitFor(() => expect(txSummary).toHaveBeenCalled());
    expect(releaseRequester).not.toHaveBeenCalled();

    finishSummary(NIGHT_SPEND);
    await expect(pending).rejects.toMatchObject({ code: 'Rejected' });
    expect(releaseRequester).toHaveBeenCalledTimes(1);
  });

  it('rejects deriveAppSecret when the user declines, without deriving', async () => {
    await connect();
    requestApproval.mockResolvedValue(false);
    await expect(dispatch(ORIGIN, 'deriveAppSecret', ['dust-dice-seat:1'], 7, '7/0/doc-1')).rejects.toMatchObject({
      code: 'Rejected',
    });
    expect(deriveAppSecret).not.toHaveBeenCalled();
  });

  it('rejects signData when the user declines', async () => {
    await connect();
    requestApproval.mockResolvedValue(false);
    await expect(
      dispatch(ORIGIN, 'signData', ['hi', { encoding: 'text', keyType: 'unshielded' }]),
    ).rejects.toMatchObject({ code: 'Rejected' });
    expect(signData).not.toHaveBeenCalled();
  });

  it('rejects signData with an unsupported keyType or encoding before prompting', async () => {
    await connect();
    await expect(
      dispatch(ORIGIN, 'signData', ['hi', { encoding: 'text', keyType: 'shielded' }]),
    ).rejects.toMatchObject({ code: 'InvalidRequest' });
    await expect(
      dispatch(ORIGIN, 'signData', ['hi', { encoding: 'utf7', keyType: 'unshielded' }]),
    ).rejects.toMatchObject({ code: 'InvalidRequest' });
    expect(requestApproval).not.toHaveBeenCalled();
    expect(signData).not.toHaveBeenCalled();
  });

  it('maps a malformed-data signing failure to InvalidRequest', async () => {
    await connect();
    requestApproval.mockResolvedValue(true);
    signData.mockRejectedValue(new Error('Invalid hex data'));
    await expect(
      dispatch(ORIGIN, 'signData', ['zz', { encoding: 'hex', keyType: 'unshielded' }]),
    ).rejects.toMatchObject({ code: 'InvalidRequest', reason: 'Invalid hex data' });
  });

  it('balances a sealed transaction after approval', async () => {
    await connect();
    requestApproval.mockResolvedValue(true);
    txSummary.mockResolvedValue(NIGHT_SPEND);
    balanceTransaction.mockResolvedValue({ txHex: 'beef' });
    const res = await dispatch(ORIGIN, 'balanceSealedTransaction', ['abcd']);
    expect(res).toEqual({ tx: 'beef' });
    expect(requestApproval).toHaveBeenCalledWith(
      'balance',
      ORIGIN,
      { sealed: true, payFees: true, summary: NIGHT_SPEND },
      undefined,
      preparedPanel,
      undefined,
    );
    expect(balanceTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ txHex: 'abcd', sealed: true, payFees: true }),
    );
  });

  // The user is authorizing a spend, so what the transaction takes from the
  // wallet is read off the transaction and shown BEFORE the prompt — not after
  // balancing, when the funds are already committed.
  it('summarizes the transaction before asking for approval, at the requested stage', async () => {
    await connect();
    const order: string[] = [];
    txSummary.mockImplementation(async () => {
      order.push('summary');
      return NIGHT_SPEND;
    });
    requestApproval.mockImplementation(async () => {
      order.push('approval');
      return true;
    });
    balanceTransaction.mockResolvedValue({ txHex: 'beef' });

    await dispatch(ORIGIN, 'balanceUnsealedTransaction', ['abcd']);
    expect(order).toEqual(['summary', 'approval']);
    expect(txSummary).toHaveBeenCalledWith(expect.objectContaining({ txHex: 'abcd', sealed: false }));
  });

  // A transaction the ledger will not decode is still surfaced — with the summary
  // absent, which the screen renders as an explicit warning — rather than the
  // request failing before the user ever sees it.
  it('still prompts when the transaction cannot be summarized, marking the summary unknown', async () => {
    await connect();
    txSummary.mockRejectedValue(new Error('unexpected end of input'));
    requestApproval.mockResolvedValue(true);
    balanceTransaction.mockResolvedValue({ txHex: 'beef' });

    const res = await dispatch(ORIGIN, 'balanceSealedTransaction', ['abcd']);
    expect(res).toEqual({ tx: 'beef' });
    expect(requestApproval).toHaveBeenCalledWith(
      'balance',
      ORIGIN,
      { sealed: true, payFees: true, summary: null },
      undefined,
      preparedPanel,
      undefined,
    );
  });

  it('rejects balanceSealedTransaction when the user declines', async () => {
    await connect();
    requestApproval.mockResolvedValue(false);
    await expect(dispatch(ORIGIN, 'balanceSealedTransaction', ['abcd'])).rejects.toMatchObject({ code: 'Rejected' });
    expect(balanceTransaction).not.toHaveBeenCalled();
  });

  it.each([
    ['balanceSealedTransaction', true],
    ['balanceUnsealedTransaction', false],
  ] as const)('%s with payFees:false balances without fees', async (method, sealed) => {
    await connect();
    requestApproval.mockResolvedValue(true);
    const dustFee = { kind: 'dust', tokenId: '', amount: '5000' };
    txSummary.mockResolvedValue({ ...NIGHT_SPEND, spends: [...NIGHT_SPEND.spends, dustFee] });
    balanceTransaction.mockResolvedValue({ txHex: 'beef' });

    await expect(dispatch(ORIGIN, method, ['abcd', { payFees: false }])).resolves.toEqual({ tx: 'beef' });
    // The wallet leaves the DUST imbalance for another payer, so the prompt must not show it as spent.
    expect(requestApproval).toHaveBeenCalledWith(
      'balance',
      ORIGIN,
      { sealed, payFees: false, summary: NIGHT_SPEND },
      undefined,
      preparedPanel,
      undefined,
    );
    expect(balanceTransaction).toHaveBeenCalledWith(expect.objectContaining({ sealed, payFees: false }));
  });

  it('rejects a non-boolean payFees as InvalidRequest', async () => {
    await connect();
    await expect(
      dispatch(ORIGIN, 'balanceSealedTransaction', ['abcd', { payFees: 'no' }]),
    ).rejects.toMatchObject({ code: 'InvalidRequest' });
    expect(requestApproval).not.toHaveBeenCalled();
  });

  it('rejects balanceSealedTransaction with non-hex input as InvalidRequest', async () => {
    await connect();
    await expect(dispatch(ORIGIN, 'balanceSealedTransaction', ['zzz'])).rejects.toMatchObject({
      code: 'InvalidRequest',
    });
  });

  it('balances an unsealed transaction after approval (sealed: false)', async () => {
    await connect();
    requestApproval.mockResolvedValue(true);
    txSummary.mockResolvedValue(NIGHT_SPEND);
    balanceTransaction.mockResolvedValue({ txHex: 'cafe' });
    const res = await dispatch(ORIGIN, 'balanceUnsealedTransaction', ['abcd']);
    expect(res).toEqual({ tx: 'cafe' });
    expect(requestApproval).toHaveBeenCalledWith(
      'balance',
      ORIGIN,
      { sealed: false, payFees: true, summary: NIGHT_SPEND },
      undefined,
      preparedPanel,
      undefined,
    );
    expect(balanceTransaction).toHaveBeenCalledWith(expect.objectContaining({ txHex: 'abcd', sealed: false }));
  });

  it('builds a swap intent after approval', async () => {
    await connect();
    requestApproval.mockResolvedValue(true);
    makeIntent.mockResolvedValue({ txHex: 'f00d' });
    const inputs = [{ kind: 'unshielded', type: 'a'.repeat(64), value: 5n }];
    const outputs = [{ kind: 'shielded', type: 'b'.repeat(64), value: 3n, recipient: 'mn_shield_devnet' }];
    const res = await dispatch(ORIGIN, 'makeIntent', [inputs, outputs, { intentId: 'random', payFees: true }]);
    expect(res).toEqual({ tx: 'f00d' });
    // The approval carries the inputs as well as the outputs: the inputs are what
    // the wallet gives up, and an approval of outputs alone hid them.
    expect(requestApproval).toHaveBeenCalledWith(
      'transfer',
      ORIGIN,
      {
        inputs: [{ kind: 'unshielded', type: 'a'.repeat(64), value: '5' }],
        outputs: [{ kind: 'shielded', type: 'b'.repeat(64), value: '3', recipient: 'mn_shield_devnet' }],
        payFees: true,
      },
      undefined,
      preparedPanel,
      undefined,
    );
    // Inputs/outputs reach the offscreen host as decimal-string DTOs.
    expect(makeIntent).toHaveBeenCalledWith(
      expect.objectContaining({
        inputs: [{ type: 'unshielded', tokenId: 'a'.repeat(64), amount: '5' }],
        outputs: [{ type: 'shielded', tokenId: 'b'.repeat(64), amount: '3', to: 'mn_shield_devnet' }],
        payFees: true,
      }),
    );
  });

  it('builds a swap intent without fees when payFees is false', async () => {
    await connect();
    requestApproval.mockResolvedValue(true);
    makeIntent.mockResolvedValue({ txHex: 'f00d' });
    const outputs = [{ kind: 'shielded', type: 'b'.repeat(64), value: 3n, recipient: 'mn_shield_devnet' }];
    await dispatch(ORIGIN, 'makeIntent', [[], outputs, { intentId: 'random', payFees: false }]);
    expect(requestApproval).toHaveBeenCalledWith(
      'transfer',
      ORIGIN,
      expect.objectContaining({ payFees: false }),
      undefined,
      preparedPanel,
      undefined,
    );
    expect(makeIntent).toHaveBeenCalledWith(expect.objectContaining({ payFees: false }));
  });

  it.each([
    [undefined, true],
    [{}, true],
    [{ payFees: true }, true],
    [{ payFees: false }, false],
  ])('makeTransfer with options %j builds with payFees %s', async (options, payFees) => {
    await connect();
    requestApproval.mockResolvedValue(true);
    transferBuild.mockResolvedValue({ txHex: 'd00d' });
    const outputs = [{ kind: 'unshielded', type: '0'.repeat(64), value: 7n, recipient: 'mn_unshield_devnet' }];
    const res = await dispatch(ORIGIN, 'makeTransfer', options === undefined ? [outputs] : [outputs, options]);
    expect(res).toEqual({ tx: 'd00d' });
    expect(requestApproval).toHaveBeenCalledWith(
      'transfer',
      ORIGIN,
      {
        outputs: [{ kind: 'unshielded', type: '0'.repeat(64), value: '7', recipient: 'mn_unshield_devnet' }],
        payFees,
      },
      undefined,
      preparedPanel,
      undefined,
    );
    expect(transferBuild).toHaveBeenCalledWith(
      expect.objectContaining({
        requests: [{ type: 'unshielded', tokenId: '0'.repeat(64), amount: '7', to: 'mn_unshield_devnet' }],
        payFees,
      }),
    );
  });

  it('rejects makeIntent with no inputs or outputs as InvalidRequest', async () => {
    await connect();
    await expect(dispatch(ORIGIN, 'makeIntent', [[], [], { intentId: 1, payFees: true }])).rejects.toMatchObject({
      code: 'InvalidRequest',
    });
    expect(requestApproval).not.toHaveBeenCalled();
  });

  it('rejects makeIntent when the user declines', async () => {
    await connect();
    requestApproval.mockResolvedValue(false);
    const outputs = [{ kind: 'shielded', type: 'b'.repeat(64), value: 3n, recipient: 'mn_shield_devnet' }];
    await expect(dispatch(ORIGIN, 'makeIntent', [[], outputs, { payFees: true }])).rejects.toMatchObject({
      code: 'Rejected',
    });
    expect(makeIntent).not.toHaveBeenCalled();
  });

  // Fix 1: dispatch must bracket EVERY request (incl. read-only ones like the
  // balance getters, which recreate the offscreen doc + start sync) so teardown
  // always gets rescheduled and can't fire mid-request.
  it('brackets a read-only op with beginOp/endOp', async () => {
    await connect();
    balancesGet.mockResolvedValue(serializeBalances(sampleBalances()));
    await dispatch(ORIGIN, 'getShieldedBalances', []);
    expect(beginOp).toHaveBeenCalledTimes(1);
    expect(endOp).toHaveBeenCalledTimes(1);
  });

  it('still calls endOp when the request throws', async () => {
    // Not connected → requireConnected throws inside the switch, after beginOp.
    await expect(dispatch(ORIGIN, 'getShieldedBalances', [])).rejects.toMatchObject({
      code: 'PermissionRejected',
    });
    expect(beginOp).toHaveBeenCalledTimes(1);
    expect(endOp).toHaveBeenCalledTimes(1);
  });

  // The auto-lock clock used to be reset only by the panel, so a session spent in a
  // dApp with the panel closed locked mid-play. A connected dApp's requests count.
  it('records auto-lock activity for a successful request from a connected origin', async () => {
    await connect();
    balancesGet.mockResolvedValue(serializeBalances(sampleBalances()));
    expect(await getLastActivity()).toBeNull();
    await dispatch(ORIGIN, 'getShieldedBalances', []);
    expect(await getLastActivity()).toEqual(expect.any(Number));
  });

  // Those requests must not reset the user's own clock, or the ceiling that stops
  // a polling dApp holding the wallet open forever never applies.
  it('does not count a dApp request as the user\'s own activity', async () => {
    await connect();
    balancesGet.mockResolvedValue(serializeBalances(sampleBalances()));
    await dispatch(ORIGIN, 'getShieldedBalances', []);
    expect(await getLastActivity()).toEqual(expect.any(Number));
    expect(await getLastUserActivity()).toBeNull();
  });

  it('records no activity for a request that is refused', async () => {
    await saveSession(SESSION); // unlocked but not connected
    await expect(dispatch(ORIGIN, 'getShieldedBalances', [])).rejects.toMatchObject({
      code: 'PermissionRejected',
    });
    expect(await getLastActivity()).toBeNull();
  });

  function expectNoWalletWork() {
    for (const offscreenCall of [
      balancesGet,
      transferBuild,
      transferSubmit,
      txHistoryGet,
      signData,
      balanceTransaction,
      txSummary,
      makeIntent,
      provingProviderCheck,
      provingProviderProve,
    ]) {
      expect(offscreenCall).not.toHaveBeenCalled();
    }
    expect(requestApproval).not.toHaveBeenCalled();
  }

  it.each(GATED_METHODS)('refuses %s from an origin that never connected', async (method) => {
    await saveSession(SESSION); // unlocked but not granted
    await expect(dispatch(ORIGIN, method, [])).rejects.toMatchObject({
      type: 'DAppConnectorAPIError',
      code: 'PermissionRejected',
    });
    expectNoWalletWork();
  });

  // A grant outlives the session: the origin stays allowed after the wallet
  // locks, so the lock itself has to stop the request.
  it.each(GATED_METHODS)('refuses %s from a granted origin while the wallet is locked', async (method) => {
    await grant(ORIGIN, 'devnet'); // granted, no session
    await expect(dispatch(ORIGIN, method, [])).rejects.toMatchObject({
      type: 'DAppConnectorAPIError',
      code: 'Disconnected',
    });
    expectNoWalletWork();
  });

  it.each([
    ['connect', ['devnet']],
    ['hintUsage', [['getShieldedBalances']]],
  ] as const)('%s from a granted origin while locked asks the user to unlock first', async (method, params) => {
    await grant(ORIGIN, 'devnet');
    requestApproval.mockResolvedValue(true); // approved, but the wallet stayed locked

    await expect(dispatch(ORIGIN, method, [...params])).rejects.toMatchObject({ code: 'Disconnected' });
    expect(requestApproval).toHaveBeenCalledWith(
      'connect',
      ORIGIN,
      expect.objectContaining({ networkId: 'devnet' }),
      undefined,
      preparedPanel,
      undefined,
    );
  });

  it('connect from a granted origin succeeds once the approval unlocks the wallet', async () => {
    await grant(ORIGIN, 'devnet');
    requestApproval.mockImplementation(async () => {
      await saveSession(SESSION);
      return true;
    });

    await expect(dispatch(ORIGIN, 'connect', ['devnet'])).resolves.toEqual({ connectionId: expect.any(String) });
    expect(requestApproval).toHaveBeenCalledTimes(1);
  });

  it('returns the unshielded address for the wallet network', async () => {
    await connect();
    await expect(dispatch(ORIGIN, 'getUnshieldedAddress', [])).resolves.toEqual({
      unshieldedAddress: 'mn_unshield_devnet',
    });
  });

  it('returns the dust address for the wallet network', async () => {
    await connect();
    await expect(dispatch(ORIGIN, 'getDustAddress', [])).resolves.toEqual({ dustAddress: 'mn_dust_devnet' });
  });

  it('submits a transaction through the offscreen host', async () => {
    await connect();
    transferSubmit.mockResolvedValue(undefined);
    await expect(dispatch(ORIGIN, 'submitTransaction', ['abcd'])).resolves.toBeUndefined();
    expect(transferSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ txHex: 'abcd', walletName: 'alice', seedHex: SESSION.seedHex }),
    );
  });

  // A missing argument becomes '' before the check, so the '' rows cover it too.
  it.each(['zzzz', 'abc', ''])('rejects submitTransaction with %j as InvalidRequest', async (tx) => {
    await connect();
    await expect(dispatch(ORIGIN, 'submitTransaction', [tx])).rejects.toMatchObject({ code: 'InvalidRequest' });
    expect(transferSubmit).not.toHaveBeenCalled();
  });

  // The spec names a malformed transaction as an InvalidRequest. An empty one
  // used to pass the hex check, show the user an approval with unknown amounts,
  // and only fail in the ledger after a prover check and a wallet sync.
  it.each(['balanceSealedTransaction', 'balanceUnsealedTransaction'] as const)(
    'rejects an empty transaction in %s before prompting',
    async (method) => {
      await connect();
      await expect(dispatch(ORIGIN, method, [''])).rejects.toMatchObject({ code: 'InvalidRequest' });
      expect(txSummary).not.toHaveBeenCalled();
      expect(requestApproval).not.toHaveBeenCalled();
      expect(balanceTransaction).not.toHaveBeenCalled();
    },
  );
});
