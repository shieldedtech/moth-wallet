import { afterEach, describe, expect, it, vi } from 'vitest';
import { SLOT_CONFIG_NETWORK, type UTxO } from '@lucid-evolution/lucid';
import * as testnetData from '../../../src/cardano/blueprint-data-testnet.js';
import {
  CNIGHT_GENERATES_DUST_TITLE,
  ContractUnavailableError,
  cnightGeneratesDust,
  dustValidatorAddress,
  parseCardanoBlueprint,
} from '../../../src/cardano/blueprint.js';
import { loadCardanoConfig } from '../../../src/cardano/config.js';
import { fetchTxBlockTime, finalityCountdown } from '../../../src/cardano/finality.js';
import {
  cardanoNetworkFor,
  explorerTxUrl,
  resolveCardanoNetwork,
  usesKupmios,
} from '../../../src/cardano/network.js';
import { scanUtxosWithUnit } from '../../../src/cardano/scan.js';
import { loadCustomSlotConfig, type CardanoSession } from '../../../src/cardano/session.js';

/** A blueprint as Aiken writes it, around the bundled testnet validator. */
function blueprintText(hash = testnetData.CNIGHT_GENERATES_DUST_HASH): string {
  return JSON.stringify({
    preamble: { title: 'local', plutusVersion: 'v3' },
    validators: [
      { title: CNIGHT_GENERATES_DUST_TITLE, compiledCode: testnetData.CNIGHT_GENERATES_DUST_CBOR, hash },
      // A type-only entry with no code, which Aiken emits and moth skips.
      { title: 'validator_types.z_generates_dust.else' },
    ],
  });
}

function storageOf(entries: Record<string, string>) {
  const encoder = new TextEncoder();
  return { read: async (key: string) => (key in entries ? encoder.encode(entries[key]!) : null) };
}

const ENV = ['MOTH_KUPO_URL', 'MOTH_OGMIOS_URL', 'MOTH_CARDANO_BLUEPRINT', 'MOTH_BLOCKFROST_URL'];

afterEach(() => {
  for (const key of ENV) delete process.env[key];
  vi.unstubAllGlobals();
});

describe("local-env's Cardano devnet", () => {
  it('pairs with Midnight local and is read through Kupo and Ogmios', () => {
    expect(cardanoNetworkFor('local')).toBe('Custom');
    const config = resolveCardanoNetwork('local');
    expect(config.networkId).toBe(0);
    expect(usesKupmios(config)).toBe(true);
    expect(config.kupoUrl).toBe('http://localhost:1442');
    expect(config.ogmiosUrl).toBe('http://localhost:1337');
    expect(config.blockfrostUrl).toBeUndefined();
    // The token res/local/cnight-config.json tells the node to observe.
    expect(config.cnightAssetName).toBe('4e49474854');
    expect(config.finalitySeconds).toBe(5);
    expect(explorerTxUrl(config, 'abc')).toBeUndefined();
  });

  it('keeps the public networks on Blockfrost and their 12-hour finality', () => {
    const preprod = resolveCardanoNetwork('preprod');
    expect(usesKupmios(preprod)).toBe(false);
    expect(preprod.finalitySeconds).toBe(43_200);
  });

  it('refuses a Kupo URL without an Ogmios one', () => {
    expect(() => resolveCardanoNetwork('preprod', { kupoUrl: 'http://kupo:1442' })).toThrow(/together/);
  });

  it('refuses a blueprint for a public network, whose scripts are pinned', async () => {
    const blueprint = await parseCardanoBlueprint(blueprintText());
    expect(() => resolveCardanoNetwork('preprod', { blueprint })).toThrow(/only for local-env/);
  });
});

describe('loadCardanoConfig for local', () => {
  const readTextFile = vi.fn(async () => blueprintText());

  it('reads the blueprint from the stored path through the host', async () => {
    const config = await loadCardanoConfig(
      storageOf({ 'config/cardano-blueprint': '/rv/plutus-local.json' }),
      'local',
      {},
      { readTextFile },
    );
    expect(readTextFile).toHaveBeenCalledWith('/rv/plutus-local.json');
    expect(cnightGeneratesDust(config).hash).toBe(testnetData.CNIGHT_GENERATES_DUST_HASH);
  });

  it('fails clearly when a path is configured but the host cannot read files', async () => {
    process.env.MOTH_CARDANO_BLUEPRINT = '/rv/plutus-local.json';
    await expect(loadCardanoConfig(storageOf({}), 'local')).rejects.toThrow(/cannot read files/);
  });

  it('takes stored Kupo and Ogmios URLs for local only', async () => {
    // Config keys are not per network: a local-env Kupo reaching preprod would
    // read the devnet as preprod.
    const storage = storageOf({
      'config/kupo-url': 'http://devbox:1442',
      'config/ogmios-url': 'http://devbox:1337',
      'config/cardano-blueprint': '/rv/plutus-local.json',
    });
    const local = await loadCardanoConfig(storage, 'local', {}, { readTextFile });
    expect(local.kupoUrl).toBe('http://devbox:1442');
    const preprod = await loadCardanoConfig(storage, 'preprod', {}, { readTextFile });
    expect(usesKupmios(preprod)).toBe(false);
    expect(preprod.blueprint).toBeUndefined();
  });
});

