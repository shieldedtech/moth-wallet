import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Constr, Data, SLOT_CONFIG_NETWORK, type UTxO } from '@lucid-evolution/lucid';
import * as testnetData from '../../../src/cardano/blueprint-data-testnet.js';
import { parseCardanoBlueprint, type CardanoBlueprint } from '../../../src/cardano/blueprint.js';
import {
  NIGHT_REGISTRATION_TITLE,
  NIGHT_STAKING_TITLE,
  createDelegationLock,
  listDelegationLocks,
  midnightRewardAddressBytes,
  unbondDelegationLock,
  unlockDelegationLock,
} from '../../../src/cardano/locks.js';
import { cnightUnit, resolveCardanoNetwork, type CardanoNetworkConfig } from '../../../src/cardano/network.js';
import type { CardanoSession } from '../../../src/cardano/session.js';

const NODE4 = 'eb9a6a32ea722df3f2548e07b16345c3cb40cfa3ab013a508b017ab3';
const STAKE_KEY = '318fc57683779af9a0004672a5673e04d64f92fb7c1bf27a76ba4364';
const ADDRESS =
  'addr_test1qzc6dgpmvqc3fgzejw48t4zkcvr6xngzz8y2y2ja0hvq5jf33lzhdqmhntu6qqzxw2jkw0sy6e8e97mur0e85a46gdjqc4hhhg';
const PAYMENT_KEY = 'b1a6a03b603114a05993aa75d456c307a34d0211c8a22a5d7dd80a49';
const REWARD = 'cf18e9ae9634e06bc661f615e18a9e1b2db35ef7d9a3b46b00b147a5008a30d1';
const SCRIPT_HASH = testnetData.CNIGHT_GENERATES_DUST_HASH;

let config: CardanoNetworkConfig;

beforeAll(async () => {
  // Any valid script serves both titles here: the tests check the transactions moth builds, not the script.
  const validator = { compiledCode: testnetData.CNIGHT_GENERATES_DUST_CBOR, hash: SCRIPT_HASH };
  const blueprint: CardanoBlueprint = await parseCardanoBlueprint(
    JSON.stringify({
      preamble: { plutusVersion: 'v3' },
      validators: [
        { title: NIGHT_STAKING_TITLE, ...validator },
        { title: NIGHT_REGISTRATION_TITLE, ...validator },
      ],
    }),
  );
  config = resolveCardanoNetwork('local', { blueprint });
  SLOT_CONFIG_NETWORK.Custom = { zeroTime: 1_796_000_000_000, zeroSlot: 0, slotLength: 1_000 };
});

/** The return address of moth's own locks: this account's base address. */
const RETURN = new Constr(0, [
  new Constr(0, [PAYMENT_KEY]),
  new Constr(0, [new Constr(0, [new Constr(0, [STAKE_KEY])])]),
]);

function lockDatum(owner = STAKE_KEY, unbondAt: bigint | null = null): string {
  return Data.to(
    new Constr(0, [
      new Constr(0, [owner]),
      NODE4,
      REWARD,
      RETURN,
      unbondAt === null ? new Constr(1, []) : new Constr(0, [unbondAt]),
      new Map(),
    ]),
  );
}

function lockUtxo(index: number, datum: string, cnight = 0n): UTxO {
  return {
    txHash: index.toString(16).padStart(64, '0'),
    outputIndex: 0,
    address: 'addr_test1lock',
    assets: { lovelace: 2_000_000n, [SCRIPT_HASH]: 1n, ...(cnight ? { [cnightUnit(config)]: cnight } : {}) },
    datum,
  };
}

const REGISTRATION_NODE: UTxO = {
  txHash: 'aa'.repeat(32),
  outputIndex: 0,
  address: 'addr_test1registration',
  assets: { lovelace: 5_000_000n, [SCRIPT_HASH]: 1n },
  // Registration { active: True, crch, prev_crch, pool_id, … }
  datum: Data.to(new Constr(2, [new Constr(1, []), '02'.repeat(33), '', NODE4, ''])),
};

