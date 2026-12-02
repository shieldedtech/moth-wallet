import { describe, expect, it } from 'vitest';
import {
  availableActions,
  formatSixDecimals,
  lockState,
  locksFor,
  parsePoolInput,
  parseSixDecimals,
  type LockView,
  type StakingOverview,
} from '../../src/screens/staking-model.js';

const NOW = 1_800_000_000_000;
const POOL = 'eb9a6a32ea722df3f2548e07b16345c3cb40cfa3ab013a508b017ab3';

const lock = (over: Partial<LockView>): LockView => ({
  ref: `${'ab'.repeat(32)}#0`, poolId: POOL, rewardAddress: 'cd'.repeat(32), cnight: 0n, lovelace: 2_000_000n, unlockableAt: null, ...over,
});

const overview = (over: Partial<StakingOverview> = {}): StakingOverview => ({
  midnight: { rewardAddress: 'cd'.repeat(32), claimable: 0n, escrow: 0n },
  delegation: { stakeAddress: 'stake_test1…', stakeKeyHash: 'ef'.repeat(28), registered: false, poolId: null, rewards: 0n },
  locks: [],
  ...over,
});

const ids = (o: StakingOverview) => availableActions(o, NOW).map((a) => a.id);

describe('availableActions', () => {
  it('offers delegating, locking and pool registration to a fresh account, and nothing that would only fail', () => {
    expect(ids(overview())).toEqual(['delegate', 'lock', 'registerPool', 'deregisterPool']);
  });

  it('offers a claim only when something is claimable, and the Cardano rewards actions only when they apply', () => {
    const o = overview({
      midnight: { rewardAddress: 'cd'.repeat(32), claimable: 5n, escrow: 0n },
      delegation: { stakeAddress: 's', stakeKeyHash: 'ef'.repeat(28), registered: true, poolId: POOL, rewards: 3n },
    });
    expect(ids(o)).toEqual(['claim', 'delegate', 'lock', 'withdraw', 'undelegate', 'registerPool', 'deregisterPool']);
    expect(availableActions(o, NOW).find((a) => a.id === 'delegate')!.label).toBe('Move delegation');
  });

  it('offers unbond for a staking cNIGHT lock and unlock for a lock it can take off now', () => {
    expect(ids(overview({ locks: [lock({ cnight: 7n })] }))).toContain('unbond');
    expect(ids(overview({ locks: [lock({ cnight: 7n })] }))).not.toContain('unlock');
    expect(ids(overview({ locks: [lock({ cnight: 7n, unlockableAt: NOW + 1 })] }))).not.toContain('unlock');
    expect(ids(overview({ locks: [lock({ cnight: 7n, unlockableAt: NOW })] }))).toContain('unlock');
    expect(ids(overview({ locks: [lock({})] }))).toContain('unlock');
  });

  it('offers no lock or pool actions where NIGHT staking is not deployed', () => {
    expect(ids(overview({ locks: null }))).toEqual(['delegate']);
  });

  it('still offers the Cardano side when Midnight cannot be read, and the other way round', () => {
    expect(ids(overview({ midnight: { error: 'down' } }))).toContain('delegate');
    expect(ids(overview({ delegation: { error: 'down' }, midnight: { rewardAddress: 'x', claimable: 1n, escrow: null } })))
      .toEqual(['claim', 'lock', 'registerPool', 'deregisterPool']);
  });
});

describe('locks', () => {
  const staking = lock({ cnight: 7n });
  const plain = lock({ ref: 'p#0' });
  const waiting = lock({ ref: 'w#0', cnight: 7n, unlockableAt: NOW + 90_500 });
  const ready = lock({ ref: 'r#0', cnight: 7n, unlockableAt: NOW - 1 });

  it('picks the locks each action applies to', () => {
    expect(locksFor('unbond', [staking, plain, waiting, ready], NOW)).toEqual([staking]);
    expect(locksFor('unlock', [staking, plain, waiting, ready], NOW)).toEqual([plain, ready]);
  });

  it('says what state a lock is in', () => {
    expect(lockState(staking, NOW)).toBe('staking');
    expect(lockState(plain, NOW)).toBe('staking, unlock any time');
    expect(lockState(waiting, NOW)).toBe('unbonding, unlockable in 91 s');
    expect(lockState(ready, NOW)).toBe('unlockable');
  });
});

describe('input', () => {
  it('reads six-decimal amounts, blank as zero, and refuses the rest', () => {
    expect(parseSixDecimals('')).toBe(0n);
    expect(parseSixDecimals('1000')).toBe(1_000_000_000n);
    expect(parseSixDecimals(' 0.000001 ')).toBe(1n);
    expect(parseSixDecimals('1.2345678')).toBeNull();
    expect(parseSixDecimals('-1')).toBeNull();
    expect(formatSixDecimals(1_500_000n)).toBe('1.5');
    expect(formatSixDecimals(0n)).toBe('0');
  });

  it('reads a pool by its hex hash or pool1 id', () => {
    expect(parsePoolInput(POOL.toUpperCase())).toBe(POOL);
    expect(parsePoolInput('pool1awdx5vh2wgkl8uj53crmzc69c095pnar4vqn55ytq9atxgdwljg')).toMatch(/^pool1/);
    expect(parsePoolInput('eb9a6a32')).toBeNull();
  });
});
