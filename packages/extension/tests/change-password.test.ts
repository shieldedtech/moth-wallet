// SPDX-FileCopyrightText: Copyright (C) Shielded Technologies
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import {
  canSubmitChangePassword,
  changePasswordProblem,
  isWrongPasswordError,
  MIN_PASSPHRASE_LENGTH,
} from '../lib/ui/change-password';

describe('change password form', () => {
  it('uses the same floor as setup', () => {
    expect(MIN_PASSPHRASE_LENGTH).toBe(8);
  });

  it('stays quiet and disabled until something is typed', () => {
    const empty = { current: '', next: '', confirm: '' };
    expect(changePasswordProblem(empty)).toBeNull();
    expect(canSubmitChangePassword(empty)).toBe(false);
  });

  it('flags a short new password before the confirmation', () => {
    const fields = { current: 'old password', next: 'short', confirm: '' };
    expect(changePasswordProblem(fields)).toBe('accounts_changePasswordTooShort');
    expect(canSubmitChangePassword(fields)).toBe(false);
  });

  it('flags a new password equal to the current one', () => {
    const fields = { current: 'old password', next: 'old password', confirm: 'old password' };
    expect(changePasswordProblem(fields)).toBe('accounts_changePasswordSame');
    expect(canSubmitChangePassword(fields)).toBe(false);
  });

  it('flags a confirmation that differs', () => {
    const fields = { current: 'old password', next: 'new password', confirm: 'new passwrod' };
    expect(changePasswordProblem(fields)).toBe('accounts_changePasswordMismatch');
    expect(canSubmitChangePassword(fields)).toBe(false);
  });

  it('allows a valid, confirmed new password', () => {
    const fields = { current: 'old password', next: 'new password', confirm: 'new password' };
    expect(changePasswordProblem(fields)).toBeNull();
    expect(canSubmitChangePassword(fields)).toBe(true);
  });

  it('recognises core\u2019s wrong-password error and nothing else', () => {
    expect(isWrongPasswordError(new Error('Decryption failed: invalid passphrase or corrupted keystore'))).toBe(true);
    expect(isWrongPasswordError(new Error('Wallet "x" not found'))).toBe(false);
  });
});
