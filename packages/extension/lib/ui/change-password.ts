// SPDX-FileCopyrightText: Copyright (C) Shielded Technologies
// SPDX-License-Identifier: Apache-2.0

import { MIN_PASSPHRASE_LENGTH } from '@shieldedtech/moth-wallet/wallet/passphrase-policy';
import type { MessageKey } from '../i18n';

export { MIN_PASSPHRASE_LENGTH };

export interface ChangePasswordFields {
  current: string;
  next: string;
  confirm: string;
}

/**
 * The first thing stopping a change, as a catalog key, or null when the form
 * may be submitted. Core enforces the same rules; asking here first saves a
 * round trip through scrypt to learn the new password is too short.
 *
 * Kept out of the component because the dialog body renders through a Radix
 * portal, which `renderToStaticMarkup` does not reach (see backup.ts).
 */
export function changePasswordProblem({ current, next, confirm }: ChangePasswordFields): MessageKey | null {
  if (!current) return null; // nothing typed yet; the button stays disabled
  if (next.length > 0 && next.length < MIN_PASSPHRASE_LENGTH) return 'accounts_changePasswordTooShort';
  if (next.length > 0 && next === current) return 'accounts_changePasswordSame';
  if (confirm.length > 0 && confirm !== next) return 'accounts_changePasswordMismatch';
  return null;
}

export function canSubmitChangePassword(fields: ChangePasswordFields): boolean {
  return fields.current.length > 0
    && fields.next.length >= MIN_PASSPHRASE_LENGTH
    && fields.confirm === fields.next
    && changePasswordProblem(fields) === null;
}

/**
 * Whether a failed change was a wrong current password, which core reports
 * with decryptKeystore's message. Everything else is shown as it is, so a user
 * who typed the right password is not told to retype it.
 */
export function isWrongPasswordError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return message.includes('Decryption failed');
}
