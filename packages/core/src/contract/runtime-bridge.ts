// A contract project with no midnight-js of its own deploys through moth's copy, whose
// maintenance authority comes from a different onchain-runtime than the contract module's,
// and the project's runtime refuses it ("expected instance of ContractMaintenanceAuthority",
// CWE-706). While the deploy runs, the project runtime's setter re-reads a foreign
// authority through its own WASM, and passes one from its own copy through unchanged.

import {createRequire} from 'node:module';
import {resolve as resolvePath} from 'node:path';

/** compact-runtime 0.16 (ledger 8) runs on onchain-runtime-v3, compact-runtime-v1 (ledger 9) on v4, -v2 (ledger 10) on v5. */
const RUNTIMES = [
  '@midnight-ntwrk/onchain-runtime-v3',
  '@midnightntwrk/onchain-runtime-v4',
  '@midnightntwrk/onchain-runtime-v5',
] as const;

/** The packages a compiled contract module reaches its onchain-runtime through, one per era. */
const COMPACT_RUNTIMES = [
  '@midnight-ntwrk/compact-runtime',
  '@midnightntwrk/compact-runtime-v1',
  '@midnightntwrk/compact-runtime-v2',
] as const;

/**
 * Bridges the maintenance authority setter of each onchain-runtime the project at
 * `projectRoot` loads, and returns the function that undoes it.
 */
export function bridgeMaintenanceAuthority(projectRoot: string): () => void {
  const fromProject = createRequire(resolvePath(projectRoot, 'node_modules', '_virtual.js'));
  // The contract module reaches its runtime through compact-runtime, which may hold its own.
  const requires = [fromProject];
  for (const compactRuntime of COMPACT_RUNTIMES) {
    try {
      requires.unshift(createRequire(fromProject.resolve(compactRuntime)));
    } catch {
      // The project has no such compact-runtime to look under.
    }
  }

  const patched = new Map<object, PropertyDescriptor>();
  for (const name of RUNTIMES) {
    for (const req of requires) {
      let runtime: any;
      try {
        runtime = req(name);
      } catch {
        continue;
      }
      const proto = runtime.ContractState?.prototype;
      const Authority = runtime.ContractMaintenanceAuthority;
      if (!proto || !Authority || patched.has(proto)) continue;
      const desc = Object.getOwnPropertyDescriptor(proto, 'maintenanceAuthority');
      if (!desc?.set || !desc.configurable) continue;

      const set = desc.set;
      patched.set(proto, desc);
      Object.defineProperty(proto, 'maintenanceAuthority', {
        get: desc.get,
        set(value: any) {
          if (!(value instanceof Authority) && typeof value?.serialize === 'function') {
            return set.call(this, Authority.deserialize(value.serialize()));
          }
          return set.call(this, value);
        },
        configurable: true,
        enumerable: desc.enumerable,
      });
    }
  }

  return () => {
    for (const [proto, desc] of patched) {
      try {
        Object.defineProperty(proto, 'maintenanceAuthority', desc);
      } catch {
        // Best effort: the deploy has already finished.
      }
    }
  };
}
