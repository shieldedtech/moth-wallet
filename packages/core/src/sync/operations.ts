// Wallet operations via WalletFacade — send, designate, dedesignate.
// Architecture follows mn-tui's wallet.ts pattern. See NOTICE for attribution.

import * as Rx from 'rxjs';
import type {FinalizedTx, UnprovenTx} from '@midnightntwrk/wallet-sdk';
import {
  MidnightBech32m,
  ShieldedAddress,
  UnshieldedAddress,
  DustAddress,
} from '@midnightntwrk/wallet-sdk/address-format';
import {createKeystore, type UnshieldedKeystore} from '@midnightntwrk/wallet-sdk/unshielded';
import type {
  WalletFacade,
  UtxoWithMeta,
  CombinedTokenTransfer,
  TokenTransfer,
  CombinedSwapInputs,
  CombinedSwapOutputs,
  FinalizedTransactionRecipe,
  UnboundTransactionRecipe,
} from '@midnightntwrk/wallet-sdk/facade';
import {HDWallet, Roles} from '@midnightntwrk/wallet-sdk/hd';
import {classifySubmissionFailure} from '@midnightntwrk/wallet-sdk/capabilities/submission';
import type {NetworkConfig} from '../types/network.js';
import {NIGHT_TOKEN_ID} from './wallet-sync.js';
import {transactionHashOf} from './ledger-routing.js';
import {
  estimateRegistrationAffordability,
  DustRegistrationNotYetError,
  type DustRegistrationEstimate,
} from './dust-registration-estimate.js';
import {errorChainMessage, isDustShortfall, TransactionSubmissionError} from '../types/errors.js';

// Re-exported from the module that throws it, so a consumer importing the
// registration API by subpath (packages/browser does) gets the error type it has
// to catch from the same place — without also reaching for the estimate module.
export {DustRegistrationNotYetError, type DustRegistrationEstimate};

/**
 * The proven, signed, ready-to-submit transaction produced by the facade: a
 * handle stamped with the protocol version that authored it, so it can be
 * carried around without naming a ledger version. `serialize()` gives the bytes;
 * see transactionHashOf for the hash.
 */
export type FinalizedTransaction = FinalizedTx;

type Recipe = Parameters<WalletFacade['finalizeRecipe']>[0];
type SignSegment = Parameters<WalletFacade['signRecipe']>[1];

/**
 * Sign (when given a signer) and prove a recipe, releasing its coins if either step fails.
 *
 * Building a recipe books the wallet's inputs, the fee's DUST included, and only inclusion
 * or a revert releases them. A recipe whose proof fails is never submitted, so without the
 * revert its coins stayed booked, were saved with the sync cache, and every later send
 * waited on a transaction that would never confirm.
 */
export async function proveRecipe(facade: WalletFacade, recipe: Recipe, sign?: SignSegment): Promise<FinalizedTransaction> {
  try {
    const signed = sign ? await facade.signRecipe(recipe, sign) : recipe;
    return await facade.finalizeRecipe(signed);
  } catch (error) {
    // The proving error is what the caller needs; a failed release must not replace it.
    await facade.revert(recipe, 'not proved').catch(() => undefined);
    throw error;
  }
}

/** An unproven transaction handle. */
export type UnprovenTransaction = UnprovenTx;

// Not exported by wallet-sdk-facade, so derived from the method that takes it.
export type TokenKindsToBalance = NonNullable<
  Parameters<WalletFacade['balanceFinalizedTransaction']>[1]['tokenKindsToBalance']
>;

export {
  transactionHashOf,
  activeProtocolVersion,
  protocolStatus,
  type ProtocolStatus,
  type LedgerVersion,
} from './ledger-routing.js';

/** The wallet's schnorr signing keystore over its unshielded seed. */
function unshieldedKeystore(keys: WalletKeys, networkId: string): UnshieldedKeystore {
  return createKeystore({kind: 'schnorr', secret: keys.unshielded}, networkId);
}

export type TxStage = 'building' | 'proving' | 'submitting';

export interface SendRequest {
  type: 'shielded' | 'unshielded';
  tokenId: string;
  amount: bigint;
  to: string;
}

