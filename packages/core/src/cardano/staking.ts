import { InvalidInputError, NetworkError, WalletError } from '../types/errors.js';
import { fetchBlockfrostResource } from './blockfrost.js';
import { usesKupmios, type CardanoNetworkConfig } from './network.js';
import { readCardanoBalance, type StageReporter } from './registration.js';
import { ogmios, type CardanoSession } from './session.js';

/**
 * Plain Cardano staking of the wallet's ADA: registering its stake key,
 * delegating it to a pool, withdrawing the rewards Cardano pays it, and
 * deregistering it. Nothing here touches a Midnight contract; a pool's
 * Midnight reward share for its ADA delegators follows the Cardano stake
 * distribution this sets.
 */

/** What the ledger records for the wallet's stake key. */
export interface StakeAccount {
  /** Whether the stake key is registered, its deposit paid. */
  readonly registered: boolean;
  /** The pool the stake key delegates to, `pool1…`, or null. */
  readonly poolId: string | null;
  /** Cardano staking rewards available to withdraw, in lovelace. */
  readonly rewards: bigint;
  /** The deposit the registration paid, in lovelace; null when the chain index does not say. */
  readonly deposit: bigint | null;
}

/** A registered stake pool, as the ledger declares it. */
export interface StakePool {
  /** `pool1…`. */
  readonly id: string;
  /** The pool's cold key hash, hex: what midnight-node and local-env call the pool id. */
  readonly hash: string;
  readonly pledge: bigint;
  /** Fixed cost per epoch, lovelace. */
  readonly cost: bigint;
  /** Margin as numerator and denominator. */
  readonly margin: readonly [bigint, bigint];
}

export class StakingError extends WalletError {
  constructor(message: string) {
    super('WALLET_ERROR', message);
    this.name = 'StakingError';
  }
}

/**
 * The pool id as Lucid takes it, `pool1…`, from either that or the cold key
 * hash in hex, which is how midnight-node and local-env name pools.
 */
export async function normalizePoolId(pool: string): Promise<string> {
  const { CML } = await import('@lucid-evolution/lucid');
  const trimmed = pool.trim();
  try {
    if (/^[0-9a-fA-F]{56}$/.test(trimmed)) {
      return CML.Ed25519KeyHash.from_hex(trimmed.toLowerCase()).to_bech32('pool');
    }
    // Round-tripped so a mistyped bech32 fails here, not inside the builder.
    if (trimmed.startsWith('pool1')) return CML.Ed25519KeyHash.from_bech32(trimmed).to_bech32('pool');
  } catch {
    // Reported below with the accepted forms.
  }
  throw new InvalidInputError(
    `"${pool}" is not a pool id: give its pool1… id or its 28-byte cold key hash in hex.`,
  );
}

async function poolHash(id: string): Promise<string> {
  const { CML } = await import('@lucid-evolution/lucid');
  return CML.Ed25519KeyHash.from_bech32(id).to_hex();
}

/** A pool's cold key hash in hex, how midnight-node names it, from either id form. */
export async function poolIdHex(pool: string): Promise<string> {
  return poolHash(await normalizePoolId(pool));
}

function parseRatio(value: string): readonly [bigint, bigint] {
  const [numerator, denominator = '1'] = value.split('/');
  return [BigInt(numerator!), BigInt(denominator)];
}

interface OgmiosRewardAccount {
  readonly stakePool?: { readonly id: string } | null;
  readonly delegate?: { readonly id: string } | null;
  readonly rewards: { readonly ada: { readonly lovelace: number } };
  readonly deposit: { readonly ada: { readonly lovelace: number } };
}

/**
 * The stake key's ledger record.
 *
 * Not Lucid's `delegationAt`: its Kupmios read rejects Ogmios v7's answer (it
 * expects `from: "key"` where v7 says `"verificationKey"`), and its result
 * cannot tell an unregistered key from a registered one that delegates
 * nowhere, which decides whether delegating pays a deposit.
 */
