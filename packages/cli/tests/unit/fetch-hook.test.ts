// The CLI resolves midnight-js's `cross-fetch` imports to fetches that work on
// Node 26, where node-fetch 2 cannot read a response body.
// The hook acts on Node's own module loader, which vitest bypasses, so it is
// checked in a child node process against the built CLI.

import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { beforeAll, describe, expect, it } from 'vitest';
import { unreadableResponseHint } from '../../src/base-command.js';
import proofFetch from '../../src/proof-fetch-shim.js';

const run = promisify(execFile);
const DIST = join(__dirname, '..', '..', 'dist');
const HOOK = pathToFileURL(join(DIST, 'fetch-hook.js')).href;
const SHIM = pathToFileURL(join(DIST, 'fetch-shim.js')).href;
const PROOF_SHIM = pathToFileURL(join(DIST, 'proof-fetch-shim.js')).href;

interface Resolved {
  indexer: boolean | null;
  proof: boolean | null;
  other: boolean;
}

describe('the cross-fetch hook', () => {
  const probes: Record<'indexer' | 'proof', string> = { indexer: '', proof: '' };

  beforeAll(() => {
    if (!existsSync(join(DIST, 'fetch-hook.js'))) throw new Error('run `yarn build` in packages/cli first');
    // A module at each client's path, importing cross-fetch as the client does.
    const modules = join(mkdtempSync(join(tmpdir(), 'moth-fetch-hook-')), 'node_modules', '@midnight-ntwrk');
    for (const [client, pkg] of [
      ['indexer', 'midnight-js-indexer-public-data-provider'],
      ['proof', 'midnight-js-http-client-proof-provider'],
    ] as const) {
      mkdirSync(join(modules, pkg), { recursive: true });
      probes[client] = join(modules, pkg, 'probe.mjs');
      writeFileSync(probes[client], "export { default } from 'cross-fetch';\n");
    }
  });

  /** Whether cross-fetch, imported by each client and by anything else, is that client's shim. */
  async function shimmed(withHook: boolean): Promise<Resolved> {
    const url = (path: string) => JSON.stringify(pathToFileURL(path).href);
    const script = `
      ${withHook ? `await import(${JSON.stringify(HOOK)});` : ''}
      const shim = (await import(${JSON.stringify(SHIM)})).default;
      const proofShim = (await import(${JSON.stringify(PROOF_SHIM)})).default;
      const indexer = await import(${url(probes.indexer)}).then((m) => m.default === shim, () => null);
      const proof = await import(${url(probes.proof)}).then((m) => m.default === proofShim, () => null);
      const other = [shim, proofShim].includes((await import('cross-fetch')).default);
      console.log(JSON.stringify({ indexer, proof, other }));
    `;
    // Run from the CLI package so an unhooked import finds the real cross-fetch.
    const { stdout } = await run(process.execPath, ['--input-type=module', '-e', script], { cwd: join(DIST, '..') });
    return JSON.parse(stdout.trim());
  }

  it("gives each midnight-js client its fetch, and leaves everyone else's cross-fetch alone", async () => {
    expect(await shimmed(true)).toEqual({ indexer: true, proof: true, other: false });
  });

  it('does nothing without the hook, so the check above can fail', async () => {
    // The probes sit outside the repository, so unhooked they cannot resolve cross-fetch at all.
    expect(await shimmed(false)).toEqual({ indexer: null, proof: null, other: false });
  });
});

describe("the proof provider's fetch", () => {
  // The request node-fetch 2 cannot read on Node 26: a plain, uncompressed response.
  it('reads a proof server response', async () => {
    const proof = Buffer.alloc(64, 7);
    const server = createServer((req, res) => {
      req.resume();
      req.on('end', () => res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(proof));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const response = await proofFetch(`http://127.0.0.1:${port}/prove`, {
        method: 'POST',
        body: new Uint8Array(1024),
        headers: { 'Content-Type': 'application/octet-stream' },
        signal: AbortSignal.timeout(10_000),
      });
      expect(Buffer.from(await response.arrayBuffer())).toEqual(proof);
    } finally {
      server.close();
    }
  });
});

describe('unreadableResponseHint', () => {
  const error = 'Invalid response body while trying to fetch https://indexer.example/api/v4/graphql: Premature close';

  it('names Node 26 as the cause of an unreadable response there', () => {
    expect(unreadableResponseHint(error, '26.3.1')).toContain('Use Node 24');
  });

  it('says nothing on an earlier Node, where the cause is elsewhere', () => {
    expect(unreadableResponseHint(error, '24.21.0')).toBeUndefined();
  });

  it('says nothing about other errors', () => {
    expect(unreadableResponseHint('Premature close', '26.3.1')).toBeUndefined();
    expect(unreadableResponseHint('connect ECONNREFUSED', '26.3.1')).toBeUndefined();
  });
});
