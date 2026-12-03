import { InvalidInputError, NetworkError } from '../types/errors.js';
import type { NetworkConfig } from '../types/network.js';

/** A runtime API this node's runtime does not have, such as one only a feature build carries. */
export class RuntimeApiUnavailableError extends NetworkError {
  constructor(method: string) {
    super(`The node's runtime has no ${method}.`);
    this.name = 'RuntimeApiUnavailableError';
  }
}

function httpUrl(nodeUrl: string): string {
  return nodeUrl.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:');
}

/** One runtime API call at the node's best block; the SCALE-encoded result. */
export async function stateCall(network: NetworkConfig, method: string, argsHex: string): Promise<Buffer> {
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
export function u128(bytes: Buffer): bigint {
  return bytes.subarray(0, 16).reduceRight((value, byte) => (value << 8n) | BigInt(byte), 0n);
}

/** SCALE's compact length prefix, for the short byte vectors passed here. */
export function compactLength(length: number): string {
  if (length < 64) return (length << 2).toString(16).padStart(2, '0');
  if (length < 16_384) {
    const value = (length << 2) | 1;
    return Buffer.from([value & 0xff, value >> 8]).toString('hex');
  }
  throw new InvalidInputError('Argument too long for this call.');
}

/** A SCALE reader over a runtime API result. */
class Scale {
  private at = 0;
  constructor(private readonly bytes: Buffer) {}
  take(n: number): Buffer {
    if (this.at + n > this.bytes.length) throw new NetworkError('The node returned a truncated SCALE value.');
    const out = this.bytes.subarray(this.at, this.at + n);
    this.at += n;
    return out;
  }
  byte(): number {
    return this.take(1)[0]!;
  }
  compact(): number {
    const first = this.bytes[this.at]!;
    switch (first & 3) {
      case 0: return this.byte() >> 2;
      case 1: return this.take(2).readUInt16LE() >> 2;
      case 2: return this.take(4).readUInt32LE() >>> 2;
      default: throw new NetworkError('The node returned a SCALE length too large to read.');
    }
  }
}

/** A pool Midnight admits as a registered candidate for an epoch. */
export interface AdmittedPool {
  /** The pool's cold key hash, hex. */
  readonly poolId: string;
  readonly crossChainKey: string;
  /** The Midnight address paid the operator's rewards, 32 bytes hex. */
  readonly rewardAddress: string;
  /** STAR per Cardano epoch the operator takes before the margin. */
  readonly fixedCost: bigint;
}

/**
 * The pools Midnight admits as registered candidates for Cardano epoch `epoch`:
 * active registrations whose signatures and keys it accepted, as at that epoch's
 * registration point. Null while Midnight cannot yet know (the registration point
 * is still ahead). Read through `CandidateRegistrationsApi_active_registrations`,
 * which only a runtime with permissionless registration has.
 */
export async function readAdmittedPools(network: NetworkConfig, epoch: number): Promise<AdmittedPool[] | null> {
  const arg = Buffer.alloc(4);
  arg.writeUInt32LE(epoch);
  const r = new Scale(await stateCall(network, 'CandidateRegistrationsApi_active_registrations', arg.toString('hex')));
  // Option<Vec<ActiveRegistration { pool_id: [u8; 28], cross_chain_pub_key: [u8; 33],
  //   keys: Vec<([u8; 4], Vec<u8>)>, terms: PoolTerms { reward_address: [u8; 32], fixed_cost: u128 } }>>
  if (r.byte() === 0) return null;
  const pools: AdmittedPool[] = [];
  for (let n = r.compact(); n > 0; n -= 1) {
    const poolId = r.take(28).toString('hex');
    const crossChainKey = r.take(33).toString('hex');
    for (let keys = r.compact(); keys > 0; keys -= 1) {
      r.take(4);
      r.take(r.compact());
    }
    const rewardAddress = r.take(32).toString('hex');
    pools.push({ poolId, crossChainKey, rewardAddress, fixedCost: u128(r.take(16)) });
  }
  return pools;
}
