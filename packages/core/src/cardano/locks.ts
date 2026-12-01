import type { Constr, Data as LucidData, Script, UTxO } from '@lucid-evolution/lucid';
import { MidnightBech32m, UnshieldedAddress } from '@midnightntwrk/wallet-sdk/address-format';
import { InvalidInputError, WalletError } from '../types/errors.js';
import { blueprintValidator } from './blueprint.js';
import { cnightUnit, type CardanoNetworkConfig, type NightStakingParameters } from './network.js';
import type { StageReporter } from './registration.js';
import { scanUtxosWithUnit } from './scan.js';
import type { CardanoSession } from './session.js';
import { normalizePoolId } from './staking.js';

/**
 * NIGHT staking delegation locks (midnight-reserve-contracts `night_staking`).
 *
 * A lock is one UTxO at `night_staking`'s address holding its token, ADA and
 * maybe cNIGHT, with an inline `DelegationLock` datum naming a pool, a Midnight
 * reward address and the Cardano address its cNIGHT returns to. Every
 * transaction on a lock withdraws zero from the script's stake credential with
 * a `StakingAction` redeemer, which is where the script checks it. moth's locks
 * are owned by the account's stake key, so a lock without cNIGHT names where
 * that key's ADA delegation is paid on Midnight.
 */

export const NIGHT_STAKING_TITLE = 'night_staking.night_staking.else';
export const NIGHT_REGISTRATION_TITLE = 'night_registration.night_registration.else';

/** `StakingAction`'s constructor indices. */
const STAKING_ACTION = { Lock: 0, Update: 1, Unbond: 2, Unlock: 3 } as const;

/** One delegation lock, as moth reads its datum and value. */
export interface DelegationLock {
  readonly txHash: string;
  readonly outputIndex: number;
  /** The owner's key hash, or null for a lock a script owns. */
  readonly ownerKeyHash: string | null;
  /** The pool's cold key hash, hex. */
  readonly poolId: string;
  /** The Midnight unshielded address that claims the rewards, 32 bytes hex. */
  readonly rewardAddress: string;
  /** Where an Unlock returns the cNIGHT, bech32; null for an address moth cannot rebuild. */
  readonly returnAddress: string | null;
  /** POSIX milliseconds of the unbond; null while the lock stakes. */
  readonly unbondAt: number | null;
  /** POSIX milliseconds from which an unbonding cNIGHT lock can be unlocked. */
  readonly unlockableAt: number | null;
  readonly lovelace: bigint;
  /** cNIGHT in STARs; 0 for a lock that only names a reward address. */
  readonly cnight: bigint;
  readonly utxo: UTxO;
}

export class LockError extends WalletError {
  constructor(message: string) {
    super('WALLET_ERROR', message);
    this.name = 'LockError';
  }
}

function stakingParameters(config: CardanoNetworkConfig): NightStakingParameters {
  if (!config.staking) {
    throw new LockError(`NIGHT staking is not deployed on Cardano ${config.network}.`);
  }
  return config.staking;
}

interface StakingContracts {
  readonly script: Script;
  readonly hash: string;
  readonly lockAddress: string;
  readonly withdrawalAddress: string;
  readonly registration: { readonly hash: string; readonly address: string };
}

async function stakingContracts(config: CardanoNetworkConfig): Promise<StakingContracts> {
  const { validatorToAddress, validatorToRewardAddress } = await import('@lucid-evolution/lucid');
  const staking = blueprintValidator(config, NIGHT_STAKING_TITLE);
  const registration = blueprintValidator(config, NIGHT_REGISTRATION_TITLE);
  return {
    script: staking.script,
    hash: staking.hash,
    lockAddress: validatorToAddress(config.network, staking.script),
    withdrawalAddress: validatorToRewardAddress(config.network, staking.script),
    registration: {
      hash: registration.hash,
      address: validatorToAddress(config.network, registration.script),
    },
  };
}

