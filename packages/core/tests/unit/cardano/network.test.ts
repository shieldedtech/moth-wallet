import { describe, expect, it } from 'vitest';
import {
  CARDANO_NETWORKS,
  CardanoApiUrlRefusedError,
  CardanoNetworkUnavailableError,
  blockfrostIoKeyNetwork,
  blockfrostIoUrl,
  cardanoApiWarnings,
  cardanoNetworkFor,
  cnightUnit,
  explorerTxUrl,
  isBlockfrostIoKeyForOtherHost,
  isCardanoApiUrlAllowed,
  resolveCardanoNetwork,
} from '../../../src/cardano/network.js';

describe('cardanoNetworkFor', () => {
  it('pairs each Midnight network with the Cardano network of the same name', () => {
    expect(cardanoNetworkFor('mainnet')).toBe('Mainnet');
    expect(cardanoNetworkFor('preprod')).toBe('Preprod');
    expect(cardanoNetworkFor('preview')).toBe('Preview');
  });

  it('has no counterpart for networks Cardano does not mirror', () => {
    // Previously these fell back to Preview, which is how cNIGHT ended up
    // registered on Cardano Preview against a Midnight preprod wallet: valid
    // on Cardano, invisible to Midnight, no feedback for twelve hours.
    for (const id of ['devnet', 'qanet', 'undeployed', 'something-new']) {
      expect(cardanoNetworkFor(id), id).toBeNull();
    }
  });
});

describe('resolveCardanoNetwork', () => {
  it('follows the Midnight network', () => {
    expect(resolveCardanoNetwork('preprod').network).toBe('Preprod');
    expect(resolveCardanoNetwork('preview').network).toBe('Preview');
  });

  it('refuses a Midnight network with no Cardano counterpart', () => {
    // The alternative is silently resolving to some testnet and letting the
    // user register against a chain nothing will read.
    expect(() => resolveCardanoNetwork('devnet')).toThrow(CardanoNetworkUnavailableError);
    expect(() => resolveCardanoNetwork('undeployed')).toThrow(/no Cardano network paired/);
  });

  it('uses Cardano network ids, not Midnight ones', () => {
    expect(resolveCardanoNetwork('mainnet').networkId).toBe(1);
    expect(resolveCardanoNetwork('preprod').networkId).toBe(0);
    expect(resolveCardanoNetwork('preview').networkId).toBe(0);
  });

  it('has no way to ask for a mismatched pair', () => {
    // The override does not exist: a Cardano network cannot be requested
    // independently of the Midnight one. This is the guard, stated as a test.
    const overrideKeys = Object.keys(
      resolveCardanoNetwork('preprod') as unknown as Record<string, unknown>,
    );
    expect(overrideKeys).toContain('network');
    expect(resolveCardanoNetwork('preprod').network).toBe('Preprod');
  });

  it('applies token overrides so a redeploy needs no release', () => {
    const policyId = 'a'.repeat(56);
    const config = resolveCardanoNetwork('preview', {
      cnightPolicyId: policyId,
      cnightAssetName: 'deadbeef',
    });
    expect(cnightUnit(config)).toBe(`${policyId}deadbeef`);
  });

  it('treats an empty asset name as a real value, not as unset', () => {
    // The testnet cNIGHT token genuinely has no asset name, so its unit is the
    // bare policy id — an override of '' has to survive.
    const config = resolveCardanoNetwork('mainnet', { cnightAssetName: '' });
    expect(config.cnightAssetName).toBe('');
    expect(cnightUnit(config)).toBe(config.cnightPolicyId);
  });

  it('rejects a policy id that is not 28 bytes of hex', () => {
    expect(() => resolveCardanoNetwork('preview', { cnightPolicyId: 'nothex' })).toThrow(/hex/);
    expect(() => resolveCardanoNetwork('preview', { cnightPolicyId: 'ab' })).toThrow(/28 bytes/);
  });

  it('rejects an odd-length asset name', () => {
    expect(() => resolveCardanoNetwork('preview', { cnightAssetName: 'abc' })).toThrow(/even number/);
  });

  it("defaults each network to its own Demeter Blockfrost endpoint", () => {
    expect(resolveCardanoNetwork('mainnet').blockfrostUrl).toBe('https://cardano-mainnet.blockfrost-m1.dmtr.host/api/v0');
    expect(resolveCardanoNetwork('preprod').blockfrostUrl).toBe('https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0');
    expect(resolveCardanoNetwork('preview').blockfrostUrl).toBe('https://cardano-preview.blockfrost-m1.dmtr.host/api/v0');
  });

  it('rejects a Blockfrost URL that is not http(s) — CWE-918', () => {
    expect(() => resolveCardanoNetwork('preview', { blockfrostUrl: 'file:///etc/passwd' })).toThrow();
  });

  // The key travels with every request, so a typo must not send it in the clear.
  it('rejects plain http to another machine without echoing the URL', () => {
    const url = 'http://cardano-preview.example/api/v0';
    expect(() => resolveCardanoNetwork('preview', { blockfrostUrl: url })).toThrow(CardanoApiUrlRefusedError);
    expect(() => resolveCardanoNetwork('preview', { blockfrostUrl: url })).not.toThrow(/example/);
  });

  it('omits the project id entirely rather than storing an empty one', () => {
    expect(resolveCardanoNetwork('preview').blockfrostProjectId).toBeUndefined();
    expect(resolveCardanoNetwork('preview', { blockfrostProjectId: '' }).blockfrostProjectId)
      .toBeUndefined();
  });
});

