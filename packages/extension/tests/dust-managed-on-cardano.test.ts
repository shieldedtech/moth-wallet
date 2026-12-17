import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';

const cardanoAddresses = vi.fn<(d: unknown) => Promise<{ rewardAddress: string }>>();
vi.mock('../lib/background/offscreen-client', () => ({
  offscreen: { cardanoAddresses: (d: unknown) => cardanoAddresses(d) },
}));
const stakeKeyGeneratesTo = vi.fn<(reward: string, dust: string) => Promise<boolean>>();
const indexerUrls: string[] = [];
vi.mock('@shieldedtech/moth-wallet/network/indexer-client', () => ({
  IndexerClient: class {
    constructor(url: string) {
      indexerUrls.push(url);
    }
    stakeKeyGeneratesTo(reward: string, dust: string) {
      return stakeKeyGeneratesTo(reward, dust);
    }
  },
}));
vi.mock('../lib/background/settings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/background/settings')>()),
  getNetworkConfig: vi.fn(async () => ({ indexerUrl: 'https://indexer.test/graphql' })),
}));
vi.mock('../lib/background/sync-service', () => ({
  stopSync: vi.fn(),
  clearSnapshot: vi.fn(),
  startSync: vi.fn(),
  getSnapshot: vi.fn(),
  beginOp: vi.fn(),
  endOp: vi.fn(),
  hasOpenPorts: vi.fn(() => true),
  hasWorkInFlight: vi.fn(() => false),
  broadcastSessionLocked: vi.fn(),
  getSetupTabIds: vi.fn(() => []),
  teardown: vi.fn(),
}));

import { dustManagedOnCardano } from '../lib/background/handlers';
import type { CardanoContext } from '../lib/background/cardano-session';
import type { Session } from '../lib/background/session';

const OWN_DUST = 'mn_dust_preprod1wwxhaf472uhxnltad72rmph52gdpef7a7ytq78vneqs2secjdyjzyh4t0ey';
const REWARD = 'stake_test1uq_reward';

function contextWith(dust: Record<string, string> | undefined): CardanoContext {
  const session = {
    walletName: 'alice',
    network: 'preprod',
    addresses: { dust: dust ? { bech32m: dust } : undefined },
  } as unknown as Session;
  return {
    session,
    config: { network: 'Preprod' },
    mnemonic: 'abandon '.repeat(23) + 'art',
    accountIndex: 2,
    account: { id: 'a', label: 'Account 3', kind: 'derived' },
  } as unknown as CardanoContext;
}

describe('dustManagedOnCardano', () => {
  beforeEach(() => {
    fakeBrowser.reset();
    indexerUrls.length = 0;
    cardanoAddresses.mockReset().mockResolvedValue({ rewardAddress: REWARD });
    stakeKeyGeneratesTo.mockReset().mockResolvedValue(true);
  });

  it("asks the indexer about the active account's stake key and this wallet's DUST address", async () => {
    const context = contextWith({ preview: 'mn_dust_preview1other', preprod: OWN_DUST });
    await expect(dustManagedOnCardano(context)).resolves.toBe(true);
    expect(cardanoAddresses).toHaveBeenCalledWith({
      mnemonic: context.mnemonic,
      config: context.config,
      accountIndex: 2,
    });
    expect(indexerUrls).toEqual(['https://indexer.test/graphql']);
    expect(stakeKeyGeneratesTo).toHaveBeenCalledWith(REWARD, OWN_DUST);
  });

  it("passes on the indexer's no", async () => {
    stakeKeyGeneratesTo.mockResolvedValue(false);
    await expect(dustManagedOnCardano(contextWith({ preprod: OWN_DUST }))).resolves.toBe(false);
  });

  it('is false without a Cardano account or a DUST address on this network, and asks nobody', async () => {
    await expect(dustManagedOnCardano(null)).resolves.toBe(false);
    await expect(dustManagedOnCardano(contextWith(undefined))).resolves.toBe(false);
    await expect(dustManagedOnCardano(contextWith({ preview: 'mn_dust_preview1other' }))).resolves.toBe(false);
    expect(cardanoAddresses).not.toHaveBeenCalled();
    expect(stakeKeyGeneratesTo).not.toHaveBeenCalled();
  });
});