/**
 * A Midnight reward address as a lock records it: the 32-byte unshielded user
 * address, from an `mn_addr…` address of this network or as hex.
 */
export function midnightRewardAddressBytes(address: string, midnightNetworkId: string): string {
  const text = address.trim();
  if (/^[0-9a-fA-F]{64}$/.test(text)) return text.toLowerCase();
  try {
    const decoded = MidnightBech32m.parse(text).decode(UnshieldedAddress, midnightNetworkId as never);
    const bytes = Buffer.from((decoded as { data: Uint8Array }).data).toString('hex');
    if (bytes.length === 64) return bytes;
  } catch {
    // Reported below with the accepted forms.
  }
  throw new InvalidInputError(
    `"${address}" is not a Midnight reward address: give an unshielded mn_addr… address of `
      + `${midnightNetworkId} or its 32 bytes in hex.`,
  );
}

/** `cardano/address/Credential`: VerificationKey 0, Script 1. */
async function credentialData(type: 'Key' | 'Script', hash: string): Promise<LucidData> {
  const { Constr } = await import('@lucid-evolution/lucid');
  return new Constr(type === 'Key' ? 0 : 1, [hash]);
}

/** A bech32 address as the Plutus `Address` a datum holds. */
async function addressData(address: string): Promise<LucidData> {
  const { Constr, getAddressDetails } = await import('@lucid-evolution/lucid');
  const { paymentCredential, stakeCredential } = getAddressDetails(address);
  if (!paymentCredential) throw new InvalidInputError(`${address} has no payment credential.`);
  const stake = stakeCredential
    ? new Constr(0, [new Constr(0, [await credentialData(stakeCredential.type, stakeCredential.hash)])])
    : new Constr(1, []);
  return new Constr(0, [await credentialData(paymentCredential.type, paymentCredential.hash), stake]);
}

/** A Plutus `Credential` as Lucid's credential type. */
function credentialOf(data: LucidData): { type: 'Key' | 'Script'; hash: string } | null {
  const c = data as Constr<LucidData>;
  if (typeof c?.index !== 'number' || typeof c.fields?.[0] !== 'string') return null;
  return { type: c.index === 0 ? 'Key' : 'Script', hash: c.fields[0] };
}

/** The bech32 address of a Plutus `Address`; null for a pointer stake credential. */
async function addressFromData(data: LucidData, config: CardanoNetworkConfig): Promise<string | null> {
  const { credentialToAddress } = await import('@lucid-evolution/lucid');
  const address = data as Constr<LucidData>;
  const payment = credentialOf(address.fields?.[0] as LucidData);
  const option = address.fields?.[1] as Constr<LucidData> | undefined;
  if (!payment || !option) return null;
  if (option.index === 1) return credentialToAddress(config.network, payment);
  const stake = option.fields[0] as Constr<LucidData>;
  if (stake.index !== 0) return null;
  const stakeCredential = credentialOf(stake.fields[0] as LucidData);
  return stakeCredential ? credentialToAddress(config.network, payment, stakeCredential) : null;
}

async function actionRedeemer(action: keyof typeof STAKING_ACTION): Promise<string> {
  const { Constr, Data } = await import('@lucid-evolution/lucid');
  return Data.to(new Constr(STAKING_ACTION[action], []));
}

