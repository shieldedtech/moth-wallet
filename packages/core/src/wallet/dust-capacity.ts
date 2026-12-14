// The DUST capacity split as a report: raw decimal strings for JSON, and the
// lines a text surface prints. WASM-free, so the wording is unit-testable.

import type {DustGeneration} from '../sync/dust-generation.js';
import {NIGHT_DENOMINATION, formatBalance} from './balance-format.js';

export interface DustCapacityReport {
  /** Raw SPECK. */
  readonly capacity: string;
  /** Raw SPECK backed by the wallet's own registered NIGHT. */
  readonly fromWalletNight: string;
  /** Raw SPECK generated to the wallet by NIGHT it does not hold. */
  readonly fromOtherSources: string;
  /** Raw STARS. */
  readonly walletNightRegistered: string;
}

/** Null when the wallet reports no generation at all. */
export function dustCapacityReport(generation: DustGeneration | null): DustCapacityReport | null {
  if (!generation) return null;
  return {
    capacity: generation.limit.toString(),
    fromWalletNight: generation.walletLimit.toString(),
    fromOtherSources: generation.externalLimit.toString(),
    walletNightRegistered: generation.registeredNight.toString(),
  };
}

/** Indented lines for under a DUST balance; none while there is no capacity. */
export function dustCapacityLines(generation: DustGeneration | null): string[] {
  if (!generation || generation.limit === 0n) return [];
  const registered = formatBalance(generation.registeredNight, NIGHT_DENOMINATION);
  return [
    `  capacity:           ${generation.limit} SPECK`,
    `    from wallet NIGHT:  ${generation.walletLimit}  (${registered} NIGHT registered)`,
    `    from elsewhere:     ${generation.externalLimit}  (cNIGHT on Cardano, or NIGHT in another wallet)`,
  ];
}
