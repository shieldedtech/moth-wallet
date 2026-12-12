// Chrome native-messaging host helpers. Pure: no oclif, nothing written to stdout.
// The host speaks 4-byte little-endian length + UTF-8 JSON on stdio, then dials
// the daemon's existing Unix socket. There is no localhost listener.

import {Buffer} from 'node:buffer';

/** Chrome rejects a native message larger than 1MB. */
export const NATIVE_MESSAGE_MAX_BYTES = 1024 * 1024;

export const PROVE_WITNESS_TIMEOUT_MS = 360_000;

export const DAEMON_ABSENT_ERROR = 'The Moth daemon is not running. The witness was not sent.';

export interface NativeBridgeClient {
  call(method: string, params: unknown, opts?: {timeoutMs?: number}): Promise<unknown>;
  close(): void;
}

/** `null` means the daemon socket is not there. The witness must not be forwarded. */
export type NativeBridgeConnect = (
  networkId: string,
  walletName: string,
) => Promise<NativeBridgeClient | null>;

export type NativeBridgeResponse =
  | {id: unknown; ok: true; result: unknown}
  | {id: unknown; ok: false; error: string};

export function encodeNativeMessage(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  if (body.length > NATIVE_MESSAGE_MAX_BYTES) {
    throw new Error(`native message is ${body.length} bytes; the limit is ${NATIVE_MESSAGE_MAX_BYTES}`);
  }
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

/** Streaming decoder. Incomplete frames stay buffered. An over-large length throws before allocation. */
export class NativeMessageDecoder {
  private buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): unknown[] {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const out: unknown[] = [];
    while (this.buffer.length >= 4) {
      const length = this.buffer.readUInt32LE(0);
      if (length > NATIVE_MESSAGE_MAX_BYTES) {
        throw new Error(`native message length ${length} exceeds ${NATIVE_MESSAGE_MAX_BYTES}`);
      }
      if (this.buffer.length < 4 + length) break;
      const json = this.buffer.subarray(4, 4 + length).toString('utf8');
      this.buffer = this.buffer.subarray(4 + length);
      out.push(JSON.parse(json) as unknown);
    }
    return out;
  }
}

function requestId(message: unknown): unknown {
  if (!message || typeof message !== 'object' || !('id' in message)) return undefined;
  return (message as {id: unknown}).id;
}

/**
 * One native request. `connect` returning null is fail-closed: the witness is not sent.
 * A running daemon is asked for `proveWitness` and then the socket is closed.
 */
export async function handleNativeRequest(
  message: unknown,
  connect: NativeBridgeConnect,
): Promise<NativeBridgeResponse> {
  const id = requestId(message);
  try {
    if (!message || typeof message !== 'object') {
      return {id, ok: false, error: 'native request must be an object'};
    }
    const request = message as Record<string, unknown>;
    if (request.method !== 'proveWitness') {
      return {id: request.id, ok: false, error: `unsupported method ${String(request.method)}`};
    }
    if (typeof request.networkId !== 'string' || request.networkId.length === 0
      || typeof request.walletName !== 'string' || request.walletName.length === 0) {
      return {id: request.id, ok: false, error: 'networkId and walletName are required'};
    }
    const client = await connect(request.networkId, request.walletName);
    if (!client) return {id: request.id, ok: false, error: DAEMON_ABSENT_ERROR};
    try {
      const result = await client.call('proveWitness', request.params, {timeoutMs: PROVE_WITNESS_TIMEOUT_MS});
      return {id: request.id, ok: true, result};
    } finally {
      client.close();
    }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return {id, ok: false, error};
  }
}
