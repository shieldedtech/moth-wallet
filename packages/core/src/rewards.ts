import * as ledgerV9 from '@midnightntwrk/wallet-sdk/ledger/v9';
import { createMidnightProvider } from './providers/midnight-provider.js';
import { InvalidInputError, NetworkError, WalletError } from './types/errors.js';
import type { NetworkConfig } from './types/network.js';

/**
 * Block rewards on Midnight: what the ledger owes this wallet's unshielded
 * address (`unclaimed_block_rewards`), and claiming it with a ledger-9
 * `ClaimRewards` transaction, which mints an unshielded NIGHT UTXO to that
 * address.
 *
 * A claim carries no proofs and pays no fee: it is the owner's signature over
 * the claim, so it needs no DUST and no synced wallet, only the node.
 */

export class RewardsError extends WalletError {
  constructor(message: string) {
    super('WALLET_ERROR', message);
    this.name = 'RewardsError';
  }
}

/** The wallet's unshielded signing key as ledger 9 takes it. */
function signingKey(unshieldedSecret: Uint8Array): ledgerV9.SigningKey {
  return { tag: 'schnorr', value: Buffer.from(unshieldedSecret).toString('hex') };
}

/** The unshielded address, 32 bytes hex, a secret's rewards are credited to. */
export function rewardsAddressOf(unshieldedSecret: Uint8Array): string {
  return ledgerV9.addressFromKey(ledgerV9.signatureVerifyingKey(signingKey(unshieldedSecret)));
}

function httpUrl(nodeUrl: string): string {
  return nodeUrl.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:');
}

/** SCALE's compact length prefix, for the short byte vectors passed here. */
function compactLength(length: number): string {
  if (length < 64) return (length << 2).toString(16).padStart(2, '0');
  if (length < 16_384) {
    const value = (length << 2) | 1;
    return Buffer.from([value & 0xff, value >> 8]).toString('hex');
  }
  throw new InvalidInputError('Argument too long for this call.');
}

/** `LedgerApiError::BeneficiaryNotFound`'s SCALE variant index (midnight-node `ledger/src/ledger_9/types.rs`). */
const BENEFICIARY_NOT_FOUND = 12;

/** A runtime API this node's runtime does not have, such as one only a feature build carries. */
export class RuntimeApiUnavailableError extends NetworkError {
  constructor(method: string) {
    super(`The node's runtime has no ${method}.`);
    this.name = 'RuntimeApiUnavailableError';
  }
}

/** One runtime API call at the node's best block; the SCALE-encoded result. */
async function stateCall(network: NetworkConfig, method: string, argsHex: string): Promise<Buffer> {
  const url = httpUrl(network.nodeUrl);
  let body: { result?: string; error?: { message?: string } };
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'state_call', params: [method, `0x${argsHex}`] }),
      signal: AbortSignal.timeout(15_000),
    });
    body = (await response.json()) as typeof body;
  } catch (err) {
    throw new NetworkError(`Could not reach the node at ${url}.`, err);
  }
  if (!body.result) {
    const message = body.error?.message ?? 'no result';
    if (/not found/i.test(message) && message.includes(method)) throw new RuntimeApiUnavailableError(method);
    throw new NetworkError(`The node could not answer ${method}: ${message}.`);
  }
  return Buffer.from(body.result.slice(2), 'hex');
}

/** A little-endian u128. */
function u128(bytes: Buffer): bigint {
  return bytes.subarray(0, 16).reduceRight((value, byte) => (value << 8n) | BigInt(byte), 0n);
}

/**
 * Block rewards the ledger owes `address` (32 bytes hex), in STARs, read
 * through the node's `MidnightRuntimeApi_get_unclaimed_amount` at its best
 * block.
 */
export async function readClaimableRewards(network: NetworkConfig, address: string): Promise<bigint> {
  if (!/^[0-9a-fA-F]{64}$/.test(address)) throw new InvalidInputError('The address must be 32 bytes of hex.');
  const bytes = await stateCall(network, 'MidnightRuntimeApi_get_unclaimed_amount', `${compactLength(32)}${address}`);
  // Result<u128, LedgerApiError>: 0x00 then the amount, little-endian.
  // The ledger keeps no entry for an address it owes nothing, which the node
  // reports as the error `LedgerApiError::BeneficiaryNotFound`.
  if (bytes[0] === 1 && bytes[1] === BENEFICIARY_NOT_FOUND) return 0n;
  if (bytes[0] !== 0 || bytes.length < 17) {
    throw new NetworkError('The node could not read unclaimed rewards from its ledger state.');
  }
  return u128(bytes.subarray(1));
}

