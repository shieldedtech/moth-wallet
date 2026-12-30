import { describe, expect, it, vi } from 'vitest';
import { NEW_PASSPHRASE_ENV_VAR, resolveNewPassphrase } from '../../src/adapters/passphrase.js';

function prompter(...answers: string[]) {
  return vi.fn(async (_text: string) => {
    const next = answers.shift();
    if (next === undefined) throw new Error('prompted more often than expected');
    return next;
  });
}

describe('resolveNewPassphrase', () => {
  it('takes MOTH_NEW_PASSPHRASE as given, without prompting', async () => {
    const prompt = prompter();
    const value = await resolveNewPassphrase(8, {
      env: { [NEW_PASSPHRASE_ENV_VAR]: 'from the env', MOTH_PASSPHRASE: 'the old one' },
      isTTY: true,
      prompt,
    });
    expect(value).toBe('from the env');
    expect(prompt).not.toHaveBeenCalled();
  });

  it('never falls back to MOTH_PASSPHRASE, which is the current passphrase', async () => {
    await expect(
      resolveNewPassphrase(8, { env: { MOTH_PASSPHRASE: 'the old one' }, isTTY: false, prompt: prompter() }),
    ).rejects.toThrow(NEW_PASSPHRASE_ENV_VAR);
  });

  it('asks twice and returns the passphrase when both match', async () => {
    const prompt = prompter('correct horse', 'correct horse');
    expect(await resolveNewPassphrase(8, { env: {}, isTTY: true, prompt })).toBe('correct horse');
    expect(prompt.mock.calls.map(([text]) => text)).toEqual(['New passphrase: ', 'Confirm new passphrase: ']);
  });

  it('rejects a mismatched confirmation', async () => {
    await expect(
      resolveNewPassphrase(8, { env: {}, isTTY: true, prompt: prompter('correct horse', 'correct hrose') }),
    ).rejects.toThrow(/do not match/);
  });

  it('rejects a short passphrase before asking for the confirmation', async () => {
    const prompt = prompter('short');
    await expect(resolveNewPassphrase(8, { env: {}, isTTY: true, prompt })).rejects.toThrow(/at least 8/);
    expect(prompt).toHaveBeenCalledTimes(1);
  });
});
