// Moth refuses mainnet — on the path that resolves a network config.
//
// Moth is a reference wallet: its keystore parameters, its sync cache and its
// prover selection are all chosen for development, and the README says so.
// The refusal lives at the top of `getNetworkConfig`, which is where commands
// that talk to a network resolve their endpoints.
//
// SCOPE — read this before trusting the suite name. `getNetworkConfig` is NOT
// the only way to reach mainnet, so these tests do not show that Moth refuses
// mainnet. They show that this one path does. Known bypasses at the time of
// writing, none of which calls getNetworkConfig:
//
//   - `moth wallet generate --network mainnet` and `moth wallet import ...`
//     pass the flag straight to WalletManager, deriving mainnet addresses and
//     writing a keystore;
//   - the TUI offers every key of DEFAULT_NETWORKS on its onboarding network
//     screen, mainnet included, and useNetwork builds the config unrefused.
//
// Closing those is a product change, not a test change. Until it happens, the
// honest statement of what is covered is the one in this comment.
//
// This is a promotion gate, not a feature — there is no environment after
// qanet, and this assertion is what says so. Three things have to hold, and
// only the first is obvious:
//
//   1. it exits non-zero rather than continuing;
//   2. the warning goes to stderr, so `--output json` on stdout stays parseable
//      for the CI pipelines and agents the README documents;
//   3. it refuses *before* touching storage — no keystore read, no ~/.moth
//      access, nothing that could act on real funds before the exit lands.
//
// The storage getter is overridden to throw here, which is how (3) is proved:
// if the refusal ever moves below the first storage access, this test fails
// with that error instead of the exit.

import { describe, expect, it, vi, afterEach } from 'vitest';
import type { Config } from '@oclif/core';
import type { NetworkConfig } from '@shieldedtech/moth-wallet';
import { BaseCommand } from '../../src/base-command.js';

/** BaseCommand with the protected chokepoint exposed, and storage wired to a
 *  tripwire. Nothing else is changed. */
class ProbeCommand extends BaseCommand {
  static description = 'test probe';

  public storageTouched = false;

  protected override get storage(): never {
    this.storageTouched = true;
    throw new Error('storage was accessed before the mainnet refusal');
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

/** The rejection, or null if the call resolved. Written as a two-arm `then`
 *  rather than `.catch(e => e as Error)`: the catch form widens the result to
 *  `NetworkConfig | Error`, so every property read off it is a type error the
 *  moment tests enter a tsconfig. */
function rejection(promise: Promise<unknown>): Promise<(Error & { oclif?: { exit?: number } }) | null> {
  return promise.then(
    () => null,
    (e: unknown) => e as Error & { oclif?: { exit?: number } },
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('mainnet refusal', () => {
  it('exits 1 instead of returning a mainnet config', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const command = probe();

    const err = await rejection(command.resolve('mainnet'));

    expect(err).toBeInstanceOf(Error);
    // oclif's this.exit(1) throws ExitError rather than killing the process,
    // which is what makes the refusal observable here at all.
    expect(err?.oclif?.exit).toBe(1);
    expect(stderr).toHaveBeenCalled();
  });

  it('refuses before touching storage', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const command = probe();

    await command.resolve('mainnet').catch(() => undefined);

    // The tripwire never fired: no keystore was read, no ~/.moth path was
    // resolved. A refusal that happens after wallet work is not a refusal.
    expect(command.storageTouched).toBe(false);
  });

  it('warns on stderr, names an alternative, and writes nothing to stdout', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const command = probe();

    await rejection(command.resolve('mainnet'));

    const written = stderr.mock.calls.map(call => String(call[0])).join('');
    expect(written).toContain('WARNING');
    expect(written).toContain('reference wallet');
    expect(written).toContain('NOT be used with real funds on mainnet');
    // A refusal that does not say where to go instead is a dead end.
    expect(written).toContain('Lace');
    // stdout carries `--output json`. A banner on it breaks every documented
    // `| jq` and agent workflow in the README.
    expect(stdout).not.toHaveBeenCalled();
  });

  it('matches the network id exactly, not by prefix or substring', async () => {
    // These ids are chosen to discriminate, which the supported-network list
    // cannot: no supported id is a substring or superstring of `mainnet`, so a
    // guard widened to `.startsWith('main')` or `.includes('mainnet')` would
    // still pass a devnet/preview/preprod/qanet loop. `mainnet-staging` and
    // `notmainnet` are not mainnet and must resolve normally — reaching the
    // storage tripwire, which is the next thing getNetworkConfig does.
    const command = probe();

    for (const networkId of ['mainnet-staging', 'notmainnet', 'main']) {
      const err = await rejection(command.resolve(networkId));
      expect(err?.message).toBe('storage was accessed before the mainnet refusal');
    }
  });

  it('does not refuse the networks Moth does support', async () => {
    const command = probe();

    // Every id in SUPPORTED_NETWORKS except mainnet itself.
    for (const networkId of ['devnet', 'preview', 'preprod', 'qanet', 'local']) {
      const err = await rejection(command.resolve(networkId));
      expect(err?.message).toBe('storage was accessed before the mainnet refusal');
    }
  });
});
