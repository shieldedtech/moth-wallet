import { describe, expect, it } from 'vitest';
import {
  changeErrorMessage,
  changeSummary,
  confirmationProblem,
  newPassphraseProblem,
  stepAfterError,
} from '../../src/screens/change-passphrase-view.js';

const DECRYPT_FAILED = new Error('Decryption failed: invalid passphrase or corrupted keystore');

describe('newPassphraseProblem', () => {
  it('accepts 8 characters or more that differ from the current one', () => {
    expect(newPassphraseProblem('old passphrase', '12345678')).toBeNull();
  });

  it('refuses fewer than 8 characters', () => {
    expect(newPassphraseProblem('old passphrase', '1234567')).toMatch(/at least 8/);
  });

  it('refuses the current passphrase', () => {
    expect(newPassphraseProblem('old passphrase', 'old passphrase')).toMatch(/same as the current/);
  });
});

describe('confirmationProblem', () => {
  it('passes a matching confirmation and refuses a different one', () => {
    expect(confirmationProblem('correct horse', 'correct horse')).toBeNull();
    expect(confirmationProblem('correct horse', 'correct hrose')).toMatch(/do not match/);
  });
});

describe('changeErrorMessage and stepAfterError', () => {
  it('sends a wrong current passphrase back to the current field', () => {
    expect(changeErrorMessage(DECRYPT_FAILED)).toBe('Wrong current passphrase. Nothing was changed.');
    expect(stepAfterError(DECRYPT_FAILED)).toBe('current');
  });

  it('names any other failure and does not blame the passphrase', () => {
    const err = new Error('Wallet "ghost" not found');
    expect(changeErrorMessage(err)).toBe('Could not change the passphrase: Wallet "ghost" not found');
    expect(stepAfterError(err)).toBe('new');
  });
});

describe('changeSummary', () => {
  it('says the change happened, with no warning, for a plain wallet', () => {
    expect(changeSummary('alice', { cardanoReencrypted: 0, cardanoUntouched: [] }))
      .toEqual({ message: 'Passphrase changed for alice', warning: null });
  });

  it('counts the imported Cardano accounts that moved', () => {
    expect(changeSummary('alice', { cardanoReencrypted: 2, cardanoUntouched: [] }).message)
      .toBe('Passphrase changed for alice, with 2 imported Cardano accounts');
  });

  it('names the accounts left behind', () => {
    const { warning } = changeSummary('alice', {
      cardanoReencrypted: 1,
      cardanoUntouched: [{ id: 'ca_1', label: 'Old ledger' }, { id: 'ca_2', label: 'Imported 2' }],
    });
    expect(warning).toContain('Old ledger, Imported 2');
  });
});
