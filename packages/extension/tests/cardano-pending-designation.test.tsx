// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '../lib/i18n';
import type { CardanoStatusDTO } from '../lib/messaging/protocol';

const sendMessage = vi.fn();
vi.mock('../lib/messaging/protocol', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/messaging/protocol')>()),
  sendMessage: (...args: unknown[]) => sendMessage(...args),
}));

const { Cardano, PENDING_POLL_MS } = await import('../components/screens/Cardano');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const unregistered: CardanoStatusDTO = {
  cardanoNetwork: 'Preprod',
  address: 'addr_test1qexampleaddress',
  rewardAddress: 'stake_test1uexamplerewardaddress',
  lovelace: '5000000',
  cnight: '5',
  cnightUtxos: 1,
  registered: false,
  registeredDustAddress: null,
  registeredToThisWallet: false,
  registrationUtxo: null,
  generationRate: null,
  currentCapacity: null,
  maxCapacity: null,
  generatingFrom: null,
  secondsRemaining: null,
  midnightValid: null,
  registrationCount: 0,
  legacyDustAddress: false,
};
const registered: CardanoStatusDTO = {
  ...unregistered,
  registered: true,
  registeredDustAddress: '73'.padEnd(66, '0'),
  registeredToThisWallet: true,
  registrationUtxo: `${'ab'.repeat(32)}#0`,
  registrationCount: 1,
};
const awaitingRegister: CardanoStatusDTO = {
  ...unregistered,
  pendingWrite: { action: 'register', txHash: 'tx1', submittedAt: 0 },
};

/** What each status read answers, in order; the last one repeats. */
let answers: CardanoStatusDTO[];
let statusReads: number;

let container: HTMLElement;
let root: Root;

const text = () => container.textContent ?? '';
const button = (label: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(label))!;
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(PENDING_POLL_MS); });

describe('Cardano screen while a designation change waits for a block', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    statusReads = 0;
    sendMessage.mockReset().mockImplementation(async (type: string) => {
      switch (type) {
        case 'cardanoAccountList':
          return { accounts: [{ id: 'a1', label: 'Account 1', kind: 'derived', accountIndex: 0 }], activeId: 'a1' };
        case 'cardanoReceiverAccounts':
          return [];
        case 'cardanoAddresses':
          return { ...unregistered, stakeKeyHash: '00', paymentKeyHash: '00' };
        case 'cardanoStatusCached':
          return null;
        case 'cardanoStatus':
          return answers[Math.min(statusReads++, answers.length - 1)];
        default:
          return undefined;
      }
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  const render = async () => {
    await act(async () => root.render(<Cardano network="preprod" onBack={() => {}} />));
    await flush();
  };

  it('says the registration is waiting and does not offer it again', async () => {
    answers = [awaitingRegister];
    await render();

    expect(text()).toContain(t('cardano_pendingRegister'));
    expect(button(t('cardano_register')).disabled).toBe(true);
  });

  it('reads again on its own and shows the registration once Cardano has it', async () => {
    answers = [awaitingRegister, awaitingRegister, registered];
    await render();
    expect(statusReads).toBe(1);

    await tick();
    expect(statusReads).toBe(2);
    expect(text()).toContain(t('cardano_pendingRegister'));

    await tick();
    expect(text()).not.toContain(t('cardano_pendingRegister'));
    expect(text()).toContain(t('cardano_registered'));
    expect(button(t('cardano_deregister')).disabled).toBe(false);
    expect(button(t('cardano_update')).disabled).toBe(false);

    await tick();
    expect(statusReads).toBe(3);
  });

  it('offers Register and does not poll when nothing is pending', async () => {
    answers = [unregistered];
    await render();

    expect(button(t('cardano_register')).disabled).toBe(false);
    await tick();
    expect(statusReads).toBe(1);
  });

  it('keeps Deregister and Change DUST address off while a deregistration waits', async () => {
    answers = [{ ...registered, pendingWrite: { action: 'deregister', txHash: 'tx2', submittedAt: 0 } }];
    await render();

    expect(text()).toContain(t('cardano_pendingDeregister'));
    expect(button(t('cardano_deregister')).disabled).toBe(true);
    expect(button(t('cardano_update')).disabled).toBe(true);
  });
});
