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
import {TimeoutError, WalletError} from '../types/errors.js';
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
  /** When a wait for DUST spent by earlier transactions must give up, as epoch ms.
   *  Undefined, or not given: DUST_SETTLE_TIMEOUT_MS after the first shortfall. */
  dustSettleDeadline?: () => number | undefined;
  /** Runs just before a transaction is submitted. Throwing refuses the submission. */
  beforeSubmit?: () => void;
}

/** How long one transaction may wait for DUST spent by earlier ones to come back. */
export const DUST_SETTLE_TIMEOUT_MS = 120_000;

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

/** The wallet's DUST coins, as far as a change to them matters for balancing. */
function dustSnapshot(state: any): {pending: number; key: string} {
  const pending: readonly any[] = state?.dust?.pendingCoins ?? [];
  const available: readonly any[] = state?.dust?.availableCoins ?? [];
  const id = (c: any) => String(c?.token?.nonce ?? '');
  return {
    pending: pending.length,
    key: `${pending.length}:${pending.map(id).join(',')}|${available.length}:${available.map(id).join(',')}`,
  };
}

/**
 * After a DUST shortfall: `idle` when no DUST is held by an in-flight transaction,
 * `changed` once the wallet's DUST coins change (one released coin may already be
 * enough, so this does not wait for all of them), `timeout` at the deadline.
 */
export async function waitForDustChange(facade: WalletFacade, deadline: number): Promise<'idle' | 'changed' | 'timeout'> {
  const state$ = facade.state() as Rx.Observable<any>;
  const left = () => Math.max(0, deadline - Date.now());
  try {
    const start = dustSnapshot(await Rx.firstValueFrom(state$.pipe(Rx.timeout({first: left()}))));
    if (start.pending === 0) return 'idle';
    await Rx.firstValueFrom(state$.pipe(Rx.filter((s) => dustSnapshot(s).key !== start.key), Rx.timeout({first: left()})));
    return 'changed';
  } catch (err) {
    if (err instanceof Rx.TimeoutError) return 'timeout';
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
  const balance = async (tx: {serialize(): Uint8Array}, ttl?: Date): Promise<Uint8Array> => {
    // A transaction sent right after another finds DUST held by the first until the
    // dust view syncs it, so a shortfall waits for the wallet's DUST to change and
    // balances again. Only balancing is retried: signing and proving run once.
    let deadline: number | undefined;
    let retriedIdle = false;
    for (;;) {
      let recipe;
      try {
        recipe = await facade.balanceUnboundTransaction(facade.adoptTransaction(tx.serialize(), 'Unbound'), {
          ttl: ttl ?? new Date(Date.now() + 30 * 60_000),
        });
      } catch (err) {
        if (!isDustShortfall(err)) throw err;
        deadline ??= options.dustSettleDeadline?.() ?? Date.now() + DUST_SETTLE_TIMEOUT_MS;
        const outcome = await waitForDustChange(facade, deadline);
        if (outcome === 'timeout') {
          throw new TimeoutError(
            'DUST spent by an earlier transaction had not come back by the deadline, so this transaction ' +
              'could not be balanced. Nothing was submitted.',
            err,
          );
        }
        // Nothing in flight: the DUST may have come back just before the wallet was
        // read, so balance once more; a second shortfall with nothing in flight is real.
        if (outcome === 'idle') {
          if (retriedIdle) throw err;
          retriedIdle = true;
        } else {
          retriedIdle = false;
        }
        continue;
      }
      return (await proveRecipe(facade, recipe, keystore.signDataAsync)).serialize();
    }
  };
  const submit = (tx: {serialize(): Uint8Array}): Promise<string> => {
    options.beforeSubmit?.();
    return facade.submitTransaction(facade.adoptTransaction(tx.serialize(), 'Finalized'));
  };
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
