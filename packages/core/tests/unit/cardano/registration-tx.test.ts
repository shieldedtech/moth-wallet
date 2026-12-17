// The transactions register, update and deregister build, read off a recording
// stand-in for Lucid's transaction builder.
//
// Nothing here signs or submits: the builder records every call, and the tests
// assert the shape the DUST mapping validator requires: what is spent, minted
// or burned, what is paid where with which datum, and who must sign. The
// session is on Cardano mainnet, and the validator address and policy id are
// asserted as literals, so passing any other network's config at one call site
// puts a testnet value into the transaction and fails here.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UTxO } from '@lucid-evolution/lucid';
import type { BlockfrostUtxo } from '../../../src/cardano/blockfrost.js';
import {
  LOVELACE_FOR_REGISTRATION,
  cnightGeneratesDustScript,
  dustAuthUnit,
} from '../../../src/cardano/blueprint.js';
import {
  buildDustMappingDatum,
  datumStakeKeyHash,
  decodeDustMappingDatum,
  encodeDustMappingDatum,
  encodeMintRedeemer,
  unitRedeemer,
} from '../../../src/cardano/datum.js';
import { cnightUnit, resolveCardanoNetwork } from '../../../src/cardano/network.js';
import {
  MultipleRegistrationsError,
  deregisterFromDust,
  findRegistrations,
  registerForDust,
  updateDustAddress,
} from '../../../src/cardano/registration.js';
import type { CardanoSession } from '../../../src/cardano/session.js';
import { readCardanoDustStatus } from '../../../src/cardano/status.js';

const CONFIG = resolveCardanoNetwork('mainnet', { blockfrostProjectId: 'blockfrost1testproject' });
const TESTNET_CONFIG = resolveCardanoNetwork('preview');

// Mainnet's deployment of the cNIGHT-generates-DUST validator, and testnet's
// (preview and preprod share one). Literal on purpose: computed values would
// follow a wrong config instead of catching it.
const MAINNET_VALIDATOR = 'addr1w9e7ft4rrdd4rkdseguxr9hudfxyytm5ckh2qy0yhz7lfeg9lvhq7';
const MAINNET_POLICY = '73e4aea31b5b51d9b0ca386196fc6a4c422f74c5aea011e4b8bdf4e5';
const TESTNET_VALIDATOR = 'addr_test1wplxjzranravtp574s2wz00md7vz9rzpucu252je68u9a8qzjheng';
const TESTNET_POLICY = '7e69087d98fac5869eac14e13dfb6f98228c41e638aa2a59d1f85e9c';
const MAINNET_BLOCKFROST = 'https://cardano-mainnet.blockfrost-m1.dmtr.host/';
// The cNIGHT token: mainnet's unit, and the policy preview and preprod share.
const MAINNET_CNIGHT_UNIT = '0691b2fecca1ac4f53cb6dfb00b7013e561d1f34403b957cbb5af1fa4e49474854';
const TESTNET_CNIGHT_POLICY = 'd2dbff622e509dda256fedbd31ef6e9fd98ed49ad91d5c0e07f68af1';

const STAKE_KEY_HASH = '070c2f801567402df8e4e630ed3819e1c29219d1d918266758e3a063';
const PAYMENT_ADDRESS = 'addr1-payment-of-this-wallet';
const REWARD_ADDRESS = 'stake1-reward-of-this-wallet';
// 33-byte serialized DUST addresses, as hex.
const DUST_A = '738d7ea6be572e69fd7d6f943d86f4521a1ca7ddf1160f1d93c820a86712692422';
const DUST_B = '73' + '11'.repeat(32);

type Call = { op: string; args: unknown[] };

/** A transaction builder that records each call in order. */
function recordingBuilder(calls: Call[]) {
  const record = (op: string) => (...args: unknown[]) => {
    calls.push({ op, args });
    return builder;
  };
  const builder = {
    collectFrom: record('collectFrom'),
    mintAssets: record('mintAssets'),
    pay: { ToContract: record('pay.ToContract'), ToAddress: record('pay.ToAddress') },
    attach: {
      MintingPolicy: record('attach.MintingPolicy'),
      SpendingValidator: record('attach.SpendingValidator'),
      WithdrawalValidator: record('attach.WithdrawalValidator'),
    },
    addSigner: record('addSigner'),
    withdraw: record('withdraw'),
    complete: async () => {
      calls.push({ op: 'complete', args: [] });
      return { sign: { withWallet: () => ({ complete: async () => ({ submit: async () => 'tx-hash' }) }) } };
    },
  };
  return builder;
}

