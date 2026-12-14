import { describe, expect, it } from 'vitest';
import { dustSources, walletGeneratingNight } from '../lib/ui/dust-sources';
import { makeBalances } from './balances-fixture';

const STAR = 10n ** 6n;
const DUST = 10n ** 15n;

describe('dustSources', () => {
  it('is null when all of the cap is the wallet’s own', () => {
    expect(dustSources(makeBalances({ limit: 185n * DUST, night: 37n * STAR, registered: true }))).toBeNull();
    expect(dustSources(makeBalances({ night: 37n * STAR }))).toBeNull();
  });

  it('credits the whole cap to the outside when no NIGHT here is registered', () => {
    const sources = dustSources(makeBalances({ limit: 500n * DUST, night: 37n * STAR, generatingNight: 100n * STAR }));
    expect(sources).toEqual({
      wallet: { cap: 0n, held: 37n * STAR, registered: 0n },
      external: { cap: 500n * DUST, backing: 100n * STAR },
    });
  });

  it('splits the cap and the backing NIGHT when both generate', () => {
    const sources = dustSources(
      makeBalances({
        limit: 685n * DUST,
        night: 37n * STAR,
        registered: true,
        generatingNight: 137n * STAR,
        externalLimit: 500n * DUST,
      }),
    );
    expect(sources?.wallet).toEqual({ cap: 185n * DUST, held: 37n * STAR, registered: 37n * STAR });
    expect(sources?.external).toEqual({ cap: 500n * DUST, backing: 100n * STAR });
  });

  it('has no wallet row when the wallet holds no NIGHT', () => {
    expect(dustSources(makeBalances({ limit: 500n * DUST, generatingNight: 100n * STAR }))?.wallet).toBeNull();
  });
});

describe('walletGeneratingNight', () => {
  const generation = (registeredNight: bigint, generatingNight: bigint) =>
    makeBalances({ night: registeredNight, registered: true, registeredNight, generatingNight }).dustGeneration!;

  it('is the generating NIGHT while it is the wallet’s own', () => {
    expect(walletGeneratingNight(generation(4_424n * STAR, 3_000n * STAR))).toBe(3_000n * STAR);
  });

  it('stops at the registered NIGHT, past which the records are generated from elsewhere', () => {
    expect(walletGeneratingNight(generation(37n * STAR, 137n * STAR))).toBe(37n * STAR);
  });
});