// Multi-output transfer builder (kept from main): groups requests by kind so a
// single transaction can carry several tokens/recipients — the extension's
// batch send and the CLI both rely on it.
function combinedTransfers(
  networkId: string,
  requests: SendRequest[]
): CombinedTokenTransfer[] {
  const grouped = new Map<'shielded' | 'unshielded', TokenTransfer<ShieldedAddress | UnshieldedAddress>[]>();
  for (const req of requests) {
    const parsed = MidnightBech32m.parse(req.to);
    const receiverAddress =
      req.type === 'unshielded'
        ? parsed.decode(UnshieldedAddress, networkId)
        : parsed.decode(ShieldedAddress, networkId);
    const outputs = grouped.get(req.type) ?? [];
    outputs.push({type: req.tokenId, amount: req.amount, receiverAddress});
    grouped.set(req.type, outputs);
  }

  // The map already pairs each kind with same-kind outputs; the cast collapses
  // the inferred shape onto the SDK's discriminated CombinedTokenTransfer union.
  return [...grouped.entries()].map(([type, outputs]) => ({type, outputs})) as CombinedTokenTransfer[];
}

/** An input the wallet offers into a swap intent (no recipient — it's spent). */
export interface SwapInput {
  type: 'shielded' | 'unshielded';
  tokenId: string;
  amount: bigint;
}

// WalletKeys lives in types/wallet.ts so UnlockedWallet can reference it without
// a cross-module import. Re-exported here for paths that historically imported
// it from sync/operations.
export type {WalletKeys} from '../types/wallet.js';
import type {WalletKeys} from '../types/wallet.js';

/**
 * Derive the per-role seed bundle from a hex master seed. Option A key model
 * (D-KM-3): callers derive once at unlock and discard the master seed
 * immediately — the bundle holds everything the write paths need, so the seed
 * is never threaded through the daemon or the extension messaging layers.
 *
 * Same derivation as the SDK's `WalletSeeds.fromMasterSeed`: account 0, index 0,
 * roles 0 (unshielded), 2 (DUST) and 3 (shielded).
 */
export function deriveWalletKeys(seedHex: string): WalletKeys {
  const hdWallet = HDWallet.fromSeed(Buffer.from(seedHex, 'hex'));
  if (hdWallet.type !== 'seedOk') throw new Error('Invalid seed');
  const result = hdWallet.hdWallet
    .selectAccount(0)
    .selectRoles([Roles.Zswap, Roles.NightExternal, Roles.Dust] as const)
    .deriveKeysAt(0);
  if (result.type !== 'keysDerived') throw new Error('Key derivation failed');
  hdWallet.hdWallet.clear();

  return {
    shielded: result.keys[Roles.Zswap],
    unshielded: result.keys[Roles.NightExternal],
    dust: result.keys[Roles.Dust],
  };
}

// Legacy private alias — internal callers that predate deriveWalletKeys.
function deriveKeysFromSeed(seedHex: string): WalletKeys {
  return deriveWalletKeys(seedHex);
}

/**
 * Substrate tx-pool rejects a transaction whose hash is already in the pool
 * with error 1013 "Transaction Already Imported". Because a finalized tx has a
 * fixed hash, this fires whenever we resubmit identical bytes — which means the
 * transaction already reached the node, so it should be treated as success.
 *
 * Matched against the whole cause chain: the SDK hands us its own fixed
 * wrapper message, never the node's, so `e.message` alone never says 1013.
 */
function isAlreadyImported(e: unknown): boolean {
  const msg = errorChainMessage(e);
  return msg.includes('1013') || /already imported/i.test(msg);
}

/**
 * A connection-level failure where the transaction likely never reached the
 * node — the only case worth resending. A node that evaluated the transaction
 * and rejected it (bad proof, insufficient funds, low priority, …) returns a
 * deterministic verdict; resending the identical bytes only makes the user
 * wait for the same answer, so those rejections must surface immediately.
 *
 * Also matched against the whole chain — and this is the direction that costs
 * a user something when it is missed. A submission the relay never delivered
 * arrives wearing the same "Transaction submission error" as a rejection, so
 * reading only `e.message` classified every dropped connection as the node's
 * final answer and skipped the one retry that would have landed it.
 */
function isTransient(e: unknown): boolean {
  const msg = errorChainMessage(e);
  // `not connect` rather than `not connected`: the relay's own failure to
  // come up is worded "Could not connect within specified time range (5s)",
  // which the narrower spelling missed even though nothing was ever sent.
  return /disconnect|not connect|connection|websocket|socket hang up|time\s?d?\s?out|timeout|ECONN|ENOTFOUND|network|fetch failed|1006/i.test(
    msg
  );
}

