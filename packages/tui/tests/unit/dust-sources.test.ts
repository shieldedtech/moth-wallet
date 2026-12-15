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

  it('points at the Cardano screen when this account registered cNIGHT', () => {
    expect(dustSourceRows(externalOnly, 37n * STAR, true)[0]).toEqual({
      label: 'Other sources',
      amount: '500 DUST',
      status: 'Includes cNIGHT from your Cardano account · manage it on the Cardano screen',
    });
  });

  // 100 cNIGHT from this account and 37 NIGHT in another Midnight wallet both
  // generate here. Only 500 of the 685 DUST is Cardano's, and nothing tells the
  // two apart, so the row must not credit the whole amount to cNIGHT.
  it('does not credit a second outside contributor to Cardano', () => {
    const two = generation({ limit: 685n * DUST, externalLimit: 685n * DUST, designated: 137n * STAR });
    const [row] = dustSourceRows(two, 0n, true);
    expect(row).toEqual({
      label: 'Other sources',
      amount: '685 DUST',
      status: 'Includes cNIGHT from your Cardano account · manage it on the Cardano screen',
    });
    expect(row!.status).not.toContain('137');
  });

  // 0.01 NIGHT generates 0.05 DUST. Padded to six places it read as 0.5.
  it('keeps the leading zeros of a fractional share', () => {
    const small = generation({
      limit: 500n * DUST + DUST / 20n,
      walletLimit: DUST / 20n,
      externalLimit: 500n * DUST,
      designated: 100n * STAR + STAR / 100n,
      registered: true,
      registeredNight: STAR / 100n,
    });
    expect(dustSourceRows(small, STAR / 100n, false)[1]).toEqual({
      label: 'NIGHT in this wallet',
      amount: '0.05 DUST',
      status: '0.01 NIGHT registered',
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
