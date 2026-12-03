// What the Staking & rewards screen shows and offers, kept free of Ink so it can
// be tested on its own. The screen renders this; app.tsx fills it from core.

/** Midnight's side: block rewards owed to this wallet. */
export interface MidnightRewardsView {
  /** The 32-byte unshielded address rewards are credited to, hex. */
  readonly rewardAddress: string;
  /** STARs claimable now. */
  readonly claimable: bigint;
  /** STARs held in escrow for the Cardano stake key; null when it cannot be read. */
  readonly escrow: bigint | null;
  /** Why escrow is null, or how to release it. */
  readonly escrowNote?: string;
}

/** The Cardano stake key's delegation. */
export interface DelegationView {
  readonly stakeAddress: string;
  readonly stakeKeyHash: string;
  readonly registered: boolean;
  /** The pool's cold key hash, hex, or null. */
  readonly poolId: string | null;
  /** Cardano staking rewards, lovelace. */
  readonly rewards: bigint;
}

/** One delegation lock the stake key owns. */
export interface LockView {
  /** `<tx hash>#<index>`. */
  readonly ref: string;
  readonly poolId: string;
  readonly rewardAddress: string;
  readonly cnight: bigint;
  readonly lovelace: bigint;
  /** POSIX ms from which an unbonding cNIGHT lock can be unlocked; null while it stakes. */
  readonly unlockableAt: number | null;
}

export interface StakingOverview {
  readonly midnight: MidnightRewardsView | { readonly error: string };
  readonly delegation: DelegationView | { readonly error: string };
  /** Null where delegation locks are not deployed. */
  readonly locks: readonly LockView[] | null;
}

/** A pool to pick from, with its Midnight standing. */
export interface PoolView {
  readonly poolId: string;
  /** Cardano's margin, which Midnight's reward split uses too, as `n/d`. */
  readonly margin: string;
  /** Cardano's fixed cost per epoch, lovelace: what ADA delegators pay on Cardano. */
  readonly cost: bigint;
  readonly pledge: bigint;
  /** An active registration in the NIGHT registration set on Cardano. */
  readonly registeredOnCardano: boolean;
  /** Midnight admitted that registration; null when unknown. */
  readonly admitted: boolean | null;
  /** Midnight's fixed cost per Cardano epoch, STAR; null without a registration. */
  readonly fixedNight: bigint | null;
}

/** "yes", "-" or "?" for a pool column. */
export function yesNo(value: boolean | null): string {
  return value === null ? '?' : value ? 'yes' : '-';
}

export type StakingAction =
  | 'claim'
  | 'delegate'
  | 'lock'
  | 'unbond'
  | 'unlock'
  | 'withdraw'
  | 'undelegate'
  | 'registerPool'
  | 'deregisterPool';

export interface ActionItem {
  readonly id: StakingAction;
  readonly label: string;
  readonly description: string;
}

const hasData = <T extends object>(value: T | { readonly error: string }): value is T => !('error' in value);

/**
 * The actions worth offering in this state, in a fixed order. An action that
 * would only fail (unbonding with nothing to unbond) is left out rather than
 * offered and refused after a round trip to the chain.
 */
export function availableActions(overview: StakingOverview, now = Date.now()): ActionItem[] {
  const items: ActionItem[] = [];
  const midnight = hasData(overview.midnight) ? overview.midnight : null;
  const delegation = hasData(overview.delegation) ? overview.delegation : null;
  const locks = overview.locks ?? [];

  if (midnight && midnight.claimable > 0n) {
    items.push({ id: 'claim', label: 'Claim rewards', description: 'claim block rewards as unshielded NIGHT, no fee' });
  }
  if (delegation) {
    items.push({
      id: 'delegate',
      label: delegation.poolId ? 'Move delegation' : 'Delegate ADA',
      description: delegation.registered
        ? 'delegate this stake key to another pool'
        : 'register the stake key (a refundable deposit) and delegate it to a pool',
    });
  }
  if (overview.locks !== null) {
    items.push({ id: 'lock', label: 'Lock', description: 'name where a pool pays this stake key, optionally locking cNIGHT' });
    if (locks.some((l) => l.cnight > 0n && l.unlockableAt === null)) {
      items.push({ id: 'unbond', label: 'Unbond a lock', description: 'stop a cNIGHT lock staking; unlock it after the delay' });
    }
    if (locks.some((l) => unlockable(l, now))) {
      items.push({ id: 'unlock', label: 'Unlock a lock', description: 'take a lock off the address and get its ADA and cNIGHT back' });
    }
  }
  if (delegation && delegation.rewards > 0n) {
    items.push({ id: 'withdraw', label: 'Withdraw', description: 'withdraw Cardano staking rewards' });
  }
  if (delegation?.registered) {
    items.push({ id: 'undelegate', label: 'Undelegate', description: 'deregister the stake key and get its deposit back' });
  }
  if (overview.locks !== null) {
    items.push({ id: 'registerPool', label: 'Register pool', description: 'operators: register a Cardano pool as a block producer' });
    items.push({ id: 'deregisterPool', label: 'Deregister pool', description: "operators: deactivate a pool's registration, for good" });
  }
  return items;
}

/** Whether a lock can be unlocked now: one without cNIGHT any time, a cNIGHT lock once its delay is over. */
export function unlockable(lock: LockView, now = Date.now()): boolean {
  return lock.cnight === 0n || (lock.unlockableAt !== null && lock.unlockableAt <= now);
}

/** The locks an action applies to. */
export function locksFor(action: 'unbond' | 'unlock', locks: readonly LockView[], now = Date.now()): LockView[] {
  return action === 'unbond'
    ? locks.filter((l) => l.cnight > 0n && l.unlockableAt === null)
    : locks.filter((l) => unlockable(l, now));
}

/** A lock's state in words. */
export function lockState(lock: LockView, now = Date.now()): string {
  if (lock.unlockableAt === null) return lock.cnight > 0n ? 'staking' : 'staking, unlock any time';
  if (lock.unlockableAt <= now) return 'unlockable';
  return `unbonding, unlockable in ${Math.ceil((lock.unlockableAt - now) / 1000)} s`;
}

/** A six-decimal amount as typed, NIGHT or cNIGHT, to its smallest unit; null when it is not one. Blank is 0. */
export function parseSixDecimals(value: string): bigint | null {
  const text = value.trim();
  if (text === '') return 0n;
  if (!/^\d+(\.\d{1,6})?$/.test(text)) return null;
  const [whole, frac = ''] = text.split('.');
  return BigInt(whole!) * 1_000_000n + BigInt(frac.padEnd(6, '0'));
}

/** A smallest-unit amount with six decimals, trailing zeros trimmed. */
export function formatSixDecimals(value: bigint): string {
  const whole = value / 1_000_000n;
  const frac = (value % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/** A pool as typed: its 28-byte hex hash, or `pool1…`; null when it is neither. */
export function parsePoolInput(value: string): string | null {
  const text = value.trim();
  if (/^[0-9a-fA-F]{56}$/.test(text)) return text.toLowerCase();
  if (/^pool1[0-9a-z]{50,}$/.test(text)) return text;
  return null;
}