/**
 * Restate a submission failure with the reason actually in it.
 *
 * The wallet SDK's own message for every one of these is the constant
 * "Transaction submission error" — the node's verdict (`1010: Invalid
 * Transaction: Custom error: 170`) or the relay's ("Could not connect within
 * specified time range (5s)") sits two `cause` levels below it, and every
 * surface Moth has shows `error.message`. So a user was being told only that
 * submission failed, never what the network said, no matter which of these it
 * was. Flatten the chain into the message and keep the original on `cause`.
 */
function asSubmissionFailure(e: unknown): Error {
  const chained = errorChainMessage(e);
  const own = e instanceof Error ? e.message : String(e);
  // Nothing gained by re-wrapping an error that already says its own reason.
  if (!chained || chained === own) return e instanceof Error ? e : new Error(own);
  return new TransactionSubmissionError(chained, e);
}

/**
 * Whether the facade released the coins of a transaction whose send failed with
 * `e`. It does so only for a first send that provably never reached a block.
 */
function releasedByFacade(e: unknown, firstSend: boolean): boolean {
  return firstSend && classifySubmissionFailure(e)._tag === 'NotIncluded';
}

/**
 * Submit an already-finalized transaction, classifying failures so the user
 * only waits through a retry when one could actually help:
 *
 * - "Already Imported" (1013): a prior attempt's identical bytes already reached
 *   the pool — that IS submitted, so report success with the tx's own hash.
 * - Transient connection failure: resend, unless the facade has released the
 *   transaction's coins, since a resend that lands would spend coins the
 *   wallet already offers to other transactions.
 * - Any other error is the node's deterministic rejection: surface it at once,
 *   without burning retries the user has to wait through.
 */
async function submitWithRetry(
  facade: WalletFacade,
  finalized: FinalizedTransaction,
  attempts = 3,
  delayMs = 5_000
): Promise<string> {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      // The facade resolves to an intent identifier (`identifiers().at(-1)`),
      // but everything downstream — indexer status queries, tx-history entries
      // (WalletEntry.hash), explorers, and the activity feed's pending-row
      // reconciliation — is keyed by the transaction hash. Return that.
      await facade.submitTransaction(finalized);
      return transactionHashOf(finalized);
    } catch (e) {
      if (isAlreadyImported(e)) return transactionHashOf(finalized);
      if (attempt === attempts || !isTransient(e) || releasedByFacade(e, attempt === 1)) {
        throw asSubmissionFailure(e);
      }
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw new Error('unreachable');
}

/**
 * Build, prove and sign a transfer, stopping short of submission.
 * The dApp connector's makeTransfer/submitTransaction split needs the
 * finalized transaction as a standalone artifact; sendTokens composes this
 * with submission.
 *
 * `options` are passed to the facade's `transferTransaction`; `ttl` overrides
 * the default 30-minute intent deadline. Callers that hold a
 * proof before submitting — the daemon's `proveTransaction` verb — need to
 * choose the window themselves. The ledger rejects an intent whose ttl is
 * more than 3600s past the including block, so 60 minutes is the practical
 * ceiling.
 *
 * Note for hold-then-submit callers: the returned transaction binds specific
 * fee-side DUST UTXOs by nullifier, and building it books those inputs. A
 * proof that is never submitted leaves them booked until the ttl lapses, and
 * any other spend from this wallet in the interim invalidates the proof
 * (DustDoubleSpend at inclusion).
 */
export async function buildTransferTransaction(
  facade: WalletFacade,
  keys: WalletKeys,
  networkId: string,
  requests: SendRequest[],
  onProgress?: (stage: TxStage) => void,
  options?: {
    ttl?: Date;
    payFees?: boolean;
  }
): Promise<FinalizedTransaction> {
  const ks = unshieldedKeystore(keys, networkId);
  const transfers = combinedTransfers(networkId, requests);
  const ttl = options?.ttl ?? new Date(Date.now() + 30 * 60_000);

  onProgress?.('building');
  const recipe = await facade.transferTransaction(transfers, {...options, ttl});

  onProgress?.('proving');
  return proveRecipe(facade, recipe, ks.signDataAsync);
}

/**
 * Estimate the complete DUST fee for a transfer, including the balancing
 * transaction that pays it. The facade's transfer builder books selected
 * inputs even when fee payment is disabled, so the temporary base transaction
 * is always reverted before returning.
 */
export async function estimateTransferFee(
  facade: WalletFacade,
  _keys: WalletKeys,
  networkId: string,
  requests: SendRequest[]
): Promise<bigint> {
  const transfers = combinedTransfers(networkId, requests);
  const ttl = new Date(Date.now() + 30 * 60_000);
  const recipe = await facade.transferTransaction(transfers, {ttl, payFees: false});

  try {
    return await facade.estimateTransactionFee(recipe.transaction, {ttl});
  } finally {
    await facade.revertTransaction(recipe.transaction);
  }
}

