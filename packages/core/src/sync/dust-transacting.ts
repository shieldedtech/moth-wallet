// A DUST fee-balancing loop that terminates, replacing the wallet SDK's.
//
// The SDK's `computeBalancingRecipe` (wallet-sdk-dust-wallet, Transacting.js)
// re-selects coins until the fee of the resulting transaction is covered, but
// has no progress check, and seeds its first pass with a negative imbalance
// while seeding every later pass with a positive fee. The balancer reads a
// positive seed as a surplus, adds an output and selects nothing, so any wallet
// whose first pass under-covers its own fee spins forever — each pass building
// and proof-erasing a WASM transaction on the calling thread until the process
// dies. See docs/upstream-issues/dust-fee-balancing-nontermination.md.
//
// This module keeps the SDK's fee arithmetic (`dryRunFee`, `calculateFee` — the
// WASM parts) and replaces only the control flow: each pass covers the current
// deficit from coins not yet chosen, so every pass either converges or adds a
// coin from a finite pool. Termination is a counting argument, not a timeout.
//
// wallet-sdk 2.0.0-rc.1 fixed that loop upstream in every dust variant. The
// replacement stays because it is where each pass is reported (`onPass`, read
// by the fee log); each variant — V1 (ledger-v8, below `forks.v9`), V2
// (ledger-v9, from it) and V3 (ledger-v10, from `forks.v10`) — gets it through
// its builder's documented `withTransacting` seam in `TerminatingDustWallet`. The coupling is to each
// variant's exported implementation class and three of its public methods;
// dust-transacting.test.ts pins those so a version bump fails loudly rather
// than silently reverting to the SDK loop.

import {Effect, Either, Layer, Stream} from 'effect';
import type * as ledger from '@midnightntwrk/ledger-v8';
import * as ledgerV9 from '@midnightntwrk/wallet-sdk/ledger/v9';
import * as ledgerV10 from '@midnightntwrk/wallet-sdk/ledger/v10';
import {
  Transacting,
  WalletError,
  V1Builder,
  type CoinsAndBalances,
  type CoreWallet,
  type Dust,
  type SyncService as V1SyncService,
} from '@midnightntwrk/wallet-sdk/dust/v1';
import * as V2 from '@midnightntwrk/wallet-sdk/dust/v2';
import * as V3 from '@midnightntwrk/wallet-sdk/dust/v3';
import {
  CustomForkingDustWallet,
  dustVariantConfigurations,
  dustWalletProbes,
  type DustWallet,
  type ForkingDustWallet,
  type ForkingDustWalletClass,
} from '@midnightntwrk/wallet-sdk/dust';
import {DustNullifierTransactions} from '@midnightntwrk/wallet-sdk/indexer-client';
import {
  getBalanceRecipe,
  Imbalances,
  InsufficientFundsError as BalancingInsufficientFundsError,
} from '@midnightntwrk/wallet-sdk/capabilities/balancer';
import {largestDustCoinFirst} from './dust-coin-selection.js';
import {nullifierLeHex, resumingFromLastSpend} from './dust-nullifier-walk.js';
import type {DustPassPosition} from './progress.js';

/** The smallest coin shape the loop needs; the SDK's `CoinWithValue<Dust>` satisfies it. */
export interface FeeCoin {
  readonly value: bigint;
  readonly token: {readonly nonce: unknown};
}

/** One pass of the loop, reported to `onPass` for diagnostics and tests. */
export interface DustFeePass {
  /** Which selector this pass ran under; see `balanceDustFee` on why there can be two. */
  readonly selector: 'configured' | 'largest-first-fallback';
  readonly pass: number;
  /** What the pass set out to cover: the fee target minus what was already selected. */
  readonly deficit: bigint;
  readonly added: number;
  readonly inputs: number;
  readonly coverage: bigint;
  /** The fee of the transaction as it stands after this pass's inputs were added. */
  readonly fee: bigint;
  readonly converged: boolean;
}

