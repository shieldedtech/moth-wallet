import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CML, Constr, Data, type UTxO } from '@lucid-evolution/lucid';
import * as testnetData from '../../../src/cardano/blueprint-data-testnet.js';
import { parseCardanoBlueprint } from '../../../src/cardano/blueprint.js';
import { NIGHT_REGISTRATION_TITLE } from '../../../src/cardano/locks.js';
import { resolveCardanoNetwork, type CardanoNetworkConfig } from '../../../src/cardano/network.js';
import {
  buildPoolDeregistration,
  buildPoolRegistration,
  parseColdKey,
  parseNodeSignatures,
  signPoolRegistration,
  type NodeSignatures,
} from '../../../src/cardano/pool-registration.js';
import type { CardanoSession } from '../../../src/cardano/session.js';

const HASH = testnetData.CNIGHT_GENERATES_DUST_HASH;
const STAKE_KEY = '318fc57683779af9a0004672a5673e04d64f92fb7c1bf27a76ba4364';
const REWARD = 'cf18e9ae9634e06bc661f615e18a9e1b2db35ef7d9a3b46b00b147a5008a30d1';
const COLD = CML.PrivateKey.generate_ed25519();
const POOL = COLD.to_public().hash().to_hex();
const POOL_AFTER = 'ff'.repeat(28);
const CRCH = `02${'11'.repeat(32)}`;

let config: CardanoNetworkConfig;
beforeAll(async () => {
  const blueprint = await parseCardanoBlueprint(
    JSON.stringify({
      preamble: { plutusVersion: 'v3' },
      validators: [{ title: NIGHT_REGISTRATION_TITLE, compiledCode: testnetData.CNIGHT_GENERATES_DUST_CBOR, hash: HASH }],
    }),
  );
  config = resolveCardanoNetwork('local', { blueprint });
});
afterEach(() => vi.unstubAllGlobals());

const SIGNATURES: NodeSignatures = {
  crossChainPubKey: CRCH,
  crossChainSignature: 'aa'.repeat(64),
  keys: [
    { id: '61757261', public: 'bb'.repeat(32), proof: 'cc'.repeat(64) },
    { id: '6772616e', public: 'dd'.repeat(32), proof: 'ee'.repeat(64) },
  ],
};

let ref = 0;
function node(datum: Constr<unknown>): UTxO {
  ref += 1;
  return {
    txHash: ref.toString(16).padStart(64, '0'),
    outputIndex: 0,
    address: 'addr_test1registration',
    assets: { lovelace: 3_000_000n, [HASH]: 1n },
    datum: Data.to(datum as never),
  };
}
const tail = (prevCrch: string, prevPool: string) => node(new Constr(0, [prevCrch, prevPool]));
const reserved = (crch: string, prevCrch: string) => node(new Constr(1, [crch, prevCrch]));
const registration = (crch: string, prevCrch: string, pool: string, prevPool: string) =>
  node(new Constr(2, [
    new Constr(1, []), crch, prevCrch, pool, prevPool, new Constr(0, ['ab'.repeat(28)]),
    '', new Map(), new Map(), REWARD, 0n, new Map(),
  ]));