/**
 * Submit a previously built transfer with retries.
 */
export async function submitFinalizedTransaction(
  facade: WalletFacade,
  finalized: FinalizedTransaction
): Promise<string> {
  return submitWithRetry(facade, finalized);
}

/**
 * Send tokens via the wallet facade using a pre-derived key bundle. Prefer this
 * over {@link sendTokens} when the caller already holds WalletKeys (the daemon
 * and the extension, which derive once at unlock and drop the seed — Option A /
 * D-KM-3, docs/spec/wallet-service/05-key-management.md).
 */
export async function sendTokensWithKeys(
  facade: WalletFacade,
  keys: WalletKeys,
  networkId: string,
  requests: SendRequest[],
  onProgress?: (stage: TxStage) => void
): Promise<string> {
  const finalized = await buildTransferTransaction(facade, keys, networkId, requests, onProgress);
  onProgress?.('submitting');
  return submitFinalizedTransaction(facade, finalized);
}

/**
 * Balance a dApp-supplied transaction (connector `balanceSealedTransaction` /
 * `balanceUnsealedTransaction`): pay fees and add wallet inputs/outputs to
 * remove imbalances, then prove + bind into a submit-ready FinalizedTransaction.
 *
 * `sealed` selects the input stage:
 * - sealed   → Transaction<SignatureEnabled, Proof, Binding>    (Finalized)
 * - unsealed → Transaction<SignatureEnabled, Proof, PreBinding> (Unbound)
 *
 * The dApp's bytes carry no protocol version, so they are read with the ledger
 * the wallets are acting at; a dApp that authored for the other side of the
 * fork fails here rather than at submission.
 *
 * The prove/finalize tail is the same as {@link buildTransferTransaction}.
 * Leaving `dust` out of `tokenKindsToBalance` skips the fee, leaving it to another payer.
 */
export async function balanceTransaction(
  facade: WalletFacade,
  keys: WalletKeys,
  networkId: string,
  txBytes: Uint8Array,
  sealed: boolean,
  onProgress?: (stage: TxStage) => void,
  options?: {
    tokenKindsToBalance?: TokenKindsToBalance;
  }
): Promise<FinalizedTransaction> {
  const ks = unshieldedKeystore(keys, networkId);
  const balanceOptions = {...options, ttl: new Date(Date.now() + 30 * 60_000)};
  const kinds = options?.tokenKindsToBalance ?? 'all';
  const payFees = kinds === 'all' || kinds.includes('dust');

  onProgress?.('building');
  let recipe: FinalizedTransactionRecipe | UnboundTransactionRecipe;
  if (sealed) {
    const tx = facade.adoptTransaction(txBytes, 'Finalized');
    try {
      recipe = await facade.balanceFinalizedTransaction(tx, balanceOptions);
    } catch (error) {
      // A sealed tx that needs no token balancing is already final when the wallet skips fees.
      if (!payFees && isNothingToBalance(error)) return tx;
      throw error;
    }
  } else {
    const tx = facade.adoptTransaction(txBytes, 'Unbound');
    try {
      recipe = await facade.balanceUnboundTransaction(tx, balanceOptions);
    } catch (error) {
      // The SDK's recipe type allows an unbound base with no balancing tx; finalizing it just binds.
      if (!payFees && isNothingToBalance(error)) {
        recipe = {type: 'UNBOUND_TRANSACTION', protocolVersion: tx.protocolVersion, baseTransaction: tx};
      } else throw error;
    }
  }

  onProgress?.('proving');
  return proveRecipe(facade, recipe, ks.signDataAsync);
}

// Matches wallet-sdk-facade's error when nothing needs balancing; a contract test runs the real facade.
function isNothingToBalance(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith('No balancing transaction was created');
}

/**
 * Build a swap intent (connector `makeIntent`): the wallet's half of a swap,
 * providing `inputs` (spent) and `outputs` (sent to recipients). Returns it sealed,
 * as the counterparty completes it with `balanceSealedTransaction`.
 *
 * NOTE: the connector's `intentId` option is not honored — the SDK's `initSwap`
 * exposes no segment-id control, so callers cannot pin the intent's id or opt
 * out of transaction merging.
 */
