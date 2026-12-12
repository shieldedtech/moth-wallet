// The midnight-js wallet and midnight providers over a moth WalletFacade.
//
// midnight-js 5 hands transactions over as era-tagged handles. The facade reads their
// bytes with the ledger it is acting at, so one handler serves both eras and refuses a
// handle from an era the chain has left.

import * as Rx from 'rxjs';
import type {WalletFacade} from '@midnightntwrk/wallet-sdk/facade';
import type {UnshieldedKeystore} from '@midnightntwrk/wallet-sdk/unshielded';
import type {
  createMidnightProviderFromHandlers,
  createWalletProviderFromHandlers,
  MidnightProvider,
  WalletProvider,
} from '@midnight-ntwrk/midnight-js/types';
import {WalletError} from '../types/errors.js';
import {deriveWalletKeys, proveRecipe, type WalletKeys} from '../sync/operations.js';

/**
 * The midnight-js factories the providers are built with. midnight-js takes a
 * handle only from its own installed copy, so they come from the copy the
 * contract operation runs on.
 */
export interface ContractProviderFactories {
  readonly createWalletProviderFromHandlers: typeof createWalletProviderFromHandlers;
  readonly createMidnightProviderFromHandlers: typeof createMidnightProviderFromHandlers;
}

export interface ContractWalletProviderOptions {
  facade: WalletFacade;
  /** Signs the wallet's unshielded inputs in the balanced transaction. */
  keystore: UnshieldedKeystore;
  coinPublicKey: string;
  encryptionPublicKey: string;
  factories: ContractProviderFactories;
  /** How long one wait for in-flight DUST spends to settle may last. */
  dustSettleTimeoutMs?: number;
}

/** A wait long enough for a transaction to land and the dust view to sync it. */
const DUST_SETTLE_TIMEOUT_MS = 180_000;
/** Each wait follows a fresh shortfall, so a few cover a burst of transactions. */
const DUST_SETTLE_ATTEMPTS = 3;

/** Whether an error, or one it wraps, is the balancer running out of DUST. */
export function isDustShortfall(err: unknown): boolean {
  let cur: any = err;
  for (let depth = 0; depth < 8 && cur; depth++) {
    if (cur._tag === 'Wallet.InsufficientFunds' && cur.tokenType === 'dust') return true;
    if (typeof cur.message === 'string' && /could not balance dust/i.test(cur.message)) return true;
    cur = cur.cause ?? cur.defect;
  }
  return false;
}

/**
 * Waits until no DUST is held by an in-flight transaction, the moment the dust
 * view has synced it and its change is spendable. False when nothing is in flight,
 * so a real shortfall is not waited on, or when the wait times out.
 */
export async function waitForPendingDust(facade: WalletFacade, timeoutMs: number): Promise<boolean> {
  const pending = (s: any): number => s?.dust?.pendingCoins?.length ?? 0;
  const state$ = facade.state() as Rx.Observable<any>;
  if (pending(await Rx.firstValueFrom(state$)) === 0) return false;
  try {
    await Rx.firstValueFrom(state$.pipe(Rx.filter((s) => pending(s) === 0), Rx.timeout({first: timeoutMs})));
    return true;
  } catch (err) {
    if (err instanceof Rx.TimeoutError) return false;
    throw err;
  }
}

/**
 * The unshielded signing secret for a contract operation: the pre-derived
 * walletKeys (daemon path), else derived from seedHex (in-process CLI path).
 * See docs/spec/wallet-service/05-key-management.md D-KM-3.
 */
export function unshieldedSecretOf(
  walletKeys: WalletKeys | undefined,
  seedHex: string | undefined,
  operation: string,
): Uint8Array {
  if (walletKeys) return walletKeys.unshielded;
  if (!seedHex) throw new WalletError('WALLET_ERROR', `${operation} requires either walletKeys or seedHex`);
  try {
    return deriveWalletKeys(seedHex).unshielded;
  } catch (err) {
    throw new WalletError('WALLET_ERROR', err instanceof Error ? err.message : String(err));
  }
}

/**
 * The wallet provider, which balances and signs a contract transaction through
 * the facade, and the midnight provider, which submits it, each serving both
 * ledger eras.
 */
export function makeContractWalletProviders(options: ContractWalletProviderOptions): {
  walletProvider: WalletProvider;
  midnightProvider: MidnightProvider;
} {
  const {facade, keystore, coinPublicKey, encryptionPublicKey, factories} = options;
  const settleTimeoutMs = options.dustSettleTimeoutMs ?? DUST_SETTLE_TIMEOUT_MS;
  const balance = async (tx: {serialize(): Uint8Array}, ttl?: Date): Promise<Uint8Array> => {
    // A transaction sent right after another finds the wallet's DUST held by the first
    // until the dust view syncs it, so a shortfall then waits for that and tries again.
    for (let attempt = 1; ; attempt++) {
      try {
        const recipe = await facade.balanceUnboundTransaction(facade.adoptTransaction(tx.serialize(), 'Unbound'), {
          ttl: ttl ?? new Date(Date.now() + 30 * 60_000),
        });
        return (await proveRecipe(facade, recipe, keystore.signDataAsync)).serialize();
      } catch (err) {
        if (attempt >= DUST_SETTLE_ATTEMPTS || !isDustShortfall(err)) throw err;
        if (!(await waitForPendingDust(facade, settleTimeoutMs))) throw err;
      }
    }
  };
  const submit = (tx: {serialize(): Uint8Array}): Promise<string> =>
    facade.submitTransaction(facade.adoptTransaction(tx.serialize(), 'Finalized'));
  return {
    walletProvider: factories.createWalletProviderFromHandlers({
      v8: balance,
      v9: balance,
      getCoinPublicKey: () => coinPublicKey,
      getEncryptionPublicKey: () => encryptionPublicKey,
    }),
    midnightProvider: factories.createMidnightProviderFromHandlers({v8: submit, v9: submit}),
  };
}