/** A session over these set nodes, its stake key registered or not, recording what is built. */
function sessionWith(set: UTxO[], stakeRegistered = true) {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    jsonrpc: '2.0',
    result: stakeRegistered ? [{ rewards: { ada: { lovelace: 0 } }, deposit: { ada: { lovelace: 400_000 } } }] : [],
  })));
  const calls: Array<[string, ...unknown[]]> = [];
  const record = (name: string) => (...args: unknown[]) => {
    calls.push([name, ...args]);
    return builder;
  };
  const signed = { submit: async () => 'tx' };
  const signer = {
    sign: {
      withWallet: () => signer,
      withPrivateKey: (key: string) => {
        calls.push(['withPrivateKey', key]);
        return signer;
      },
    },
    complete: async () => signed,
  };
  const builder = {
    withdraw: record('withdraw'),
    attach: {
      WithdrawalValidator: record('attach.WithdrawalValidator'),
      MintingPolicy: record('attach.MintingPolicy'),
      SpendingValidator: record('attach.SpendingValidator'),
    },
    mintAssets: record('mintAssets'),
    collectFrom: record('collectFrom'),
    pay: { ToContract: record('pay.ToContract') },
    delegate: { ToPool: record('delegate.ToPool') },
    registerAndDelegate: { ToPool: record('registerAndDelegate.ToPool') },
    addSignerKey: record('addSignerKey'),
    complete: async () => signer,
  };
  const session = {
    config,
    addresses: { stakeKeyHash: STAKE_KEY, rewardAddress: 'stake_test1uqccl3tksdme47dqqpr89ft88czdvnujld7phun6w6ayxeq0u7378' },
    lucid: { newTx: () => builder, utxosAtWithUnit: async () => set },
  } as unknown as CardanoSession;
  const named = (name: string) => calls.filter(([n]) => n === name).map(([, ...args]) => args);
  const datums = () => (named('pay.ToContract') as Array<[string, { value: string }]>).map(([, d]) => Data.from(d.value) as Constr<unknown>);
  return { session, named, datums };
}

const action = (index: number) => Data.to(new Constr(index, []));

describe('parseColdKey', () => {
  it("takes the key's hex, a cardano-cli cborHex or the whole signing key file, and names the pool it signs for", async () => {
    const hex = Buffer.from(COLD.to_raw_bytes()).toString('hex');
    const file = JSON.stringify({ type: 'StakePoolSigningKey_ed25519', cborHex: `5820${hex}` });
    for (const input of [hex, `5820${hex}`, file, ` ${hex.toUpperCase()}\n`]) {
      await expect(parseColdKey(input)).resolves.toMatchObject({ keyHash: POOL });
    }
  });

  it('refuses anything else', async () => {
    await expect(parseColdKey('abcd')).rejects.toThrow(/32 bytes of hex/);
    await expect(parseColdKey('{nope')).rejects.toThrow(/does not parse/);
  });
});

describe('parseNodeSignatures', () => {
  const file = {
    cross_chain_pub_key: CRCH,
    cross_chain_signature: 'aa'.repeat(64),
    keys: [{ id: '61757261', public: 'bb'.repeat(32), proof: 'cc'.repeat(64) }],
  };

  it('reads what midnight-node night-registration-signatures writes', () => {
    expect(parseNodeSignatures(JSON.stringify(file))).toEqual({
      crossChainPubKey: CRCH,
      crossChainSignature: 'aa'.repeat(64),
      keys: [{ id: '61757261', public: 'bb'.repeat(32), proof: 'cc'.repeat(64) }],
    });
  });

  it('refuses a repeated key id, which Midnight would reject, and a field that is not hex', () => {
    expect(() => parseNodeSignatures(JSON.stringify({ ...file, keys: [file.keys[0], file.keys[0]] }))).toThrow(/repeat/);
    expect(() => parseNodeSignatures(JSON.stringify({ ...file, cross_chain_pub_key: 'xyz' }))).toThrow(/cross_chain_pub_key/);
  });
});