export async function buildSwapIntent(
  facade: WalletFacade,
  keys: WalletKeys,
  networkId: string,
  inputs: SwapInput[],
  outputs: SendRequest[],
  onProgress?: (stage: TxStage) => void,
  options?: {
    payFees?: boolean;
  }
): Promise<FinalizedTransaction> {
  const ks = unshieldedKeystore(keys, networkId);

  const swapInputs: CombinedSwapInputs = {};
  for (const input of inputs) {
    const bucket = (swapInputs[input.type] ??= {});
    bucket[input.tokenId] = (bucket[input.tokenId] ?? 0n) + input.amount;
  }

  const grouped = new Map<'shielded' | 'unshielded', TokenTransfer<ShieldedAddress | UnshieldedAddress>[]>();
  for (const out of outputs) {
    const parsed = MidnightBech32m.parse(out.to);
    const receiverAddress =
      out.type === 'unshielded'
        ? parsed.decode(UnshieldedAddress, networkId)
        : parsed.decode(ShieldedAddress, networkId);
    const list = grouped.get(out.type) ?? [];
    list.push({type: out.tokenId, amount: out.amount, receiverAddress});
    grouped.set(out.type, list);
  }
  const swapOutputs = [...grouped.entries()].map(([type, outs]) => ({type, outputs: outs})) as CombinedSwapOutputs[];

  const ttl = new Date(Date.now() + 30 * 60_000);
  onProgress?.('building');
  const recipe = await facade.initSwap(swapInputs, swapOutputs, {...options, ttl});

  onProgress?.('proving');
  return proveRecipe(facade, recipe, ks.signDataAsync);
}

/**
 * Send tokens via the wallet facade. Convenience wrapper that derives a
 * WalletKeys bundle from the seed and delegates to
 * {@link sendTokensWithKeys}. Holds the seed in memory only for the
 * duration of derivation — used by paths like the in-process `moth
 * transfer` CLI command that already work in terms of seedHex.
 */
export async function sendTokens(
  facade: WalletFacade,
  seedHex: string,
  networkId: string,
  requests: SendRequest[],
  onProgress?: (stage: TxStage) => void,
): Promise<string> {
  return sendTokensWithKeys(facade, deriveWalletKeys(seedHex), networkId, requests, onProgress);
}

/**
 * A NIGHT UTXO with its dust-registration status.
 * `raw` is the underlying SDK object; pass it back to designate/dedesignate.
 */
export interface NightUtxo {
  raw: UtxoWithMeta;
  value: bigint;
  registered: boolean;
}

/**
 * List the active wallet's NIGHT UTXOs (registered + unregistered).
 * Waits for the unshielded sub-wallet to be strict-complete — does NOT gate on
 * aggregate `isSynced`, which never becomes true for a fresh wallet whose only
 * activity is unshielded (e.g. a faucet-funded test wallet pre-dust-register).
 */
export async function listNightUtxos(facade: WalletFacade): Promise<NightUtxo[]> {
  const state = await Rx.firstValueFrom(
    facade.state().pipe(Rx.filter((s) => s.unshielded?.progress?.isStrictlyComplete?.() === true)),
  );
  const coins = (state.unshielded.availableCoins as readonly UtxoWithMeta[]).filter(
    (c) => c.utxo.type === NIGHT_TOKEN_ID,
  );
  return coins.map((c) => ({
    raw: c,
    value: BigInt(c.utxo.value),
    registered: c.meta.registeredForDustGeneration,
  }));
}

/**
 * Register NIGHT UTXOs for DUST generation, using a pre-derived
 * WalletKeys bundle (D-KM-3 path — preferred over the seedHex variant
 * for daemon callers).
 */
export async function designateForDustWithKeys(
  facade: WalletFacade,
  keys: WalletKeys,
  networkId: string,
  receiver?: string,
  onProgress?: (stage: TxStage) => void,
  selectedUtxos?: NightUtxo[],
): Promise<string | null> {
  const ks = unshieldedKeystore(keys, networkId);

  return designateForDustImpl(facade, ks, networkId, receiver, onProgress, selectedUtxos);
}

/**
 * Register NIGHT UTXOs for DUST generation.
 * If `selectedUtxos` is provided, registers exactly those; otherwise auto-selects
 * all currently unregistered NIGHT UTXOs.
 */
export async function designateForDust(
  facade: WalletFacade,
  seedHex: string,
  networkId: string,
  receiver?: string,
  onProgress?: (stage: TxStage) => void,
  selectedUtxos?: NightUtxo[]
): Promise<string | null> {
  const ks = unshieldedKeystore(deriveKeysFromSeed(seedHex), networkId);
  return designateForDustImpl(facade, ks, networkId, receiver, onProgress, selectedUtxos);
}