/** A `DelegationLock` datum, decoded loosely; null when it is not one. */
async function decodeLock(utxo: UTxO, config: CardanoNetworkConfig): Promise<DelegationLock | null> {
  if (!utxo.datum) return null;
  const { Constr, Data } = await import('@lucid-evolution/lucid');
  let datum: LucidData;
  try {
    datum = Data.from(utxo.datum);
  } catch {
    return null;
  }
  if (!(datum instanceof Constr) || datum.index !== 0 || datum.fields.length !== 6) return null;
  const [owner, pool, reward, returnAddress, unbond] = datum.fields;
  if (!(owner instanceof Constr) || typeof pool !== 'string' || typeof reward !== 'string') return null;
  if (!(unbond instanceof Constr)) return null;
  const unbondAt = unbond.index === 0 ? Number(unbond.fields[0] as bigint) : null;
  return {
    txHash: utxo.txHash,
    outputIndex: utxo.outputIndex,
    ownerKeyHash: owner.index === 0 ? (owner.fields[0] as string) : null,
    poolId: pool,
    rewardAddress: reward,
    returnAddress: await addressFromData(returnAddress!, config),
    unbondAt,
    unlockableAt: unbondAt === null ? null : unbondAt + stakingParameters(config).unbondingDelayMs,
    lovelace: utxo.assets.lovelace ?? 0n,
    cnight: utxo.assets[cnightUnit(config)] ?? 0n,
    utxo,
  };
}

/**
 * The delegation locks at `night_staking`'s address. Only this account's,
 * those its stake key owns, unless `all` is set.
 */
export async function listDelegationLocks(
  session: CardanoSession,
  options: { readonly all?: boolean } = {},
): Promise<DelegationLock[]> {
  stakingParameters(session.config);
  const contracts = await stakingContracts(session.config);
  const scanned = await scanUtxosWithUnit(session, contracts.lockAddress, contracts.hash);
  const locks: DelegationLock[] = [];
  for (const output of scanned) {
    const lock = await decodeLock(await output.resolve(), session.config);
    if (!lock) continue;
    if (!options.all && lock.ownerKeyHash !== session.addresses.stakeKeyHash) continue;
    locks.push(lock);
  }
  return locks;
}

/**
 * The pool's active node in the NIGHT registration set, which a Lock reads as
 * a reference input to prove the pool is registered for Midnight.
 */
export async function findPoolRegistration(session: CardanoSession, poolId: string): Promise<UTxO | null> {
  const { Constr, Data } = await import('@lucid-evolution/lucid');
  const { registration } = await stakingContracts(session.config);
  for (const output of await scanUtxosWithUnit(session, registration.address, registration.hash)) {
    if (!output.datum) continue;
    let node: LucidData;
    try {
      node = Data.from(output.datum);
    } catch {
      continue;
    }
    // Node: Tail 0, Reserved 1, Registration 2 { active: Bool (True is 1), crch, prev_crch, pool_id, … }.
    if (!(node instanceof Constr) || node.index !== 2) continue;
    const [active, , , pool] = node.fields;
    if (active instanceof Constr && active.index === 1 && pool === poolId) return output.resolve();
  }
  return null;
}

/** The account's own lock at `txHash#outputIndex`. */
async function ownLock(session: CardanoSession, ref: string): Promise<DelegationLock> {
  const [txHash, index] = ref.split('#');
  const outputIndex = Number(index);
  if (!txHash || !/^[0-9a-fA-F]{64}$/.test(txHash) || !Number.isInteger(outputIndex)) {
    throw new InvalidInputError(`"${ref}" is not an output reference; give it as <tx hash>#<index>.`);
  }
  const locks = await listDelegationLocks(session, { all: true });
  const lock = locks.find((l) => l.txHash === txHash.toLowerCase() && l.outputIndex === outputIndex);
  if (!lock) throw new LockError(`${ref} is not a delegation lock.`);
  if (lock.ownerKeyHash !== session.addresses.stakeKeyHash) {
    throw new LockError(`${ref} is owned by ${lock.ownerKeyHash ?? 'a script'}, not this account's stake key.`);
  }
  return lock;
}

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

/**
 * The withdrawal every lock transaction makes: zero from `night_staking`'s
 * stake credential, which runs the script with the action. The owner's stake
 * key signs, as the script's owner check requires.
 */
