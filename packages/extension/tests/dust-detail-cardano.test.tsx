// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeBalances } from './balances-fixture';

const sendMessage = vi.fn();
vi.mock('../lib/messaging/protocol', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/messaging/protocol')>()),
  sendMessage: (...args: unknown[]) => sendMessage(...args),
}));

const { DustDetail } = await import('../components/screens/DustDetail');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STAR = 10n ** 6n;
const DUST = 10n ** 15n;
const externalOnly = makeBalances({ dust: 500n * DUST, limit: 500n * DUST, night: 37n * STAR, generatingNight: 100n * STAR });

let container: HTMLElement;
let root: Root;
const text = () => container.textContent ?? '';
const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === label);

async function render(managedOnCardano: boolean, onOpenCardano = vi.fn()) {
  sendMessage.mockImplementation(async (type: string) => {
    if (type === 'dustCardanoSource') return { managedOnCardano };
    return [];
  });
  await act(async () =>
    root.render(
      <DustDetail
        balances={externalOnly}
        txStage={null}
        proverType="server"
        network="preprod"
        ownDustAddress={`mn_dust_preprod1${'w'.repeat(50)}`}
        onBack={() => {}}
        onOpenCardano={onOpenCardano}
      />,
    ),
  );
  return onOpenCardano;
}

describe('DustDetail outside source', () => {
  beforeEach(() => {
    sendMessage.mockReset();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('names Cardano and links to it when this account registered the cNIGHT', async () => {
    const onOpenCardano = await render(true);

    expect(text()).toContain('cNIGHT on Cardano');
    expect(text()).toContain('From 100 cNIGHT');
    await act(async () => button('Managed on Cardano')!.click());
    expect(onOpenCardano).toHaveBeenCalledOnce();
  });

  // Another stake key, or another Midnight wallet, can generate to this address;
  // neither is one this account can manage.
  it('leaves the source unnamed when this account did not register it', async () => {
    await render(false);

    expect(text()).toContain('Other sources');
    expect(text()).not.toContain('From 100 cNIGHT');
    expect(button('Managed on Cardano')).toBeUndefined();
  });
});
