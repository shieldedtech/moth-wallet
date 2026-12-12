import {describe, expect, it} from 'vitest';
import {
  DAEMON_ABSENT_ERROR,
  encodeNativeMessage,
  handleNativeRequest,
  NATIVE_MESSAGE_MAX_BYTES,
  NativeMessageDecoder,
  PROVE_WITNESS_TIMEOUT_MS,
  type NativeBridgeClient,
} from '../../src/native-bridge.js';

describe('native messaging frames', () => {
  it('round-trips a JSON message across a split chunk', () => {
    const payload = {
      id: '1',
      method: 'proveWitness',
      networkId: 'preprod',
      walletName: 'dev',
      params: {op: 'ready'},
    };
    const bytes = encodeNativeMessage(payload);
    expect(bytes.readUInt32LE(0)).toBe(bytes.length - 4);
    const decoder = new NativeMessageDecoder();
    expect(decoder.push(bytes.subarray(0, 3))).toEqual([]);
    expect(decoder.push(bytes.subarray(3))).toEqual([payload]);
  });

  it('rejects a length above 1MB before reading a body', () => {
    const header = Buffer.alloc(4);
    header.writeUInt32LE(NATIVE_MESSAGE_MAX_BYTES + 1, 0);
    expect(() => new NativeMessageDecoder().push(header)).toThrow(/exceeds/);
  });
});

describe('proveWitness dispatch', () => {
  const request = {
    id: 'abc',
    method: 'proveWitness',
    networkId: 'preprod',
    walletName: 'dev',
    params: {op: 'check', preimageHex: 'aa'},
  };

  it('fails closed when the daemon is not running', async () => {
    const response = await handleNativeRequest(request, async () => null);
    expect(response).toEqual({id: 'abc', ok: false, error: DAEMON_ABSENT_ERROR});
    expect(response.ok === false && response.error).toMatch(/witness was not sent/);
  });

  it('forwards proveWitness to the daemon and closes the socket', async () => {
    let closed = false;
    const calls: unknown[] = [];
    const client: NativeBridgeClient = {
      async call(method, params, opts) {
        calls.push({method, params, opts});
        return {op: 'check', check: ['1', null]};
      },
      close() {
        closed = true;
      },
    };
    const response = await handleNativeRequest(request, async (networkId, walletName) => {
      expect(networkId).toBe('preprod');
      expect(walletName).toBe('dev');
      return client;
    });
    expect(calls).toEqual([{
      method: 'proveWitness',
      params: request.params,
      opts: {timeoutMs: PROVE_WITNESS_TIMEOUT_MS},
    }]);
    expect(response).toEqual({id: 'abc', ok: true, result: {op: 'check', check: ['1', null]}});
    expect(closed).toBe(true);
  });
});
