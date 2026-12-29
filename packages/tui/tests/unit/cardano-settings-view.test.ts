import { describe, expect, it } from 'vitest';
import type { CardanoSettings } from '@shieldedtech/moth-wallet/cardano/config';
import { resolveCardanoNetwork } from '@shieldedtech/moth-wallet/cardano/network';
import { cardanoSettingsView, describeCardanoSource } from '../../src/cardano-settings.js';

function settings(
  overrides: { blockfrostUrl?: string; blockfrostProjectId?: string },
  sources: CardanoSettings['sources'],
): CardanoSettings {
  return { config: resolveCardanoNetwork('mainnet', overrides), sources };
}

describe('describeCardanoSource', () => {
  it('says where each value came from', () => {
    expect(describeCardanoSource({ kind: 'default' }, 'Mainnet')).toBe('default');
    expect(describeCardanoSource({ kind: 'env', name: 'MOTH_BLOCKFROST_URL' }, 'Mainnet'))
      .toBe('from MOTH_BLOCKFROST_URL');
    expect(describeCardanoSource({ kind: 'config', key: 'blockfrost-url-mainnet' }, 'Mainnet'))
      .toBe('saved for Mainnet');
  });

  it('flags the old shared keys, which follow every network', () => {
    expect(describeCardanoSource({ kind: 'config', key: 'blockfrost-project-id' }, 'Mainnet'))
      .toBe('saved, shared by all networks');
    expect(describeCardanoSource({ kind: 'config', key: 'blockfrost-url' }, 'Preprod'))
      .toBe('saved, shared by all networks');
  });
});

describe('cardanoSettingsView', () => {
  it('shows the URL in effect and where the URL and key came from', () => {
    const view = cardanoSettingsView('mainnet', settings(
      { blockfrostProjectId: 'blockfrost1abc' },
      { blockfrostUrl: { kind: 'default' }, blockfrostProjectId: { kind: 'config', key: 'blockfrost-project-id-mainnet' } },
    ), null);
    expect(view.effectiveNetwork).toBe('Mainnet');
    expect(view.blockfrostUrl).toContain('dmtr.host');
    expect(view.blockfrostUrlSource).toBe('default');
    expect(view.blockfrostProjectIdSet).toBe(true);
    expect(view.blockfrostProjectIdSource).toBe('saved for Mainnet');
    expect(view.warnings).toEqual([]);
  });

  it('names an environment variable that outranks what the screen saves', () => {
    const view = cardanoSettingsView('mainnet', settings(
      { blockfrostUrl: 'https://env.example/api/v0' },
      { blockfrostUrl: { kind: 'env', name: 'MOTH_BLOCKFROST_URL_MAINNET' }, blockfrostProjectId: null },
    ), null);
    expect(view.blockfrostUrlEnv).toBe('MOTH_BLOCKFROST_URL_MAINNET');
    expect(view.blockfrostProjectIdEnv).toBeNull();
    expect(view.blockfrostProjectIdSet).toBe(false);
  });

  // The case that prompted this screen: a shared preprod blockfrost.io key on mainnet.
  it('warns about a preprod key on mainnet without showing the key', () => {
    const view = cardanoSettingsView('mainnet', settings(
      { blockfrostProjectId: 'preprodSecret123' },
      { blockfrostUrl: { kind: 'default' }, blockfrostProjectId: { kind: 'config', key: 'blockfrost-project-id' } },
    ), null);
    expect(view.warnings).toHaveLength(1);
    expect(view.warnings[0]).toMatch(/Preprod/);
    expect(JSON.stringify(view)).not.toContain('Secret123');
  });

  it('keeps the rows fixable when the config could not be loaded', () => {
    const view = cardanoSettingsView('mainnet', null, 'The Cardano API URL must be an https:// URL');
    expect(view.effectiveNetwork).toBe('Mainnet');
    expect(view.blockfrostUrl).toBeNull();
    expect(view.warnings).toEqual(['The Cardano API URL must be an https:// URL']);
  });

  it('has nothing to warn about on a network with no Cardano pair', () => {
    const view = cardanoSettingsView('undeployed', null, 'undeployed has no Cardano network');
    expect(view.effectiveNetwork).toBeNull();
    expect(view.warnings).toEqual([]);
  });
});