async function withStakingAction(
  builder: ReturnType<CardanoSession['lucid']['newTx']>,
  session: CardanoSession,
  contracts: StakingContracts,
  action: keyof typeof STAKING_ACTION,
): Promise<string> {
  const redeemer = await actionRedeemer(action);
  builder.withdraw(contracts.withdrawalAddress, 0n, redeemer);
  builder.attach.WithdrawalValidator(contracts.script);
  builder.addSigner(session.addresses.rewardAddress);
  return redeemer;
}

export interface CreateLockRequest {
  /** The pool, `pool1…` or its cold key hash in hex. It must be registered for Midnight. */
  readonly pool: string;
  /** The Midnight reward address, 32 bytes hex (see `midnightRewardAddressBytes`). */
  readonly rewardAddress: string;
  /** cNIGHT to lock, in STARs; 0 or absent for a lock that only names a reward address. */
  readonly cnight?: bigint;
}

export interface CreateLockResult {
  readonly txHash: string;
  /** The lock is the transaction's first output. */
  readonly lockRef: string;
  readonly poolId: string;
}

/**
 * Create a delegation lock owned by this account's stake key. Its cNIGHT, if
 * any, returns to this account's address at an Unlock.
 */
export async function createDelegationLock(
  session: CardanoSession,
  request: CreateLockRequest,
  onStage?: StageReporter,
): Promise<CreateLockResult> {
  const params = stakingParameters(session.config);
  const { CML, Constr, Data } = await import('@lucid-evolution/lucid');
  const poolId = CML.Ed25519KeyHash.from_bech32(await normalizePoolId(request.pool)).to_hex();
  if (!/^[0-9a-f]{64}$/.test(request.rewardAddress)) {
    throw new InvalidInputError('The reward address must be 32 bytes of hex.');
  }
  const cnight = request.cnight ?? 0n;
  if (cnight < 0n) throw new InvalidInputError('The cNIGHT amount cannot be negative.');

  onStage?.('collecting-utxos');
  const contracts = await stakingContracts(session.config);
  const node = await findPoolRegistration(session, poolId);
  if (!node) {
    throw new LockError(`Pool ${poolId} has no active registration in the NIGHT registration set.`);
  }

  const datum = Data.to(
    new Constr(0, [
      await credentialData('Key', session.addresses.stakeKeyHash),
      poolId,
      request.rewardAddress,
      await addressData(session.addresses.address),
      new Constr(1, []),
      new Map(),
    ]),
  );
  const assets: Record<string, bigint> = {
    lovelace: BigInt(params.lockDepositLovelace),
    [contracts.hash]: 1n,
    ...(cnight > 0n ? { [cnightUnit(session.config)]: cnight } : {}),
  };

  const builder = session.lucid.newTx();
  const lock = await withStakingAction(builder, session, contracts, 'Lock');
  builder.readFrom([node]);
  builder.mintAssets({ [contracts.hash]: 1n }, lock);
  builder.attach.MintingPolicy(contracts.script);
  // The first output, as the script requires. Lucid raises its ADA to the
  // ledger's minimum if the deposit is below it.
  builder.pay.ToContract(contracts.lockAddress, { kind: 'inline', value: datum }, assets);
  const txHash = await signAndSubmit(builder, onStage);
  return { txHash, lockRef: `${txHash}#0`, poolId };
}

export interface UnbondResult {
  readonly txHash: string;
  readonly lockRef: string;
  readonly unbondAt: number;
  readonly unlockableAt: number;
}

/**
 * Unbond a cNIGHT lock: it stays at the address with `unbond_at` set and
 * counts for no stake snapshot from then on; `unlockDelegationLock` returns
 * its cNIGHT once the unbonding delay has passed.
 */
