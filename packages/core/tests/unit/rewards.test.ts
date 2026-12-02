import { afterEach, describe, expect, it, vi } from 'vitest';
import * as ledgerV9 from '@midnightntwrk/wallet-sdk/ledger/v9';

const submitTx = vi.fn(async (_tx: { serialize(): Uint8Array }) => 'ab'.repeat(32));
vi.mock('../../src/providers/midnight-provider.js', () => ({ createMidnightProvider: () => ({ submitTx }) }));

const {
  asProvenClaim, claimBlockRewards, readClaimableRewards, readEscrowBalance, rewardsAddressOf, RewardsError,
  RuntimeApiUnavailableError,
} = await import(
  '../../src/rewards.js'
);

const NETWORK = { id: 'local', nodeUrl: 'ws://localhost:9933', indexerUrl: 'http://localhost:8088' } as never;
const SECRET = new Uint8Array(32).fill(7);

/** A node answering `state_call` with Result<u128>: Ok(amount). */
function nodeOwing(amount: bigint) {
  const bytes = Buffer.alloc(17);
  bytes.writeBigUInt64LE(amount & 0xffff_ffff_ffff_ffffn, 1);
  bytes.writeBigUInt64LE(amount >> 64n, 9);
  const fetchMock = vi.fn(async () => Response.json({ jsonrpc: '2.0', id: 1, result: `0x${bytes.toString('hex')}` }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function signedClaim(value = 1_000n) {
  const key = ledgerV9.sampleSigningKey('schnorr');
  const unsigned = ledgerV9.ClaimRewardsTransaction.new(
    'local', value, ledgerV9.signatureVerifyingKey(key), '11'.repeat(32), 'Reward',
  );
  return unsigned.addSignature(ledgerV9.signData(key, unsigned.dataToSign));
}

afterEach(() => {
  vi.unstubAllGlobals();
  submitTx.mockClear();
});

describe('readClaimableRewards', () => {
  it("asks the node's runtime API for the address and decodes the u128", async () => {
    const address = rewardsAddressOf(SECRET);
    const fetchMock = nodeOwing(213_578_531n + (1n << 70n));
    await expect(readClaimableRewards(NETWORK, address)).resolves.toBe(213_578_531n + (1n << 70n));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://localhost:9933');
    // Vec<u8> of 32 bytes: compact length 0x80, then the address.
    expect(JSON.parse(String(init.body)).params).toEqual(['MidnightRuntimeApi_get_unclaimed_amount', `0x80${address}`]);
  });

  it('reads an address the ledger owes nothing, which the node reports as BeneficiaryNotFound, as 0', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ jsonrpc: '2.0', id: 1, result: '0x010c' })));
    await expect(readClaimableRewards(NETWORK, rewardsAddressOf(SECRET))).resolves.toBe(0n);
  });

  it('fails when the node reports any other ledger error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ jsonrpc: '2.0', id: 1, result: '0x0104' })));
    await expect(readClaimableRewards(NETWORK, rewardsAddressOf(SECRET))).rejects.toThrow(/could not read/);
  });
});

describe('readEscrowBalance', () => {
  const STAKE_KEY = '88a06cfa41b2ea5afb3351e840df9ce497be9db974b5c137a30e0126';

  it('asks for StakeCredential::Key of the stake key and decodes the u128', async () => {
    // A bare u128: unlike get_unclaimed_amount, this API returns no Result.
    const bytes = Buffer.alloc(16);
    bytes.writeBigUInt64LE(160_298_874n, 0);
    const fetchMock = vi.fn(async () => Response.json({ jsonrpc: '2.0', id: 1, result: `0x${bytes.toString('hex')}` }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(readEscrowBalance(NETWORK, STAKE_KEY)).resolves.toBe(160_298_874n);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body)).params).toEqual(['SnapshotApi_escrow_balance', `0x00${STAKE_KEY}`]);
  });

  it('reports a runtime without NIGHT staking as such, not as a network failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      jsonrpc: '2.0', id: 1,
      error: { code: 4003, message: 'Client error: Execution failed: Other: Exported method SnapshotApi_escrow_balance is not found' },
    })));
    await expect(readEscrowBalance(NETWORK, STAKE_KEY)).rejects.toBeInstanceOf(RuntimeApiUnavailableError);
  });

  it('refuses a stake key hash of the wrong length', async () => {
    await expect(readEscrowBalance(NETWORK, 'ab')).rejects.toThrow(/28 bytes/);
  });
});

describe('asProvenClaim', () => {
  it('yields the proven claim the node deserializes, the signed claim unchanged inside', () => {
    const signed = signedClaim();
    const proven = asProvenClaim(signed);
    const raw = Buffer.from(proven.serialize());
    expect(raw.toString('latin1')).toMatch(/^midnight:transaction\[v\d+\]\(signature\[v\d+\],proof,/);
    const again = ledgerV9.Transaction.deserialize('signature', 'proof', 'binding', raw);
    expect(Buffer.from(again.rewards!.serialize()).equals(Buffer.from(signed.serialize()))).toBe(true);
  });

  it('refuses a serialization it does not recognise rather than rewrite it blindly', () => {
    const signed = signedClaim();
    const fromRewards = vi.spyOn(ledgerV9.Transaction, 'fromRewards').mockReturnValue({
      serialize: () => Buffer.from('midnight:transaction[v13](signature[v2],proof,pedersen-schnorr[v1]):x'),
    } as never);
    try {
      expect(() => asProvenClaim(signed)).toThrow(RewardsError);
    } finally {
      fromRewards.mockRestore();
    }
  });
});

describe('claimBlockRewards', () => {
  it('claims everything claimable by default and submits the proven claim', async () => {
    nodeOwing(5_000_000n);
    await expect(claimBlockRewards(NETWORK, SECRET)).resolves.toEqual({
      txHash: 'ab'.repeat(32), amount: 5_000_000n, remaining: 0n,
    });
    const tx = submitTx.mock.calls[0]![0];
    const decoded = ledgerV9.Transaction.deserialize('signature', 'proof', 'binding', tx.serialize());
    expect(decoded.rewards?.value).toBe(5_000_000n);
    expect(decoded.rewards?.kind).toBe('Reward');
    expect(ledgerV9.addressFromKey(decoded.rewards!.owner)).toBe(rewardsAddressOf(SECRET));
  });

  it('claims part, and refuses more than is owed or nothing at all', async () => {
    nodeOwing(5_000_000n);
    await expect(claimBlockRewards(NETWORK, SECRET, 2_000_000n)).resolves.toMatchObject({ remaining: 3_000_000n });
    await expect(claimBlockRewards(NETWORK, SECRET, 6_000_000n)).rejects.toThrow(/Only 5000000 STAR/);
    nodeOwing(0n);
    await expect(claimBlockRewards(NETWORK, SECRET)).rejects.toThrow(/no block rewards/);
  });
});
