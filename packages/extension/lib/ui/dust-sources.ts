// Splits the DUST cap between the wallet's own NIGHT and DUST generated to it
// from elsewhere, such as cNIGHT on Cardano. Kept apart from DustDetail so the
// arithmetic is testable without rendering.

import { NIGHT_TOKEN_ID, type WalletBalances } from '@shieldedtech/moth-browser';

type DustGeneration = NonNullable<WalletBalances['dustGeneration']>;

export interface DustSources {
  /** Null when the wallet holds no NIGHT and none of the cap is its own. */
  wallet: { cap: bigint; held: bigint; registered: bigint } | null;
  /** `backing` is the NIGHT outside the wallet that generates `cap`. */
  external: { cap: bigint; backing: bigint };
}

/** NIGHT of the wallet's own whose generation records exist. `designated`
 *  counts every generating coin, so anything past the registered NIGHT is
 *  generated from elsewhere. */
export function walletGeneratingNight(generation: DustGeneration): bigint {
  return generation.designated < generation.registeredNight ? generation.designated : generation.registeredNight;
}

/** The per-source split, or null when all of the cap is the wallet's own. */
export function dustSources(balances: WalletBalances): DustSources | null {
  const generation = balances.dustGeneration;
  if (!generation || generation.externalLimit <= 0n) return null;
  const held = balances.unshielded[NIGHT_TOKEN_ID] ?? 0n;
  return {
    wallet:
      held > 0n || generation.walletLimit > 0n
        ? { cap: generation.walletLimit, held, registered: generation.registeredNight }
        : null,
    external: { cap: generation.externalLimit, backing: generation.designated - walletGeneratingNight(generation) },
  };
}