/**
 * Build and prove a DUST registration without submitting it, for a caller that
 * records the transaction before it is sent. Null when nothing is left to register.
 */
export async function buildDustRegistration(
  facade: WalletFacade,
  seedHex: string,
  networkId: string,
  receiver?: string,
  onProgress?: (stage: TxStage) => void,
  selectedUtxos?: NightUtxo[]
): Promise<FinalizedTransaction | null> {
  const ks = unshieldedKeystore(deriveKeysFromSeed(seedHex), networkId);
  return buildDustRegistrationImpl(facade, ks, networkId, receiver, onProgress, selectedUtxos);
}

/**
 * Whether a registration's fee can be paid yet, and if not, how long until it
 * can. Reads state and builds a throwaway transaction for costing; books
 * nothing and spends nothing.
 *
 * Registration is self-funding — it draws on the DUST its NIGHT would have
 * generated had it been registered all along — but that backdated amount starts
 * at zero and grows with the NIGHT's age, so freshly arrived NIGHT cannot cover
 * the fee yet. DUST the wallet already holds pays what the NIGHT cannot, so the
 * wait applies only to a wallet without enough of it. See
 * sync/dust-registration-estimate.ts.
 */
export async function estimateDustRegistration(
  facade: WalletFacade,
  selectedUtxos?: NightUtxo[],
): Promise<DustRegistrationEstimate> {
  const selfFunded = await selfFundedRegistrationEstimate(facade, selectedUtxos);
  if (selfFunded.affordable || !(await heldDustCoversShortfall(facade, selfFunded))) return selfFunded;
  return {...selfFunded, affordable: true, secondsUntilAffordable: 0, paidFromHeldDust: true};
}

/** The estimate for a registration that pays its fee from its own NIGHT alone. */
async function selfFundedRegistrationEstimate(
  facade: WalletFacade,
  selectedUtxos?: NightUtxo[],
): Promise<DustRegistrationEstimate> {
  const utxos = selectedUtxos?.length
    ? selectedUtxos.map((u) => u.raw)
    : await unregisteredNightUtxos(facade);

  // Nothing to register: no fee, and no accrual to wait for. The caller
  // distinguishes this from "not yet" via its own no-night handling.
  if (utxos.length === 0) {
    return {
      fee: 0n,
      available: 0n,
      rate: 0n,
      maxAvailable: 0n,
      affordable: true,
      secondsUntilAffordable: 0,
      paidFromHeldDust: false,
    };
  }

  const {fee, dustGenerationEstimations} = await facade.estimateRegistration(utxos);
  return estimateRegistrationAffordability(
    fee,
    dustGenerationEstimations.map((e) => ({
      generatedNow: e.dust.generatedNow,
      rate: e.dust.rate,
      maxCap: e.dust.maxCap,
      registeredForDustGeneration: e.utxo.registeredForDustGeneration,
    })),
  );
}

/**
 * Whether the wallet's spendable DUST is at least what the NIGHT leaves unpaid.
 * A necessary check, not the verdict: spending DUST adds to the fee, so the
 * balancer decides. It keeps a wallet with no DUST from booking anything.
 */
async function heldDustCoversShortfall(facade: WalletFacade, estimate: DustRegistrationEstimate): Promise<boolean> {
  const state = await Rx.firstValueFrom(facade.state());
  const held = state.dust?.balance?.(new Date());
  return typeof held === 'bigint' && held >= estimate.fee - estimate.available;
}

/** Unshielded NIGHT not yet backing DUST — the set a registration would use.
 *  Gates on unshielded strict-complete only; see designateForDustImpl. */
async function unregisteredNightUtxos(facade: WalletFacade): Promise<UtxoWithMeta[]> {
  const state = await Rx.firstValueFrom(
    facade.state().pipe(Rx.filter((s) => s.unshielded?.progress?.isStrictlyComplete?.() === true)),
  );
  return (state.unshielded.availableCoins as readonly UtxoWithMeta[]).filter(
    (c) => c.utxo.type === NIGHT_TOKEN_ID && !c.meta.registeredForDustGeneration,
  );
}