describe('buildPoolRegistration', () => {
  it('inserts the node between two anchors, rewriting only their links (CreateTwoAnchors)', async () => {
    // crch list: Reserved(02 22…) → Tail; pool list: Registration(ff…) → Tail.
    const reservedHigh = reserved(`02${'22'.repeat(32)}`, '');
    const other = registration(`03${'33'.repeat(32)}`, `02${'22'.repeat(32)}`, POOL_AFTER, '');
    const t = tail(`03${'33'.repeat(32)}`, POOL_AFTER);
    const { session, named, datums } = sessionWith([reservedHigh, other, t]);

    const plan = await buildPoolRegistration(session, { pool: POOL, signatures: SIGNATURES, rewardAddress: REWARD, fixedCost: 10_000_000n });

    expect(plan).toMatchObject({ action: 'Create', poolId: POOL, crch: CRCH, delegation: 'delegate', owner: STAKE_KEY });
    expect(named('withdraw')[0]![2]).toBe(action(1));
    expect(named('mintAssets')).toEqual([[{ [HASH]: 1n }, Data.void()]]);
    expect(named('collectFrom')).toEqual([[[reservedHigh, other], Data.void()]]);
    const [created, crchAnchor, poolAnchor] = datums();
    expect(created).toEqual(new Constr(2, [
      new Constr(1, []), CRCH, '', POOL, '', new Constr(0, [STAKE_KEY]), 'aa'.repeat(64),
      new Map([['61757261', 'bb'.repeat(32)], ['6772616e', 'dd'.repeat(32)]]),
      new Map([['61757261', 'cc'.repeat(64)], ['6772616e', 'ee'.repeat(64)]]),
      REWARD, 10_000_000n, new Map(),
    ]));
    expect(crchAnchor).toEqual(new Constr(1, [`02${'22'.repeat(32)}`, CRCH]));
    expect((poolAnchor!.fields as unknown[])[4]).toBe(POOL);
    expect(named('delegate.ToPool')[0]![1]).toMatch(/^pool1/);
    expect(named('addSignerKey')).toEqual([[POOL]]);
  });

  it('uses the Tail as both anchors when the node goes last in both lists (CreateOneAnchor)', async () => {
    const t = tail('', '');
    const { session, named, datums } = sessionWith([t], false);
    const plan = await buildPoolRegistration(session, { pool: POOL, signatures: SIGNATURES, rewardAddress: REWARD, fixedCost: 0n });
    expect(plan.delegation).toBe('register-and-delegate');
    expect(named('withdraw')[0]![2]).toBe(action(2));
    expect(named('collectFrom')).toEqual([[[t], Data.void()]]);
    expect(datums()[1]).toEqual(new Constr(0, [CRCH, POOL]));
    expect(datums()).toHaveLength(2);
  });

  it('refuses a cross-chain key already in the set, or a pool already registered', async () => {
    await expect(buildPoolRegistration(sessionWith([reserved(CRCH, ''), tail(CRCH, '')]).session,
      { pool: POOL, signatures: SIGNATURES, rewardAddress: REWARD, fixedCost: 0n })).rejects.toThrow(/taken for good/);
    const mine = registration(`03${'33'.repeat(32)}`, '', POOL, '');
    await expect(buildPoolRegistration(sessionWith([mine, tail(`03${'33'.repeat(32)}`, POOL)]).session,
      { pool: POOL, signatures: SIGNATURES, rewardAddress: REWARD, fixedCost: 0n })).rejects.toThrow(/already has an active/);
  });
});

describe('buildPoolDeregistration and signing', () => {
  it("empties the node as the contract requires and relinks the pool anchor past it", async () => {
    const mine = registration(CRCH, '', POOL, '');
    const t = tail(CRCH, POOL);
    const { session, named, datums } = sessionWith([mine, t]);
    const plan = await buildPoolDeregistration(session, POOL);
    expect(named('withdraw')[0]![2]).toBe(action(4));
    expect(named('mintAssets')).toEqual([]);
    expect(named('collectFrom')).toEqual([[[mine, t], Data.void()]]);
    expect(datums()).toEqual([
      new Constr(2, [new Constr(0, []), CRCH, '', '', '', new Constr(0, ['']), '', new Map(), new Map(), '', 0n, new Map()]),
      new Constr(0, [CRCH, '']),
    ]);

    await expect(signPoolRegistration(plan, Buffer.from(CML.PrivateKey.generate_ed25519().to_raw_bytes()).toString('hex')))
      .rejects.toThrow(/not the pool id/);
    await signPoolRegistration(plan, Buffer.from(COLD.to_raw_bytes()).toString('hex'));
    expect(named('withPrivateKey')).toEqual([[COLD.to_bech32()]]);
  });

  it('refuses a pool without an active registration', async () => {
    await expect(buildPoolDeregistration(sessionWith([tail('', '')]).session, POOL)).rejects.toThrow(/no active registration/);
  });
});
