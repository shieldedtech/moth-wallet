// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';
import type { ActivityEntry } from '@shieldedtech/moth-browser';
import { serializeActivity } from '../lib/messaging/activity-json';
import { makeBalances } from './balances-fixture';

const sendMessage = vi.fn();
vi.mock('../lib/messaging/protocol', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/messaging/protocol')>()),
  sendMessage: (...args: unknown[]) => sendMessage(...args),
}));

const { useActivity, usePanelEvents } = await import('../lib/ui/client');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function entry(hash: string, pending: boolean): ActivityEntry {
  return {
    hash,
    kind: 'sent',
    status: 'SUCCESS',
    timestamp: new Date('2026-07-13T09:58:00'),
    deltas: [],
    dustDelta: 0n,
    counterparty: null,
    fees: null,
    pending,
  };
}

const balances = makeBalances({ night: 1_000_000n });
let seen: ActivityEntry[] | null;

function Feed() {
  seen = useActivity(balances);
  return null;
}

// The feed has to follow what history records about a submission, which sync
// progress never reports, and has to recover on its own from a lost read.
describe('useActivity', () => {
  let container: HTMLElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    sendMessage.mockReset();
    seen = null;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  const render = () => act(async () => root.render(<Feed />));

  it('reads the feed again when the background reports a submission verdict', async () => {
    sendMessage.mockResolvedValueOnce(serializeActivity([]));
    await render();
    expect(seen).toEqual([]);

    sendMessage.mockResolvedValueOnce(serializeActivity([entry('a'.repeat(64), true)]));
    await act(async () => {
      window.dispatchEvent(new Event('moth:activityChanged'));
    });

    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(seen?.map((row) => row.pending)).toEqual([true]);
  });

  it('retries a failed read with backoff until one succeeds', async () => {
    sendMessage
      .mockRejectedValueOnce(new Error('locked'))
      .mockRejectedValueOnce(new Error('locked'))
      .mockResolvedValueOnce(serializeActivity([entry('b'.repeat(64), false)]));
    await render();
    expect(seen).toBeNull();

    await act(async () => vi.advanceTimersByTimeAsync(999));
    expect(sendMessage).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(sendMessage).toHaveBeenCalledTimes(2);

    // The second failure waits twice as long.
    await act(async () => vi.advanceTimersByTimeAsync(1_999));
    expect(sendMessage).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(1));

    expect(sendMessage).toHaveBeenCalledTimes(3);
    expect(seen?.map((row) => row.hash)).toEqual(['b'.repeat(64)]);
  });

  it('keeps the rows it has when a later read fails', async () => {
    sendMessage.mockResolvedValueOnce(serializeActivity([entry('c'.repeat(64), false)]));
    await render();

    sendMessage.mockRejectedValueOnce(new Error('transient'));
    await act(async () => {
      window.dispatchEvent(new Event('moth:activityChanged'));
    });

    expect(seen?.map((row) => row.hash)).toEqual(['c'.repeat(64)]);
  });

  it('ignores a read that answers after it is unmounted', async () => {
    let answer!: (payload: string) => void;
    sendMessage.mockReturnValueOnce(new Promise<string>((resolve) => { answer = resolve; }));
    await render();

    await act(async () => root.unmount());
    answer(serializeActivity([entry('d'.repeat(64), false)]));
    await vi.advanceTimersByTimeAsync(0);

    expect(seen).toBeNull();
    root = createRoot(container);
  });

  it('reads again when the background port reports an activity change', async () => {
    let deliver!: (event: unknown) => void;
    const port = {
      onMessage: { addListener: (listener: (event: unknown) => void) => { deliver = listener; } },
      onDisconnect: { addListener: () => undefined },
      postMessage: () => undefined,
      disconnect: () => undefined,
    };
    const connect = vi.spyOn(browser.runtime, 'connect').mockReturnValue(port as never);
    let reads = 0;
    sendMessage.mockImplementation(async (method: string) => {
      if (method === 'activityGet') return serializeActivity(reads++ === 0 ? [] : [entry('e'.repeat(64), true)]);
      return method === 'approvalPending' ? { approval: null } : null;
    });
    function Panel() {
      usePanelEvents();
      return <Feed />;
    }
    await act(async () => root.render(<Panel />));
    expect(seen).toEqual([]);

    await act(async () => deliver({ kind: 'activityChanged', hash: 'e'.repeat(64) }));

    expect(seen?.map((row) => row.hash)).toEqual(['e'.repeat(64)]);
    connect.mockRestore();
  });

  it('stops retrying once unmounted', async () => {
    sendMessage.mockRejectedValue(new Error('locked'));
    await render();

    await act(async () => root.unmount());
    await vi.advanceTimersByTimeAsync(60_000);

    expect(sendMessage).toHaveBeenCalledTimes(1);
    root = createRoot(container);
  });
});