function walletUtxo(index: number, assets: Record<string, bigint>): UTxO {
  return {
    txHash: index.toString(16).padStart(64, 'a'),
    outputIndex: 0,
    address: PAYMENT_ADDRESS,
    assets,
  } as UTxO;
}

/** Two cNIGHT UTXOs, which must both be spent, and one ADA-only UTXO, which need not be. */
const WALLET_UTXOS = [
  walletUtxo(1, { lovelace: 5_000_000n, [cnightUnit(CONFIG)]: 100n }),
  walletUtxo(2, { lovelace: 2_000_000n, [cnightUnit(CONFIG)]: 50n }),
  walletUtxo(3, { lovelace: 10_000_000n }),
];
const CNIGHT_UTXOS = WALLET_UTXOS.slice(0, 2);

function registrationRow(index: number, dust: string): BlockfrostUtxo {
  return {
    tx_hash: index.toString(16).padStart(64, '0'),
    output_index: 0,
    address: MAINNET_VALIDATOR,
    amount: [
      { unit: 'lovelace', quantity: '1586080' },
      { unit: dustAuthUnit(CONFIG), quantity: '1' },
    ],
    data_hash: 'dd'.repeat(32),
    inline_datum: encodeDustMappingDatum(buildDustMappingDatum(STAKE_KEY_HASH, dust)),
    reference_script_hash: null,
  };
}

let calls: Call[];
let requests: string[];

/** A mainnet session whose Blockfrost serves `registrations` at whatever address is asked. */
function sessionWith(registrations: BlockfrostUtxo[]): CardanoSession {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      requests.push(url.href);
      if (url.pathname.includes('/utxos/')) {
        return Response.json(Number(url.searchParams.get('page')) === 1 ? registrations : []);
      }
      if (url.pathname.includes('/txs/')) return Response.json({ block_time: 1_700_000_000 });
      return new Response('{}', { status: 404 });
    }),
  );
  return {
    config: CONFIG,
    addresses: { address: PAYMENT_ADDRESS, rewardAddress: REWARD_ADDRESS, stakeKeyHash: STAKE_KEY_HASH },
    lucid: {
      newTx: () => recordingBuilder(calls),
      wallet: () => ({ getUtxos: async () => WALLET_UTXOS }),
      utxosByOutRef: async () => [],
    },
  } as unknown as CardanoSession;
}

const only = (op: string) => calls.filter((c) => c.op === op);

/**
 * Every builder call the transaction made, by name and in no particular order.
 * Compared whole, so an extra output, script, withdrawal or spend fails as
 * surely as a missing one; the tests then check each call's arguments.
 */
const opsMade = () => calls.map((c) => c.op).sort();
const ops = (...names: string[]) => [...names].sort();

/** Every string anywhere in what the builder was handed. */
function stringsIn(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => stringsIn(v, out));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      stringsIn(v, out);
    }
  }
  return out;
}

/** Fails if a testnet validator value or script reached the transaction, or a request left mainnet Blockfrost. */
function expectNoTestnetValues() {
  for (const request of requests) {
    if (!request.startsWith('http://indexer.invalid/')) expect(request.startsWith(MAINNET_BLOCKFROST), request).toBe(true);
  }
  const seen = [...stringsIn(calls.map((c) => c.args)), ...requests].join('\n');
  expect(seen).not.toContain(TESTNET_VALIDATOR);
  expect(seen).not.toContain(TESTNET_POLICY);
  expect(seen).not.toContain(TESTNET_CNIGHT_POLICY);
  expect(seen).not.toContain(cnightGeneratesDustScript(TESTNET_CONFIG).script);
}

