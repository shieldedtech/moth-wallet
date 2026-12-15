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

const OWN = `mn_dust_preprod1${'w'.repeat(50)}`;
const noExternal = makeBalances({ dust: 0n, limit: 0n, night: 37n * STAR, externalLimit: 0n });

/** What the next `dustCardanoSource` lookups answer; an Error makes one fail. */
function lookups(...answers: Array<boolean | Error>) {
  const queue = [...answers];
  sendMessage.mockImplementation(async (type: string) => {
    if (type !== 'dustCardanoSource') return [];
    const next = queue.length > 1 ? queue.shift()! : queue[0]!;
    if (next instanceof Error) throw next;
    return { managedOnCardano: next };
  });
}

async function show(balances = externalOnly, ownDustAddress = OWN, onOpenCardano = vi.fn()) {
  await act(async () =>
    root.render(
      <DustDetail
        balances={balances}
        txStage={null}
        proverType="server"
        network="preprod"
        ownDustAddress={ownDustAddress}
        onBack={() => {}}
        onOpenCardano={onOpenCardano}
      />,
    ),
  );
  return onOpenCardano;
}

async function render(managedOnCardano: boolean) {
  lookups(managedOnCardano);
  return show();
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

  it('links to the Cardano screen when this account registered cNIGHT', async () => {
    const onOpenCardano = await render(true);

    expect(text()).toContain('Includes cNIGHT from your Cardano account');
    await act(async () => button('Manage on Cardano')!.click());
    expect(onOpenCardano).toHaveBeenCalledOnce();
  });

  // 100 cNIGHT from this account and 37 NIGHT in another Midnight wallet both
  // generate here. Nothing tells the two apart, so the 685 stays under "Other
  // sources" and no NIGHT figure is credited to Cardano.
  it('does not credit a second outside contributor to Cardano', async () => {
    lookups(true);
    await show(makeBalances({ dust: 685n * DUST, limit: 685n * DUST, night: 0n, generatingNight: 137n * STAR }));

    expect(text()).toContain('Other sources');
    expect(text()).toContain('685');
    expect(text()).not.toContain('137');
    expect(button('Manage on Cardano')).toBeDefined();
  });

  // Another stake key, or another Midnight wallet, can generate to this address;
  // neither is one this account can manage.
  it('leaves the source unnamed when this account did not register it', async () => {
    await render(false);

    expect(text()).toContain('Other sources');
    expect(text()).toContain('cNIGHT on Cardano, or tNIGHT in another wallet');
    expect(button('Manage on Cardano')).toBeUndefined();
  });

  it('drops the link when the outside source goes and the next lookup fails', async () => {
    lookups(true, new Error('indexer unreachable'));
    await show();
    expect(button('Manage on Cardano')).toBeDefined();

    await show(noExternal);
    expect(button('Manage on Cardano')).toBeUndefined();

    await show();
    expect(text()).toContain('Other sources');
    expect(button('Manage on Cardano')).toBeUndefined();
  });

  // Stopping deregisters the wallet's own NIGHT only. Saying the balance "won't
  // refill", or that generation stopped, is wrong while another source runs.
  it('scopes the stop dialog and its result to NIGHT in the wallet', async () => {
    lookups(false);
    const both = makeBalances({
      dust: 600n * DUST,
      limit: 685n * DUST,
      night: 37n * STAR,
      registered: true,
      generatingNight: 137n * STAR,
      externalLimit: 500n * DUST,
    });
    await show(both);
    const page = () => document.body.textContent ?? '';
    const press = (label: string) =>
      act(async () => [...document.body.querySelectorAll('button')].find((b) => b.textContent === label)!.click());

    await press('Stop generating from tNIGHT in this wallet');
    expect(page()).toContain('Stop generating from tNIGHT in this wallet?');
    expect(page()).toContain('tDUST from other sources will continue to refill');
    expect(page()).not.toContain("won't refill");

    await press('Stop');
    expect(page()).toContain('Generation from tNIGHT in this wallet stopped');
    expect(page()).toContain('tDUST from other sources keeps refilling');
  });

  it('does not carry the answer over to another wallet', async () => {
    lookups(true, false);
    await show();
    expect(button('Manage on Cardano')).toBeDefined();

    await show(externalOnly, `mn_dust_preprod1${'q'.repeat(50)}`);
    expect(button('Manage on Cardano')).toBeUndefined();
  });
});
