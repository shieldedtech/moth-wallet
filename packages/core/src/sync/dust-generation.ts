// DUST generation summary: how much DUST the wallet can hold, backed by which
// NIGHT, and when it fills — plus the spendable balance a booked fee hides.
//
// WASM-free on purpose, like progress.ts: wallet-sync.ts reads plain values off
// the facade state and hands them here, so the arithmetic is unit-testable
// without loading the ledger.

export interface DustGeneration {
  balance: bigint;
  designated: bigint;
  ratePerDay: bigint;
  limit: bigint;
  fillTime: Date;
  numUtxos: number;
  /** True when NIGHT held by this wallet is registered. DUST generated to the
   *  wallet from elsewhere does not count: nothing here can deregister it. */
  registered: boolean;
  /** Share of `limit` backed by this wallet's registered NIGHT. */
  walletLimit: bigint;
  /** Share of `limit` generated to this wallet's DUST address by NIGHT it does
   *  not hold: cNIGHT registered on Cardano, or another wallet naming it as
   *  receiver. Always `limit - walletLimit`. */
  externalLimit: bigint;
  /** NIGHT (raw STAR) actually registered for generation — the sum of the
   *  registered UTXOs. Balance beyond this contributes no DUST capacity until
   *  it, too, is registered. */
  registeredNight: bigint;
  /** Creation time of the newest registered NIGHT UTXO, or null when none.
   *  Lets callers distinguish "generation records still settling" (recent)
   *  from a stale local dust view (old UTXOs with no records). */
  newestRegisteredAt: Date | null;
}

/** A NIGHT UTXO registered for DUST generation, as the unshielded sub-wallet reports it. */
export interface RegisteredNightUtxo {
  value: bigint;
  /** Creation time, or null when the SDK reported none. */
  ctime: Date | null;
}

/** A DUST coin as the dust sub-wallet reports it, available or booked as a spend. */
export interface DustCoinSnapshot {
  /** Ceiling this coin generates toward: its backing NIGHT times the DUST ratio. */
  maxCap: bigint;
  /** Set once the backing NIGHT UTXO was spent: the coin only decays from then on. */
  dtime: Date | null;
  /** DUST the coin holds now. At `maxCap` the coin generates nothing more.
   *  Omitted when unknown, which reads as still filling. */
  generatedNow?: bigint;
}

export interface DustGenerationParams {
  nightDustRatio: bigint;
  generationDecayRate: bigint;
  timeToCapSeconds: bigint;
}

export interface DustGenerationInput {
  /** Spendable DUST right now, booked fee inputs included (see spendableDust). */
  balance: bigint;
  registeredNight: ReadonlyArray<RegisteredNightUtxo>;
  dustCoins: ReadonlyArray<DustCoinSnapshot>;
  params: DustGenerationParams;
  now: Date;
}

/** How a wallet's DUST cap divides between its own NIGHT and NIGHT held elsewhere. */
export interface DustGenerationSources {
  /** Null when the wallet holds no NIGHT and none of the cap is its own. */
  wallet: {cap: bigint; held: bigint; registered: bigint} | null;
  /** `backing` is the NIGHT outside the wallet that generates `cap`. */
  external: {cap: bigint; backing: bigint};
}

/**
 * NIGHT of the wallet's own whose generation records exist. `designated` counts
 * every generating coin, so anything past the registered NIGHT is generated
 * from elsewhere.
 */
export function walletGeneratingNight(generation: Pick<DustGeneration, 'designated' | 'registeredNight'>): bigint {
  return generation.designated < generation.registeredNight ? generation.designated : generation.registeredNight;
}

/**
 * The per-source split of the cap, or null when all of it is the wallet's own.
 * `heldNight` is the wallet's whole unshielded NIGHT balance, registered or not.
 */
export function dustGenerationSources(generation: DustGeneration, heldNight: bigint): DustGenerationSources | null {
  if (generation.externalLimit <= 0n) return null;
  return {
    wallet:
      heldNight > 0n || generation.walletLimit > 0n
        ? {cap: generation.walletLimit, held: heldNight, registered: generation.registeredNight}
        : null,
    external: {cap: generation.externalLimit, backing: generation.designated - walletGeneratingNight(generation)},
  };
}

const sum = (values: ReadonlyArray<bigint>): bigint => values.reduce((total, v) => total + v, 0n);

const latest = (dates: ReadonlyArray<Date | null>): Date | null =>
  dates.reduce<Date | null>((newest, d) => (d && (!newest || d > newest) ? d : newest), null);

/**
 * The DUST the wallet can actually spend, counting the coins booked as fee
 * inputs of a transaction still in flight.
 *
 * Paying a fee moves the WHOLE coin out of the ledger's spendable set until the
 * transaction lands, and the change only arrives with the chain event. Leaving
 * those coins out drops the displayed balance by the size of the coin rather
 * than the size of the fee — with largest-coin-first selection, the largest
 * drop available. The booked list only ever holds coins this wallet spent, so
 * this cannot over-count a receipt; it overstates by the fee itself, which the
 * change corrects within a block.
 */