/** A session over these outputs whose builder records what it was asked to do. */
function sessionWith(outputs: UTxO[]) {
  const calls: Array<[string, ...unknown[]]> = [];
  const record = (name: string) => (...args: unknown[]) => {
    calls.push([name, ...args]);
    return builder;
  };
  const builder = {
    withdraw: record('withdraw'),
    attach: {
      WithdrawalValidator: record('attach.WithdrawalValidator'),
      MintingPolicy: record('attach.MintingPolicy'),
      SpendingValidator: record('attach.SpendingValidator'),
    },
    addSigner: record('addSigner'),
    readFrom: record('readFrom'),
    mintAssets: record('mintAssets'),
    collectFrom: record('collectFrom'),
    validTo: record('validTo'),
    validFrom: record('validFrom'),
    pay: { ToContract: record('pay.ToContract'), ToAddress: record('pay.ToAddress') },
    complete: async () => ({
      sign: { withWallet: () => ({ complete: async () => ({ submit: async () => 'f'.repeat(64) }) }) },
    }),
  };
  const utxosAtWithUnit = vi.fn(async () => outputs);
  const session = {
    config,
    addresses: { address: ADDRESS, rewardAddress: 'stake_test1uqccl3tksdme47dqqpr89ft88czdvnujld7phun6w6ayxeq0u7378', stakeKeyHash: STAKE_KEY },
    lucid: { newTx: () => builder, utxosAtWithUnit },
  } as unknown as CardanoSession;
  const named = (name: string) => calls.filter(([n]) => n === name).map(([, ...args]) => args);
  return { session, calls, named };
}

const LOCK = Data.to(new Constr(0, []));
const UNBOND = Data.to(new Constr(2, []));
const UNLOCK = Data.to(new Constr(3, []));

describe('midnightRewardAddressBytes', () => {
  it('reads an unshielded address of the network, or its bytes', () => {
    // Seed 0x…a1's address on local, whose bytes local-env's demo pays alice at.
    expect(midnightRewardAddressBytes('mn_addr_local1euvwnt5kxnsxh3np7c27rz57rvkmxhhhmx3mg6cqk9r62qy2xrgszmtcfc', 'local'))
      .toBe(REWARD);
    expect(midnightRewardAddressBytes(REWARD.toUpperCase(), 'local')).toBe(REWARD);
  });

  it('refuses another network, another kind of address, or the wrong length', () => {
    expect(() => midnightRewardAddressBytes('mn_addr_local1euvwnt5kxnsxh3np7c27rz57rvkmxhhhmx3mg6cqk9r62qy2xrgszmtcfc', 'preview'))
      .toThrow(/not a Midnight reward address/);
    expect(() => midnightRewardAddressBytes('ab'.repeat(33), 'local')).toThrow(/not a Midnight reward address/);
  });
});

describe('createDelegationLock', () => {
  it("mints the token into a lock naming the pool, owned by the stake key, returning to this account", async () => {
    const { session, named } = sessionWith([REGISTRATION_NODE]);
    const result = await createDelegationLock(session, { pool: NODE4, rewardAddress: REWARD, cnight: 5n });

    expect(result).toEqual({ txHash: 'f'.repeat(64), lockRef: `${'f'.repeat(64)}#0`, poolId: NODE4 });
    expect(named('withdraw')).toEqual([[expect.stringMatching(/^stake_test1/), 0n, LOCK]]);
    expect(named('mintAssets')).toEqual([[{ [SCRIPT_HASH]: 1n }, LOCK]]);
    expect(named('readFrom')).toEqual([[[REGISTRATION_NODE]]]);
    expect(named('addSigner')).toEqual([[session.addresses.rewardAddress]]);
    const [[address, datum, assets]] = named('pay.ToContract') as [[string, { value: string }, unknown]];
    expect(address).toMatch(/^addr_test1w/);
    expect(datum.value).toBe(lockDatum());
    expect(assets).toEqual({ lovelace: 2_000_000n, [SCRIPT_HASH]: 1n, [cnightUnit(config)]: 5n });
  });

  it('refuses a pool with no active registration', async () => {
    const inactive = {
      ...REGISTRATION_NODE,
      datum: Data.to(new Constr(2, [new Constr(0, []), '02'.repeat(33), '', NODE4, ''])),
    };
    await expect(createDelegationLock(sessionWith([inactive]).session, { pool: NODE4, rewardAddress: REWARD }))
      .rejects.toThrow(/no active registration/);
  });

  it('refuses a network without NIGHT staking', async () => {
    const preprod = { ...sessionWith([]).session, config: resolveCardanoNetwork('preprod') } as CardanoSession;
    await expect(createDelegationLock(preprod, { pool: NODE4, rewardAddress: REWARD })).rejects.toThrow(/not deployed/);
  });
});

