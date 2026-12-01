import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveCardanoNetwork } from '../../../src/cardano/network.js';
import type { CardanoSession } from '../../../src/cardano/session.js';
import {
  StakingError,
  delegateStake,
  findStakePool,
  listStakePools,
  normalizePoolId,
  readStakeAccount,
  undelegateStake,
  withdrawStakeRewards,
} from '../../../src/cardano/staking.js';

const NODE4_HASH = 'eb9a6a32ea722df3f2548e07b16345c3cb40cfa3ab013a508b017ab3';
const NODE4 = 'pool1awdx5vh2wgkl8uj53crmzc69c095pnar4vqn55ytq9atxgdwljg';
const NODE5 = 'pool14g3acqtk3h00jguwmhm7v03n3ygcmamzkqcgrpuyfkt5xyzmlvm';
const STAKE = 'stake_test1uqccl3tksdme47dqqpr89ft88czdvnujld7phun6w6ayxeq0u7378';

function ogmiosPool(id: string) {
  return { id, pledge: { ada: { lovelace: 0 } }, cost: { ada: { lovelace: 340_000_000 } }, margin: '1/4' };
}

function rewardAccount(pool: string | null, rewards = 0, deposit = 400_000) {
  return {
    from: 'verificationKey',
    credential: '318fc57683779af9a0004672a5673e04d64f92fb7c1bf27a76ba4364',
    ...(pool ? { stakePool: { id: pool } } : {}),
    rewards: { ada: { lovelace: rewards } },
    deposit: { ada: { lovelace: deposit } },
  };
}

/** Answers Ogmios by method; records each call. */
function fakeOgmios(answers: Record<string, (params: unknown) => unknown>) {
  const calls: Array<{ method: string; params: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      const { method, params } = JSON.parse(String(init?.body)) as { method: string; params?: unknown };
      calls.push({ method, params });
      const answer = answers[method];
      if (!answer) throw new Error(`unexpected Ogmios call ${method}`);
      return Response.json({ jsonrpc: '2.0', method, result: answer(params) });
    }),
  );
  return calls;
}

/** The Ogmios of a devnet whose only pools are node-4 and node-5, with this reward account. */
function devnet(account: ReturnType<typeof rewardAccount> | null) {
  return fakeOgmios({
    'queryLedgerState/rewardAccountSummaries': () => (account ? [account] : []),
    'queryLedgerState/stakePools': (params) => {
      const all = { [NODE4]: ogmiosPool(NODE4), [NODE5]: ogmiosPool(NODE5) };
      const wanted = (params as { stakePools?: Array<{ id: string }> } | undefined)?.stakePools;
      if (!wanted) return all;
      return Object.fromEntries(wanted.filter(({ id }) => id in all).map(({ id }) => [id, all[id as keyof typeof all]]));
    },
  });
}

/** A session whose transaction builder records what it was asked to do. */
function sessionWith(lovelace = 100_000_000n) {
  const actions: string[] = [];
  const builder = {
    registerAndDelegate: { ToPool: vi.fn((addr: string, pool: string) => actions.push(`registerAndDelegate ${addr} ${pool}`)) },
    delegate: { ToPool: vi.fn((addr: string, pool: string) => actions.push(`delegate ${addr} ${pool}`)) },
    withdraw: vi.fn((addr: string, amount: bigint) => actions.push(`withdraw ${addr} ${amount}`)),
    deregister: { Stake: vi.fn((addr: string) => actions.push(`deregister ${addr}`)) },
    complete: async () => ({
      sign: { withWallet: () => ({ complete: async () => ({ submit: async () => 'f'.repeat(64) }) }) },
    }),
  };
  const session = {
    config: resolveCardanoNetwork('local'),
    addresses: { rewardAddress: STAKE },
    lucid: {
      newTx: () => builder,
      config: () => ({ protocolParameters: { keyDeposit: 400_000n } }),
      wallet: () => ({ getUtxos: async () => [{ assets: { lovelace } }] }),
    },
  } as unknown as CardanoSession;
  return { session, actions };
}

afterEach(() => vi.unstubAllGlobals());

describe('normalizePoolId', () => {
  it('takes the cold key hash midnight-node names pools by, or a pool1 id', async () => {
    await expect(normalizePoolId(NODE4_HASH)).resolves.toBe(NODE4);
    await expect(normalizePoolId(NODE4_HASH.toUpperCase())).resolves.toBe(NODE4);
    await expect(normalizePoolId(` ${NODE4} `)).resolves.toBe(NODE4);
  });

  it('refuses anything else, including a mistyped bech32', async () => {
    await expect(normalizePoolId('eb9a6a32')).rejects.toThrow(/not a pool id/);
    await expect(normalizePoolId(`${NODE4.slice(0, -1)}x`)).rejects.toThrow(/not a pool id/);
  });
});

