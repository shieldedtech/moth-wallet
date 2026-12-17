import {describe, expect, it, vi} from 'vitest';
import {IndexerClient, type DustGenerationStatus} from '../../../src/network/indexer-client.js';

const REWARD = 'stake_test1uexamplerewardaddress';
const OWN = 'mn_dust_preprod1own';

const status = (over: Partial<DustGenerationStatus>): DustGenerationStatus => ({
  cardanoRewardAddress: REWARD,
  dustAddress: OWN,
  registered: true,
  nightBalance: '100000000',
  generationRate: '0',
  maxCapacity: '0',
  currentCapacity: '0',
  ...over,
});

const answering = (statuses: DustGenerationStatus[]) => {
  const client = new IndexerClient('http://indexer.invalid/graphql');
  vi.spyOn(client, 'getDustGenerationStatus').mockResolvedValue(statuses);
  return client;
};

describe('IndexerClient.stakeKeyGeneratesTo', () => {
  it('is true when the stake key is registered to the DUST address', async () => {
    expect(await answering([status({})]).stakeKeyGeneratesTo(REWARD, OWN)).toBe(true);
  });

  it('is false when the stake key generates to another address', async () => {
    const elsewhere = answering([status({dustAddress: 'mn_dust_preprod1other'})]);
    expect(await elsewhere.stakeKeyGeneratesTo(REWARD, OWN)).toBe(false);
  });

  it('is false when the registration is not live or does not exist', async () => {
    expect(await answering([status({registered: false})]).stakeKeyGeneratesTo(REWARD, OWN)).toBe(false);
    expect(await answering([]).stakeKeyGeneratesTo(REWARD, OWN)).toBe(false);
  });
});
