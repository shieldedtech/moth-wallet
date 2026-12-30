import { beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import type { CardanoStatusDTO } from '../lib/messaging/protocol';
import {
  PENDING_WRITE_TTL_MS,
  notePendingCardanoWrite,
  withPendingCardanoWrite,
} from '../lib/background/cardano-pending-write';

const KEY = 'cardanoStatus:["preprod","alice","derived-0"]';
const OLD_DUST = `73${'11'.repeat(32)}`;
const NEW_DUST = `73${'22'.repeat(32)}`;
const T0 = 1_800_000_000_000;

const unregistered = { registered: false, registeredDustAddress: null } as CardanoStatusDTO;
const registeredTo = (dust: string) => ({ registered: true, registeredDustAddress: dust }) as CardanoStatusDTO;

const pendingIn = async (status: CardanoStatusDTO, now = T0 + 1000) =>
  (await withPendingCardanoWrite(KEY, status, now)).pendingWrite;

beforeEach(() => fakeBrowser.reset());

describe('pending Cardano designation change', () => {
  it('leaves a status alone when nothing was submitted', async () => {
    await expect(withPendingCardanoWrite(KEY, unregistered, T0)).resolves.toBe(unregistered);
  });

  it('stays on a registration until the status reads registered, then is forgotten', async () => {
    await notePendingCardanoWrite(KEY, { action: 'register', txHash: 'tx1', submittedAt: T0 });
    await expect(pendingIn(unregistered)).resolves.toEqual({ action: 'register', txHash: 'tx1', submittedAt: T0 });
    await expect(pendingIn(registeredTo(OLD_DUST))).resolves.toBeUndefined();
    // Forgotten for good: a later unregistered read is a real deregistration.
    await expect(pendingIn(unregistered)).resolves.toBeUndefined();
  });

  it('stays on a deregistration until the status reads unregistered', async () => {
    await notePendingCardanoWrite(KEY, { action: 'deregister', txHash: 'tx2', submittedAt: T0 });
    await expect(pendingIn(registeredTo(OLD_DUST))).resolves.toMatchObject({ action: 'deregister' });
    await expect(pendingIn(unregistered)).resolves.toBeUndefined();
  });

  it('stays on an address change until the registration records the new address', async () => {
    await notePendingCardanoWrite(KEY, { action: 'update', txHash: 'tx3', submittedAt: T0, receiver: NEW_DUST });
    const pending = await pendingIn(registeredTo(OLD_DUST));
    expect(pending).toEqual({ action: 'update', txHash: 'tx3', submittedAt: T0 });
    await expect(pendingIn(registeredTo(NEW_DUST))).resolves.toBeUndefined();
  });

  it('gives up on a change that has not shown after the wait', async () => {
    await notePendingCardanoWrite(KEY, { action: 'register', txHash: 'tx1', submittedAt: T0 });
    await expect(pendingIn(unregistered, T0 + PENDING_WRITE_TTL_MS - 1)).resolves.toBeDefined();
    await expect(pendingIn(unregistered, T0 + PENDING_WRITE_TTL_MS)).resolves.toBeUndefined();
    await expect(pendingIn(unregistered, T0 + 1000)).resolves.toBeUndefined();
  });

  it('keeps accounts apart', async () => {
    await notePendingCardanoWrite(KEY, { action: 'register', txHash: 'tx1', submittedAt: T0 });
    const other = await withPendingCardanoWrite(KEY.replace('derived-0', 'derived-1'), unregistered, T0);
    expect(other.pendingWrite).toBeUndefined();
  });
});