/**
 * Block rewards Midnight holds in escrow for a Cardano stake key, in STARs:
 * an ADA delegator's share while no delegation lock it owns names a reward
 * address for the pool. A lock releases the escrow to that address at a later
 * settlement. Read through `SnapshotApi_escrow_balance`, which only a runtime
 * built with NIGHT staking has.
 */
export async function readEscrowBalance(network: NetworkConfig, stakeKeyHash: string): Promise<bigint> {
  if (!/^[0-9a-fA-F]{56}$/.test(stakeKeyHash)) throw new InvalidInputError('The stake key hash must be 28 bytes of hex.');
  // StakeCredential::Key([u8; 28]): variant 0, then the bytes, no length.
  return u128(await stateCall(network, 'SnapshotApi_escrow_balance', `00${stakeKeyHash}`));
}

/** The serialized header of a claim as `Transaction.fromRewards` builds it. */
const UNPROVEN_CLAIM_HEADER = /^midnight:transaction\[v\d+\]\(signature\[v\d+\],proof-preimage,[^)]*\):$/;

/**
 * A signed claim as the proven transaction the node accepts.
 *
 * WORKAROUND for `@midnightntwrk/ledger-v9` (1.0.2): `Transaction.fromRewards`
 * returns a bound, unproven transaction, and `prove`/`mockProve` refuse bound
 * transactions, so the JS API has no way to the proof marker the node
 * deserializes with (`ledger-wasm/src/tx.rs`, `from_rewards`). A claim carries
 * nothing that depends on the proof marker, so its serialization differs only
 * in the header's type tag: this rewrites `proof-preimage` to `proof` there and
 * nowhere else, then has the ledger deserialize the result as a proven
 * transaction and checks the claim in it is byte for byte the signed one.
 * Remove once the bindings can prove a claim.
 */
export function asProvenClaim(
  signed: ledgerV9.ClaimRewardsTransaction<ledgerV9.SignatureEnabled>,
): ledgerV9.Transaction<ledgerV9.SignatureEnabled, ledgerV9.Proof, ledgerV9.Binding> {
  const raw = Buffer.from(ledgerV9.Transaction.fromRewards(signed).serialize());
  const headerEnd = raw.indexOf('):') + 2;
  const header = raw.subarray(0, headerEnd).toString('latin1');
  if (headerEnd < 2 || !UNPROVEN_CLAIM_HEADER.test(header)) {
    throw new RewardsError(`Unexpected claim serialization "${header}"; this ledger version needs the workaround revisited.`);
  }
  const retagged = Buffer.concat([
    Buffer.from(header.replace(',proof-preimage,', ',proof,'), 'latin1'),
    raw.subarray(headerEnd),
  ]);
  const proven = ledgerV9.Transaction.deserialize<ledgerV9.SignatureEnabled, ledgerV9.Proof, ledgerV9.Binding>(
    'signature', 'proof', 'binding', retagged,
  );
  const claim = proven.rewards;
  if (!claim || !Buffer.from(claim.serialize()).equals(Buffer.from(signed.serialize()))) {
    throw new RewardsError('The re-tagged claim does not match the signed one; refusing to submit it.');
  }
  return proven;
}

export interface ClaimResult {
  readonly txHash: string;
  readonly amount: bigint;
  /** What the ledger still owes the address after the claim. */
  readonly remaining: bigint;
}

/**
 * Claim block rewards owed to the wallet's unshielded address: all of them,
 * or `amount` STARs. The ledger refuses a claim below its minimum
 * (`min_claimable_rewards`), so small balances wait until they grow.
 */
export async function claimBlockRewards(
  network: NetworkConfig,
  unshieldedSecret: Uint8Array,
  amount?: bigint,
): Promise<ClaimResult> {
  const key = signingKey(unshieldedSecret);
  const owner = ledgerV9.signatureVerifyingKey(key);
  const claimable = await readClaimableRewards(network, ledgerV9.addressFromKey(owner));
  const value = amount ?? claimable;
  if (value <= 0n) throw new RewardsError('There are no block rewards to claim.');
  if (value > claimable) {
    throw new RewardsError(`Only ${claimable} STAR of block rewards can be claimed; ${value} was requested.`);
  }

  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
  const unsigned = ledgerV9.ClaimRewardsTransaction.new(network.id, value, owner, nonce, 'Reward');
  const signed = unsigned.addSignature(ledgerV9.signData(key, unsigned.dataToSign));
  const txHash = await createMidnightProvider(network).submitTx(asProvenClaim(signed));
  return { txHash, amount: value, remaining: claimable - value };
}
