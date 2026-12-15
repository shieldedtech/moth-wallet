// The rows the DUST screen shows when part of the cap is generated to the
// wallet from elsewhere. Kept apart from the screen so the wording is testable
// without Ink, and worded as the extension's DUST screen is.

import {
  NIGHT_DENOMINATION,
  dustGenerationSources,
  formatBalance,
  formatDustBalance,
  type DustGeneration,
} from '@shieldedtech/moth-wallet';

export interface DustSourceRow {
  label: string;
  amount: string;
  status: string;
}

const night = (stars: bigint): string => formatBalance(stars, NIGHT_DENOMINATION);

/**
 * One row per source, or none when all of the cap is the wallet's own.
 * `managedOnCardano` says this account's Cardano stake key generates to the
 * wallet. Others can too, so the outside amount is never credited to it alone.
 */
export function dustSourceRows(
  generation: DustGeneration | null,
  heldNight: bigint,
  managedOnCardano: boolean,
): DustSourceRow[] {
  const sources = generation ? dustGenerationSources(generation, heldNight) : null;
  if (!generation || !sources) return [];
  const rows: DustSourceRow[] = [
    {
      label: 'Other sources',
      amount: `${formatDustBalance(sources.external.cap)} DUST`,
      status: managedOnCardano
        ? 'Includes cNIGHT from your Cardano account · manage it on the Cardano screen'
        : 'cNIGHT on Cardano, or NIGHT in another wallet',
    },
  ];
  if (sources.wallet) {
    rows.push({
      label: 'NIGHT in this wallet',
      amount: `${formatDustBalance(sources.wallet.cap)} DUST`,
      status: generation.registered
        ? `${night(sources.wallet.registered)} NIGHT registered`
        : `${night(sources.wallet.held)} NIGHT not registered`,
    });
  }
  return rows;
}
