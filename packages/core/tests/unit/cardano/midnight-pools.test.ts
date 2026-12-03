import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Constr, Data, type UTxO } from '@lucid-evolution/lucid';
import * as testnetData from '../../../src/cardano/blueprint-data-testnet.js';
import { parseCardanoBlueprint } from '../../../src/cardano/blueprint.js';
import { NIGHT_REGISTRATION_TITLE } from '../../../src/cardano/locks.js';
import { listMidnightPools } from '../../../src/cardano/midnight-pools.js';
import { resolveCardanoNetwork, type CardanoNetworkConfig } from '../../../src/cardano/network.js';
import type { CardanoReader } from '../../../src/cardano/session.js';
import { readAdmittedPools } from '../../../src/network/runtime-api.js';

const NETWORK = { id: 'local', nodeUrl: 'ws://localhost:9933', indexerUrl: 'http://localhost:8088' } as never;
const NODE4 = 'eb9a6a32ea722df3f2548e07b16345c3cb40cfa3ab013a508b017ab3';
const NODE5 = 'aa23dc01768ddef9238eddf7e63e3389118df762b0308187844d9743';
const OTHER = '2eaf5dd92b64a6de9bfbb43bc0fb448ac0d681d35e5561925af668ed';
const bech32 = {
  [NODE4]: 'pool1awdx5vh2wgkl8uj53crmzc69c095pnar4vqn55ytq9atxgdwljg',
  [NODE5]: 'pool14g3acqtk3h00jguwmhm7v03n3ygcmamzkqcgrpuyfkt5xyzmlvm',
  [OTHER]: 'pool196h4mkftvjndaxlmksaup76y3tqddqwnte2kryj67e5w6y6pkgc',
};
const REWARD = '2f'.repeat(32);

/** SCALE of Option<Vec<ActiveRegistration>> for these pools, each with two session keys. */
function admitted(pools: Array<[string, bigint]> | null): string {
  if (!pools) return '00';
  const u128 = (v: bigint) => { const b = Buffer.alloc(16); b.writeBigUInt64LE(v & 0xffff_ffff_ffff_ffffn); b.writeBigUInt64LE(v >> 64n, 8); return b.toString('hex'); };
  const key = (id: string, bytes: number) => `${id}${(bytes << 2).toString(16).padStart(2, '0')}${'ab'.repeat(bytes)}`;
  return `01${(pools.length << 2).toString(16).padStart(2, '0')}${pools.map(([pool, cost]) =>
    `${pool}${'03'.repeat(33)}08${key('61757261', 32)}${key('62656566', 33)}${REWARD}${u128(cost)}`).join('')}`;
}

/** Answers Ogmios (port 1337) and the node's state_call (9933): `admission` maps an epoch to its SCALE answer. */
function chain(admission: Record<number, string>, currentEpoch = 100) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const { method, params } = JSON.parse(String(init?.body)) as { method: string; params?: unknown };
    if (method === 'queryLedgerState/epoch') return Response.json({ result: currentEpoch });
    if (method === 'queryLedgerState/stakePools') {
      const pool = (id: string, margin: string) => ({ id: bech32[id], pledge: { ada: { lovelace: 0 } }, cost: { ada: { lovelace: 340_000_000 } }, margin });
      return Response.json({ result: { [bech32[OTHER]]: pool(OTHER, '1/10'), [bech32[NODE5]]: pool(NODE5, '1/100'), [bech32[NODE4]]: pool(NODE4, '1/4') } });
    }
    if (method === 'state_call') {
      const [, arg] = params as [string, string];
      const epoch = Buffer.from(arg.slice(2), 'hex').readUInt32LE();
      return Response.json({ result: `0x${admission[epoch] ?? '00'}` });
    }
    throw new Error(`unexpected ${url} ${method}`);
  }));
}

let config: CardanoNetworkConfig;
beforeAll(async () => {
  const blueprint = await parseCardanoBlueprint(JSON.stringify({
    preamble: { plutusVersion: 'v3' },
    validators: [{ title: NIGHT_REGISTRATION_TITLE, compiledCode: testnetData.CNIGHT_GENERATES_DUST_CBOR, hash: testnetData.CNIGHT_GENERATES_DUST_HASH }],
  }));
  config = resolveCardanoNetwork('local', { blueprint });
});
afterEach(() => vi.unstubAllGlobals());

