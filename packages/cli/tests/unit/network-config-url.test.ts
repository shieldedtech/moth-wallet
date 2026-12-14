// The CLI checks endpoint URL schemes where every command resolves its network.
//
// `getNetworkConfig` merges four sources for each endpoint: a flag, a MOTH_* variable,
// config persisted under the moth home, and the preset. Whatever wins is fetched, so the
// scheme check has to run on the merged result. Core's own suite tests the allow-list;
// this one pins that the CLI still calls it on the merged result, with a bad value
// from two of the sources: an environment variable and persisted config.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '@oclif/core';
import type { NetworkConfig } from '@shieldedtech/moth-wallet';
import { BaseCommand } from '../../src/base-command.js';

/** BaseCommand with the protected chokepoint exposed, and storage replaced by an
 *  in-memory map of persisted config values. Nothing else is changed. */
class ProbeCommand extends BaseCommand {
  static description = 'test probe';

  constructor(private readonly persisted: Record<string, string> = {}) {
    // The constructor reads only `config.bin`, inside a try/catch.
    super([], { bin: 'moth' } as unknown as Config);
  }

  protected override get storage(): never {
    const persisted = this.persisted;
    return {
      read: async (key: string) => (key in persisted ? new TextEncoder().encode(persisted[key]) : null),
    } as never;
  }

  public resolve(networkId: string): Promise<NetworkConfig> {
    return this.getNetworkConfig(networkId);
  }

  async run(): Promise<void> {
    // Unused: this command is constructed directly, never dispatched.
  }
}

beforeEach(() => {
  // Endpoints exported in the developer's shell would otherwise win over the
  // values each test sets up.
  for (const name of ['MOTH_NODE_URL', 'MOTH_INDEXER_URL', 'MOTH_PROOF_SERVER_URL', 'MOTH_PROVER']) {
    vi.stubEnv(name, undefined);
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('getNetworkConfig URL schemes', () => {
  it('resolves a preset whose endpoints are all allowed', async () => {
    const config = await new ProbeCommand().resolve('undeployed');
    expect(config.id).toBe('undeployed');
  });

  it('rejects a node URL from the environment that is not on the allow-list', async () => {
    vi.stubEnv('MOTH_NODE_URL', 'file:///etc/passwd');
    await expect(new ProbeCommand().resolve('undeployed')).rejects.toThrow(
      'Node URL: scheme "file:" not allowed',
    );
  });

  it('rejects an indexer URL read back from persisted config', async () => {
    // Persisted config is written by `moth config set` and read on every later
    // command, so a bad value there would otherwise be fetched indefinitely.
    const command = new ProbeCommand({ 'config/indexer-url': 'gopher://evil.example/x' });
    await expect(command.resolve('undeployed')).rejects.toThrow('Indexer URL: scheme "gopher:" not allowed');
  });
});