export async function readStakeAccount(session: CardanoSession): Promise<StakeAccount> {
  const rewardAddress = session.addresses.rewardAddress;
  const config = session.config;
  if (usesKupmios(config)) {
    const result = await ogmios<OgmiosRewardAccount[] | Record<string, OgmiosRewardAccount> | null>(
      config.ogmiosUrl,
      'queryLedgerState/rewardAccountSummaries',
      { keys: [rewardAddress] },
    );
    // v7 answers a list; v6 an object keyed by credential.
    const entry = Array.isArray(result) ? result[0] : result ? Object.values(result)[0] : undefined;
    if (!entry) return { registered: false, poolId: null, rewards: 0n, deposit: null };
    return {
      registered: true,
      poolId: entry.stakePool?.id ?? entry.delegate?.id ?? null,
      rewards: BigInt(entry.rewards.ada.lovelace),
      deposit: BigInt(entry.deposit.ada.lovelace),
    };
  }
  const body = (await fetchBlockfrostResource(config, `/accounts/${rewardAddress}`)) as {
    active?: boolean;
    pool_id?: string | null;
    withdrawable_amount?: string;
  } | null;
  if (!body?.active) return { registered: false, poolId: null, rewards: 0n, deposit: null };
  return {
    registered: true,
    poolId: body.pool_id ?? null,
    rewards: BigInt(body.withdrawable_amount ?? '0'),
    deposit: null,
  };
}

interface OgmiosStakePool {
  readonly id: string;
  readonly pledge: { readonly ada: { readonly lovelace: number } };
  readonly cost: { readonly ada: { readonly lovelace: number } };
  readonly margin: string;
}

async function fromOgmiosPool(pool: OgmiosStakePool): Promise<StakePool> {
  return {
    id: pool.id,
    hash: await poolHash(pool.id),
    pledge: BigInt(pool.pledge.ada.lovelace),
    cost: BigInt(pool.cost.ada.lovelace),
    margin: parseRatio(pool.margin),
  };
}

/** The registered pool with this id, or null when the ledger has none. */
export async function findStakePool(config: CardanoNetworkConfig, pool: string): Promise<StakePool | null> {
  const id = await normalizePoolId(pool);
  if (usesKupmios(config)) {
    const result = await ogmios<Record<string, OgmiosStakePool>>(
      config.ogmiosUrl,
      'queryLedgerState/stakePools',
      { stakePools: [{ id }] },
    );
    const found = result[id];
    return found ? fromOgmiosPool(found) : null;
  }
  const body = (await fetchBlockfrostResource(config, `/pools/${id}`)) as {
    declared_pledge?: string;
    fixed_cost?: string;
    margin_cost?: number;
  } | null;
  if (!body) return null;
  // Blockfrost gives the margin as a float; a millionth is finer than any
  // margin a pool declares.
  const margin = BigInt(Math.round((body.margin_cost ?? 0) * 1_000_000));
  return {
    id,
    hash: await poolHash(id),
    pledge: BigInt(body.declared_pledge ?? '0'),
    cost: BigInt(body.fixed_cost ?? '0'),
    margin: [margin, 1_000_000n],
  };
}

/**
 * Every registered pool. Read through Ogmios only: a public network has
 * thousands, which an explorer lists better than a wallet.
 */
export async function listStakePools(config: CardanoNetworkConfig): Promise<StakePool[]> {
  if (!usesKupmios(config)) {
    throw new InvalidInputError(
      `Listing pools needs Ogmios; look up a ${config.network} pool on an explorer and pass its id.`,
    );
  }
  const result = await ogmios<Record<string, OgmiosStakePool>>(config.ogmiosUrl, 'queryLedgerState/stakePools');
  return Promise.all(Object.values(result).map(fromOgmiosPool));
}

function keyDeposit(session: CardanoSession): bigint {
  const deposit = session.lucid.config().protocolParameters?.keyDeposit;
  if (deposit === undefined) {
    throw new NetworkError('Cardano protocol parameters are not loaded, so the stake deposit is unknown.');
  }
  return deposit;
}

/** Room for a certificate transaction's fee and change, lovelace. Advisory, as elsewhere. */
const FEE_HEADROOM = 1_000_000n;

async function signAndSubmit(
  builder: ReturnType<CardanoSession['lucid']['newTx']>,
  onStage?: StageReporter,
): Promise<string> {
  onStage?.('building');
  const completed = await builder.complete();
  onStage?.('signing');
  const signed = await completed.sign.withWallet().complete();
  onStage?.('submitting');
  const txHash = await signed.submit();
  onStage?.('submitted');
  return txHash;
}

