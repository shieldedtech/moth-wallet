// Moth refuses mainnet inside `getNetworkConfig` too, not only on the flag.
//
// The `--network` flag's parse hook is the primary refusal, and
// `mainnet-guard.test.ts` covers it and the banner. This suite covers the second
// check at the top of `getNetworkConfig`, which catches a mainnet id arriving any
// way other than the flag — from stored config, or from a caller that builds its
// own flags. Three things have to hold there:
//
//   1. it refuses *before* touching storage — no keystore read, no moth home
//      access, nothing that could act on real funds before the exit lands;
//   2. it writes nothing to stdout, so `--output json` stays parseable for the
//      CI pipelines and agents the README documents;
//   3. it matches the id exactly, so a guard widened to a prefix or substring
//      test is caught.
//
// The storage getter is overridden to throw, which is how (1) is proved: if the
// refusal ever moves below the first storage access, the tripwire fires before
// the exit.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '@oclif/core';
import type { NetworkConfig } from '@shieldedtech/moth-wallet';
import { BaseCommand } from '../../src/base-command.js';

const TRIPWIRE = 'storage was accessed before the mainnet refusal';

/** BaseCommand with the protected chokepoint exposed, and storage wired to a
 *  tripwire. Nothing else is changed. */
class ProbeCommand extends BaseCommand {
  static description = 'test probe';

  public storageTouched = false;

  protected override get storage(): never {
    this.storageTouched = true;
    throw new Error(TRIPWIRE);
  }

  public resolve(networkId: string): Promise<NetworkConfig> {
    return this.getNetworkConfig(networkId);
  }

  async run(): Promise<void> {
    // Unused: this command is constructed directly, never dispatched.
  }
}

function probe(): ProbeCommand {
  // The constructor reads only `config.bin`, inside a try/catch. A full
  // Config.load() would read package.json off disk for no gain here.
  return new ProbeCommand([], { bin: 'moth' } as unknown as Config);
}

/** The refusal stops the process, so exit is trapped rather than taken. */
function trapExit() {
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`exit:${code}`);
  }) as never);
  return { stderr, stdout, exit };
}

/** The rejection message, or null if the call resolved. */
function rejection(promise: Promise<unknown>): Promise<string | null> {
  return promise.then(
    () => null,
    (e: unknown) => (e as Error).message,
  );
}

// An override exported in the developer's shell would let mainnet through and
// fail these tests for a reason unrelated to the code under test.
beforeEach(() => {
  vi.stubEnv('MOTH_ALLOW_MAINNET', '');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('getNetworkConfig mainnet refusal', () => {
  it('exits 1 before touching storage', async () => {
    const { exit } = trapExit();
    const command = probe();

    expect(await rejection(command.resolve('mainnet'))).toBe('exit:1');

    expect(exit).toHaveBeenCalledWith(1);
    // The tripwire never fired: no keystore was read, no moth home path was
    // resolved. A refusal that happens after wallet work is not a refusal.
    expect(command.storageTouched).toBe(false);
  });

  it('warns on stderr and writes nothing to stdout', async () => {
    const { stderr, stdout } = trapExit();

    await rejection(probe().resolve('mainnet'));

    expect(stderr).toHaveBeenCalled();
    // stdout carries `--output json`. A banner on it breaks every documented
    // `| jq` and agent workflow in the README.
    expect(stdout).not.toHaveBeenCalled();
  });

  it('matches the network id exactly, not by prefix or substring', async () => {
    // These ids are chosen to discriminate, which the supported-network list
    // cannot: no supported id is a substring or superstring of `mainnet`, so a
    // guard widened to `.startsWith('main')` or `.includes('mainnet')` would
    // still pass a loop over the presets. These are not mainnet and must resolve
    // normally — reaching the storage tripwire, which is the next thing
    // getNetworkConfig does.
    const { exit } = trapExit();
    const command = probe();

    for (const networkId of ['mainnet-staging', 'notmainnet', 'main']) {
      expect(await rejection(command.resolve(networkId))).toBe(TRIPWIRE);
    }
    expect(exit).not.toHaveBeenCalled();
  });
});
