// SPDX-FileCopyrightText: Copyright (C) Shielded Technologies
// SPDX-License-Identifier: Apache-2.0
//
// MIP-0042 wallet network management conformance tests.
// Exercises profile add/dedup/concurrency, exact profileId selection, endpoint
// disambiguation, busy-switch refusal, handle invalidation, targeted
// onNetworkChange delivery, genesis-hash recheck, and DUST-free profiles.

import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';

const walletSetNetwork = vi.fn();
const walletList = vi.fn();
const transferBuild = vi.fn();
const balanceTransaction = vi.fn();
const txSummary = vi.fn();

vi.mock('../lib/background/offscreen-client', () => ({
  offscreen: {
    walletSetNetwork: (...a: unknown[]) => walletSetNetwork(...a),
    walletList: (...a: unknown[]) => walletList(...a),
    transferBuild: (...a: unknown[]) => transferBuild(...a),
    balanceTransaction: (...a: unknown[]) => balanceTransaction(...a),
    txSummary: (...a: unknown[]) => txSummary(...a),
    syncCacheClear: vi.fn(),
  },
}));

const requestApproval = vi.fn<(...a: unknown[]) => Promise<boolean>>();
const requestApprovalDecision = vi.fn<(...a: unknown[]) => Promise<{ approved: boolean; choice?: string }>>();
const hasPendingApproval = vi.fn(() => false);

vi.mock('../lib/background/approvals', () => ({
  requestApproval: (...a: unknown[]) => requestApproval(...a),
  requestApprovalDecision: (...a: unknown[]) => requestApprovalDecision(...a),
  prepareApprovalPanel: vi.fn(() => Promise.resolve(true)),
  getApproval: vi.fn(),
  getPendingApproval: vi.fn(),
  resolveApproval: vi.fn(),
  hasPendingApproval: () => hasPendingApproval(),
  requesterKey: vi.fn(() => undefined),
  trackRequester: vi.fn(() => () => {}),
}));

const stopSync = vi.fn(async () => {});
const startSync = vi.fn<(...a: unknown[]) => Promise<void>>(async () => {});
const clearSnapshot = vi.fn(async () => {});
const hasTxOpsInFlight = vi.fn(() => false);

vi.mock('../lib/background/sync-service', () => ({
  stopSync: () => stopSync(),
  startSync: (...a: unknown[]) => startSync(...a),
  clearSnapshot: () => clearSnapshot(),
  getSnapshot: vi.fn(),
  beginOp: vi.fn(),
  endOp: vi.fn(),
  beginTxOp: vi.fn(),
  endTxOp: vi.fn(),
  withTxOp: <T>(run: () => Promise<T>) => run(),
  hasTxOpsInFlight: () => hasTxOpsInFlight(),
  hasOpenPorts: vi.fn(() => true),
  getSetupTabIds: vi.fn(() => []),
  teardown: vi.fn(),
}));

import { dispatch } from '../lib/background/connector-handlers';
import {
  getActiveProfile,
  listCustomProfiles,
  removeCustomProfile,
  saveCustomProfileOnce,
  setActiveCustomProfileKey,
  validateNetworkDefinition,
} from '../lib/background/network-profiles';
import { registerConnectorPort } from '../lib/background/connector-sessions';
import { grant, isAllowed } from '../lib/background/permissions';
import { saveSession, type Session } from '../lib/background/session';
import { updateSettings } from '../lib/background/settings';
import { switchToProfile, removeNetworkProfile } from '../lib/background/handlers';

const ORIGIN_1 = 'https://dapp.example';
const ORIGIN_2 = 'https://other.example';

const HASH_A = 'aa'.repeat(32);
const HASH_B = 'bb'.repeat(32);
const HASH_CHANGED = 'cc'.repeat(32);

const DEF_A = {
  name: 'Chain A',
  networkId: 'undeployed',
  indexerHttp: 'https://a.example/graphql',
  indexerWs: 'wss://a.example/ws',
  submitUrl: 'https://relay.example/tx',
  dust: false,
};

const DEF_B = {
  name: 'Chain B',
  networkId: 'undeployed',
  indexerHttp: 'https://b.example/graphql',
  indexerWs: 'wss://b.example/ws',
  submitUrl: 'https://relay.example/tx',
  dust: false,
};

