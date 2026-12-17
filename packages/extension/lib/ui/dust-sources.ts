// The DUST cap split between the wallet's own NIGHT and DUST generated to it
// from elsewhere, read off the panel's balances. The arithmetic is core's.

import { NIGHT_TOKEN_ID, type WalletBalances } from '@shieldedtech/moth-browser';
import {
  dustGenerationSources,
  walletGeneratingNight,
  type DustGenerationSources,
} from '@shieldedtech/moth-wallet/sync/dust-generation';

export type DustSources = DustGenerationSources;
export { walletGeneratingNight };

/** The per-source split, or null when all of the cap is the wallet's own. */
export function dustSources(balances: WalletBalances): DustSources | null {
  const generation = balances.dustGeneration;
  return generation ? dustGenerationSources(generation, balances.unshielded[NIGHT_TOKEN_ID] ?? 0n) : null;
}
