// Moth refuses mainnet.
//
// Moth is a reference wallet: its keystore parameters, its sync cache and its
// prover selection are all chosen for development, and the README says so.
// `getNetworkConfig` is the single chokepoint every command resolves its
// network through, and the refusal lives at the top of it.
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

afterEach(() => {
  vi.restoreAllMocks();
});

describe('mainnet refusal', () => {
  it('exits 1 instead of returning a mainnet config', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const command = probe();

    const err = await command.resolve('mainnet').catch((e: unknown) => e as Error & { oclif?: { exit?: number } });

    expect(err).toBeInstanceOf(Error);
    // oclif's this.exit(1) throws ExitError rather than killing the process,
    // which is what makes the refusal observable here at all.
    expect(err.oclif?.exit).toBe(1);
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

  it('writes the warning to stderr and nothing to stdout', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const command = probe();

    await command.resolve('mainnet').catch(() => undefined);

    const written = stderr.mock.calls.map(call => String(call[0])).join('');
    expect(written).toContain('WARNING');
    expect(written).toContain('reference wallet');
    expect(written).toContain('NOT be used with real funds on mainnet');
    // stdout carries `--output json`. A banner on it breaks every documented
    // `| jq` and agent workflow in the README.
    expect(stdout).not.toHaveBeenCalled();
  });

  it('names an alternative rather than only refusing', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const command = probe();

    await command.resolve('mainnet').catch(() => undefined);

    const written = stderr.mock.calls.map(call => String(call[0])).join('');
    expect(written).toContain('Lace');
  });

  it('does not refuse the networks Moth does support', async () => {
    // The guard matches the network id exactly. If it ever widened to a
    // substring or prefix match, a supported network would start exiting 1 —
    // and the tripwire below turns that into this assertion failing rather
    // than a mainnet config being returned.
    const command = probe();

    for (const networkId of ['devnet', 'preview', 'preprod', 'qanet']) {
      const err = await command.resolve(networkId).catch((e: unknown) => e as Error);
      // Each of these gets past the refusal and hits the storage tripwire,
      // which is the next thing getNetworkConfig does.
      expect(err.message).toBe('storage was accessed before the mainnet refusal');
    }
  });
});
