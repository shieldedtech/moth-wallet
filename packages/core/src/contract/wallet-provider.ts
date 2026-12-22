// The midnight-js wallet and midnight providers over a moth WalletFacade.
//
// midnight-js hands transactions over as era-tagged handles. The facade reads their
// bytes with the ledger it is acting at, so one handler serves every era and refuses a
// handle from an era the chain has left.

import * as Rx from 'rxjs';
import type {WalletFacade} from '@midnightntwrk/wallet-sdk/facade';
import type {UnshieldedKeystore} from '@midnightntwrk/wallet-sdk/unshielded';
import type {
  createMidnightProviderFromHandlers,
  createWalletProviderFromHandlers,
  MidnightProvider,
  WalletProvider,
} from '@midnightntwrk/midnight-js/types';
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
export interface DustSnapshot {
  readonly pending: number;
  readonly key: string;
}

function dustSnapshot(state: any): DustSnapshot {
  const pending: readonly any[] = state?.dust?.pendingCoins ?? [];
  const available: readonly any[] = state?.dust?.availableCoins ?? [];
  const id = (c: any) => String(c?.token?.nonce ?? '');
  return {
    pending: pending.length,
    key: `${pending.length}:${pending.map(id).join(',')}|${available.length}:${available.map(id).join(',')}`,
  };
}

/**
 * The wallet's DUST coins now. The facade replays its current state, so this answers at
 * once; when it cannot be read, a shortfall is compared from the first read after it.
 */
async function readDust(facade: WalletFacade, withinMs: number): Promise<DustSnapshot | undefined> {
  try {
    return dustSnapshot(await Rx.firstValueFrom((facade.state() as Rx.Observable<any>).pipe(Rx.timeout({first: withinMs}))));
  } catch {
    return undefined;
  }
}

/**
 * After a DUST shortfall, compared with the coins as they were before the failed
 * attempt: `changed` as soon as they differ, which may already be the case when the
 * wallet is first read; `idle` when nothing changed and nothing is in flight, so the
 * shortfall is real; `timeout` at the deadline.
 */
export async function waitForDustChange(
  facade: WalletFacade,
  before: DustSnapshot | undefined,
  deadline: number,
): Promise<'idle' | 'changed' | 'timeout'> {
  const state$ = facade.state() as Rx.Observable<any>;
  const left = () => Math.max(0, deadline - Date.now());
  try {
    const now = dustSnapshot(await Rx.firstValueFrom(state$.pipe(Rx.timeout({first: left()}))));
    const since = before ?? now;
    if (now.key !== since.key) return 'changed';
    if (now.pending === 0) return 'idle';
    await Rx.firstValueFrom(state$.pipe(Rx.filter((s) => dustSnapshot(s).key !== since.key), Rx.timeout({first: left()})));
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
 * the facade, and the midnight provider, which submits it, each serving every
 * ledger era.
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
    for (;;) {
      const before = await readDust(facade, 5_000);
      let recipe;
      try {
        recipe = await facade.balanceUnboundTransaction(facade.adoptTransaction(tx.serialize(), 'Unbound'), {
          ttl: ttl ?? new Date(Date.now() + 30 * 60_000),
        });
      } catch (err) {
        if (!isDustShortfall(err)) throw err;
        deadline ??= options.dustSettleDeadline?.() ?? Date.now() + DUST_SETTLE_TIMEOUT_MS;
        const outcome = await waitForDustChange(facade, before, deadline);
        if (outcome === 'timeout') {
          throw new TimeoutError(
            'DUST spent by an earlier transaction had not come back by the deadline, so this transaction ' +
              'could not be balanced. Nothing was submitted.',
            err,
          );
        }
        // Unchanged since the attempt, with nothing in flight: the shortfall is real.
        if (outcome === 'idle') throw err;
        continue;
      }
      return (await proveRecipe(facade, recipe, keystore.signDataAsync)).serialize();
    }
  };
  const submit = async (tx: {serialize(): Uint8Array}): Promise<string> => {
    const handle = facade.adoptTransaction(tx.serialize(), 'Finalized');
    try {
      options.beforeSubmit?.();
    } catch (err) {
      // A refused transaction still holds the DUST it was balanced with, until released.
      await facade.revert(handle, 'not submitted').catch(() => undefined);
      throw err;
    }
    return facade.submitTransaction(handle);
  };
  return {
    walletProvider: factories.createWalletProviderFromHandlers({
      v8: balance,
      v9: balance,
      v10: balance,
      getCoinPublicKey: () => coinPublicKey,
      getEncryptionPublicKey: () => encryptionPublicKey,
    }),
    midnightProvider: factories.createMidnightProviderFromHandlers({v8: submit, v9: submit, v10: submit}),
  };
}