beforeEach(() => {
  calls = [];
  requests = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('registerForDust transaction', () => {
  it('spends every cNIGHT UTXO, mints one auth token and locks it at the validator with the receiver datum', async () => {
    await expect(registerForDust(sessionWith([]), DUST_A)).resolves.toBe('tx-hash');

    expect(opsMade()).toEqual(
      ops('collectFrom', 'mintAssets', 'attach.MintingPolicy', 'pay.ToContract', 'addSigner', 'addSigner', 'complete'),
    );

    expect(only('collectFrom')).toEqual([{ op: 'collectFrom', args: [CNIGHT_UTXOS] }]);

    // Exactly one mint: a second would create a second registration token.
    expect(only('mintAssets')).toEqual([
      { op: 'mintAssets', args: [{ [MAINNET_POLICY]: 1n }, encodeMintRedeemer('Create')] },
    ]);
    expect(only('attach.MintingPolicy')).toEqual([
      { op: 'attach.MintingPolicy', args: [cnightGeneratesDustScript(CONFIG)] },
    ]);

    expect(only('pay.ToContract')).toHaveLength(1);
    const [pay] = only('pay.ToContract');
    const [address, datum, assets] = pay!.args as [string, { kind: string; value: string }, Record<string, bigint>];
    expect(address).toBe(MAINNET_VALIDATOR);
    expect(assets).toEqual({ lovelace: LOVELACE_FOR_REGISTRATION, [MAINNET_POLICY]: 1n });
    expect(datum.kind).toBe('inline');
    const decoded = decodeDustMappingDatum(datum.value);
    expect(decoded.dust_address).toBe(DUST_A);
    expect(decoded.dust_address).toHaveLength(66);
    // The datum's stake credential is this wallet's: it is what the validator
    // checks the stake-key signature against.
    expect(datumStakeKeyHash(decoded)).toBe(STAKE_KEY_HASH);
  });

  it('is signed by the payment key and the stake key, and withdraws nothing', async () => {
    await registerForDust(sessionWith([]), DUST_A);

    // The stake key signature is what ties the datum's stake credential to the submitter.
    expect(only('addSigner').map((c) => c.args[0])).toEqual([PAYMENT_ADDRESS, REWARD_ADDRESS]);
    expect(only('withdraw')).toEqual([]);
  });

  it('refuses when the stake key already has several registrations', async () => {
    const session = sessionWith([registrationRow(1, DUST_A), registrationRow(2, DUST_B)]);
    await expect(registerForDust(session, DUST_A)).rejects.toBeInstanceOf(MultipleRegistrationsError);
    expect(only('complete')).toEqual([]);
  });
});

describe('deregisterFromDust transaction', () => {
  // One registration is the normal case; two is the broken state deregister
  // exists to clear. The burn and the spend scale with the count.
  it.each([
    [1, [registrationRow(1, DUST_A)]],
    [2, [registrationRow(1, DUST_A), registrationRow(2, DUST_B)]],
  ])('with %i registration(s), burns one auth token each and spends each through the validator', async (count, rows) => {
    await expect(deregisterFromDust(sessionWith(rows))).resolves.toEqual({ txHash: 'tx-hash', cleared: count });

    expect(opsMade()).toEqual(
      ops(
        'collectFrom', 'collectFrom', 'mintAssets', 'attach.MintingPolicy', 'attach.SpendingValidator',
        'addSigner', 'addSigner', 'complete',
      ),
    );
    expect(only('mintAssets')).toEqual([
      { op: 'mintAssets', args: [{ [MAINNET_POLICY]: -BigInt(count) }, encodeMintRedeemer('Burn')] },
    ]);
    const [cnight, registrations] = only('collectFrom');
    expect(cnight!.args[0]).toEqual(CNIGHT_UTXOS);
    // Each registration once, not one of them twice.
    expect((registrations!.args[0] as UTxO[]).map((u) => [u.txHash, u.address])).toEqual(
      rows.map((row) => [row.tx_hash, MAINNET_VALIDATOR]),
    );
    expect(registrations!.args[1]).toBe(unitRedeemer());
    // The burn runs the minting policy, the spend the validator: both attached.
    expect(only('attach.MintingPolicy')).toEqual([
      { op: 'attach.MintingPolicy', args: [cnightGeneratesDustScript(CONFIG)] },
    ]);
    expect(only('attach.SpendingValidator')).toEqual([
      { op: 'attach.SpendingValidator', args: [cnightGeneratesDustScript(CONFIG)] },
    ]);
    // Nothing goes back to the validator: the registration is gone.
    expect(only('pay.ToContract')).toEqual([]);
    expect(only('addSigner').map((c) => c.args[0])).toEqual([PAYMENT_ADDRESS, REWARD_ADDRESS]);
  });
});

describe('updateDustAddress transaction', () => {
  it('spends the registration and pays it back with the new datum, minting, burning and withdrawing nothing', async () => {
    await expect(updateDustAddress(sessionWith([registrationRow(1, DUST_A)]), DUST_B)).resolves.toBe('tx-hash');

    expect(opsMade()).toEqual(
      ops('collectFrom', 'collectFrom', 'attach.SpendingValidator', 'pay.ToContract', 'addSigner', 'addSigner', 'complete'),
    );

    // Every cNIGHT UTXO rotates, as on register; then the old registration is spent.
    const [cnight, registration] = only('collectFrom');
    expect(cnight!.args).toEqual([CNIGHT_UTXOS]);
    expect((registration!.args[0] as UTxO[]).map((u) => u.txHash)).toEqual([registrationRow(1, DUST_A).tx_hash]);
    expect(registration!.args[1]).toBe(unitRedeemer());

    expect(only('mintAssets')).toEqual([]);
    expect(only('withdraw')).toEqual([]);
    expect(only('attach.SpendingValidator')).toEqual([
      { op: 'attach.SpendingValidator', args: [cnightGeneratesDustScript(CONFIG)] },
    ]);
    expect(only('pay.ToContract')).toHaveLength(1);
    const [pay] = only('pay.ToContract');
    const [address, datum, assets] = pay!.args as [string, { kind: string; value: string }, Record<string, bigint>];
    // Inline, as on register: the lookup skips an output with no inline datum, so
    // a hashed one would leave the wallet reading itself as unregistered.
    expect(datum.kind).toBe('inline');
    expect(address).toBe(MAINNET_VALIDATOR);
    expect(assets).toEqual({ lovelace: LOVELACE_FOR_REGISTRATION, [MAINNET_POLICY]: 1n });
    expect(decodeDustMappingDatum(datum.value).dust_address).toBe(DUST_B);
    expect(datumStakeKeyHash(decodeDustMappingDatum(datum.value))).toBe(STAKE_KEY_HASH);
    expect(only('addSigner').map((c) => c.args[0])).toEqual([PAYMENT_ADDRESS, REWARD_ADDRESS]);
  });

  // EXPECTED RED: update takes the first of several registrations instead of
  // refusing as register does. Several registrations on one stake key force
  // deregistration, so moving one of them changes nothing the user can see.
  it.fails('refuses when the stake key has several registrations', async () => {
    const session = sessionWith([registrationRow(1, DUST_A), registrationRow(2, DUST_A)]);
    await expect(updateDustAddress(session, DUST_B)).rejects.toBeInstanceOf(MultipleRegistrationsError);
  });
});

describe('every registration call site uses the session network', () => {
  // One test per call site, so a wrong config at one of them names it.
  it('register', async () => {
    await registerForDust(sessionWith([]), DUST_A);
    expect(requests.some((r) => r.includes(`/addresses/${MAINNET_VALIDATOR}/utxos/${MAINNET_POLICY}`))).toBe(true);
    expectNoTestnetValues();
  });

  it('deregister', async () => {
    await deregisterFromDust(sessionWith([registrationRow(1, DUST_A)]));
    expectNoTestnetValues();
  });

  it('update', async () => {
    await updateDustAddress(sessionWith([registrationRow(1, DUST_A)]), DUST_B);
    expectNoTestnetValues();
  });

  it('find', async () => {
    await expect(findRegistrations(sessionWith([registrationRow(1, DUST_A)]))).resolves.toHaveLength(1);
    expect(requests).toEqual([
      expect.stringContaining(`/addresses/${MAINNET_VALIDATOR}/utxos/${MAINNET_POLICY}`),
      ...requests.slice(1),
    ]);
    expectNoTestnetValues();
  });

  it('status', async () => {
    // With a registration, so the read also asks Blockfrost when it was confirmed.
    const status = await readCardanoDustStatus(
      sessionWith([registrationRow(1, DUST_A)]),
      'http://indexer.invalid/api/v4/graphql',
    );
    expect(status.network).toBe('Mainnet');
    expect(status.mappingValidatorAddress).toBe(MAINNET_VALIDATOR);
    expect(status.dustAuthPolicyId).toBe(MAINNET_POLICY);
    expect(status.cnightUnit).toBe(MAINNET_CNIGHT_UNIT);
    expect(status.balance.cnight).toBe(150n);
    expect(status.finality).not.toBeNull();
    expect(requests.some((r) => r.includes('/txs/'))).toBe(true);
    expectNoTestnetValues();
  });
});