function setNode(datum: Constr<unknown>, i: number): UTxO {
  return { txHash: i.toString(16).padStart(64, '0'), outputIndex: 0, address: 'addr_test1set', assets: {}, datum: Data.to(datum as never) };
}
const registration = (pool: string, active: boolean, fixedCost: bigint) => new Constr(2, [
  new Constr(active ? 1 : 0, []), `02${'11'.repeat(32)}`, '', pool, '', new Constr(0, ['ab'.repeat(28)]),
  '', new Map(), new Map(), REWARD, fixedCost, new Map(),
]);

describe('readAdmittedPools', () => {
  it("decodes Midnight's admitted pools, skipping their session keys", async () => {
    chain({ 7: admitted([[NODE4, 13_000_000n], [NODE5, 67_000_000n]]) });
    await expect(readAdmittedPools(NETWORK, 7)).resolves.toEqual([
      { poolId: NODE4, crossChainKey: '03'.repeat(33), rewardAddress: REWARD, fixedCost: 13_000_000n },
      { poolId: NODE5, crossChainKey: '03'.repeat(33), rewardAddress: REWARD, fixedCost: 67_000_000n },
    ]);
  });

  it('is null while Midnight cannot know the epoch yet', async () => {
    chain({});
    await expect(readAdmittedPools(NETWORK, 7)).resolves.toBeNull();
  });
});

describe('listMidnightPools', () => {
  it('joins Cardano pools, registrations on Cardano and Midnight admission, by pool id', async () => {
    // Node-5 registered and admitted; node-4 registered this epoch, not yet admitted; the other not registered.
    chain({ 101: admitted([[NODE5, 67_000_000n]]) });
    const set = [
      setNode(registration(NODE5, true, 67_000_000n), 1),
      setNode(registration(NODE4, true, 13_000_000n), 2),
      setNode(registration(OTHER, false, 0n), 3),
      setNode(new Constr(0, ['', '']), 4),
    ];
    const reader = { config, lucid: { utxosAtWithUnit: async () => set } } as unknown as CardanoReader;

    const { pools, admissionEpoch } = await listMidnightPools(reader, NETWORK);
    // Epoch 102 is not decided yet, so admission is read for 101.
    expect(admissionEpoch).toBe(101);
    const byId = Object.fromEntries(pools.map((p) => [p.poolId, p]));
    expect(byId[NODE5]).toMatchObject({ margin: [1n, 100n], fixedCostLovelace: 340_000_000n, registeredOnCardano: true, fixedCostStars: 67_000_000n, admitted: true });
    expect(byId[NODE4]).toMatchObject({ registeredOnCardano: true, fixedCostStars: 13_000_000n, admitted: false });
    // An inactive (deregistered) node is not a registration.
    expect(byId[OTHER]).toMatchObject({ registeredOnCardano: false, fixedCostStars: null, rewardAddress: null, admitted: false });
  });

  it('leaves the Midnight columns empty on a network without a registration set or admission', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const { method } = JSON.parse(String(init?.body)) as { method: string };
      if (method === 'queryLedgerState/stakePools') {
        return Response.json({ result: { [bech32[NODE4]]: { id: bech32[NODE4], pledge: { ada: { lovelace: 0 } }, cost: { ada: { lovelace: 0 } }, margin: '1/4' } } });
      }
      if (method === 'queryLedgerState/epoch') return Response.json({ result: 5 });
      return Response.json({ error: { message: 'Exported method CandidateRegistrationsApi_active_registrations is not found' } });
    }));
    const reader = { config: resolveCardanoNetwork('local'), lucid: {} } as unknown as CardanoReader;
    const { pools, admissionEpoch } = await listMidnightPools(reader, NETWORK);
    expect(admissionEpoch).toBeNull();
    expect(pools).toEqual([expect.objectContaining({ poolId: NODE4, registeredOnCardano: false, admitted: null })]);
  });
});
