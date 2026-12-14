// Importing the package root must not load Lucid or the Cardano multiplatform
// library.
//
// Lucid pulls in CML, a large WASM module. Consumers that import the root for
// Midnight alone should not pay for Cardano too. (The extension's service
// worker, where a WASM graph would fail outright, imports the Cardano subpaths
// that config.test.ts keeps free of it, not the root.) The check runs in a
// child Node process over the built package, with a resolve hook recording
// each import from outside Lucid and CML into them, and the module that made
// it, so a failure names the edge that brought Cardano in.
//
// The source-level checks in config.test.ts cover single files; this covers the
// whole graph, which is where the leak is.

import { beforeAll, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const DIST = resolve(fileURLToPath(import.meta.url), '../../../../dist');

// Records "importer -> specifier" for each import that resolves into Lucid or
// CML from a module outside them. Imports inside those packages are not
// recorded: only the edge where Cardano enters matters.
const PROBE = `
import { registerHooks } from 'node:module';
const pattern = /@lucid-evolution\\/|cardano-multiplatform-lib/;
const edges = new Set();
registerHooks({
  resolve(specifier, context, next) {
    const resolved = next(specifier, context);
    const parent = context.parentURL ?? '';
    if (pattern.test(resolved.url) && !pattern.test(parent)) {
      edges.add(parent.replace(/^.*\\/dist\\//, 'dist/') + ' -> ' + specifier);
    }
    return resolved;
  },
});
await import(process.argv[1]);
process.stdout.write(JSON.stringify([...edges]));
`;

/** The Lucid/CML import edges loading `distPath` triggers. */
async function cardanoEdges(distPath: string): Promise<string[]> {
  const { stdout } = await run(
    process.execPath,
    ['--input-type=module', '-e', PROBE, pathToFileURL(resolve(DIST, distPath)).href],
    // Below the test's own timeout, so a hung probe fails as a probe error.
    { timeout: 45_000 },
  );
  return JSON.parse(stdout) as string[];
}

describe('the package root is free of Lucid', () => {
  beforeAll(() => {
    if (!existsSync(resolve(DIST, 'index.js'))) {
      throw new Error('run `yarn build` in packages/core first — this checks the built package');
    }
  });

  // The detector has to see Lucid where it is meant to be, or an empty result
  // below would prove nothing.
  it('detects Lucid where it is meant to load: the datum helpers', async () => {
    expect(await cardanoEdges('cardano/datum.js')).toContain('dist/cardano/datum.js -> @lucid-evolution/lucid');
  }, 60_000);

  it('loads none from the service-worker-safe network module', async () => {
    expect(await cardanoEdges('cardano/network.js')).toEqual([]);
  }, 60_000);

  // Today's leak, named. An it.fails alone would stay green if the probe
  // crashed; this pins the edge itself. Both flip when the leak is fixed.
  it('loads Lucid from the package root today, through the datum helpers', async () => {
    expect(await cardanoEdges('index.js')).toEqual(['dist/cardano/datum.js -> @lucid-evolution/lucid']);
  }, 60_000);

  // EXPECTED RED: the daemon's wallet handlers import the Cardano send path,
  // which reaches the registration and datum modules, and those load Lucid
  // statically. Importing the root therefore loads Lucid and CML.
  it.fails('loads none from the package root', async () => {
    expect(await cardanoEdges('index.js')).toEqual([]);
  }, 60_000);
});
