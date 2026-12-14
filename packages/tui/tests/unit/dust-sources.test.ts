import { describe, expect, it } from 'vitest';
import type { DustGeneration } from '@shieldedtech/moth-wallet';
import { dustSourceRows } from '../../src/utils/dust-sources.js';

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

// 500 DUST from 100 cNIGHT on Cardano, beside 37 unregistered NIGHT.
const externalOnly = generation({ limit: 500n * DUST, externalLimit: 500n * DUST, designated: 100n * STAR });

describe('dustSourceRows', () => {
  it('shows nothing when all of the cap is the wallet\'s own', () => {
    const own = generation({ limit: 185n * DUST, walletLimit: 185n * DUST, registered: true, registeredNight: 37n * STAR });
    expect(dustSourceRows(own, 37n * STAR, false)).toEqual([]);
    expect(dustSourceRows(null, 37n * STAR, false)).toEqual([]);
  });

  it('leaves the outside source unnamed until this account is known to have registered it', () => {
    expect(dustSourceRows(externalOnly, 37n * STAR, false)).toEqual([
      { label: 'Other sources', amount: '500 DUST', status: 'cNIGHT on Cardano, or NIGHT in another wallet' },
      { label: 'NIGHT in this wallet', amount: '0 DUST', status: '37 NIGHT not registered' },
    ]);
  });

  it('names Cardano when this account registered the cNIGHT', () => {
    expect(dustSourceRows(externalOnly, 37n * STAR, true)[0]).toEqual({
      label: 'cNIGHT on Cardano',
      amount: '500 DUST',
      status: 'From 100 cNIGHT · managed on the Cardano screen',
    });
  });

  it('reports the wallet\'s share once its NIGHT is registered', () => {
    const both = generation({
      limit: 685n * DUST,
      walletLimit: 185n * DUST,
      externalLimit: 500n * DUST,
      designated: 137n * STAR,
      registered: true,
      registeredNight: 37n * STAR,
    });
    expect(dustSourceRows(both, 37n * STAR, true)[1]).toEqual({
      label: 'NIGHT in this wallet',
      amount: '185 DUST',
      status: '37 NIGHT registered',
    });
  });

  it('omits the wallet row when the wallet holds no NIGHT', () => {
    expect(dustSourceRows(externalOnly, 0n, false)).toHaveLength(1);
  });
});
