// A contract project's own onchain-runtime, a second copy of moth's, refuses an authority
// moth's copy made until the deploy bridges it, for every ledger era's runtime.

import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {cp, mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {bridgeMaintenanceAuthority} from '../../../src/contract/runtime-bridge.js';

const fromMoth = createRequire(import.meta.url);
/** Each era's onchain-runtime, and the compact-runtime a contract module reaches it through. */
const RUNTIMES: Record<string, string> = {
  '@midnight-ntwrk/onchain-runtime-v3': '@midnight-ntwrk/compact-runtime',
  '@midnightntwrk/onchain-runtime-v4': '@midnightntwrk/compact-runtime-v1',
  '@midnightntwrk/onchain-runtime-v5': '@midnightntwrk/compact-runtime-v2',
};

/** The directory of moth's copy of a runtime package, whose entry file sits at its root. */
function packageDir(name: string): string {
  return dirname(fromMoth.resolve(name));
}

let home: string;

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'moth-runtime-bridge-'));
});

afterAll(async () => {
  await rm(home, {recursive: true, force: true});
});

/** A project whose runtime is a fresh copy of moth's, top-level or under compact-runtime. */
async function projectWith(name: string, nested: boolean): Promise<{root: string; runtime: any}> {
  const root = await mkdtemp(join(home, 'project-'));
  let modules = join(root, 'node_modules');
  if (nested) {
    const compactRuntime = join(modules, RUNTIMES[name]);
    await mkdir(compactRuntime, {recursive: true});
    await writeFile(join(compactRuntime, 'package.json'), JSON.stringify({name: RUNTIMES[name], main: 'index.js'}));
    await writeFile(join(compactRuntime, 'index.js'), '');
    modules = join(compactRuntime, 'node_modules');
  }
  const target = join(modules, name);
  await mkdir(dirname(target), {recursive: true});
  await cp(packageDir(name), target, {recursive: true});
  return {root, runtime: createRequire(join(modules, '_virtual.js'))(name)};
}

describe('bridgeMaintenanceAuthority', () => {
  for (const name of Object.keys(RUNTIMES)) {
    for (const nested of [false, true]) {
      it(`lets ${name}${nested ? ` under ${RUNTIMES[name]}` : ''} take moth's authority`, async () => {
        const moth = fromMoth(name);
        const {root, runtime} = await projectWith(name, nested);
        const foreign = new moth.ContractMaintenanceAuthority([], 1, 0n);
        const state = new runtime.ContractState();

        expect(() => {
          state.maintenanceAuthority = foreign;
        }).toThrow(/expected instance of ContractMaintenanceAuthority/);

        const unbridge = bridgeMaintenanceAuthority(root);
        try {
          state.maintenanceAuthority = foreign;
          expect(state.maintenanceAuthority).toBeInstanceOf(runtime.ContractMaintenanceAuthority);
          expect(state.maintenanceAuthority.threshold).toBe(1);

          const own = new runtime.ContractMaintenanceAuthority([], 2, 0n);
          state.maintenanceAuthority = own;
          expect(state.maintenanceAuthority.threshold).toBe(2);
        } finally {
          unbridge();
        }

        expect(() => {
          state.maintenanceAuthority = foreign;
        }).toThrow(/expected instance of ContractMaintenanceAuthority/);
      });
    }
  }

  it('does nothing for a project with no runtime', () => {
    expect(() => bridgeMaintenanceAuthority(home)()).not.toThrow();
  });
});