export interface BalanceDustFeeArgs<C extends FeeCoin> {
  readonly coins: ReadonlyArray<C>;
  /**
   * The transaction's dust imbalance at its base fee, in the ledger's sign
   * convention: negative is a deficit the wallet must cover. This is what the
   * SDK computes from `Transaction.imbalances` and seeds its first pass with.
   */
  readonly initialImbalance: bigint;
  /** The fee the transaction would carry with these dust inputs attached. */
  readonly feeFor: (inputs: ReadonlyArray<C>) => bigint;
  readonly coinSelection: CoinsAndBalances.CoinSelection;
  readonly onPass?: (pass: DustFeePass) => void;
}

export interface BalancedDustFee<C extends FeeCoin> {
  readonly fee: bigint;
  readonly inputs: ReadonlyArray<C>;
}

const sumValues = (coins: ReadonlyArray<FeeCoin>): bigint => coins.reduce((sum, coin) => sum + coin.value, 0n);

/**
 * Select dust inputs until they cover the fee of the transaction they produce.
 *
 * Each pass hands the balancer only the outstanding deficit, as a deficit, over
 * the coins not yet selected, then re-prices the transaction with everything
 * selected so far. Adding inputs can only raise the fee, so a pass that does not
 * converge has strictly increased the fee and strictly grown the input set;
 * with a finite pool that bounds the passes by the number of coins. Running out
 * of coins surfaces as the balancer's own `InsufficientFundsError`.
 *
 * Runs the configured selector first and, only if that ends in insufficient
 * funds and the configured selector is not already largest-first, retries
 * largest-first — see the note inside on why the additive loop is complete only
 * from the top.
 *
 * WASM-free: `feeFor` is injected, so tests drive this with an analytic fee
 * model and the wallet drives it with the SDK's `dryRunFee`.
 */
export function balanceDustFee<C extends FeeCoin>(args: BalanceDustFeeArgs<C>): BalancedDustFee<C> {
  const {coins, initialImbalance, feeFor, coinSelection, onPass} = args;

  // A non-negative imbalance means the transaction already carries enough dust
  // of its own. Nothing to select; report the fee it will actually pay.
  if (initialImbalance >= 0n) {
    return {fee: feeFor([]), inputs: []};
  }

  // Adding a coin raises the fee by a fixed amount, so the loop is complete —
  // finds a covering set whenever one exists — only when it takes coins from
  // the top: the k largest coins dominate every other k-subset. Under a
  // smallest-first selector it can end with the wallet's biggest coins unused
  // and report insufficient funds where the biggest coin alone would have paid
  // (seen on a devnet wallet holding 6.4e13 and 9.7e14 against a 7.3e14 fee).
  // The configured selector still runs first so a wallet's preference is
  // honoured whenever it works; largest-first is only the safety net.
  try {
    return attemptBalance(coins, initialImbalance, feeFor, coinSelection, 'configured', onPass);
  } catch (err) {
    if (!(err instanceof BalancingInsufficientFundsError)) throw err;
    // Nothing to retry when the configured selector already is largest-first —
    // which is what wallet-sync.ts wires, so this is the common case. A second
    // attempt would select the same coins in the same order, re-run `dryRunFee`
    // once per pass for the same answer, and report every pass twice.
    if (coinSelection === largestDustCoinFirst) throw err;
    return attemptBalance(coins, initialImbalance, feeFor, largestDustCoinFirst, 'largest-first-fallback', onPass);
  }
}