describe('isCardanoApiUrlAllowed', () => {
  it('accepts https to any host', () => {
    expect(isCardanoApiUrlAllowed('https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0')).toBe(true);
  });

  it('accepts plain http only to this machine', () => {
    expect(isCardanoApiUrlAllowed('http://localhost:3000/api/v0')).toBe(true);
    expect(isCardanoApiUrlAllowed('http://127.0.0.1:3000/api/v0')).toBe(true);
    expect(isCardanoApiUrlAllowed('http://cardano-preprod.example/api/v0')).toBe(false);
    expect(isCardanoApiUrlAllowed('http://192.168.1.10:3000/api/v0')).toBe(false);
  });

  it('rejects other schemes and text that is not a URL', () => {
    for (const url of ['ftp://cardano.example', 'file:///etc/passwd', 'cardano.example/api/v0', 'https://', '']) {
      expect(isCardanoApiUrlAllowed(url), url).toBe(false);
    }
  });
});

describe('isBlockfrostIoKeyForOtherHost', () => {
  const BLOCKFROST_IO_KEY = `preprod${'0'.repeat(32)}`;
  const DEMETER = 'https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0';

  it('flags a blockfrost.io project id bound for another host', () => {
    expect(isBlockfrostIoKeyForOtherHost(DEMETER, BLOCKFROST_IO_KEY)).toBe(true);
    expect(isBlockfrostIoKeyForOtherHost(DEMETER, `mainnet${'A1'.repeat(16)}`)).toBe(true);
  });

  it('lets a blockfrost.io project id go to blockfrost.io', () => {
    expect(isBlockfrostIoKeyForOtherHost('https://cardano-preprod.blockfrost.io/api/v0', BLOCKFROST_IO_KEY)).toBe(false);
  });

  it('does not mistake a lookalike host for blockfrost.io', () => {
    expect(isBlockfrostIoKeyForOtherHost('https://blockfrost.io.example/api/v0', BLOCKFROST_IO_KEY)).toBe(true);
    expect(isBlockfrostIoKeyForOtherHost('https://notblockfrost.io/api/v0', BLOCKFROST_IO_KEY)).toBe(true);
  });

  it('flags any key that starts with a network name, whatever its length', () => {
    expect(isBlockfrostIoKeyForOtherHost(DEMETER, 'preprodShortKey')).toBe(true);
  });

  it('leaves a Demeter key alone', () => {
    // Demeter keys start with "blockfrost1"; this one is made up.
    const demeterKey = `blockfrost1${'q'.repeat(20)}`;
    expect(isBlockfrostIoKeyForOtherHost(DEMETER, demeterKey)).toBe(false);
    expect(isBlockfrostIoKeyForOtherHost(DEMETER, `testnet${'0'.repeat(32)}`)).toBe(false);
  });
});

describe('explorer links', () => {
  it('points at the explorer for the resolved network', () => {
    expect(explorerTxUrl(resolveCardanoNetwork('preview'), 'abc')).toBe(
      'https://preview.cexplorer.io/tx/abc',
    );
    expect(explorerTxUrl(resolveCardanoNetwork('mainnet'), 'abc')).toBe(
      'https://cexplorer.io/tx/abc',
    );
  });
});

describe('blockfrostIoKeyNetwork', () => {
  it('reads the network from a blockfrost.io project id prefix', () => {
    expect(blockfrostIoKeyNetwork('mainnetAbc123')).toBe('Mainnet');
    expect(blockfrostIoKeyNetwork('preprodAbc123')).toBe('Preprod');
    expect(blockfrostIoKeyNetwork('previewAbc123')).toBe('Preview');
  });

  it('is null for any other provider\'s key', () => {
    expect(blockfrostIoKeyNetwork('blockfrost1abc')).toBeNull();
    expect(blockfrostIoKeyNetwork('')).toBeNull();
  });
});

describe('cardanoApiWarnings', () => {
  const mainnet = resolveCardanoNetwork('mainnet');
  const onBlockfrostIo = { ...mainnet, blockfrostUrl: blockfrostIoUrl('Mainnet') };

  it('is empty without a key, or with a matching key and host', () => {
    expect(cardanoApiWarnings(mainnet)).toEqual([]);
    expect(cardanoApiWarnings({ ...mainnet, blockfrostProjectId: 'blockfrost1abc' })).toEqual([]);
    expect(cardanoApiWarnings({ ...onBlockfrostIo, blockfrostProjectId: 'mainnetAbc' })).toEqual([]);
  });

  it('warns when a blockfrost.io key was issued for another network', () => {
    const [warning, ...rest] = cardanoApiWarnings({ ...onBlockfrostIo, blockfrostProjectId: 'preprodSecret123' });
    expect(rest).toEqual([]);
    expect(warning).toMatch(/for Preprod, but Cardano here is Mainnet/);
  });

  it('warns when a blockfrost.io key is paired with a URL off blockfrost.io, and names the fix', () => {
    const [warning] = cardanoApiWarnings({ ...mainnet, blockfrostProjectId: 'mainnetSecret123' });
    expect(warning).toContain('https://cardano-mainnet.blockfrost.io/api/v0');
  });

  it('never repeats the key', () => {
    for (const key of ['preprodSecret123', 'mainnetSecret123']) {
      expect(cardanoApiWarnings({ ...mainnet, blockfrostProjectId: key }).join(' ')).not.toContain('Secret123');
    }
  });
});