export function spendableDust(available: bigint, bookedCoins: ReadonlyArray<{generatedNow: bigint}>): bigint {
  return available + sum(bookedCoins.map((c) => c.generatedNow));
}

/**
 * Seconds for a coin to reach its cap, or null when it never will.
 *
 * Exported because every surface that shows a coin's own countdown needs it:
 * the SDK's `maxCapReachedAt` is the coin's creation time plus the whole
 * time-to-cap however full the coin already is, and a spend resets that
 * creation time, so it overstates the wait after every send.
 */
export function secondsUntilFull(coin: {maxCap: bigint; generatedNow: bigint; rate: bigint}): bigint | null {
  const remaining = coin.maxCap - coin.generatedNow;
  if (remaining <= 0n) return 0n;
  if (coin.rate <= 0n) return null;
  // Round up: a partial second still has to elapse.
  return (remaining + coin.rate - 1n) / coin.rate;
}

/**
 * Summarise DUST generation from the registered NIGHT UTXOs and the DUST coins
 * the local dust view knows of.
 *
 * The cap is what registered NIGHT backs, in this wallet or outside it. The dust
 * sub-wallet's coins are not a stable source for the wallet's own share: a spent coin leaves `availableCoins` the moment a
 * transaction is submitted, a coin whose backing NIGHT was spent keeps its full
 * `maxCap` while it decays, and the dust and unshielded sub-wallets apply the
 * same transaction at different moments. Callers pass the NIGHT UTXOs booked as
 * inputs of an in-flight transaction along with the available ones, as the
 * displayed NIGHT balance does, so a submission leaves the cap where it was
 * until the transaction lands.
 *
 * The fill time answers the meter's own question: when does the bar read full,
 * at the rate the whole registered balance generates. Never the SDK's
 * `maxCapReachedAt`, which is `ctime` plus the full time-to-cap whatever the
 * coin already holds, and which every spend resets. Nor the slowest individual
 * coin: NIGHT arriving in a wallet starts its own coin low, and a wallet that
 * is topped up now and then would read "about 7 days" forever while its meter
 * sat near full. Both readings told a wallet at 39% to wait the seven days of
 * a standing start.
 */
export function summarizeDustGeneration({
  balance,
  registeredNight,
  dustCoins,
  params,
  now,
}: DustGenerationInput): DustGeneration {
  const registeredNightValue = sum(registeredNight.map((u) => u.value));
  // Decaying coins generate nothing, so they back no capacity.
  const generating = dustCoins.filter((c) => c.dtime === null && c.maxCap > 0n);
  const recordedCap = sum(generating.map((c) => c.maxCap));
  const nightCap = registeredNightValue * params.nightDustRatio;
  // Either sub-wallet may be the first to learn of new NIGHT, so take the
  // larger reading — never a double count, and never zero while one of them
  // still knows the backing NIGHT.
  const limit = nightCap > recordedCap ? nightCap : recordedCap;
  // Generating coins beyond what the wallet's own NIGHT can back are generated
  // to it from outside. Until the records of a new registration arrive this
  // understates the outside share by that registration's cap.
  const externalLimit = limit - nightCap;
  const ratio = params.nightDustRatio;
  const backing = ratio > 0n ? limit / ratio : 0n;

  // Time for the meter to read full, taken from the meter itself: every
  // registered STAR generates at the same rate, so what is left to wait is the
  // fraction of the climb still ahead.
  //
  // A coin already at its cap generates nothing, so only the rest of the
  // capacity is climbing. Counting it too told a wallet with one full coin and
  // one new one to wait a fraction of the time the new coin needs.
  const remaining = limit > balance ? limit - balance : 0n;
  const fullCap = sum(
    generating.filter((c) => c.generatedNow !== undefined && c.generatedNow >= c.maxCap).map((c) => c.maxCap),
  );
  const filling = limit > fullCap ? limit - fullCap : limit;
  const secondsLeft = limit > 0n ? (remaining * params.timeToCapSeconds + filling - 1n) / filling : null;

  return {
    balance,
    designated: ratio > 0n ? recordedCap / ratio : 0n,
    ratePerDay: backing * params.generationDecayRate * 86_400n,
    limit,
    fillTime: secondsLeft === null ? new Date(0) : new Date(now.getTime() + Number(secondsLeft) * 1000),
    numUtxos: generating.length,
    registered: registeredNight.length > 0,
    walletLimit: nightCap,
    externalLimit,
    registeredNight: registeredNightValue,
    newestRegisteredAt: latest(registeredNight.map((u) => u.ctime)),
  };
}