function attemptBalance<C extends FeeCoin>(
  coins: ReadonlyArray<C>,
  initialImbalance: bigint,
  feeFor: (inputs: ReadonlyArray<C>) => bigint,
  coinSelection: CoinsAndBalances.CoinSelection,
  selector: DustFeePass['selector'],
  onPass: ((pass: DustFeePass) => void) | undefined,
): BalancedDustFee<C> {
  const inputs: C[] = [];
  let remaining: ReadonlyArray<C> = coins;
  let fee = -initialImbalance;
  // Every non-converging pass consumes at least one coin, so this cannot be
  // reached; it turns a broken invariant into an error instead of a hang.
  const maxPasses = coins.length + 1;

  for (let pass = 1; pass <= maxPasses; pass++) {
    const deficit = fee - sumValues(inputs);
    if (deficit <= 0n) {
      return {fee, inputs};
    }

    const recipe = getBalanceRecipe({
      coins: remaining.map((coin) => ({type: 'dust', value: coin.value, token: coin.token})),
      initialImbalances: Imbalances.fromEntry('dust', -deficit),
      feeTokenType: 'dust',
      coinSelection,
      transactionCostModel: {inputFeeOverhead: 0n, outputFeeOverhead: 0n},
      createOutput: (coin) => coin,
      isCoinEqual: (a, b) => a.token.nonce === b.token.nonce,
    });
    // The balancer throws when the pool cannot cover the deficit, so an empty
    // selection here would be a selector returning nothing on a non-empty pool.
    // Either way there is no path to convergence.
    if (recipe.inputs.length === 0) {
      throw new BalancingInsufficientFundsError('dust');
    }

    const chosen = new Set(recipe.inputs.map((input) => input.token.nonce));
    for (const coin of remaining) {
      if (chosen.has(coin.token.nonce)) inputs.push(coin);
    }
    remaining = remaining.filter((coin) => !chosen.has(coin.token.nonce));

    const coverage = sumValues(inputs);
    const newFee = feeFor(inputs);
    const converged = newFee <= coverage;
    onPass?.({selector, pass, deficit, added: recipe.inputs.length, inputs: inputs.length, coverage, fee: newFee, converged});
    if (converged) {
      return {fee: newFee, inputs};
    }
    fee = newFee;
  }

  throw new Error(`DUST fee balancing did not converge after ${maxPasses} passes`);
}

/**
 * Mirror of the SDK's module-private helper: each input pays as much of the fee
 * as it can, in selection order, so the last input pays only the remainder.
 */
export function distributeFeeAcrossInputs<C extends FeeCoin>(inputs: ReadonlyArray<C>, fee: bigint): C[] {
  let remaining = fee;
  return inputs.map((input) => {
    const deduction = remaining >= input.value ? input.value : remaining;
    remaining -= deduction;
    return {...input, value: deduction};
  });
}

/** A transaction as far as its dust imbalance goes; every ledger's satisfies it. */
interface Imbalanced {
  imbalances(segment: number, fee: bigint): Map<{readonly tag: string}, bigint>;
}

/** Mirror of the SDK's static `feeImbalance`: the dust entry of the transaction's imbalances at `totalFee`. */
function dustImbalance(transaction: Imbalanced, totalFee: bigint): bigint {
  for (const [tokenType, imbalance] of transaction.imbalances(0, totalFee).entries()) {
    if (tokenType.tag === 'dust') return imbalance;
  }
  return 0n;
}

/** Each variant's own error classes, so callers see the types the SDK would have raised. */
interface VariantErrors<TInsufficient, TOther> {
  readonly InsufficientFundsError: new (args: {message: string; tokenType: string}) => TInsufficient;
  readonly OtherWalletError: new (args: {message: string; cause: unknown}) => TOther;
}

/**
 * The body of every variant's `computeBalancingRecipe` override: `balanceDustFee`
 * over the variant's own fee arithmetic, mapped onto the variant's error types.
 */
