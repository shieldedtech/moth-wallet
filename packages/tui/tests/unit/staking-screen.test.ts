import { PassThrough } from 'node:stream';
import React from 'react';
import { render } from 'ink';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Staking, type PreparedPoolRegistration } from '../../src/screens/staking.js';
import type { StakingOverview } from '../../src/screens/staking-model.js';

const POOL = 'eb9a6a32ea722df3f2548e07b16345c3cb40cfa3ab013a508b017ab3';
const ENTER = '\r';
const DOWN = '\u001B[B';
const ESC = '\u001B';

/** A terminal Ink can render to and read keys from, keeping the latest frame. */
function terminal() {
  const stdout = Object.assign(new PassThrough(), { columns: 140, rows: 60, isTTY: true });
  let frame = '';
  stdout.on('data', (chunk: Buffer) => { frame += chunk.toString(); });
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: () => stdin,
    ref: () => stdin,
    unref: () => stdin,
  });
  return {
    stdout, stdin,
    // Everything written since the last read: enough to find what is on screen.
    take: () => { const out = frame.replace(/\u001B\[[0-9;?]*[A-Za-z]/g, ''); frame = ''; return out; },
    press: async (...keys: string[]) => {
      for (const key of keys) {
        stdin.write(key);
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

const OVERVIEW: StakingOverview = {
  midnight: { rewardAddress: 'cd'.repeat(32), claimable: 39_436_343n, escrow: 3_188_525n, escrowNote: 'Released to a lock.' },
  delegation: { stakeAddress: 'stake_test1uqccl3tksdme47dqqpr89ft88czdvnujld7phun6w6ayxeq0u7378', stakeKeyHash: 'ef'.repeat(28), registered: true, poolId: POOL, rewards: 0n },
  locks: [{ ref: `${'ab'.repeat(32)}#0`, poolId: POOL, rewardAddress: 'cd'.repeat(32), cnight: 1_000_000_000_000n, lovelace: 2_021_390n, unlockableAt: null }],
};

function props(over: Partial<Parameters<typeof Staking>[0]> = {}) {
  const ok = async () => ({ success: true as const, txHash: 'f'.repeat(64) });
  return {
    loadOverview: vi.fn(async () => OVERVIEW),
    loadPools: vi.fn(async () => [
      { poolId: POOL, margin: '1/4', cost: 0n, pledge: 0n, registeredOnCardano: true, admitted: true, fixedNight: 13_000_000n },
    ]),
    onClaim: vi.fn(ok), onDelegate: vi.fn(ok), onUndelegate: vi.fn(ok), onWithdraw: vi.fn(ok),
    onLock: vi.fn(ok), onUnbond: vi.fn(ok), onUnlock: vi.fn(ok),
    onPreparePoolRegistration: vi.fn(async (): Promise<PreparedPoolRegistration> => { throw new Error('unused'); }),
    onPreparePoolDeregistration: vi.fn(async (): Promise<PreparedPoolRegistration> => { throw new Error('unused'); }),
    onBack: vi.fn(),
    ...over,
  };
}

let unmount: (() => void) | undefined;
afterEach(() => { unmount?.(); unmount = undefined; });

function mount(p: ReturnType<typeof props>) {
  const t = terminal();
  const app = render(React.createElement(Staking, p), {
    stdout: t.stdout as never, stdin: t.stdin as never, debug: false, exitOnCtrlC: false, patchConsole: false,
  });
  unmount = () => app.unmount();
  return t;
}

describe('Staking screen', () => {
  it('shows rewards, escrow, delegation and locks, and offers what applies', async () => {
    const t = mount(props());
    await settle();
    const screen = t.take();
    expect(screen).toContain('39.436343 NIGHT');
    expect(screen).toContain('3.188525 NIGHT');
    expect(screen).toContain(POOL);
    expect(screen).toContain('1000000 cNIGHT');
    expect(screen).toContain('Claim rewards');
    expect(screen).toContain('Unbond a lock');
    expect(screen).not.toContain('Unlock a lock');
  });

  it('claims everything when the amount is left blank, after confirming', async () => {
    const p = props();
    const t = mount(p);
    await settle();
    await t.press(ENTER); // Claim rewards
    await t.press(ENTER); // blank amount
    await settle();
    expect(t.take()).toContain('everything claimable');
    await t.press(ENTER); // submit
    await settle();
    expect(p.onClaim).toHaveBeenCalledWith(undefined);
    expect(t.take()).toContain('submitted');
  });

  it('delegates to a pool picked from the list', async () => {
    const p = props();
    const t = mount(p);
    await settle();
    await t.press(DOWN, ENTER); // Move delegation
    await settle();
    const picker = t.take();
    expect(picker).toContain('Delegate to which pool?');
    // Cardano margin and fixed ADA, Midnight's fixed NIGHT, registration and admission.
    expect(picker).toMatch(/fixed ADA\s+fixed NIGHT\s+on Cardano\s+Midnight/);
    expect(picker).toMatch(new RegExp(`${POOL}\\s+1/4\\s+0\\s+13\\s+yes\\s+yes`));
    await t.press(ENTER, ENTER); // pick, confirm
    await settle();
    expect(p.onDelegate).toHaveBeenCalledWith(POOL);
  });

  it('signs a pool registration with the cold key typed into a masked field, after showing where the unsigned one is', async () => {
    const submit = vi.fn(async () => ({ success: true as const, txHash: 'e'.repeat(64) }));
    const p = props({
      onPreparePoolRegistration: vi.fn(async () => ({
        rows: [['Pool', POOL] as const], envelopePath: '/home/x/.moth/cardano/unsigned/create.json', submit,
      })),
    });
    const t = mount(p);
    await settle();
    // Register pool is the fifth action here: claim, move delegation, lock, unbond, undelegate, register pool.
    await t.press(DOWN, DOWN, DOWN, DOWN, DOWN, ENTER);
    // Each field as one chunk, as a paste arrives; Enter on its own, as a keypress does.
    await t.press(POOL, ENTER, '/tmp/signatures.json', ENTER, '10', ENTER, ENTER);
    await settle();
    expect(p.onPreparePoolRegistration).toHaveBeenCalledWith({ pool: POOL, signaturesPath: '/tmp/signatures.json', fixedCost: 10_000_000n });
    const screen = t.take();
    expect(screen).toContain('/home/x/.moth/cardano/unsigned/create.json');
    expect(screen).toContain("sign with the pool's cold key");
    await t.press('ab'.repeat(32));
    expect(t.take()).not.toContain('abab');
    await t.press(ENTER);
    await settle();
    expect(submit).toHaveBeenCalledWith('ab'.repeat(32));
  });

  it('goes back on Esc from the overview', async () => {
    const p = props();
    const t = mount(p);
    await settle();
    await t.press(ESC);
    await settle();
    expect(p.onBack).toHaveBeenCalled();
  });
});
