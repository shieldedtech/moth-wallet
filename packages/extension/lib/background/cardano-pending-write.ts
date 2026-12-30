// A DUST designation change that was submitted to Cardano and has not shown up
// in a status read yet.
//
// Cardano takes a block or more to include the transaction, and until then a
// status read still reports the old state. Without this record the screen
// offers "Register" again right after a registration was sent.
//
// Held in storage.session under its own prefix, so locking the wallet, which
// clears the status cache, does not forget it. Nothing here is secret.

import { browser, type Browser } from 'wxt/browser';
import type { CardanoPendingWriteDTO, CardanoStatusDTO } from '../messaging/protocol';

const PREFIX = 'cardanoPendingWrite:';

/**
 * How long a submitted change is waited for. A transaction that is not in a
 * block by then has most likely been dropped, and the screen must offer the
 * actions again rather than stay disabled.
 */
export const PENDING_WRITE_TTL_MS = 10 * 60_000;

interface StoredPendingWrite extends CardanoPendingWriteDTO {
  /** For `update`: the serialized DUST address the registration should end up recording. */
  readonly receiver?: string;
}

function store(): Browser.storage.StorageArea {
  return browser.storage.session as Browser.storage.StorageArea;
}

/** Record that `write` was submitted for the account behind `statusKey`. */
export async function notePendingCardanoWrite(statusKey: string, write: StoredPendingWrite): Promise<void> {
  await store().set({ [PREFIX + statusKey]: write });
}

function settledBy(write: StoredPendingWrite, status: CardanoStatusDTO): boolean {
  switch (write.action) {
    case 'register':
      return status.registered;
    case 'deregister':
      return !status.registered;
    case 'update':
      return status.registeredDustAddress === write.receiver;
  }
}

/**
 * `status` with the account's pending change attached, if it is still pending.
 * A change that `status` shows as done, or that has outlived the wait, is
 * forgotten instead.
 */
export async function withPendingCardanoWrite(
  statusKey: string,
  status: CardanoStatusDTO,
  now = Date.now(),
): Promise<CardanoStatusDTO> {
  const key = PREFIX + statusKey;
  const write = (await store().get(key))[key] as StoredPendingWrite | undefined;
  if (!write) return status;
  if (settledBy(write, status) || now - write.submittedAt >= PENDING_WRITE_TTL_MS) {
    await store().remove(key);
    return status;
  }
  const { action, txHash, submittedAt } = write;
  return { ...status, pendingWrite: { action, txHash, submittedAt } };
}