describe('parseCardanoBlueprint', () => {
  it('keeps validators with code, keyed by title', async () => {
    const blueprint = await parseCardanoBlueprint(blueprintText());
    expect(Object.keys(blueprint.validators)).toEqual([CNIGHT_GENERATES_DUST_TITLE]);
  });

  it('refuses a validator whose code does not hash to its declared hash', async () => {
    await expect(parseCardanoBlueprint(blueprintText('00'.repeat(28)))).rejects.toThrow(/does not hash/);
  });

  it('refuses anything that is not a Plutus v3 blueprint', async () => {
    await expect(parseCardanoBlueprint('nope')).rejects.toThrow(/not JSON/);
    await expect(parseCardanoBlueprint('{"preamble":{"plutusVersion":"v2"},"validators":[]}'))
      .rejects.toThrow(/v3/);
  });

  it('asks for a blueprint when local has none', async () => {
    const config = resolveCardanoNetwork('local');
    expect(() => cnightGeneratesDust(config)).toThrow(ContractUnavailableError);
    await expect(dustValidatorAddress(config)).rejects.toThrow(/cardano-blueprint/);
  });

  it("derives the devnet's validator address from the blueprint's script", async () => {
    const blueprint = await parseCardanoBlueprint(blueprintText());
    const config = resolveCardanoNetwork('local', { blueprint });
    expect(await dustValidatorAddress(config)).toBe(await dustValidatorAddress(resolveCardanoNetwork('preprod')));
  });
});

/** Answers Ogmios JSON-RPC calls from `results`, by method. */
function fakeOgmios(results: Record<string, unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      const { method } = JSON.parse(String(init?.body)) as { method: string };
      return Response.json({ jsonrpc: '2.0', method, result: results[method] });
    }),
  );
}

describe('loadCustomSlotConfig', () => {
  it("anchors Lucid's Custom slots at the current era's start", async () => {
    fakeOgmios({
      'queryNetwork/startTime': '2026-12-01T07:39:30Z',
      'queryLedgerState/eraSummaries': [
        { start: { time: { seconds: 0 }, slot: 0 }, parameters: { slotLength: { milliseconds: 20_000 } } },
        { start: { time: { seconds: 40 }, slot: 2 }, parameters: { slotLength: { milliseconds: 1_000 } } },
      ],
    });
    await loadCustomSlotConfig('http://ogmios:1337');
    expect(SLOT_CONFIG_NETWORK.Custom).toEqual({
      zeroTime: Date.parse('2026-12-01T07:39:30Z') + 40_000,
      zeroSlot: 2,
      slotLength: 1_000,
    });
  });

  it('fails rather than leave the slots in 1970', async () => {
    fakeOgmios({ 'queryNetwork/startTime': '2026-12-01T07:39:30Z', 'queryLedgerState/eraSummaries': [] });
    await expect(loadCustomSlotConfig('http://ogmios:1337')).rejects.toThrow(/era summary/);
  });
});

describe('scanUtxosWithUnit through Kupo', () => {
  it("uses Lucid's provider and resolves to its UTxOs as they are", async () => {
    const utxo: UTxO = {
      txHash: 'aa'.repeat(32),
      outputIndex: 1,
      address: 'addr_test1validator',
      assets: { lovelace: 2_000_000n },
      datum: 'd87980',
    };
    const utxosAtWithUnit = vi.fn(async () => [utxo, { ...utxo, outputIndex: 2, datum: undefined }]);
    const session = {
      config: resolveCardanoNetwork('local'),
      lucid: { utxosAtWithUnit },
    } as unknown as CardanoSession;

    const scanned = await scanUtxosWithUnit(session, 'addr_test1validator', 'unit');
    expect(utxosAtWithUnit).toHaveBeenCalledWith('addr_test1validator', 'unit');
    expect(scanned.map((s) => s.datum)).toEqual(['d87980', null]);
    await expect(scanned[0]!.resolve()).resolves.toBe(utxo);
  });
});

describe('fetchTxBlockTime through Kupo', () => {
  it("converts the slot of the transaction's outputs with the network's slot config", async () => {
    SLOT_CONFIG_NETWORK.Custom = { zeroTime: 1_000_000_000_000, zeroSlot: 0, slotLength: 1_000 };
    const fetchMock = vi.fn(async () => Response.json([{ created_at: { slot_no: 120, header_hash: 'h' } }]));
    vi.stubGlobal('fetch', fetchMock);

    const config = resolveCardanoNetwork('local');
    await expect(fetchTxBlockTime(config, 'ab'.repeat(32))).resolves.toBe(1_000_000_120);
    expect(fetchMock).toHaveBeenCalledWith(`http://localhost:1442/matches/*@${'ab'.repeat(32)}`, expect.anything());
  });

  it('is unknown while Kupo has not seen the transaction', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json([])));
    await expect(fetchTxBlockTime(resolveCardanoNetwork('local'), 'cd'.repeat(32))).resolves.toBeNull();
  });

  it("counts down the network's own finality", () => {
    expect(finalityCountdown(100, 102_000, 5).secondsRemaining).toBe(3);
  });
});