function terminatingRecipe<C extends FeeCoin, TTx extends Imbalanced, TInsufficient, TOther>(args: {
  readonly transactions: ReadonlyArray<TTx>;
  readonly calculateFee: (transaction: TTx) => bigint;
  readonly coins: () => ReadonlyArray<C>;
  readonly coinSelection: CoinsAndBalances.CoinSelection;
  readonly feeFor: (inputs: ReadonlyArray<C>) => bigint;
  readonly onPass: ((pass: DustFeePass) => void) | undefined;
  readonly errors: VariantErrors<TInsufficient, TOther>;
}): Either.Either<{fee: bigint; recipeInputs: C[]}, TInsufficient | TOther> {
  const {transactions, calculateFee, coins, coinSelection, feeFor, onPass, errors} = args;
  return Either.try({
    try: () => {
      const initialImbalance = transactions.reduce(
        (total, transaction) => total + dustImbalance(transaction, calculateFee(transaction)),
        0n,
      );
      const {fee, inputs} = balanceDustFee({coins: coins(), initialImbalance, coinSelection, feeFor, onPass});
      return {fee, recipeInputs: distributeFeeAcrossInputs(inputs, fee)};
    },
    // Same mapping as the SDK, so callers see the same error types they do today.
    catch: (err) =>
      err instanceof BalancingInsufficientFundsError
        ? new errors.InsufficientFundsError({message: err.message, tokenType: err.tokenType})
        : new errors.OtherWalletError({message: err instanceof Error ? err.message : 'Dust balancing failed', cause: err}),
  });
}

type Configuration = Transacting.DefaultTransactingConfiguration;
type Context = Transacting.DefaultTransactingContext;

/**
 * The V1 (ledger-v8) variant's transacting capability with `computeBalancingRecipe`
 * replaced by `balanceDustFee`. `estimateFee` and `balanceTransactions` both route
 * through that one method, so both the fee preview and the real spend take this path.
 */
export class TerminatingDustTransacting extends Transacting.TransactingCapabilityImplementation<ledger.FinalizedTransaction> {
  readonly #onPass: ((pass: DustFeePass) => void) | undefined;

  constructor(config: Configuration, getContext: () => Context, onPass?: (pass: DustFeePass) => void) {
    super(
      config.networkId,
      config.costParameters,
      () => getContext().coinSelection,
      () => getContext().coinsAndBalancesCapability,
      () => getContext().keysCapability,
    );
    this.#onPass = onPass;
  }

  override computeBalancingRecipe(
    secretKey: ledger.DustSecretKey,
    state: CoreWallet,
    transactions: ReadonlyArray<ledger.FinalizedTransaction | ledger.UnprovenTransaction>,
    ttl: Date,
    currentTime: Date,
    ledgerParams: ledger.LedgerParameters,
  ): Either.Either<
    {fee: bigint; recipeInputs: ReadonlyArray<CoinsAndBalances.CoinWithValue<Dust>>},
    WalletError.InsufficientFundsError | WalletError.OtherWalletError
  > {
    return terminatingRecipe({
      transactions,
      calculateFee: (transaction) => this.calculateFee(transaction, ledgerParams),
      coins: () => this.getCoins().getAvailableCoinsWithGeneratedDust(state, currentTime),
      coinSelection: this.getCoinSelection(),
      feeFor: (chosen) => this.dryRunFee(chosen, transactions, secretKey, state, ttl, currentTime, ledgerParams),
      onPass: this.#onPass,
      errors: WalletError,
    });
  }
}

type V2Configuration = V2.Transacting.DefaultTransactingConfiguration;
type V2Context = V2.Transacting.DefaultTransactingContext;

/** The same replacement for the V2 (ledger-v9) variant, over its own ledger's fee arithmetic. */
export class TerminatingDustTransactingV2 extends V2.Transacting.TransactingCapabilityImplementation<ledgerV9.FinalizedTransaction> {
  readonly #onPass: ((pass: DustFeePass) => void) | undefined;

  constructor(config: V2Configuration, getContext: () => V2Context, onPass?: (pass: DustFeePass) => void) {
    super(
      config.networkId,
      config.costParameters,
      () => getContext().coinSelection,
      () => getContext().coinsAndBalancesCapability,
      () => getContext().keysCapability,
    );
    this.#onPass = onPass;
  }

