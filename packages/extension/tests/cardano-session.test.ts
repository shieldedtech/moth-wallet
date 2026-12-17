import { beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '../lib/i18n';
import { DEFAULT_SETTINGS } from '../lib/background/settings';

const { getSession, getSettings } = vi.hoisted(() => ({ getSession: vi.fn(), getSettings: vi.fn() }));
vi.mock('../lib/background/session', () => ({ getSession: () => getSession() }));
vi.mock('../lib/background/settings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/background/settings')>()),
  getSettings: () => getSettings(),
}));
vi.mock('../lib/background/offscreen-client', () => ({
  offscreen: {
    cardanoAccountList: async () => ({
      accounts: [{ id: 'derived-0', kind: 'derived', accountIndex: 0, label: 'Account 1' }],
      activeId: 'derived-0',
    }),
  },
}));

const { requireCardano } = await import('../lib/background/cardano-session');

const BLOCKFROST_IO_KEY = `preprod${'0'.repeat(32)}`;

describe('requireCardano', () => {
  beforeEach(() => {
    getSession.mockReset().mockResolvedValue({ network: 'preprod', walletName: 'Account-1', cardanoMnemonic: 'phrase' });
  });

  it('refuses a blockfrost.io project id for the Demeter default, in the panel language', async () => {
    getSettings.mockResolvedValue({ ...DEFAULT_SETTINGS, network: 'preprod', blockfrostProjectIds: { Preprod: BLOCKFROST_IO_KEY } });

    await expect(requireCardano(true)).rejects.toThrow(t('cardano_errorBlockfrostIoKey'));
  });

  it('still derives addresses with such a key, since nothing is sent', async () => {
    getSettings.mockResolvedValue({ ...DEFAULT_SETTINGS, network: 'preprod', blockfrostProjectIds: { Preprod: BLOCKFROST_IO_KEY } });

    await expect(requireCardano(false)).resolves.toMatchObject({ mnemonic: 'phrase' });
  });

  it('accepts a blockfrost.io project id sent to blockfrost.io', async () => {
    getSettings.mockResolvedValue({
      ...DEFAULT_SETTINGS,
      network: 'preprod',
      blockfrostProjectIds: { Preprod: BLOCKFROST_IO_KEY },
      blockfrostUrls: { Preprod: 'https://cardano-preprod.blockfrost.io/api/v0' },
    });

    await expect(requireCardano(true)).resolves.toMatchObject({
      config: { blockfrostUrl: 'https://cardano-preprod.blockfrost.io/api/v0', blockfrostProjectId: BLOCKFROST_IO_KEY },
    });
  });
});