describe('listDelegationLocks', () => {
  it("reads this account's locks, with when an unbonding one can be unlocked", async () => {
    const locks = [
      lockUtxo(1, lockDatum()),
      lockUtxo(2, lockDatum(STAKE_KEY, 1_796_000_100_000n), 7n),
      lockUtxo(3, lockDatum('ee'.repeat(28))),
      { ...lockUtxo(4, lockDatum()), datum: 'd87980' },
    ];
    const { session } = sessionWith(locks);
    const mine = await listDelegationLocks(session);
    expect(mine.map((l) => [l.txHash.slice(-1), l.cnight, l.unlockableAt])).toEqual([
      ['1', 0n, null],
      ['2', 7n, 1_796_000_100_000 + 240_000],
    ]);
    expect(mine[0]).toMatchObject({ poolId: NODE4, rewardAddress: REWARD, returnAddress: ADDRESS, ownerKeyHash: STAKE_KEY });
    await expect(listDelegationLocks(session, { all: true })).resolves.toHaveLength(3);
  });
});

describe('unbondDelegationLock', () => {
  it('sets unbond_at to the start of the slot that ends the validity interval, and nothing else', async () => {
    const lock = lockUtxo(1, lockDatum(), 7n);
    const { session, named } = sessionWith([lock]);
    const now = 1_796_000_050_400;
    const result = await unbondDelegationLock(session, `${lock.txHash}#0`, undefined, now);

    // now + 10 s falls in slot 60, which starts at zeroTime + 60 s.
    const unbondAt = 1_796_000_060_000;
    expect(result).toMatchObject({ unbondAt, unlockableAt: unbondAt + 240_000 });
    expect(named('validTo')).toEqual([[unbondAt]]);
    expect(named('collectFrom')).toEqual([[[lock], UNBOND]]);
    expect(named('withdraw')[0]![2]).toBe(UNBOND);
    const [[, datum, assets]] = named('pay.ToContract') as [[string, { value: string }, unknown]];
    expect(datum.value).toBe(lockDatum(STAKE_KEY, BigInt(unbondAt)));
    expect(assets).toEqual(lock.assets);
  });

  it('refuses a lock without cNIGHT, an unbonding one, and one it does not own', async () => {
    const plain = lockUtxo(1, lockDatum());
    const unbonding = lockUtxo(2, lockDatum(STAKE_KEY, 1n), 7n);
    const theirs = lockUtxo(3, lockDatum('ee'.repeat(28)), 7n);
    const { session } = sessionWith([plain, unbonding, theirs]);
    await expect(unbondDelegationLock(session, `${plain.txHash}#0`)).rejects.toThrow(/needs no unbond/);
    await expect(unbondDelegationLock(session, `${unbonding.txHash}#0`)).rejects.toThrow(/already unbonding/);
    await expect(unbondDelegationLock(session, `${theirs.txHash}#0`)).rejects.toThrow(/not this account's/);
    await expect(unbondDelegationLock(session, 'nope')).rejects.toThrow(/not an output reference/);
  });
});

describe('unlockDelegationLock', () => {
  it('unlocks a lock without cNIGHT at once: spend, burn, no output of its own', async () => {
    const lock = lockUtxo(1, lockDatum());
    const { session, named } = sessionWith([lock]);
    await expect(unlockDelegationLock(session, `${lock.txHash}#0`)).resolves.toMatchObject({ cnight: 0n });
    expect(named('collectFrom')).toEqual([[[lock], UNLOCK]]);
    expect(named('mintAssets')).toEqual([[{ [SCRIPT_HASH]: -1n }, UNLOCK]]);
    expect(named('validFrom')).toEqual([]);
    expect(named('pay.ToAddress')).toEqual([]);
  });

  it('pays a cNIGHT lock to its return address once the delay has passed, from a slot the chain has reached', async () => {
    const unbondAt = 1_796_000_060_000n;
    const lock = lockUtxo(1, lockDatum(STAKE_KEY, unbondAt), 7n);
    const { session, named } = sessionWith([lock]);

    const early = Number(unbondAt) + 240_000;
    await expect(unlockDelegationLock(session, `${lock.txHash}#0`, undefined, early))
      .rejects.toThrow(/can be unlocked in 1 s/);

    await unlockDelegationLock(session, `${lock.txHash}#0`, undefined, early + 1_500);
    expect(named('validFrom')).toEqual([[early]]);
    expect(named('pay.ToAddress')).toEqual([[ADDRESS, { lovelace: 2_000_000n, [cnightUnit(config)]: 7n }]]);
  });

  it('refuses a cNIGHT lock that is not unbonding', async () => {
    const lock = lockUtxo(1, lockDatum(), 7n);
    await expect(unlockDelegationLock(sessionWith([lock]).session, `${lock.txHash}#0`)).rejects.toThrow(/unbond it first/);
  });
});