  override computeBalancingRecipe(
    secretKey: ledgerV9.DustSecretKey,
    state: V2.CoreWallet,
    transactions: ReadonlyArray<ledgerV9.FinalizedTransaction | ledgerV9.UnprovenTransaction>,
    ttl: Date,
    currentTime: Date,
    ledgerParams: ledgerV9.LedgerParameters,
  ): Either.Either<
    {fee: bigint; recipeInputs: ReadonlyArray<V2.CoinsAndBalances.CoinWithValue<V2.Dust>>},
    V2.WalletError.InsufficientFundsError | V2.WalletError.OtherWalletError
  > {
    return terminatingRecipe({
      transactions,
      calculateFee: (transaction) => this.calculateFee(transaction, ledgerParams),
      coins: () => this.getCoins().getAvailableCoinsWithGeneratedDust(state, currentTime),
      coinSelection: this.getCoinSelection(),
      feeFor: (chosen) => this.dryRunFee(chosen, transactions, secretKey, state, ttl, currentTime, ledgerParams),
      onPass: this.#onPass,
      errors: V2.WalletError,
    });
  }
}

type V3Configuration = V3.Transacting.DefaultTransactingConfiguration;
type V3Context = V3.Transacting.DefaultTransactingContext;

/** The same replacement for the V3 (ledger-v10) variant, over its own ledger's fee arithmetic. */
export class TerminatingDustTransactingV3 extends V3.Transacting.TransactingCapabilityImplementation<ledgerV10.FinalizedTransaction> {
  readonly #onPass: ((pass: DustFeePass) => void) | undefined;

  constructor(config: V3Configuration, getContext: () => V3Context, onPass?: (pass: DustFeePass) => void) {
    super(
      config.networkId,
      config.costParameters,
      () => getContext().coinSelection,
      () => getContext().coinsAndBalancesCapability,
      () => getContext().keysCapability,
    );
    this.#onPass = onPass;
  }

  override computeBalancingRecipe(
    secretKey: ledgerV10.DustSecretKey,
    state: V3.CoreWallet,
    transactions: ReadonlyArray<ledgerV10.FinalizedTransaction | ledgerV10.UnprovenTransaction>,
    ttl: Date,
    currentTime: Date,
    ledgerParams: ledgerV10.LedgerParameters,
  ): Either.Either<
    {fee: bigint; recipeInputs: ReadonlyArray<V3.CoinsAndBalances.CoinWithValue<V3.Dust>>},
    V3.WalletError.InsufficientFundsError | V3.WalletError.OtherWalletError
  > {
    return terminatingRecipe({
      transactions,
      calculateFee: (transaction) => this.calculateFee(transaction, ledgerParams),
      coins: () => this.getCoins().getAvailableCoinsWithGeneratedDust(state, currentTime),
      coinSelection: this.getCoinSelection(),
      feeFor: (chosen) => this.dryRunFee(chosen, transactions, secretKey, state, ttl, currentTime, ledgerParams),
      onPass: this.#onPass,
      errors: V3.WalletError,
    });
  }
}

/**
 * Factory in the shape `V1Builder.withTransacting` expects — the same shape as
 * the SDK's own `makeDefaultTransactingCapability`.
 */
export const terminatingDustTransacting =
  (options: {onPass?: (pass: DustFeePass) => void} = {}) =>
  (config: Configuration, getContext: () => Context): TerminatingDustTransacting =>
    new TerminatingDustTransacting(config, getContext, options.onPass);

/** Factory in the shape `V2Builder.withTransacting` expects. */
export const terminatingDustTransactingV2 =
  (options: {onPass?: (pass: DustFeePass) => void} = {}) =>
  (config: V2Configuration, getContext: () => V2Context): TerminatingDustTransactingV2 =>
    new TerminatingDustTransactingV2(config, getContext, options.onPass);

/** Factory in the shape `V3Builder.withTransacting` expects. */
export const terminatingDustTransactingV3 =
  (options: {onPass?: (pass: DustFeePass) => void} = {}) =>
  (config: V3Configuration, getContext: () => V3Context): TerminatingDustTransactingV3 =>
    new TerminatingDustTransactingV3(config, getContext, options.onPass);

type ProjectionsSyncConfiguration = Parameters<typeof V2.SyncService.makeEventLessSyncService>[0];
type V3ProjectionsSyncConfiguration = Parameters<typeof V3.SyncService.makeEventLessSyncService>[0];

