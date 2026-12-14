import {describe, expect, it} from 'vitest';
import {dustCapacityLines, dustCapacityReport} from '../../../src/wallet/dust-capacity.js';
import type {DustGeneration} from '../../../src/sync/dust-generation.js';

const STAR = 10n ** 6n;
const DUST = 10n ** 15n;

const generation = (over: Partial<DustGeneration>): DustGeneration => ({
  balance: 0n,
  designated: 0n,
  ratePerDay: 0n,
  limit: 0n,
  fillTime: new Date(0),
  numUtxos: 0,
  registered: false,
  walletLimit: 0n,
  externalLimit: 0n,
  registeredNight: 0n,
  newestRegisteredAt: null,
  ...over,
});

// 500 DUST from 100 cNIGHT on Cardano, beside 37 registered NIGHT of the wallet's own.
const both = generation({
  limit: 685n * DUST,
  walletLimit: 185n * DUST,
  externalLimit: 500n * DUST,
  registered: true,
  registeredNight: 37n * STAR,
});

describe('dustCapacityReport', () => {
  it('reports the split as raw decimal strings', () => {
    expect(dustCapacityReport(both)).toEqual({
      capacity: '685000000000000000',
      fromWalletNight: '185000000000000000',
      fromOtherSources: '500000000000000000',
      walletNightRegistered: '37000000',
    });
  });

  it('is null when the wallet reports no generation', () => {
    expect(dustCapacityReport(null)).toBeNull();
  });
});

describe('dustCapacityLines', () => {
  it('names both sources under the capacity', () => {
    expect(dustCapacityLines(both)).toEqual([
      '  capacity:           685000000000000000 SPECK',
      '    from wallet NIGHT:  185000000000000000  (37 NIGHT registered)',
      '    from elsewhere:     500000000000000000  (cNIGHT on Cardano, or NIGHT in another wallet)',
    ]);
  });

  it('prints nothing while there is no capacity', () => {
    expect(dustCapacityLines(generation({}))).toEqual([]);
    expect(dustCapacityLines(null)).toEqual([]);
  });
});
