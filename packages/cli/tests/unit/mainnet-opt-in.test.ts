// The CLI's mainnet opt-in: `MOTH_ALLOW_MAINNET=1` lets one process use mainnet.
//
// It has to be exact and loud. Exact: only the string `1` opts in, so `true`,
// `yes` or a stray space still refuse. Loud: the warning banner prints on every
// use, with a line saying the refusal was overridden, so a script that reaches
// mainnet says so in its own output — on stderr, so `--output json` still parses.
//
// It is read from the process environment. That includes a `.env` in the
// working directory, which the CLI loads at startup; this suite does not cover
// that route.
//
// Covered through the `--network` flag's parse hook and through `config set
// default-network`, which stores a default. The second runs the built CLI
// against a throwaway moth home, because what matters there is whether
// anything was written.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { BaseCommand } from '../../src/base-command.js';
import { assertNotMainnet } from '../../src/mainnet-guard.js';

const run = promisify(execFile);
const ENTRY = join(__dirname, '..', '..', 'dist', 'index.js');

const BANNER_TEXT = 'should NOT be used with real funds';
const OVERRIDE_TEXT = 'MOTH_ALLOW_MAINNET=1 — proceeding on mainnet anyway.';
const NOT_OPTED_IN = ['0', 'true', 'yes', ' 1', '1 ', 'TRUE', ''];

/** refuseMainnet stops the process, so exit is trapped rather than taken. */
function trapExit() {
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`exit:${code}`);
  }) as never);
  return { stderr, exit };
}

const parseNetwork = BaseCommand.baseFlags.network.parse as (
  input: string,
  ctx: unknown,
  opts: unknown,
) => Promise<string>;

/** Everything written to the trapped stderr, as one string. */
const written = (stderr: ReturnType<typeof trapExit>['stderr']) => stderr.mock.calls.map((c) => String(c[0])).join('');

beforeEach(() => {
  // Each test sets the variable it needs; one exported in the developer's
  // shell must not decide the outcome.
  vi.stubEnv('MOTH_ALLOW_MAINNET', undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('MOTH_ALLOW_MAINNET=1', () => {
  beforeEach(() => vi.stubEnv('MOTH_ALLOW_MAINNET', '1'));

  it('returns mainnet without exiting, after the banner and the override line', () => {
    const { stderr, exit } = trapExit();

    expect(assertNotMainnet('mainnet')).toBe('mainnet');

    expect(exit).not.toHaveBeenCalled();
    expect(written(stderr)).toContain(BANNER_TEXT);
    expect(written(stderr)).toContain(OVERRIDE_TEXT);
  });

  it('warns on every use, not once per process', () => {
    const { stderr } = trapExit();

    assertNotMainnet('mainnet');
    assertNotMainnet('mainnet');

    expect(written(stderr).split(BANNER_TEXT)).toHaveLength(3);
    expect(written(stderr).split(OVERRIDE_TEXT)).toHaveLength(3);
  });

  it('lets mainnet through the --network flag, with the warning', async () => {
    const { stderr, exit } = trapExit();

    await expect(parseNetwork('mainnet', {}, {})).resolves.toBe('mainnet');

    expect(exit).not.toHaveBeenCalled();
    expect(written(stderr)).toContain(OVERRIDE_TEXT);
  });

  it('says nothing for other networks', () => {
    const { stderr } = trapExit();
    expect(assertNotMainnet('preprod')).toBe('preprod');
    expect(stderr).not.toHaveBeenCalled();
  });
});

describe('any other value of MOTH_ALLOW_MAINNET', () => {
  it.each(NOT_OPTED_IN)('refuses mainnet with %j, through the guard and the flag', async (value) => {
    vi.stubEnv('MOTH_ALLOW_MAINNET', value);
    const { stderr, exit } = trapExit();

    expect(() => assertNotMainnet('mainnet')).toThrow('exit:1');
    await expect(parseNetwork('mainnet', {}, {})).rejects.toThrow('exit:1');

    expect(exit).toHaveBeenCalledTimes(2);
    expect(exit).toHaveBeenCalledWith(1);
    expect(written(stderr)).toContain(BANNER_TEXT);
    expect(written(stderr)).not.toContain(OVERRIDE_TEXT);
  });
});

describe('config set default-network mainnet', () => {
  beforeAll(() => {
    if (!existsSync(ENTRY)) throw new Error('run `yarn build` in packages/cli first — this runs the built CLI');
  });

  /** Run `moth config set default-network mainnet -o json` in a fresh home; report what happened. */
  async function setDefaultMainnet(allow: string | undefined) {
    const home = mkdtempSync(join(tmpdir(), 'moth-optin-'));
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, MOTH_HOME: home };
    delete env.MOTH_ALLOW_MAINNET;
    if (allow !== undefined) env.MOTH_ALLOW_MAINNET = allow;
    try {
      const outcome = await run(process.execPath, [ENTRY, 'config', 'set', 'default-network', 'mainnet', '-o', 'json'], {
        cwd: home,
        env,
        timeout: 60_000,
      }).then(
        ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
        (e: { code?: number; stdout?: string; stderr?: string }) => ({
          code: typeof e.code === 'number' ? e.code : 1,
          stdout: e.stdout ?? '',
          stderr: e.stderr ?? '',
        }),
      );
      const stored = join(home, 'config', 'default-network');
      return { ...outcome, stored: existsSync(stored) ? readFileSync(stored, 'utf8') : null };
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }

  it.concurrent('refuses and stores nothing without the opt-in', async () => {
    const result = await setDefaultMainnet(undefined);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(BANNER_TEXT);
    expect(result.stored).toBeNull();
  }, 70_000);

  it.concurrent('refuses and stores nothing with a value that is not exactly 1', async () => {
    const result = await setDefaultMainnet('true');
    expect(result.code).toBe(1);
    expect(result.stored).toBeNull();
  }, 70_000);

  it.concurrent('stores mainnet with the opt-in, warning on stderr only', async () => {
    const result = await setDefaultMainnet('1');
    expect(result.code).toBe(0);
    expect(result.stored).toBe('mainnet');
    expect(result.stderr).toContain(BANNER_TEXT);
    expect(result.stderr).toContain(OVERRIDE_TEXT);
    // stdout carries `--output json`; the warning must not break it.
    expect(result.stdout).not.toContain(BANNER_TEXT);
    expect(result.stdout).not.toContain(OVERRIDE_TEXT);
    expect(() => JSON.parse(result.stdout)).not.toThrow();
  }, 70_000);
});
