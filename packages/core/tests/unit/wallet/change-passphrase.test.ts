import { describe, expect, it } from 'vitest';
import { WalletManager } from '../../../src/wallet/manager.js';
import {
  importCardanoAccount,
  listCardanoAccounts,
  unlockImportedCardanoPhrases,
} from '../../../src/cardano/accounts.js';
import { MemoryStorage } from '../../helpers/memory-storage.js';

const OLD = 'hunter2 hunter2';
const NEW = 'correct horse battery';
const OTHER_MNEMONIC =
  'legal winner thank year wave sausage worth useful legal winner thank yellow';
const THIRD_MNEMONIC =
  'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';

/** MemoryStorage that can be told to fail the write of one key. */
class FlakyStorage extends MemoryStorage {
  failOn: ((key: string) => boolean) | null = null;
  readonly writes: string[] = [];

  override async write(key: string, data: Uint8Array): Promise<void> {
    if (this.failOn?.(key)) throw new Error(`disk full writing ${key}`);
    this.writes.push(key);
    await super.write(key, data);
  }
}

describe('WalletManager.changePassphrase', () => {
  it('moves the wallet to the new passphrase and off the old one', async () => {
    const manager = new WalletManager(new MemoryStorage());
    const info = await manager.generate('alice', OLD, 'devnet');

    const result = await manager.changePassphrase('alice', OLD, NEW);

    expect(result).toEqual({ cardanoReencrypted: 0, cardanoUntouched: [] });
    expect(await manager.exportPhrase('alice', NEW)).toEqual({ kind: 'mnemonic', value: info.mnemonic });
    await expect(manager.exportPhrase('alice', OLD)).rejects.toThrow(/invalid passphrase/i);
    const unlocked = await manager.unlock('alice', NEW);
    expect(unlocked.name).toBe('alice');
    unlocked.lock();
  });

  it('keeps a hex-seed wallet a hex-seed wallet', async () => {
    const manager = new WalletManager(new MemoryStorage());
    const seedHex = 'ab'.repeat(32);
    await manager.importFromSeed('bob', seedHex, OLD, 'devnet');

    await manager.changePassphrase('bob', OLD, NEW);

    expect(await manager.exportPhrase('bob', NEW)).toEqual({ kind: 'seed', value: seedHex });
  });

  it('re-encrypts imported Cardano accounts with the wallet', async () => {
    const storage = new MemoryStorage();
    const manager = new WalletManager(storage);
    await manager.generate('alice', OLD, 'devnet');
    const { account } = await importCardanoAccount(storage, 'alice', OTHER_MNEMONIC, OLD);

    const result = await manager.changePassphrase('alice', OLD, NEW);

    expect(result.cardanoReencrypted).toBe(1);
    expect(result.cardanoUntouched).toEqual([]);
    expect((await unlockImportedCardanoPhrases(storage, 'alice', NEW)).get(account.id)).toBe(OTHER_MNEMONIC);
    expect((await unlockImportedCardanoPhrases(storage, 'alice', OLD)).size).toBe(0);
    // The account list itself is not touched.
    expect((await listCardanoAccounts(storage, 'alice')).accounts.map(a => a.id)).toContain(account.id);
  });

  it('leaves an imported account under some other passphrase as it was, and says so', async () => {
    const storage = new MemoryStorage();
    const manager = new WalletManager(storage);
    await manager.generate('alice', OLD, 'devnet');
    const { account: mine } = await importCardanoAccount(storage, 'alice', OTHER_MNEMONIC, OLD);
    const { account: stray } = await importCardanoAccount(storage, 'alice', THIRD_MNEMONIC, 'typed something else');

    const result = await manager.changePassphrase('alice', OLD, NEW);

    expect(result.cardanoReencrypted).toBe(1);
    expect(result.cardanoUntouched).toEqual([{ id: stray.id, label: stray.label }]);
    expect((await unlockImportedCardanoPhrases(storage, 'alice', NEW)).get(mine.id)).toBe(OTHER_MNEMONIC);
    expect((await unlockImportedCardanoPhrases(storage, 'alice', 'typed something else')).get(stray.id))
      .toBe(THIRD_MNEMONIC);
  });

  it('rejects a wrong current passphrase and writes nothing', async () => {
    const storage = new FlakyStorage();
    const manager = new WalletManager(storage);
    await manager.generate('alice', OLD, 'devnet');
    await importCardanoAccount(storage, 'alice', OTHER_MNEMONIC, OLD);
    storage.writes.length = 0;

    await expect(manager.changePassphrase('alice', 'not it at all', NEW)).rejects.toThrow(/invalid passphrase/i);

    expect(storage.writes).toEqual([]);
    expect((await manager.exportPhrase('alice', OLD)).kind).toBe('mnemonic');
  });

  it('refuses a new passphrase shorter than 8 characters', async () => {
    const manager = new WalletManager(new MemoryStorage());
    await manager.generate('alice', OLD, 'devnet');

    await expect(manager.changePassphrase('alice', OLD, 'short')).rejects.toThrow(/at least 8/);
    expect((await manager.exportPhrase('alice', OLD)).kind).toBe('mnemonic');
  });

  it('refuses a new passphrase equal to the current one', async () => {
    const manager = new WalletManager(new MemoryStorage());
    await manager.generate('alice', OLD, 'devnet');

    await expect(manager.changePassphrase('alice', OLD, OLD)).rejects.toThrow(/same as the current/);
  });

  it('throws for an unknown wallet', async () => {
    const manager = new WalletManager(new MemoryStorage());

    await expect(manager.changePassphrase('ghost', OLD, NEW)).rejects.toThrow(/not found/);
  });

  it('writes Cardano keystores before the wallet keystore', async () => {
    const storage = new FlakyStorage();
    const manager = new WalletManager(storage);
    await manager.generate('alice', OLD, 'devnet');
    await importCardanoAccount(storage, 'alice', OTHER_MNEMONIC, OLD);
    storage.writes.length = 0;

    await manager.changePassphrase('alice', OLD, NEW);

    expect(storage.writes).toHaveLength(2);
    expect(storage.writes[0]).toMatch(/^cardano\/alice\/keys\//);
    expect(storage.writes[1]).toBe('wallets/alice.keystore');
  });

  it('puts the Cardano keystores back when the wallet write fails', async () => {
    const storage = new FlakyStorage();
    const manager = new WalletManager(storage);
    await manager.generate('alice', OLD, 'devnet');
    const { account } = await importCardanoAccount(storage, 'alice', OTHER_MNEMONIC, OLD);
    storage.failOn = key => key === 'wallets/alice.keystore';

    await expect(manager.changePassphrase('alice', OLD, NEW)).rejects.toThrow(/still opens with the current one/);

    storage.failOn = null;
    expect((await manager.exportPhrase('alice', OLD)).kind).toBe('mnemonic');
    expect((await unlockImportedCardanoPhrases(storage, 'alice', OLD)).get(account.id)).toBe(OTHER_MNEMONIC);
  });

  it('finishes an interrupted change when run again', async () => {
    const storage = new FlakyStorage();
    const manager = new WalletManager(storage);
    await manager.generate('alice', OLD, 'devnet');
    const { account } = await importCardanoAccount(storage, 'alice', OTHER_MNEMONIC, OLD);
    // Simulate a process that died after the Cardano write: the rollback write
    // fails too, so the account is left on the new passphrase.
    let walletWriteFailed = false;
    storage.failOn = key => {
      if (key === 'wallets/alice.keystore') { walletWriteFailed = true; return true; }
      return walletWriteFailed && key.startsWith('cardano/');
    };
    await expect(manager.changePassphrase('alice', OLD, NEW)).rejects.toThrow();
    storage.failOn = null;
    expect((await unlockImportedCardanoPhrases(storage, 'alice', NEW)).get(account.id)).toBe(OTHER_MNEMONIC);

    const result = await manager.changePassphrase('alice', OLD, NEW);

    expect(result).toEqual({ cardanoReencrypted: 1, cardanoUntouched: [] });
    expect((await manager.exportPhrase('alice', NEW)).kind).toBe('mnemonic');
    expect((await unlockImportedCardanoPhrases(storage, 'alice', NEW)).get(account.id)).toBe(OTHER_MNEMONIC);
  });
});