const SESSION: Session = {
  walletName: 'alice',
  seedHex: 'ab'.repeat(32),
  address: 'mn_addr_undeployed1a',
  addresses: {
    zswap: { hex: '', bech32m: { undeployed: 'mn_shield_undeployed', devnet: 'mn_shield_devnet' } },
    nightExternal: { hex: '', bech32m: { undeployed: 'mn_addr_undeployed1a', devnet: 'mn_addr_devnet1a' } },
    dust: { hex: '', bech32m: { undeployed: 'mn_dust_undeployed1a', devnet: 'mn_dust_devnet1a' } },
  } as unknown as Session['addresses'],
  shieldedCoinPublicKey: 'c0'.repeat(16),
  shieldedEncryptionPublicKey: 'e0'.repeat(16),
  network: 'undeployed',
  unlockedAt: 1,
};

let hashByUrl: Record<string, string | null> = {};
const originalFetch = globalThis.fetch;

function installMockFetch() {
  globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const hash = hashByUrl[url];
    if (hash === undefined) throw new TypeError('unreachable');
    return new Response(JSON.stringify({ data: { block: hash ? { hash } : null } }), { status: 200 });
  }) as unknown as typeof fetch;
}

async function seedProfileAAsActive() {
  const { profile } = await saveCustomProfileOnce(validateNetworkDefinition(DEF_A), HASH_A);
  await setActiveCustomProfileKey(profile.key);
  await updateSettings({ network: 'undeployed' });
  await saveSession(SESSION);
  await grant(ORIGIN_1, 'undeployed', Date.now(), profile.key);
  return profile;
}

function makeFakePort() {
  const postMessage = vi.fn();
  const port = {
    postMessage,
    onDisconnect: { addListener: vi.fn() },
  };
  return { port: port as never, postMessage };
}