// Shared body used by both designateForDust(seedHex) and
// designateForDustWithKeys(walletKeys).
async function designateForDustImpl(
  facade: WalletFacade,
  ks: UnshieldedKeystore,
  networkId: string,
  receiver: string | undefined,
  onProgress: ((stage: TxStage) => void) | undefined,
  selectedUtxos: NightUtxo[] | undefined,
): Promise<string | null> {
  const finalized = await buildDustRegistrationImpl(facade, ks, networkId, receiver, onProgress, selectedUtxos);
  if (!finalized) return null;

  onProgress?.('submitting');
  return submitWithRetry(facade, finalized);
}

async function buildDustRegistrationImpl(
  facade: WalletFacade,
  ks: UnshieldedKeystore,
  networkId: string,
  receiver: string | undefined,
  onProgress: ((stage: TxStage) => void) | undefined,
  selectedUtxos: NightUtxo[] | undefined,
): Promise<FinalizedTransaction | null> {
  let utxos: UtxoWithMeta[];
  if (selectedUtxos && selectedUtxos.length > 0) {
    utxos = selectedUtxos.map((u) => u.raw);
  } else {
    // Registration only reads unshielded NIGHT UTXOs; gating on aggregate
    // `isSynced` deadlocks a fresh wallet whose shielded/DUST streams have no
    // events yet (registration itself creates the first DUST event). Shared with
    // estimateDustRegistration so the pre-flight cannot cost a different set
    // from the one the registration actually uses.
    utxos = await unregisteredNightUtxos(facade);
  }

  if (utxos.length === 0) return null;

  onProgress?.('building');

  let dustReceiver: DustAddress | undefined;
  if (receiver) {
    try {
      dustReceiver = MidnightBech32m.parse(receiver).decode(DustAddress, networkId);
    } catch (e) {
      // Never fall back silently: the caller explicitly chose a receiver, and
      // defaulting would quietly send their DUST somewhere they didn't pick.
      throw new Error(
        `Invalid DUST address "${receiver}" for network "${networkId}": ${e instanceof Error ? e.message : e}`
      );
    }
  }

  let recipe;
  try {
    recipe = await facade.registerNightUtxosForDustGeneration(
      utxos,
      ks.getPublicKey(),
      ks.signDataAsync,
      dustReceiver
    );
  } catch (e) {
    // Registration self-funds from the DUST its NIGHT would already have
    // generated, and that amount starts at zero — so for freshly arrived NIGHT
    // the SDK refuses before proving. Re-costing tells us whether that is what
    // happened, and by how much: the affordability figures are the ground truth
    // here, not the SDK's message text, which we would otherwise have to match
    // by string and re-match on every SDK release.
    //
    // Only on the failure path, so a registration that was always going to
    // succeed pays nothing for this.
    const estimate = await selfFundedRegistrationEstimate(facade, selectedUtxos).catch(() => null);
    if (!estimate || estimate.affordable) throw e;
    const notYet = new DustRegistrationNotYetError(estimate, e);
    if (!(await heldDustCoversShortfall(facade, estimate))) throw notYet;
    try {
      recipe = await registrationPaidFromHeldDust(facade, ks, utxos, dustReceiver);
    } catch (held) {
      if (isDustShortfall(held)) throw notYet;
      throw held;
    }
  }

  onProgress?.('proving');
  return proveRecipe(facade, recipe);
}

/**
 * A registration whose fee the wallet's own DUST pays where its NIGHT cannot.
 *
 * `registerNightUtxosForDustGeneration` refuses NIGHT too young to cover the
 * fee, so this assembles the same transaction from the steps the facade runs
 * and hands the fee to the balancer, which counts the NIGHT's allowance first.
 */
async function registrationPaidFromHeldDust(
  facade: WalletFacade,
  ks: UnshieldedKeystore,
  utxos: UtxoWithMeta[],
  dustReceiver: DustAddress | undefined,
): Promise<Recipe> {
  const now = facade.clock.now();
  const ttl = new Date(Date.now() + 30 * 60_000);
  const split = await facade.dust.splitNightUtxosForDustRegistration(
    now,
    utxos.map(({utxo, meta}) => ({
      ...utxo,
      ctime: meta.ctime,
      registeredForDustGeneration: meta.registeredForDustGeneration,
    })),
    true,
  );
  const booked = (side: typeof split.guaranteedUtxos): UtxoWithMeta[] =>
    side.map(({utxo: {ctime, registeredForDustGeneration, ...utxo}}) => ({
      utxo,
      meta: {ctime, registeredForDustGeneration},
    }));

  const offers = await facade.unshielded.rotateUtxos(
    booked(split.guaranteedUtxos),
    booked(split.fallibleUtxos),
    ks.getPublicKey(),
    ttl,
  );
  try {
    const registration = await facade.dust.attachDustRegistration(
      offers,
      now,
      ks.getPublicKey(),
      dustReceiver ?? (await facade.dust.getAddress()),
      split.feePayment,
    );
    const signed = await facade.signRecipe(
      {type: 'UNPROVEN_TRANSACTION', protocolVersion: registration.protocolVersion, transaction: registration},
      ks.signDataAsync,
    );
    if (signed.type !== 'UNPROVEN_TRANSACTION') throw new Error('Signing changed the registration recipe type');
    return await facade.balanceUnprovenTransaction(signed.transaction, {ttl, tokenKindsToBalance: ['dust']});
  } catch (e) {
    // rotateUtxos booked the NIGHT; nothing was submitted, so give it back.
    await facade.revert(offers).catch(() => {});
    throw e;
  }
}