describe('readStakeAccount', () => {
  it('reads Ogmios v7, whose answer Lucid rejects', async () => {
    const calls = devnet(rewardAccount(NODE4, 1_500_000));
    const { session } = sessionWith();
    await expect(readStakeAccount(session)).resolves.toEqual({
      registered: true,
      poolId: NODE4,
      rewards: 1_500_000n,
      deposit: 400_000n,
    });
    expect(calls[0]).toEqual({ method: 'queryLedgerState/rewardAccountSummaries', params: { keys: [STAKE] } });
  });

  it("reads Ogmios v6's object keyed by credential", async () => {
    fakeOgmios({
      'queryLedgerState/rewardAccountSummaries': () => ({
        abc: { delegate: { id: NODE5 }, rewards: { ada: { lovelace: 0 } }, deposit: { ada: { lovelace: 2_000_000 } } },
      }),
    });
    const { session } = sessionWith();
    await expect(readStakeAccount(session)).resolves.toMatchObject({ registered: true, poolId: NODE5 });
  });

  it('tells an unregistered key from a registered one that delegates nowhere', async () => {
    devnet(null);
    const { session } = sessionWith();
    await expect(readStakeAccount(session)).resolves.toMatchObject({ registered: false, poolId: null });
    devnet(rewardAccount(null));
    await expect(readStakeAccount(session)).resolves.toMatchObject({ registered: true, poolId: null });
  });

  it("reads a Blockfrost account, whose 404 means never registered", async () => {
    const config = resolveCardanoNetwork('preprod', { blockfrostProjectId: 'p' });
    const session = { config, addresses: { rewardAddress: STAKE } } as unknown as CardanoSession;
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ active: true, pool_id: NODE4, withdrawable_amount: '7' })));
    await expect(readStakeAccount(session)).resolves.toEqual({
      registered: true, poolId: NODE4, rewards: 7n, deposit: null,
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
    await expect(readStakeAccount(session)).resolves.toMatchObject({ registered: false });
  });
});

describe('stake pools', () => {
  it('finds a pool by either id form, with its hex hash and terms', async () => {
    devnet(null);
    const config = resolveCardanoNetwork('local');
    await expect(findStakePool(config, NODE4_HASH)).resolves.toEqual({
      id: NODE4, hash: NODE4_HASH, pledge: 0n, cost: 340_000_000n, margin: [1n, 4n],
    });
    await expect(findStakePool(config, '00'.repeat(28))).resolves.toBeNull();
  });

  it('lists the devnet pools, and leaves a public network to an explorer', async () => {
    devnet(null);
    await expect(listStakePools(resolveCardanoNetwork('local'))).resolves.toHaveLength(2);
    await expect(listStakePools(resolveCardanoNetwork('preprod'))).rejects.toThrow(/explorer/);
  });
});

describe('delegateStake', () => {
  it('registers and delegates in one transaction when the key is not registered', async () => {
    devnet(null);
    const { session, actions } = sessionWith();
    const result = await delegateStake(session, NODE4_HASH);
    expect(actions).toEqual([`registerAndDelegate ${STAKE} ${NODE4}`]);
    expect(result).toMatchObject({ poolId: NODE4, previousPoolId: null, depositPaid: 400_000n });
  });

  it('moves a registered key without a second deposit', async () => {
    devnet(rewardAccount(NODE4));
    const { session, actions } = sessionWith();
    const result = await delegateStake(session, NODE5);
    expect(actions).toEqual([`delegate ${STAKE} ${NODE5}`]);
    expect(result).toMatchObject({ previousPoolId: NODE4, depositPaid: 0n });
  });

  it('refuses the pool it already delegates to, an unknown pool, and too little ADA', async () => {
    devnet(rewardAccount(NODE4));
    await expect(delegateStake(sessionWith().session, NODE4)).rejects.toThrow(/already delegates/);
    await expect(delegateStake(sessionWith().session, '00'.repeat(28))).rejects.toThrow(/No stake pool/);
    devnet(null);
    await expect(delegateStake(sessionWith(1_000_000n).session, NODE4)).rejects.toBeInstanceOf(StakingError);
  });
});

describe('withdrawStakeRewards and undelegateStake', () => {
  it('withdraws the whole reward balance, which is all the ledger accepts', async () => {
    devnet(rewardAccount(NODE4, 2_500_000));
    const { session, actions } = sessionWith();
    await expect(withdrawStakeRewards(session)).resolves.toMatchObject({ withdrawn: 2_500_000n });
    expect(actions).toEqual([`withdraw ${STAKE} 2500000`]);
  });

  it('has nothing to withdraw without rewards', async () => {
    devnet(rewardAccount(NODE4));
    await expect(withdrawStakeRewards(sessionWith().session)).rejects.toThrow(/no Cardano staking rewards/);
  });

  it('withdraws before deregistering, which the ledger requires, and refunds the deposit', async () => {
    devnet(rewardAccount(NODE4, 900));
    const { session, actions } = sessionWith();
    await expect(undelegateStake(session)).resolves.toMatchObject({ refunded: 400_000n, withdrawn: 900n });
    expect(actions).toEqual([`withdraw ${STAKE} 900`, `deregister ${STAKE}`]);
  });

  it('refuses a deregistration whose certificate would state the wrong deposit', async () => {
    devnet(rewardAccount(NODE4, 0, 2_000_000));
    await expect(undelegateStake(sessionWith().session)).rejects.toThrow(/deposit is now/);
  });

  it('refuses an unregistered key', async () => {
    devnet(null);
    await expect(undelegateStake(sessionWith().session)).rejects.toThrow(/not registered/);
  });
});