/** The SDK's own default for `anonymityLevel`, which `doEventlessSync` takes as an argument. */
const DEFAULT_ANONYMITY_LEVEL = 7;

/**
 * The block a projections snapshot is resolved through: the one its pass reached, or none for a snapshot
 * another sync wrote.
 */
const resolvedThrough = (state: {readonly syncKind?: string; readonly progress: {readonly highestIndex: bigint}}): number =>
  state.syncKind === 'projections' ? Number(state.progress.highestIndex) : 0;

/**
 * A pass's nullifier lookup, reporting how far the pass has got and failing with the variant's own sync error.
 * Ledger-free, so the V2 and V3 projections services share it.
 */
const nullifierLookup =
  <E>(resolved: number, onPosition: ((position: DustPassPosition) => void) | undefined, syncError: (cause: unknown) => E) =>
  (nullifiers: ReadonlyArray<bigint>, fromBlock: number, toBlock: number | null, prefixLength: number) => {
    const wanted = new Set(nullifiers.map(nullifierLeHex));
    if (toBlock !== null) onPosition?.({resolvedThrough: Math.max(resolved, fromBlock), tip: toBlock});
    return DustNullifierTransactions.run({
      nullifierLeBytesPrefixes: [...new Set([...wanted].map((hex) => hex.substring(0, prefixLength)))],
      fromBlock,
      toBlock,
    }).pipe(
      Stream.map(({dustNullifierTransactions}) => dustNullifierTransactions),
      Stream.filter(({nullifierLeBytes}) => wanted.has(nullifierLeBytes)),
      Stream.mapError(syncError),
    );
  };

/**
 * The SDK's projections sync service, with each pass's nullifier lookups
 * started where the previous pass finished, then resumed from the previous
 * lookup's earliest match, instead of from block zero. Unbounded, a pass costs
 * one whole-chain lookup per spend the wallet ever made, and a caught-up
 * wallet repeats one every pass.
 *
 * `onPosition` hears how far each pass has got, which the wallet state cannot
 * say: a pass applies nothing to it until it ends.
 */
export const makeProjectionsSyncService = (
  configuration: ProjectionsSyncConfiguration,
  onPosition?: (position: DustPassPosition) => void,
): ReturnType<typeof V2.SyncService.makeEventLessSyncService> => {
  const indexer = V2.SyncService.makeIndexerSyncService(configuration);
  return {
    ...V2.SyncService.makeEventLessSyncService(configuration),
    updates: (state, secretKey) => {
      const resolved = resolvedThrough(state);
      const lookup = nullifierLookup(
        resolved,
        onPosition,
        (cause) => new V2.WalletError.SyncWalletError({message: 'DUST nullifier lookup failed', cause}),
      );
      const blockData: typeof indexer.blockData = (height) =>
        indexer.blockData(height).pipe(
          Effect.tap((block) =>
            Effect.sync(() => {
              if (height === undefined) onPosition?.({resolvedThrough: resolved, tip: block.height});
            }),
          ),
        );
      return V2.SyncService.doEventlessSync(
        state,
        secretKey,
        configuration.anonymityLevel ?? DEFAULT_ANONYMITY_LEVEL,
        {...indexer, blockData, subscribeDustNullifierTransactions: resumingFromLastSpend(lookup, resolved)},
        configuration.ledgerParametersCodecs,
      ).pipe(Stream.provideSomeLayer(Layer.merge(indexer.connectionLayer(), indexer.queryClient())));
    },
  };
};