/**
 * Deregister NIGHT UTXOs from DUST generation, using a pre-derived
 * WalletKeys bundle (D-KM-3 path).
 */
export async function dedesignateFromDustWithKeys(
  facade: WalletFacade,
  keys: WalletKeys,
  networkId: string,
  onProgress?: (stage: TxStage) => void,
  selectedUtxos?: NightUtxo[],
): Promise<string> {
  const ks = unshieldedKeystore(keys, networkId);
  return dedesignateFromDustImpl(facade, ks, onProgress, selectedUtxos);
}

/**
 * Deregister NIGHT UTXOs from DUST generation.
 * If `selectedUtxos` is provided, deregisters exactly those; otherwise auto-selects
 * all currently registered NIGHT UTXOs.
 */
export async function dedesignateFromDust(
  facade: WalletFacade,
  seedHex: string,
  networkId: string,
  onProgress?: (stage: TxStage) => void,
  selectedUtxos?: NightUtxo[]
): Promise<string> {
  const ks = unshieldedKeystore(deriveKeysFromSeed(seedHex), networkId);
  return dedesignateFromDustImpl(facade, ks, onProgress, selectedUtxos);
}

/**
 * Build and prove a DUST deregistration without submitting it, for a caller
 * that records the transaction before it is sent.
 */
export async function buildDustDeregistration(
  facade: WalletFacade,
  seedHex: string,
  networkId: string,
  onProgress?: (stage: TxStage) => void,
  selectedUtxos?: NightUtxo[]
): Promise<FinalizedTransaction> {
  const ks = unshieldedKeystore(deriveKeysFromSeed(seedHex), networkId);
  return buildDustDeregistrationImpl(facade, ks, onProgress, selectedUtxos);
}

async function dedesignateFromDustImpl(
  facade: WalletFacade,
  ks: UnshieldedKeystore,
  onProgress: ((stage: TxStage) => void) | undefined,
  selectedUtxos: NightUtxo[] | undefined,
): Promise<string> {
  const finalized = await buildDustDeregistrationImpl(facade, ks, onProgress, selectedUtxos);

  onProgress?.('submitting');
  return submitWithRetry(facade, finalized);
}

async function buildDustDeregistrationImpl(
  facade: WalletFacade,
  ks: UnshieldedKeystore,
  onProgress: ((stage: TxStage) => void) | undefined,
  selectedUtxos: NightUtxo[] | undefined,
): Promise<FinalizedTransaction> {
  let utxos: UtxoWithMeta[];
  if (selectedUtxos && selectedUtxos.length > 0) {
    utxos = selectedUtxos.map((u) => u.raw);
  } else {
    // Gate on unshielded strict-complete only — see designateForDustImpl
    // above for why `s.isSynced` is the wrong predicate here.
    const state = await Rx.firstValueFrom(
      facade.state().pipe(Rx.filter((s) => s.unshielded?.progress?.isStrictlyComplete?.() === true)),
    );
    utxos = (state.unshielded.availableCoins as readonly UtxoWithMeta[]).filter(
      (c) => c.meta.registeredForDustGeneration === true,
    );
  }

  if (utxos.length === 0) throw new Error('No registered NIGHT UTXOs to deregister');

  onProgress?.('building');
  const recipe = await facade.deregisterFromDustGeneration(utxos, ks.getPublicKey(), ks.signDataAsync);

  const balancedRecipe = await facade.balanceUnprovenTransaction(recipe.transaction, {
    ttl: new Date(Date.now() + 30 * 60_000),
  });

  onProgress?.('proving');
  return proveRecipe(facade, balancedRecipe);
}
