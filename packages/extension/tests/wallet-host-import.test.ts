// SPDX-FileCopyrightText: Copyright (C) Shielded Technologies
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';

// A wallet created from a raw hex seed has no mnemonic and can never be given
// one — BIP-39's phrase-to-seed step is a one-way KDF — so it was reachable in
// the TUI and CLI but not in the extension, whose import accepted only a
// 24-word phrase. These assert the offscreen host now routes on which artifact
// it was handed, and keeps the two core calls distinct: `import` runs the
// BIP-39 checksum, `importFromSeed` shape-checks the hex.

const { walletsImport, importFromSeed, exportPhrase, exportSeedHex, changePassphrase } = vi.hoisted(() => ({
  changePassphrase: vi.fn(),
  walletsImport: vi.fn(),
  importFromSeed: vi.fn(),
  exportPhrase: vi.fn(),
  exportSeedHex: vi.fn(),
}));

vi.mock('@shieldedtech/moth-browser', () => ({
  createMothBrowser: () => ({
    wallets: { import: walletsImport, importFromSeed, exportPhrase, exportSeedHex, changePassphrase },
  }),
  deriveShieldedPublicKeys: vi.fn(),
  startWalletSync: vi.fn(),
  buildTransferTransaction: vi.fn(),
  estimateTransferFee: vi.fn(),
  balanceTransaction: vi.fn(),
  buildSwapIntent: vi.fn(),
  designateForDust: vi.fn(),
  buildDustRegistration: vi.fn(),
  buildDustDeregistration: vi.fn(),
  dedesignateFromDust: vi.fn(),
  submitFinalizedTransaction: vi.fn(),
  transactionHashOf: vi.fn(),
  activeProtocolVersion: vi.fn(),
  deriveWalletKeys: vi.fn(),
  clearSyncCache: vi.fn(),
  clearDustSyncCache: vi.fn(),
  signMessage: vi.fn(),
  deriveActivity: vi.fn(),
  IdbSyncStateStore: class {},
  createProvingProvider: vi.fn(),
  ensureProverReady: vi.fn(),
  resolveProverConfig: vi.fn(),
  EMPTY_COINS: {},
}));

import { walletImport, walletExportPhrase, walletChangePassphrase } from '../lib/offscreen/wallet-host';

const SEED = 'ab'.repeat(32);

describe('offscreen walletImport routes on the artifact supplied', () => {
  beforeEach(() => {
    walletsImport.mockReset().mockResolvedValue({ name: 'Account-1' });
    importFromSeed.mockReset().mockResolvedValue({ name: 'Account-1' });
  });

  it('sends a phrase to import(), which is the path that checksums it', async () => {
    await walletImport('Account-1', { mnemonic: 'alpha beta gamma' }, 'pw', 'preview');
    expect(walletsImport).toHaveBeenCalledWith('Account-1', 'alpha beta gamma', 'pw', 'preview');
    expect(importFromSeed).not.toHaveBeenCalled();
  });

  it('sends a hex seed to importFromSeed(), never through the phrase path', async () => {
    await walletImport('Account-1', { seed: SEED }, 'pw', 'preview');
    expect(importFromSeed).toHaveBeenCalledWith('Account-1', SEED, 'pw', 'preview');
    expect(walletsImport).not.toHaveBeenCalled();
  });

  it('refuses a call carrying neither, rather than importing an empty phrase', async () => {
    // The protocol type makes this unreachable from typed callers; the guard is
    // for the message boundary, where a payload arrives as plain JSON.
    await expect(walletImport('Account-1', {}, 'pw', 'preview')).rejects.toThrow(
      /either a mnemonic or a seed/,
    );
    expect(walletsImport).not.toHaveBeenCalled();
    expect(importFromSeed).not.toHaveBeenCalled();
  });

  it('prefers the seed when both arrive, and does not double-import', async () => {
    await walletImport('Account-1', { mnemonic: 'alpha', seed: SEED }, 'pw', 'preview');
    expect(importFromSeed).toHaveBeenCalledTimes(1);
    expect(walletsImport).not.toHaveBeenCalled();
  });
});

describe('offscreen walletExportPhrase reveals the artifact asked for', () => {
  beforeEach(() => {
    exportPhrase.mockReset().mockResolvedValue({ kind: 'mnemonic', value: 'alpha beta' });
    exportSeedHex.mockReset().mockResolvedValue(SEED);
  });

  it('defaults to the account\'s own backup', async () => {
    await expect(walletExportPhrase('Account-1', 'pw', 'preview')).resolves.toEqual({
      kind: 'mnemonic',
      value: 'alpha beta',
    });
    expect(exportSeedHex).not.toHaveBeenCalled();
  });

  it('returns the hex seed for a phrase-backed account when asked', async () => {
    // The point of the feature: the 24 words cannot be expanded to their seed by
    // hand, so the only way to obtain it is to ask the keystore.
    await expect(walletExportPhrase('Account-1', 'pw', 'preview', 'seed')).resolves.toEqual({
      kind: 'seed',
      value: SEED,
    });
    expect(exportPhrase).not.toHaveBeenCalled();
  });

  it('reads the keystore with the supplied password, not a live session', async () => {
    // D-KM-2: seed export goes through the keystore. Both arms take the password
    // and neither is handed session key material.
    await walletExportPhrase('Account-1', 'pw', 'preview', 'seed');
    expect(exportSeedHex).toHaveBeenCalledWith('Account-1', 'pw');
  });
});

describe('offscreen walletChangePassphrase', () => {
  beforeEach(() => {
    changePassphrase.mockReset();
  });

  it('hands both passwords to core in order and returns its result', async () => {
    const result = { cardanoReencrypted: 1, cardanoUntouched: [] };
    changePassphrase.mockResolvedValue(result);
    await expect(walletChangePassphrase('Account-1', 'old password', 'new password', 'preview')).resolves.toEqual(result);
    expect(changePassphrase).toHaveBeenCalledWith('Account-1', 'old password', 'new password');
  });

  it('passes a wrong-password rejection through for the dialog to recognise', async () => {
    changePassphrase.mockRejectedValue(new Error('Decryption failed: invalid passphrase or corrupted keystore'));
    await expect(walletChangePassphrase('Account-1', 'nope', 'new password', 'preview')).rejects.toThrow(
      'Decryption failed',
    );
  });
});
