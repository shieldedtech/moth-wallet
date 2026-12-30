/**
 * Decisions for the Keys screen's change-passphrase flow, kept out of the
 * screen for the same reason as `reveal-view.ts`: the TUI has no Ink render
 * harness, so anything worth asserting has to be a plain module.
 */
import { MIN_PASSPHRASE_LENGTH, type ChangePassphraseResult } from '@shieldedtech/moth-wallet';

export type ChangeStep = 'current' | 'new' | 'confirm';

/**
 * Whether the new passphrase may go on to the confirmation step. Checked here
 * as well as in core so the user hears about it before typing it twice.
 */
export function newPassphraseProblem(current: string, next: string): string | null {
  if (next.length < MIN_PASSPHRASE_LENGTH) {
    return `The new passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`;
  }
  if (next === current) return 'The new passphrase is the same as the current one.';
  return null;
}

export function confirmationProblem(next: string, confirm: string): string | null {
  return confirm === next ? null : 'The passphrases do not match. Type the new one again.';
}

/**
 * The message for a failed change. Only a failed decryption points at the
 * current passphrase; anything else says what happened, so a user who typed it
 * correctly is not sent to retype it. Core has already put back anything it
 * wrote, so every failure leaves the old passphrase in force.
 */
export function changeErrorMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  // decryptKeystore's message for a failed authentication tag.
  if (message.startsWith('Decryption failed')) return 'Wrong current passphrase. Nothing was changed.';
  return `Could not change the passphrase: ${message}`;
}

/** Where to go back to after a failure: a wrong current passphrase is retyped, anything else starts over. */
export function stepAfterError(err: unknown): ChangeStep {
  const message = err instanceof Error ? err.message : String(err);
  return message.startsWith('Decryption failed') ? 'current' : 'new';
}

export interface ChangeSummary {
  /** One line for the Keys screen's status message. */
  readonly message: string;
  /** Shown in yellow when some imported account was left behind; null otherwise. */
  readonly warning: string | null;
}

export function changeSummary(name: string, result: ChangePassphraseResult): ChangeSummary {
  const n = result.cardanoReencrypted;
  const message = n > 0
    ? `Passphrase changed for ${name}, with ${n} imported Cardano account${n === 1 ? '' : 's'}`
    : `Passphrase changed for ${name}`;
  const left = result.cardanoUntouched;
  const warning = left.length > 0
    ? `Not moved, because they did not open with the current passphrase: ${left.map(a => a.label).join(', ')}. `
      + 'Remove and import them again to bring them under the new one.'
    : null;
  return { message, warning };
}
