// The CLI resolves the indexer client's `cross-fetch` import to Node's built-in
// fetch, because node-fetch 2 cannot read compressed indexer responses on Node 26.
// The hook acts on Node's own module loader, which vitest bypasses, so it is
// checked in a child node process against the built CLI.

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { beforeAll, describe, expect, it } from 'vitest';
import { unreadableResponseHint } from '../../src/base-command.js';

const run = promisify(execFile);
const DIST = join(__dirname, '..', '..', 'dist');
const HOOK = pathToFileURL(join(DIST, 'fetch-hook.js')).href;
const SHIM = pathToFileURL(join(DIST, 'fetch-shim.js')).href;

describe('the cross-fetch hook', () => {
  let probe: string;

  beforeAll(() => {
    if (!existsSync(join(DIST, 'fetch-hook.js'))) throw new Error('run `yarn build` in packages/cli first');
    // A module at the indexer client's path, importing cross-fetch as the client does.
    const dir = join(mkdtempSync(join(tmpdir(), 'moth-fetch-hook-')), 'node_modules', '@midnight-ntwrk', 'midnight-js-indexer-public-data-provider');
    mkdirSync(dir, { recursive: true });
    probe = join(dir, 'probe.mjs');
    writeFileSync(probe, "export { default } from 'cross-fetch';\n");
  });

  /** Whether cross-fetch, imported by the indexer client and by anything else, is the built-in fetch shim. */
  async function shimmed(withHook: boolean): Promise<{ indexer: boolean | null; other: boolean }> {
    const script = `
      ${withHook ? `await import(${JSON.stringify(HOOK)});` : ''}
      const shim = (await import(${JSON.stringify(SHIM)})).default;
      const indexer = await import(${JSON.stringify(pathToFileURL(probe).href)}).then((m) => m.default === shim, () => null);
      const other = (await import('cross-fetch')).default === shim;
      console.log(JSON.stringify({ indexer, other }));
    `;
    // Run from the CLI package so an unhooked import finds the real cross-fetch.
    const { stdout } = await run(process.execPath, ['--input-type=module', '-e', script], { cwd: join(DIST, '..') });
    return JSON.parse(stdout.trim());
  }

  it("gives the indexer client the built-in fetch, and leaves everyone else's cross-fetch alone", async () => {
    // "Everyone else" includes the proof provider, whose long silent responses
    // the built-in fetch would cut at 300 s.
    expect(await shimmed(true)).toEqual({ indexer: true, other: false });
  });

  it('does nothing without the hook, so the check above can fail', async () => {
    // The probe sits outside the repository, so unhooked it cannot resolve cross-fetch at all.
    expect(await shimmed(false)).toEqual({ indexer: null, other: false });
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
