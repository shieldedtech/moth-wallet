import { beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { DEFAULT_NETWORKS, serverProver } from '@shieldedtech/moth-wallet/types/network';
import {
  DEFAULT_SETTINGS,
  blockfrostEndpointFor,
  getNetworkConfig,
  getSettings,
  updateSettings,
} from '../lib/background/settings';

describe('extension settings', () => {
  beforeEach(() => fakeBrowser.reset());

  it('restores saved endpoint overrides for the selected named network', async () => {
    const customEndpoints = {
      nodeUrl: 'https://legacy-node.example',
      indexerUrl: 'https://legacy-indexer.example',
      proofServerUrl: 'https://legacy-proof.example',
    };
    await fakeBrowser.storage.local.set({
      settings: {
        network: 'preview',
        customEndpoints,
      },
    });

    const migratedEndpoints = {
      nodeUrl: customEndpoints.nodeUrl,
      indexerUrl: customEndpoints.indexerUrl,
      prover: serverProver(customEndpoints.proofServerUrl),
    };
    expect(await getSettings()).toEqual({ network: 'preview', customEndpoints: migratedEndpoints, autoLockMinutes: 60, nameResolverUrl: null, preseedWarming: false, developerMode: false, blockfrostProjectId: null, blockfrostProjectIds: {}, blockfrostUrls: {}, blockfrostUrl: null, cnightPolicyId: null, cnightAssetName: null });
    expect(await getNetworkConfig()).toEqual({ id: 'preview', ...migratedEndpoints });
  });

  // `local` (midnight-node local-env) is its own chain, not an alias for
  // `undeployed`: folding it in put local-env wallets on the wrong address prefix.
  it('keeps a selection saved on local', async () => {
    await fakeBrowser.storage.local.set({ settings: { network: 'local' } });

    expect((await getSettings()).network).toBe('local');
    expect(await getNetworkConfig()).toEqual(DEFAULT_NETWORKS.local);
  });

  it('keeps endpoint overrides saved on local', async () => {
    // Overrides belong to the selected network, and `getNetworkConfig` only
    // applies them when the requested network IS the selected one.
    const customEndpoints = {
      nodeUrl: 'ws://localhost:19944',
      indexerUrl: 'http://localhost:18088/api/v4/graphql',
      prover: { type: 'wasm' as const },
    };
    await fakeBrowser.storage.local.set({ settings: { network: 'local', customEndpoints } });

    expect(await getNetworkConfig()).toEqual({ id: 'local', ...customEndpoints });
  });

  // A write used to persist the whole resolved object, so the first one — every
  // unlock saves the account's network — froze the then-current defaults, and a
  // default could never reach an install that had been unlocked once.
  it('persists only the keys a caller set, leaving untouched defaults live', async () => {
    await updateSettings({ developerMode: true });

    const stored = (await fakeBrowser.storage.local.get('settings')).settings as Record<string, unknown>;
    expect(Object.keys(stored)).toEqual(['developerMode']);
    expect((await getSettings()).autoLockMinutes).toBe(DEFAULT_SETTINGS.autoLockMinutes);
  });

  it('keeps an explicit auto-lock choice, demo mode included, across later writes', async () => {
    await updateSettings({ autoLockMinutes: null });
    await updateSettings({ developerMode: true });

    expect((await getSettings()).autoLockMinutes).toBeNull();
  });

  it('restores WASM proving as part of a network override', async () => {
    const customEndpoints = {
      nodeUrl: DEFAULT_NETWORKS.devnet!.nodeUrl,
      indexerUrl: DEFAULT_NETWORKS.devnet!.indexerUrl,
      prover: { type: 'wasm' as const },
    };
    await fakeBrowser.storage.local.set({settings: {network: 'devnet', customEndpoints}});

    expect(await getNetworkConfig()).toEqual({id: 'devnet', ...customEndpoints});
  });

  describe('Blockfrost-compatible API URL', () => {
    const demeter = 'https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0';

    it('stores a URL per Cardano network and trims trailing slashes', async () => {
      const next = await updateSettings({ blockfrostUrls: { Preprod: ` ${demeter}/ ` } });

      expect(next.blockfrostUrls).toEqual({ Preprod: demeter });
    });

    // A URL that cannot be parsed would make every Cardano read throw, so it
    // must fall back to the default endpoint, not be kept.
    it('drops URLs that are not http(s), and unknown networks', async () => {
      const next = await updateSettings({
        blockfrostUrls: {
          Preprod: 'cardano-preprod.example/api/v0',
          Preview: 'ftp://cardano-preview.example',
          Mainnet: 'https://',
          Sanchonet: demeter,
        },
      });

      expect(next.blockfrostUrls).toEqual({});
    });

    // The key goes with every request, so plain http is kept only for this machine.
    it('keeps plain http only for localhost', async () => {
      const next = await updateSettings({
        blockfrostUrls: {
          Preprod: 'http://localhost:3000/api/v0',
          Preview: 'http://cardano-preview.example/api/v0',
        },
      });

      expect(next.blockfrostUrls).toEqual({ Preprod: 'http://localhost:3000/api/v0' });
    });

    // Read wherever a network has no URL of its own, so it must pass the same check.
    it('drops a legacy single URL that core would refuse', async () => {
      await fakeBrowser.storage.local.set({ settings: { blockfrostUrl: 'http://cardano.example/api/v0' } });
      expect((await getSettings()).blockfrostUrl).toBeNull();

      await fakeBrowser.storage.local.set({ settings: { blockfrostUrl: `${demeter}/` } });
      expect((await getSettings()).blockfrostUrl).toBe(demeter);
    });

    it('uses the URL and project id of the network asked for', () => {
      const settings = {
        ...DEFAULT_SETTINGS,
        blockfrostUrls: { Preprod: demeter },
        blockfrostProjectIds: { Preprod: 'preprod-id', Preview: 'preview-id' },
      };

      expect(blockfrostEndpointFor(settings, 'Preprod')).toEqual({ url: demeter, projectId: 'preprod-id' });
      // Preview has no URL of its own: null means the default endpoint, and the
      // preprod URL must not leak across.
      expect(blockfrostEndpointFor(settings, 'Preview')).toEqual({ url: null, projectId: 'preview-id' });
    });

    it('falls back to the legacy single URL and project id', () => {
      const settings = {
        ...DEFAULT_SETTINGS,
        blockfrostUrl: 'https://legacy.example/api/v0',
        blockfrostProjectId: 'legacy-id',
        blockfrostUrls: { Preprod: demeter },
      };

      expect(blockfrostEndpointFor(settings, 'Preprod')).toEqual({ url: demeter, projectId: 'legacy-id' });
      expect(blockfrostEndpointFor(settings, 'Mainnet')).toEqual({
        url: 'https://legacy.example/api/v0',
        projectId: 'legacy-id',
      });
    });
  });
});