export async function unbondDelegationLock(
  session: CardanoSession,
  ref: string,
  onStage?: StageReporter,
  now = Date.now(),
): Promise<UnbondResult> {
  const params = stakingParameters(session.config);
  const { Constr, Data, slotToUnixTime, unixTimeToSlot } = await import('@lucid-evolution/lucid');
  onStage?.('collecting-utxos');
  const lock = await ownLock(session, ref);
  if (lock.unbondAt !== null) throw new LockError(`${ref} is already unbonding.`);
  if (lock.cnight === 0n) {
    throw new LockError(`${ref} holds no cNIGHT, so it needs no unbond: unlock it at once.`);
  }
  const contracts = await stakingContracts(session.config);

  // `unbond_at` must equal the validity interval's upper bound as the script
  // sees it, which is the start of the bound's slot.
  const network = session.config.network;
  const unbondAt = slotToUnixTime(network, unixTimeToSlot(network, now + params.unbondWindowMs));
  // Everything else stays exactly as it was, so the datum is edited, not rebuilt.
  const before = Data.from(lock.utxo.datum!) as Constr<LucidData>;
  const after = new Constr(0, [...before.fields.slice(0, 4), new Constr(0, [BigInt(unbondAt)]), before.fields[5]!]);

  const builder = session.lucid.newTx();
  const unbond = await withStakingAction(builder, session, contracts, 'Unbond');
  builder.collectFrom([lock.utxo], unbond);
  builder.attach.SpendingValidator(contracts.script);
  // The first output; only its ADA may rise, for the longer datum.
  builder.pay.ToContract(contracts.lockAddress, { kind: 'inline', value: Data.to(after) }, lock.utxo.assets);
  builder.validTo(unbondAt);
  const txHash = await signAndSubmit(builder, onStage);
  return { txHash, lockRef: `${txHash}#0`, unbondAt, unlockableAt: unbondAt + params.unbondingDelayMs };
}

export interface UnlockResult {
  readonly txHash: string;
  readonly cnight: bigint;
  readonly lovelace: bigint;
}

/**
 * Unlock a lock: burn its token and take it off the address. A lock without
 * cNIGHT unlocks at once, its ADA to this account; a cNIGHT lock only once its
 * unbonding delay has passed, its cNIGHT and ADA to its return address.
 */
export async function unlockDelegationLock(
  session: CardanoSession,
  ref: string,
  onStage?: StageReporter,
  now = Date.now(),
): Promise<UnlockResult> {
  stakingParameters(session.config);
  const { slotToUnixTime, unixTimeToSlot } = await import('@lucid-evolution/lucid');
  onStage?.('collecting-utxos');
  const lock = await ownLock(session, ref);
  const contracts = await stakingContracts(session.config);

  const builder = session.lucid.newTx();
  const unlock = await withStakingAction(builder, session, contracts, 'Unlock');
  builder.collectFrom([lock.utxo], unlock);
  builder.attach.SpendingValidator(contracts.script);
  builder.mintAssets({ [contracts.hash]: -1n }, unlock);
  builder.attach.MintingPolicy(contracts.script);

  if (lock.cnight > 0n) {
    if (!lock.returnAddress) throw new LockError(`${ref} returns its cNIGHT to an address moth cannot rebuild.`);
    if (lock.unlockableAt === null) {
      throw new LockError(`${ref} holds cNIGHT and is not unbonding: unbond it first.`);
    }
    // The lower bound is the start of a slot the chain has reached; one slot of
    // margin keeps it there when this clock runs ahead of the tip.
    const network = session.config.network;
    const lower = slotToUnixTime(network, unixTimeToSlot(network, now) - 1);
    if (lower < lock.unlockableAt) {
      const seconds = Math.ceil((lock.unlockableAt - lower) / 1000);
      throw new LockError(`${ref} can be unlocked in ${seconds} s, once its unbonding delay has passed.`);
    }
    builder.validFrom(lower);
    // The first output: the lock's cNIGHT, with its ADA, at its return address.
    builder.pay.ToAddress(lock.returnAddress, {
      lovelace: lock.lovelace,
      [cnightUnit(session.config)]: lock.cnight,
    });
  }
  const txHash = await signAndSubmit(builder, onStage);
  return { txHash, cnight: lock.cnight, lovelace: lock.lovelace };
}
