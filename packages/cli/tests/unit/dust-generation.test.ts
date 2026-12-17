// `cardano status` reduces the indexer's generation object to the three
// numbers a holder asks for. Values here are a real mainnet wallet's
// (66.026536 NIGHT registered 2026-12-15): 5 DUST cap per NIGHT, rate in
// SPECK/second scaled to the day a person plans in.

import { describe, expect, it } from 'vitest';
import { dustGenerationScalars } from '../../src/formatters/dust-generation.js';

describe('dustGenerationScalars', () => {
  it('formats current, max and per-day rate from SPECK strings', () => {
    const out = dustGenerationScalars({
      cardanoRewardAddress: 'stake1uy...',
      dustAddress: 'mn_dust1...',
      registered: true,
      nightBalance: '66026536',
      generationRate: '545841373112',
      maxCapacity: '330132680000000000',
      currentCapacity: '47809154188133856',
    });
    expect(out.dustCurrent).toBe('47.809154 DUST');
    expect(out.dustMax).toBe('330.13268 DUST');
    // 545841373112 SPECK/s * 86400 s/day = 47160694636876800 SPECK/day
    expect(out.dustRatePerDay).toBe('47.160694 DUST/day');
  });

  it('keeps the fraction aligned when it has leading zeros', () => {
    const out = dustGenerationScalars({
      cardanoRewardAddress: 'stake1uy...',
      dustAddress: 'mn_dust1...',
      registered: true,
      nightBalance: '1',
      generationRate: '0',
      // 0.000123 DUST: the case core's formatDustBalance renders as 0.123
      currentCapacity: '123000000000',
      maxCapacity: '5000000000000000',
    });
    expect(out.dustCurrent).toBe('0.000123 DUST');
    expect(out.dustMax).toBe('5 DUST');
  });

  it('is all-null before the Midnight side observes the registration', () => {
    expect(dustGenerationScalars(null)).toEqual({
      dustCurrent: null,
      dustMax: null,
      dustRatePerDay: null,
    });
  });

  it('renders a zero rate as zero rather than hiding it', () => {
    const out = dustGenerationScalars({
      cardanoRewardAddress: 'stake1uy...',
      dustAddress: null,
      registered: false,
      nightBalance: '0',
      generationRate: '0',
      maxCapacity: '0',
      currentCapacity: '0',
    });
    expect(out.dustRatePerDay).toBe('0 DUST/day');
    expect(out.dustCurrent).toBe('0 DUST');
  });
});
