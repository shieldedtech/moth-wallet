import { DUST_DENOMINATION, type DustGenerationStatus } from '@shieldedtech/moth-wallet';

/** The indexer reports generation in SPECK/second; a day is the horizon people plan in. */
const SECONDS_PER_DAY = 86_400n;

/**
 * SPECK → DUST (10^15 per DUST), truncated to six places, never rounded up —
 * the TUI's rendering, duplicated here because core's formatDustBalance pads
 * the fraction to 6 digits instead of 15 and so drops its leading zeros.
 */
function formatDust(speck: bigint): string {
  const whole = speck / DUST_DENOMINATION;
  const frac = (speck % DUST_DENOMINATION).toString().padStart(15, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac.slice(0, 6)}` : `${whole}`;
}

export interface DustGenerationScalars {
  readonly dustCurrent: string | null;
  readonly dustMax: string | null;
  readonly dustRatePerDay: string | null;
}

/**
 * The indexer's generation object, reduced to the three numbers a holder
 * actually asks for. All null while the Midnight side has not yet observed
 * the Cardano registration — normal for the first few minutes.
 */
export function dustGenerationScalars(generation: DustGenerationStatus | null): DustGenerationScalars {
  if (!generation) {
    return { dustCurrent: null, dustMax: null, dustRatePerDay: null };
  }
  return {
    dustCurrent: `${formatDust(BigInt(generation.currentCapacity))} DUST`,
    dustMax: `${formatDust(BigInt(generation.maxCapacity))} DUST`,
    dustRatePerDay: `${formatDust(BigInt(generation.generationRate) * SECONDS_PER_DAY)} DUST/day`,
  };
}