describe('MIP-0042 wallet network management', () => {
  beforeEach(async () => {
    fakeBrowser.reset();
    hashByUrl = {
      [DEF_A.indexerHttp]: HASH_A,
      [DEF_B.indexerHttp]: HASH_B,
    };
    installMockFetch();
    walletSetNetwork.mockReset().mockResolvedValue({
      address: SESSION.address,
      addresses: SESSION.addresses,
    });
    walletList.mockReset().mockResolvedValue([{ name: 'alice', active: true }]);
    transferBuild.mockReset().mockResolvedValue({ txHex: 'deadbeef' });
    balanceTransaction.mockReset().mockResolvedValue({ txHex: 'cafebabe' });
    txSummary.mockReset().mockResolvedValue({
      spends: [],
      receives: [],
      contractActions: 0,
      contractCalls: 0,
      contractDeploys: 0,
      maintenanceUpdates: 0,
    });
    requestApproval.mockReset().mockResolvedValue(true);
    requestApprovalDecision.mockReset().mockResolvedValue({ approved: true });
    hasPendingApproval.mockReset().mockReturnValue(false);
    hasTxOpsInFlight.mockReset().mockReturnValue(false);
    stopSync.mockClear();
    startSync.mockClear();
    clearSnapshot.mockClear();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('adds B without switching, selects B via profileId, and permanently invalidates old A handles', async () => {
    const profileA = await seedProfileAAsActive();
    const { connectionId: handleA } = (await dispatch(ORIGIN_1, 'connect', ['undeployed'])) as {
      connectionId: string;
    };

    const added = (await dispatch(ORIGIN_1, 'addNetwork', [DEF_B])) as { status: string; profileId: string };
    expect(added.status).toBe('added');
    expect(added.profileId).toBeTruthy();
    // Adding leaves A selected and handleA connected.
    expect((await getActiveProfile()).key).toBe(profileA.key);
    expect(await dispatch(ORIGIN_1, 'getConnectionStatus', [], undefined, undefined, handleA)).toEqual({
      status: 'connected',
      networkId: 'undeployed',
    });

    // Connect to B using exact profileId.
    const { connectionId: handleB } = (await dispatch(ORIGIN_1, 'connect', [
      'undeployed',
      { profileId: added.profileId },
    ])) as { connectionId: string };

    const configB = (await dispatch(ORIGIN_1, 'getConfiguration', [], undefined, undefined, handleB)) as {
      networkId: string;
      indexerUri: string;
      indexerWsUri: string;
      substrateNodeUri: string;
    };
    expect(configB).toMatchObject({
      networkId: 'undeployed',
      indexerUri: DEF_B.indexerHttp,
      indexerWsUri: DEF_B.indexerWs,
      substrateNodeUri: DEF_B.submitUrl,
    });

    // Old handleA reports disconnected and rejects calls, even after switching back to A.
    expect(await dispatch(ORIGIN_1, 'getConnectionStatus', [], undefined, undefined, handleA)).toEqual({
      status: 'disconnected',
    });
    await expect(dispatch(ORIGIN_1, 'getConfiguration', [], undefined, undefined, handleA)).rejects.toMatchObject({
      code: 'Disconnected',
    });

    await switchToProfile(profileA);
    expect(await dispatch(ORIGIN_1, 'getConnectionStatus', [], undefined, undefined, handleA)).toEqual({
      status: 'disconnected',
    });
    await expect(dispatch(ORIGIN_1, 'getConfiguration', [], undefined, undefined, handleA)).rejects.toMatchObject({
      code: 'Disconnected',
    });
  });

  it('returns exists without prompting when re-adding B with a different label, keeping the saved label', async () => {
    await seedProfileAAsActive();
    await dispatch(ORIGIN_1, 'addNetwork', [DEF_B]);
    requestApproval.mockClear();

    const again = (await dispatch(ORIGIN_1, 'addNetwork', [{ ...DEF_B, name: 'Renamed B' }])) as {
      status: string;
      profileId: string;
    };
    expect(again.status).toBe('exists');
    expect(requestApproval).not.toHaveBeenCalled();

    const profiles = Object.values(await listCustomProfiles());
    expect(profiles.find((p) => p.indexerHttp === DEF_B.indexerHttp)?.name).toBe('Chain B');

    await dispatch(ORIGIN_1, 'connect', ['undeployed', { profileId: again.profileId }]);
    expect((await getActiveProfile()).name).toBe('Chain B');
  });

  it('prefers current A on shared ID + relay hint, and prompts with both indexers from a third profile', async () => {
    const profileA = await seedProfileAAsActive();
    const { profile: profileB } = await saveCustomProfileOnce(validateNetworkDefinition(DEF_B), HASH_B);

    // A is active -> stays on A without switching.
    requestApproval.mockClear();
    await dispatch(ORIGIN_1, 'connect', ['undeployed', { endpoint: DEF_A.submitUrl }]);
    expect((await getActiveProfile()).key).toBe(profileA.key);
    expect(requestApproval).not.toHaveBeenCalled();

    // Switch to a third profile (devnet) and use an ungranted origin -> asks user to choose, showing both indexers.
    await setActiveCustomProfileKey(null);
    await updateSettings({ network: 'devnet' });
    await saveSession({ ...SESSION, network: 'devnet' });

    requestApprovalDecision.mockResolvedValue({ approved: true, choice: profileB.key });
    await dispatch(ORIGIN_2, 'connect', ['undeployed', { endpoint: DEF_A.submitUrl }]);
    expect(requestApprovalDecision).toHaveBeenCalledWith(
      'connect',
      ORIGIN_2,
      expect.objectContaining({
        choices: expect.arrayContaining([
          expect.objectContaining({ key: profileA.key, indexerHttp: DEF_A.indexerHttp }),
          expect.objectContaining({ key: profileB.key, indexerHttp: DEF_B.indexerHttp }),
        ]),
      }),
      undefined,
      expect.any(Promise),
      undefined,
    );
    expect((await getActiveProfile()).key).toBe(profileB.key);
  });

  it('rejects foreign-origin, wrong-networkId, and removed profileIds with InvalidRequest', async () => {
    const profileA = await seedProfileAAsActive();
    const { profileId } = (await dispatch(ORIGIN_1, 'addNetwork', [DEF_B])) as { profileId: string };

    // Foreign origin
    await expect(dispatch(ORIGIN_2, 'connect', ['undeployed', { profileId }])).rejects.toMatchObject({
      code: 'InvalidRequest',
    });
    // Mismatched networkId
    await expect(dispatch(ORIGIN_1, 'connect', ['devnet', { profileId }])).rejects.toMatchObject({
      code: 'InvalidRequest',
    });
    // profileId without networkId
    await expect(dispatch(ORIGIN_1, 'connect', [null, { profileId }])).rejects.toMatchObject({
      code: 'InvalidRequest',
    });
    // Removed profile invalidates issued profileIds
    const savedB = Object.values(await listCustomProfiles()).find((p) => p.indexerHttp === DEF_B.indexerHttp)!;
    await removeCustomProfile(savedB.key);
    await expect(dispatch(ORIGIN_1, 'connect', ['undeployed', { profileId }])).rejects.toMatchObject({
      code: 'InvalidRequest',
    });
    expect((await getActiveProfile()).key).toBe(profileA.key);
  });

  it('saves nothing on declined add and deduplicates two concurrent approved adds', async () => {
    await seedProfileAAsActive();
    requestApproval.mockResolvedValueOnce(false);
    await expect(dispatch(ORIGIN_1, 'addNetwork', [DEF_B])).rejects.toMatchObject({ code: 'Rejected' });
    expect(Object.values(await listCustomProfiles())).toHaveLength(1);
    requestApproval.mockClear();

    // Two concurrent approved adds: create one profile, one `added` and one `exists`.
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    requestApproval
      .mockImplementationOnce(() => new Promise<boolean>((r) => { releaseFirst = () => r(true); }))
      .mockImplementationOnce(() => new Promise<boolean>((r) => { releaseSecond = () => r(true); }));

    const p1 = dispatch(ORIGIN_1, 'addNetwork', [DEF_B]) as Promise<{ status: string; profileId: string }>;
    const p2 = dispatch(ORIGIN_1, 'addNetwork', [DEF_B]) as Promise<{ status: string; profileId: string }>;
    await vi.waitFor(() => expect(requestApproval).toHaveBeenCalledTimes(2));
    releaseFirst();
    releaseSecond();

    const [r1, r2] = await Promise.all([p1, p2]);
    expect([r1.status, r2.status].sort()).toEqual(['added', 'exists']);
    expect(Object.values(await listCustomProfiles())).toHaveLength(2);
    expect(r1.profileId).toBeTruthy();
    expect(r2.profileId).toBeTruthy();
  });

  it('rejects invalid definitions with InvalidRequest and saves nothing', async () => {
    await seedProfileAAsActive();
    const invalidCases: unknown[] = [
      { ...DEF_B, node: 'wss://node.example' }, // both transports
      { ...DEF_B, extra: 1 }, // unknown field
      { ...DEF_B, indexerHttp: 'https://user:pass@b.example/graphql' }, // embedded credentials
      { ...DEF_B, indexerHttp: 'https://b.example/graphql#frag' }, // fragment
      { ...DEF_B, indexerHttp: 'http://b.example/graphql' }, // non-TLS
      { ...DEF_B, indexerHttp: 'https://unreachable.example/graphql' }, // unreadable first block
    ];
    for (const def of invalidCases) {
      await expect(dispatch(ORIGIN_1, 'addNetwork', [def])).rejects.toMatchObject({ code: 'InvalidRequest' });
    }
    expect(Object.values(await listCustomProfiles())).toHaveLength(1);
  });

  it('preserves A when a switch is declined or refused while busy', async () => {
    const profileA = await seedProfileAAsActive();
    const { profileId } = (await dispatch(ORIGIN_1, 'addNetwork', [DEF_B])) as { profileId: string };

    requestApproval.mockResolvedValueOnce(false);
    await expect(dispatch(ORIGIN_1, 'connect', ['undeployed', { profileId }])).rejects.toMatchObject({
      code: 'Rejected',
    });
    expect((await getActiveProfile()).key).toBe(profileA.key);

    hasPendingApproval.mockReturnValueOnce(true);
    await expect(dispatch(ORIGIN_1, 'connect', ['undeployed', { profileId }])).rejects.toMatchObject({
      code: 'InternalError',
    });
    expect((await getActiveProfile()).key).toBe(profileA.key);

    hasTxOpsInFlight.mockReturnValueOnce(true);
    await expect(dispatch(ORIGIN_1, 'connect', ['undeployed', { profileId }])).rejects.toMatchObject({
      code: 'InternalError',
    });
    expect((await getActiveProfile()).key).toBe(profileA.key);
  });

  it('notifies only eligible connected documents on switch and prompts on zero-arg connect() for ungranted profile', async () => {
    await seedProfileAAsActive();
    const { profile: profileB } = await saveCustomProfileOnce(validateNetworkDefinition(DEF_B), HASH_B);

    const connectedPort = makeFakePort();
    const unconnectedPort = makeFakePort();
    registerConnectorPort('1/0/doc-connected', connectedPort.port);
    registerConnectorPort('2/0/doc-unconnected', unconnectedPort.port);

    await dispatch(ORIGIN_1, 'connect', ['undeployed'], 1, '1/0/doc-connected');

    // UI switches to B -> only connected doc gets notified once.
    await switchToProfile(profileB);
    expect(connectedPort.postMessage).toHaveBeenCalledTimes(1);
    expect(connectedPort.postMessage).toHaveBeenCalledWith({ __mothEvent: 'networkChange' });
    expect(unconnectedPort.postMessage).not.toHaveBeenCalled();

    // Zero-arg connect() after switch prompts for consent on B without switching.
    expect(await isAllowed(ORIGIN_1, profileB.key)).toBe(false);
    requestApproval.mockResolvedValueOnce(true);
    await dispatch(ORIGIN_1, 'connect', [], 1, '1/0/doc-connected');
    expect(requestApproval).toHaveBeenCalledWith(
      'connect',
      ORIGIN_1,
      expect.objectContaining({ profileKey: profileB.key, profileName: 'Chain B' }),
      1,
      expect.any(Promise),
      '1/0/doc-connected',
    );
    expect((await getActiveProfile()).key).toBe(profileB.key);
  });

  it('blocks connecting to or switching to a profile whose indexer reports a different first-block hash', async () => {
    const profileA = await seedProfileAAsActive();
    const { profileId } = (await dispatch(ORIGIN_1, 'addNetwork', [DEF_B])) as { profileId: string };

    hashByUrl[DEF_B.indexerHttp] = HASH_CHANGED;
    await expect(dispatch(ORIGIN_1, 'connect', ['undeployed', { profileId }])).rejects.toMatchObject({
      code: 'InternalError',
    });
    expect((await getActiveProfile()).key).toBe(profileA.key);

    // Active-profile connect() also verifies genesis hash before issuing a handle.
    hashByUrl[DEF_A.indexerHttp] = HASH_CHANGED;
    await expect(dispatch(ORIGIN_1, 'connect', [])).rejects.toMatchObject({
      code: 'InternalError',
    });
  });

  it('notifies connected documents and reverts to a built-in profile when removing the active custom profile', async () => {
    const profileA = await seedProfileAAsActive();
    const port = makeFakePort();
    registerConnectorPort('3/0/doc-active', port.port);
    await dispatch(ORIGIN_1, 'connect', ['undeployed'], 3, '3/0/doc-active');

    await removeNetworkProfile(profileA.key);
    expect(port.postMessage).toHaveBeenCalledTimes(1);
    expect(port.postMessage).toHaveBeenCalledWith({ __mothEvent: 'networkChange' });
    expect(await isAllowed(ORIGIN_1, profileA.key)).toBe(false);
    expect((await getActiveProfile()).builtIn).toBe(true);
  });

  it('reports zero DUST balance/cap, wallet-derived DUST address, and omits fees on DUST-free profiles', async () => {
    await seedProfileAAsActive();
    const { connectionId } = (await dispatch(ORIGIN_1, 'connect', ['undeployed'])) as { connectionId: string };

    expect(await dispatch(ORIGIN_1, 'getDustBalance', [], undefined, undefined, connectionId)).toEqual({
      cap: 0n,
      balance: 0n,
    });
    expect(await dispatch(ORIGIN_1, 'getDustAddress', [], undefined, undefined, connectionId)).toEqual({
      dustAddress: 'mn_dust_undeployed1a',
    });

    await dispatch(
      ORIGIN_1,
      'makeTransfer',
      [[{ kind: 'unshielded', type: '0'.repeat(64), value: 10n, recipient: 'mn_addr_undeployed1b' }]],
      undefined,
      undefined,
      connectionId,
    );
    expect(transferBuild).toHaveBeenCalledWith(expect.objectContaining({ payFees: false }));

    await dispatch(ORIGIN_1, 'balanceSealedTransaction', ['deadbeef'], undefined, undefined, connectionId);
    expect(balanceTransaction).toHaveBeenCalledWith(expect.objectContaining({ payFees: false }));
  });
});