/** `makeProjectionsSyncService` for the V3 (ledger-v10) variant. */
export const makeProjectionsSyncServiceV3 = (
  configuration: V3ProjectionsSyncConfiguration,
  onPosition?: (position: DustPassPosition) => void,
): ReturnType<typeof V3.SyncService.makeEventLessSyncService> => {
  const indexer = V3.SyncService.makeIndexerSyncService(configuration);
  return {
    ...V3.SyncService.makeEventLessSyncService(configuration),
    updates: (state, secretKey) => {
      const resolved = resolvedThrough(state);
      const lookup = nullifierLookup(
        resolved,
        onPosition,
        (cause) => new V3.WalletError.SyncWalletError({message: 'DUST nullifier lookup failed', cause}),
      );
      const blockData: typeof indexer.blockData = (height) =>
        indexer.blockData(height).pipe(
          Effect.tap((block) =>
            Effect.sync(() => {
              if (height === undefined) onPosition?.({resolvedThrough: resolved, tip: block.height});
            }),
          ),
        );
      return V3.SyncService.doEventlessSync(
        state,
        secretKey,
        configuration.anonymityLevel ?? DEFAULT_ANONYMITY_LEVEL,
        {...indexer, blockData, subscribeDustNullifierTransactions: resumingFromLastSpend(lookup, resolved)},
        configuration.ledgerParametersCodecs,
      ).pipe(Stream.provideSomeLayer(Layer.merge(indexer.connectionLayer(), indexer.queryClient())));
    },
  };
};

/** The sync updates of the DUST wallet moth runs: event replay below `forks.v9`, projections from it. */
type MothDustSyncUpdates = Readonly<{
  v1: V1SyncService.WalletSyncUpdate;
  v2: V2.SyncService.DustProjectionsUpdate;
  v3: V3.SyncService.DustProjectionsUpdate;
}>;

/** The DUST wallet moth runs. */
export type MothDustWallet = ForkingDustWallet<MothDustSyncUpdates>;

type MothDustWalletClass = ForkingDustWalletClass<MothDustSyncUpdates, Parameters<typeof DustWallet>[0]>;

/**
 * The SDK's `DustWallet(configuration)` with every variant's fee balancing fixed:
 * the same three builders, per-variant configuration, migrations and probes,
 * plus largest-first coin selection and the terminating loop on each, which
 * reports every fee-balancing pass to `options.onPass`.
 * `DustWallet` takes no builder options, so this rebuilds it through the SDK's
 * `CustomForkingDustWallet`.
 *
 * From `forks.v9` the wallet syncs from the indexer's DUST projections rather
 * than replaying every DUST ledger event, so its sync scales with the wallet's
 * own activity instead of the chain's length. Ledger-v8 has no projections
 * path, so below the fork it replays events as the SDK's own wallet does.
 */
export function TerminatingDustWallet(
  configuration: Parameters<typeof DustWallet>[0],
  options: {onPass?: (pass: DustFeePass) => void; onProjectionsPosition?: (position: DustPassPosition) => void} = {},
): MothDustWalletClass {
  const {v1, v2, v3, migration} = dustVariantConfigurations(configuration);
  return CustomForkingDustWallet(
    {...configuration, ...dustWalletProbes(configuration, V2.SyncService.findDustTimelineStart)},
    {
      v1: {
        builder: new V1Builder()
          .withDefaults()
          .withCoinSelection(() => largestDustCoinFirst)
          .withTransacting(terminatingDustTransacting(options)),
        configuration: v1,
      },
      v2: {
        builder: new V2.V2Builder()
          .withDefaults()
          .withSync(
            (variant: ProjectionsSyncConfiguration) => makeProjectionsSyncService(variant, options.onProjectionsPosition),
            V2.SyncService.makeEventLessSyncCapability,
          )
          // `withSync` drops the key derivation a seed start needs, so restate it.
          .withStartAuxDefaults()
          .withMigration(migration)
          .withCoinSelection(() => largestDustCoinFirst)
          .withTransacting(terminatingDustTransactingV2(options)),
        configuration: v2,
      },
      v3: {
        builder: new V3.V3Builder()
          .withDefaults()
          .withSync(
            (variant: V3ProjectionsSyncConfiguration) => makeProjectionsSyncServiceV3(variant, options.onProjectionsPosition),
            V3.SyncService.makeEventLessSyncCapability,
          )
          .withStartAuxDefaults()
          .withMigration(() => V3.Migration.makeCrossLedgerMigration())
          .withCoinSelection(() => largestDustCoinFirst)
          .withTransacting(terminatingDustTransactingV3(options)),
        configuration: v3,
      },
    },
  );
}
