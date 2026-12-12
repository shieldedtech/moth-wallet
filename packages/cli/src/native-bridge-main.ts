#!/usr/bin/env node
// Chrome native messaging host `tech.shielded.moth`.
// stdout is the protocol and nothing else. Logs go to stderr.

import {connectDaemon, daemonSocketPath} from '@shieldedtech/moth-wallet';
import {encodeNativeMessage, handleNativeRequest, NativeMessageDecoder} from './native-bridge.js';

const decoder = new NativeMessageDecoder();
let chain: Promise<void> = Promise.resolve();

function fail(err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`moth-bridge: ${message}\n`);
}

process.stdin.on('data', (chunk: Buffer | string) => {
  const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  let messages: unknown[];
  try {
    messages = decoder.push(bytes);
  } catch (err) {
    fail(err);
    process.exit(1);
  }
  for (const message of messages) {
    chain = chain.then(async () => {
      const response = await handleNativeRequest(message, async (networkId, walletName) =>
        connectDaemon(daemonSocketPath(networkId, walletName)),
      );
      process.stdout.write(encodeNativeMessage(response));
    }).catch((err) => {
      fail(err);
      process.exit(1);
    });
  }
});

process.stdin.on('end', () => {
  void chain.then(() => {
    process.exit(process.exitCode ?? 0);
  });
});
