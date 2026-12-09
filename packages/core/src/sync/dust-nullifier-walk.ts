// Starts a DUST projections pass's first nullifier lookup where the previous
// pass finished, and each later one where the previous lookup matched, rather
// than at block zero as the SDK does; see
// docs/upstream-issues/dust-projections-nullifier-walk-rescans-chain.md.
// WASM-free, so the rule is unit-tested without the ledger.

import {Effect, Stream} from 'effect';

/** A nullifier lookup that can be told where to start. */
export type NullifierLookup<Nullifiers, Match extends {readonly blockHeight: number}, E, R> = (
  nullifiers: Nullifiers,
  fromBlock: number,
  toBlock: number | null,
  prefixLength: number,
) => Stream.Stream<Match, E, R>;

/**
 * One pass's nullifier lookups, each started at the earliest block the previous
 * one matched: a later lookup asks only for coins those matches created, and a
 * coin can be spent no earlier than the block that created it. Build one per pass.
 *
 * The first lookup starts at `resolvedThrough`, the block the previous pass
 * checked every coin through. Its spends up to that block are already in the
 * wallet, and the coins a pass newly finds were created after it. Started at
 * zero instead, a caught-up wallet re-reads every DUST spend on the chain that
 * shares a prefix with its unspent coin on every pass: about 15 GB a day at
 * the SDK's 5-second pass interval.
 */
export const resumingFromLastSpend = <Nullifiers, Match extends {readonly blockHeight: number}, E, R>(
  lookup: NullifierLookup<Nullifiers, Match, E, R>,
  resolvedThrough = 0,
): ((nullifiers: Nullifiers, toBlock: number | null, prefixLength: number) => Stream.Stream<Match, E, R>) => {
  let fromBlock = resolvedThrough;
  return (nullifiers, toBlock, prefixLength) =>
    Stream.suspend(() => {
      let earliest: number | undefined;
      return lookup(nullifiers, fromBlock, toBlock, prefixLength).pipe(
        Stream.tap((match) =>
          Effect.sync(() => {
            earliest = Math.min(earliest ?? match.blockHeight, match.blockHeight);
            fromBlock = earliest;
          }),
        ),
      );
    });
};

/** A nullifier as the indexer encodes it: 32 bytes, little-endian, hex. */
export const nullifierLeHex = (nullifier: bigint): string =>
  Array.from({length: 32}, (_, i) =>
    Number((nullifier >> BigInt(8 * i)) & 0xffn)
      .toString(16)
      .padStart(2, '0'),
  ).join('');