export interface DelegateResult {
  readonly txHash: string;
  readonly poolId: string;
  /** The pool delegated to before, or null. */
  readonly previousPoolId: string | null;
  /** The deposit paid now, when this transaction also registered the stake key; else 0. */
  readonly depositPaid: bigint;
}

/**
 * Delegate the wallet's stake key to `pool`, registering it first, in the same
 * transaction, when it is not registered yet. Re-delegating moves it.
 */
export async function delegateStake(
  session: CardanoSession,
  pool: string,
  onStage?: StageReporter,
): Promise<DelegateResult> {
  const poolId = await normalizePoolId(pool);
  onStage?.('collecting-utxos');
  // Checked first: the ledger refuses a delegation to an unknown pool only at
  // submission, with an error that does not say which pool.
  if (!(await findStakePool(session.config, poolId))) {
    throw new StakingError(`No stake pool ${poolId} is registered on Cardano ${session.config.network}.`);
  }
  const account = await readStakeAccount(session);
  if (account.poolId === poolId) {
    throw new StakingError(`This stake key already delegates to ${poolId}.`);
  }
  const depositPaid = account.registered ? 0n : keyDeposit(session);
  const balance = await readCardanoBalance(session);
  if (balance.lovelace < depositPaid + FEE_HEADROOM) {
    throw new StakingError(
      `Not enough ADA: ${balance.lovelace} lovelace held, about ${depositPaid + FEE_HEADROOM} needed `
        + `(${depositPaid} for the stake key deposit, the rest for the fee).`,
    );
  }

  const builder = session.lucid.newTx();
  if (account.registered) {
    builder.delegate.ToPool(session.addresses.rewardAddress, poolId);
  } else {
    builder.registerAndDelegate.ToPool(session.addresses.rewardAddress, poolId);
  }
  const txHash = await signAndSubmit(builder, onStage);
  return { txHash, poolId, previousPoolId: account.poolId, depositPaid };
}

export interface WithdrawResult {
  readonly txHash: string;
  readonly withdrawn: bigint;
}

/** Withdraw all Cardano staking rewards to the wallet. */
export async function withdrawStakeRewards(
  session: CardanoSession,
  onStage?: StageReporter,
): Promise<WithdrawResult> {
  onStage?.('collecting-utxos');
  const account = await readStakeAccount(session);
  if (!account.registered) throw new StakingError('This stake key is not registered, so it has no rewards.');
  if (account.rewards === 0n) throw new StakingError('There are no Cardano staking rewards to withdraw.');
  const builder = session.lucid.newTx();
  // The whole balance: the ledger accepts a withdrawal of exactly that and nothing else.
  builder.withdraw(session.addresses.rewardAddress, account.rewards);
  return { txHash: await signAndSubmit(builder, onStage), withdrawn: account.rewards };
}

export interface UndelegateResult {
  readonly txHash: string;
  readonly refunded: bigint;
  readonly withdrawn: bigint;
}

/**
 * Stop staking: withdraw any rewards and deregister the stake key, which ends
 * its delegation and refunds the deposit. Both in one transaction, because the
 * ledger refuses to deregister a key that still has rewards.
 */
export async function undelegateStake(
  session: CardanoSession,
  onStage?: StageReporter,
): Promise<UndelegateResult> {
  onStage?.('collecting-utxos');
  const account = await readStakeAccount(session);
  if (!account.registered) throw new StakingError('This stake key is not registered.');
  const refunded = keyDeposit(session);
  // Lucid's deregistration certificate states the current deposit; the ledger
  // requires the one actually paid.
  if (account.deposit !== null && account.deposit !== refunded) {
    throw new StakingError(
      `The stake key paid a ${account.deposit} lovelace deposit, but the deposit is now ${refunded}; `
        + 'moth cannot build a deregistration that refunds the original.',
    );
  }
  const builder = session.lucid.newTx();
  if (account.rewards > 0n) builder.withdraw(session.addresses.rewardAddress, account.rewards);
  builder.deregister.Stake(session.addresses.rewardAddress);
  return { txHash: await signAndSubmit(builder, onStage), refunded, withdrawn: account.rewards };
}
