import { describe, expect, it } from 'vitest';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { randomBytes } from '@noble/ciphers/utils.js';
import { scrypt } from '@noble/hashes/scrypt.js';
import { WalletManager } from '../../../src/wallet/manager.js';
import { deriveAllAddressesFromSeed } from '../../../src/wallet/address.js';
import { MemoryStorage } from '../../helpers/memory-storage.js';

describe('WalletManager.setLabel', () => {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  async function storageWithWallet(): Promise<MemoryStorage> {
    const storage = new MemoryStorage();
    await storage.write(
      'config.json',
      encoder.encode(JSON.stringify({ activeWallet: 'alice', wallets: ['alice'], defaultNetwork: 'devnet', configVersion: 1 })),
    );
    await storage.write(
      'wallets/alice.meta',
      encoder.encode(
        JSON.stringify({
          name: 'alice',
          network: 'devnet',
          createdAt: '2026-01-01T00:00:00.000Z',
          address: 'mn_unshielded_devnet',
        }),
      ),
    );
    return storage;
  }

  it('stores a trimmed label and returns it from list()', async () => {
    const storage = await storageWithWallet();
    const manager = new WalletManager(storage);

    await manager.setLabel('alice', '  Savings  ');

    const stored = JSON.parse(decoder.decode((await storage.read('wallets/alice.meta'))!));
    expect(stored.label).toBe('Savings');
    expect(stored.name).toBe('alice');

    const [wallet] = await manager.list();
    expect(wallet).toMatchObject({ name: 'alice', label: 'Savings' });
  });

  it('clears the label when set to whitespace', async () => {
    const storage = await storageWithWallet();
    const manager = new WalletManager(storage);

    await manager.setLabel('alice', 'Savings');
    await manager.setLabel('alice', '   ');

    const stored = JSON.parse(decoder.decode((await storage.read('wallets/alice.meta'))!));
    expect('label' in stored).toBe(false);
  });

  it('rejects unknown wallets', async () => {
    const storage = await storageWithWallet();
    await expect(new WalletManager(storage).setLabel('bob', 'Savings')).rejects.toThrow('Wallet "bob" not found');
  });

  it('survives a network move', async () => {
    const storage = await storageWithWallet();
    const manager = new WalletManager(storage);

    await manager.setLabel('alice', 'Savings');
    await manager.setNetwork('alice', 'preview', 'mn_unshielded_preview');

    const [wallet] = await manager.list();
    expect(wallet).toMatchObject({ network: 'preview', label: 'Savings' });
  });
});

describe('WalletManager.setNetwork', () => {
  // This used to assert that the old chain's birthday was DROPPED. That was the
  // defect: a wallet left with no birthday anywhere can never satisfy the
  // pre-seed guard (`reference.height <= birthday`), so every sync after a
  // network switch walked from genesis — 78.6 min on preprod. The height is now
  // kept, filed under the network it belongs to, since heights are per-chain
  // rather than meaningless. See network-birthdays.test.ts for the full rules.
  it('moves the network-scoped metadata and files the old birthday under its own network', async () => {
    const storage = new MemoryStorage();
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    await storage.write(
      'wallets/alice.meta',
      encoder.encode(
        JSON.stringify({
          name: 'alice',
          network: 'devnet',
          createdAt: '2026-01-01T00:00:00.000Z',
          address: 'mn_unshielded_devnet',
          birthday: 123_456,
        }),
      ),
    );

    await new WalletManager(storage).setNetwork('alice', 'preview', 'mn_unshielded_preview');

    const stored = await storage.read('wallets/alice.meta');
    expect(JSON.parse(decoder.decode(stored!))).toEqual({
      name: 'alice',
      network: 'preview',
      createdAt: '2026-01-01T00:00:00.000Z',
      address: 'mn_unshielded_preview',
      // devnet's height survives the move; preview gains none, because this
      // wallet predates `createdHere` and so reads as imported.
      birthdays: { devnet: 123_456 },
    });
  });
});

// Regression guard for the extension key-holder path. Option A makes unlock()
// seed-free (walletKeys derived, seed dropped), so the offscreen recovers a
// serializable seed via exportSeedHex to rebuild the key bundle after Chrome
// tears the offscreen down. A regression here surfaced as "correct password
// not recognized" because the offscreen was reading a now-undefined
// unlocked.seedHex during unlock.
describe('WalletManager.exportSeedHex', () => {
  const PASS = 'correct horse battery staple';

  // These derive keys with scrypt at the v2 parameters, so they inherit the
  // project's raised testTimeout rather than carrying their own: a per-test
  // literal overrides the config and fails a --coverage run, where the same
  // derivation takes several times longer.
  it('round-trips: the exported seed reconstructs the wallet it was created with', async () => {
    const manager = new WalletManager(new MemoryStorage());
    const created = await manager.generate('alice', PASS, 'devnet');

    const seedHex = await manager.exportSeedHex('alice', PASS);

    expect(seedHex).toMatch(/^[0-9a-f]+$/);
    // The seed must derive exactly the addresses generate() produced — this is
    // what lets the offscreen rebuild walletKeys from the re-supplied seed.
    expect(deriveAllAddressesFromSeed(seedHex)).toEqual(created.addresses);
  });

  it('keeps unlock() seed-free while exportSeedHex supplies the seed (Option A invariant)', async () => {
    const manager = new WalletManager(new MemoryStorage());
    await manager.generate('alice', PASS, 'devnet');

    const unlocked = await manager.unlock('alice', PASS);
    // If seedHex ever reappears on the unlocked object, unlockWithSeedHex (the
    // extension's single-decrypt key-holder path) is no longer needed.
    expect((unlocked as unknown as { seedHex?: string }).seedHex).toBeUndefined();
    expect(unlocked.walletKeys).toBeDefined();
    expect(unlocked.walletKeys.shielded).toBeDefined();
    unlocked.lock();

    const seedHex = await manager.exportSeedHex('alice', PASS);
    expect(deriveAllAddressesFromSeed(seedHex)).toEqual(unlocked.addresses);
  });

  it('rejects the wrong passphrase rather than returning a bogus seed', async () => {
    const manager = new WalletManager(new MemoryStorage());
    await manager.generate('alice', PASS, 'devnet');

    await expect(manager.exportSeedHex('alice', 'not the passphrase')).rejects.toThrow();
  });

  it('rejects an unknown wallet', async () => {
    const manager = new WalletManager(new MemoryStorage());
    await expect(manager.exportSeedHex('nobody', PASS)).rejects.toThrow('Wallet "nobody" not found');
  });
});

// The extension's key-holder needs both the unlocked bundle and the seed from
// one password entry. unlock() + exportSeedHex() paid the scrypt KDF twice for
// that; unlockWithSeedHex pays it once and must hand back exactly what the two
// calls did.
describe('WalletManager.unlockWithSeedHex', () => {
  const PASS = 'correct horse battery staple';

  it('returns the seed that reconstructs the wallet, beside a seed-free unlocked bundle', async () => {
    const manager = new WalletManager(new MemoryStorage());
    const created = await manager.generate('alice', PASS, 'devnet');

    const { unlocked, seedHex } = await manager.unlockWithSeedHex('alice', PASS);

    expect(seedHex).toBe(await manager.exportSeedHex('alice', PASS));
    expect(deriveAllAddressesFromSeed(seedHex)).toEqual(created.addresses);
    expect(unlocked.addresses).toEqual(created.addresses);
    expect(unlocked.walletKeys.shielded).toBeDefined();
    // The D-KM-3 invariant holds for the bundle itself: the seed travels beside
    // it, never on it.
    expect((unlocked as unknown as { seedHex?: string }).seedHex).toBeUndefined();
    unlocked.lock();
  });

  it('works for a wallet imported from a hex seed (no mnemonic to derive from)', async () => {
    const manager = new WalletManager(new MemoryStorage());
    const hex = 'ab'.repeat(32);
    await manager.importFromSeed('bob', hex, PASS, 'devnet');

    const { unlocked, seedHex } = await manager.unlockWithSeedHex('bob', PASS);

    expect(seedHex).toBe(hex);
    expect(unlocked.addresses).toEqual(deriveAllAddressesFromSeed(hex));
    unlocked.lock();
  });

  it('rejects the wrong passphrase', async () => {
    const manager = new WalletManager(new MemoryStorage());
    await manager.generate('alice', PASS, 'devnet');

    await expect(manager.unlockWithSeedHex('alice', 'not the passphrase')).rejects.toThrow();
  });
});

describe('WalletManager keystore KDF upgrade', () => {
  const PASS = 'correct horse battery staple';
  const KEYSTORE_KEY = 'wallets/carol.keystore';

  // Three scrypt derivations at the v2 parameters plus one at v1, so this is the
  // slowest test in the suite and the first to fail when instrumentation slows
  // it down. It takes the timeout from the config rather than a literal of its
  // own, which would override both the project setting and the larger bound the
  // coverage run passes on the command line.
  it('upgrades a v1 keystore in place on first unlock, at the key unlock() reads, exactly once',
    async () => {
      const storage = new MemoryStorage();
      const manager = new WalletManager(storage);
      const created = await manager.generate('carol', PASS, 'devnet');

      // Forge the pre-upgrade on-disk state: the same mnemonic sealed with the
      // v1 scrypt parameters (N=2^15) — exactly what a wallet created before
      // the KDF bump has at `wallets/<name>.keystore`. Built from primitives
      // on purpose, so this test pins the v1 format independently of
      // keystore.ts (which can only produce the current version).
      const encoder = new TextEncoder();
      const salt = randomBytes(32);
      const nonce = randomBytes(12);
      const key = scrypt(encoder.encode(PASS), salt, { N: 2 ** 15, r: 8, p: 1, dkLen: 32 });
      const sealed = chacha20poly1305(key, nonce).encrypt(encoder.encode(created.mnemonic));
      const v1 = {
        version: 1,
        algorithm: 'chacha20-poly1305',
        salt,
        nonce,
        ciphertext: sealed.subarray(0, sealed.length - 16),
        tag: sealed.subarray(sealed.length - 16),
      };
      await storage.write(KEYSTORE_KEY, encoder.encode(JSON.stringify(v1)));

      const keystoreWrites: string[] = [];
      const originalWrite = storage.write.bind(storage);
      storage.write = async (writeKey: string, data: Uint8Array) => {
        keystoreWrites.push(writeKey);
        return originalWrite(writeKey, data);
      };

      // First unlock decrypts with the v1 parameters, then transparently
      // re-encrypts at the current version — and at `wallets/<name>.keystore`,
      // the key unlock() reads. (The bug this guards against saved the upgrade
      // to a phantom key, so it never persisted and re-ran on every unlock.)
      const first = await manager.unlock('carol', PASS);
      expect(first.addresses).toEqual(created.addresses);
      expect(keystoreWrites).toContain(KEYSTORE_KEY);

      const upgraded = JSON.parse(
        new TextDecoder().decode((await storage.read(KEYSTORE_KEY))!),
      ) as { version: number };
      expect(upgraded.version).toBe(2);

      // Second unlock opens the upgraded keystore and must not rewrite it.
      keystoreWrites.length = 0;
      const second = await manager.unlock('carol', PASS);
      expect(second.addresses).toEqual(created.addresses);
      expect(keystoreWrites).not.toContain(KEYSTORE_KEY);
    });
});

// `local` (midnight-node local-env) and `undeployed` (the dev stack) are separate
// chains. `local` was once folded into `undeployed`, which put local-env wallets
// on the wrong address prefix — nothing may merge the two again.
describe('WalletManager local network', () => {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  async function storageWithLocalWallet(meta: Record<string, unknown> = {}): Promise<MemoryStorage> {
    const storage = new MemoryStorage();
    await storage.write(
      'config.json',
      encoder.encode(
        JSON.stringify({ activeWallet: 'bob', wallets: ['bob'], defaultNetwork: 'local', configVersion: 1 }),
      ),
    );
    await storage.write(
      'wallets/bob.meta',
      encoder.encode(
        JSON.stringify({
          name: 'bob',
          network: 'local',
          createdAt: '2026-01-01T00:00:00.000Z',
          address: 'mn_addr_local1example',
          createdHere: true,
          ...meta,
        }),
      ),
    );
    return storage;
  }

  it('reports a wallet stored on local as being on local, with its address', async () => {
    const manager = new WalletManager(await storageWithLocalWallet());

    const [wallet] = await manager.list();

    expect(wallet!.network).toBe('local');
    expect(wallet!.address).toBe('mn_addr_local1example');
  });

  it('keeps local and undeployed birthdays apart', async () => {
    const storage = await storageWithLocalWallet({ birthdays: { local: 100, undeployed: 5000 } });
    const manager = new WalletManager(storage);

    await manager.setNetwork('bob', 'preprod');

    const stored = JSON.parse(decoder.decode((await storage.read('wallets/bob.meta'))!));
    expect(stored.birthdays).toMatchObject({ local: 100, undeployed: 5000 });
  });

  it('persists local for a newly created wallet', async () => {
    const storage = new MemoryStorage();
    const manager = new WalletManager(storage);

    await manager.generate('carol', 'passphrase-long-enough', 'local');

    const stored = JSON.parse(decoder.decode((await storage.read('wallets/carol.meta'))!));
    expect(stored.network).toBe('local');
  });
});

// A keystore is a file on disk. Anything that can write to ~/.moth — a sync
// bug, a restored backup, a hostile process — can hand unlock() field lengths
// the cipher was never meant to see. These four guards run before
// decryptKeystore and reject the keystore outright (CWE-20).
//
// Each guard carries a distinct message, and that is what makes these tests
// meaningful: if a guard were dropped, the malformed field would reach
// chacha20poly1305 and the failure would surface as an opaque cipher or
// decryption error instead. Asserting the exact message is asserting that the
// crafted keystore stopped at the boundary.
//
// The guards check lengths, so they only see fields that exist. A keystore with
// a field absent or null fails earlier and worse: readKeystore does
// `new Uint8Array(Object.values(keystore.salt))` before any guard runs, which
// throws `TypeError: Cannot convert undefined or null to object`. That is the
// opaque failure these guards exist to prevent; a hand-edited or foreign-format
// keystore produces it (a truncated write fails earlier, in JSON.parse).
//
// The guards also live only on the unlock path. exportSeedHex and exportPhrase
// go from readKeystore straight to decryption, so a wrong-length field reaches
// the KDF and the cipher there.
//
// Both gaps are written as `it.fails` at the end of this describe: they state
// the expected behaviour and pass while the defect stands, so the day a guard
// lands they fail and must be turned into plain `it`.
//
// None of these forge a decryptable keystore. Only the two export-path nonce
// tests pay for a scrypt derivation, because no guard stops them before the KDF.
describe('WalletManager corrupted-keystore guards', () => {
  const encoder = new TextEncoder();
  const KEYSTORE_KEY = 'wallets/dave.keystore';

  /** A structurally valid v2 keystore with every field at its correct length.
   *  The ciphertext is not decryptable and does not need to be: these tests
   *  only reach the length checks. */
  function wellFormed() {
    return {
      version: 2,
      algorithm: 'chacha20-poly1305',
      salt: new Uint8Array(32),
      nonce: new Uint8Array(12),
      ciphertext: new Uint8Array(48),
      tag: new Uint8Array(16),
    };
  }

  /** A WalletManager whose storage holds exactly this keystore, at the key
   *  unlock() reads. Returns the manager rather than the unlock promise so a
   *  rejection surfaces at the assertion, not at the helper call. */
  async function managerWith(keystore: Record<string, unknown>): Promise<WalletManager> {
    const storage = new MemoryStorage();
    await storage.write(KEYSTORE_KEY, encoder.encode(JSON.stringify(keystore)));
    return new WalletManager(storage);
  }

  it('rejects a salt that is not 32 bytes', async () => {
    const short = await managerWith({ ...wellFormed(), salt: new Uint8Array(31) });
    await expect(short.unlock('dave', 'any passphrase')).rejects.toThrow(
      'Corrupted keystore: invalid salt length',
    );

    const long = await managerWith({ ...wellFormed(), salt: new Uint8Array(33) });
    await expect(long.unlock('dave', 'any passphrase')).rejects.toThrow(
      'Corrupted keystore: invalid salt length',
    );
  });

  it('rejects a nonce that is not 12 bytes', async () => {
    // A short nonce is the classic way to weaken an AEAD; the length check is
    // the cheap half of not letting one through.
    const short = await managerWith({ ...wellFormed(), nonce: new Uint8Array(8) });
    await expect(short.unlock('dave', 'any passphrase')).rejects.toThrow(
      'Corrupted keystore: invalid nonce length',
    );

    const long = await managerWith({ ...wellFormed(), nonce: new Uint8Array(13) });
    await expect(long.unlock('dave', 'any passphrase')).rejects.toThrow(
      'Corrupted keystore: invalid nonce length',
    );
  });

  it('rejects an auth tag that is not 16 bytes', async () => {
    // A truncated tag is a truncated forgery cost. Poly1305 tags are 16 bytes,
    // always.
    const short = await managerWith({ ...wellFormed(), tag: new Uint8Array(15) });
    await expect(short.unlock('dave', 'any passphrase')).rejects.toThrow(
      'Corrupted keystore: invalid auth tag length',
    );

    const long = await managerWith({ ...wellFormed(), tag: new Uint8Array(17) });
    await expect(long.unlock('dave', 'any passphrase')).rejects.toThrow(
      'Corrupted keystore: invalid auth tag length',
    );
  });

  it('rejects an empty ciphertext', async () => {
    const manager = await managerWith({ ...wellFormed(), ciphertext: new Uint8Array(0) });
    await expect(manager.unlock('dave', 'any passphrase')).rejects.toThrow(
      'Corrupted keystore: empty ciphertext',
    );
  });

  it('reports the first bad field when several are wrong', async () => {
    // Checked in declaration order — salt, nonce, tag, ciphertext — so a
    // keystore that is wrong everywhere still gives one deterministic message
    // rather than whichever the cipher happened to trip over.
    const manager = await managerWith({
      ...wellFormed(),
      salt: new Uint8Array(1),
      nonce: new Uint8Array(1),
      tag: new Uint8Array(1),
      ciphertext: new Uint8Array(0),
    });

    await expect(manager.unlock('dave', 'any passphrase')).rejects.toThrow(
      'Corrupted keystore: invalid salt length',
    );
  });

  it('reports a missing wallet before any field check', async () => {
    const manager = new WalletManager(new MemoryStorage());
    await expect(manager.unlock('nobody', 'any passphrase')).rejects.toThrow('Wallet "nobody" not found');
  });

  it('runs the same guards on unlockWithSeedHex, the unlock the extension uses', async () => {
    // Both unlocks share one keystore-opening step today. Pinned separately so a
    // guard moved into unlock() alone cannot leave the extension's path open.
    const cases = [
      [{ salt: new Uint8Array(31) }, 'Corrupted keystore: invalid salt length'],
      [{ nonce: new Uint8Array(13) }, 'Corrupted keystore: invalid nonce length'],
      [{ tag: new Uint8Array(17) }, 'Corrupted keystore: invalid auth tag length'],
      [{ ciphertext: new Uint8Array(0) }, 'Corrupted keystore: empty ciphertext'],
    ] as const;
    for (const [override, message] of cases) {
      const manager = await managerWith({ ...wellFormed(), ...override });
      await expect(manager.unlockWithSeedHex('dave', 'any passphrase')).rejects.toThrow(message);
    }
  });

  it('names the field and nothing else in the guard message', async () => {
    // The message reaches the CLI and the extension UI. It must not echo
    // keystore bytes, lengths or offsets back to the caller (CWE-209).
    const manager = await managerWith({ ...wellFormed(), salt: new Uint8Array(31) });
    // Two-arm `then` rather than `.catch(e => e as Error)`: the catch form
    // widens the result to `UnlockedWallet | Error`, so reading `.message` off
    // it stops compiling the moment tests enter a tsconfig.
    const err = await manager.unlock('dave', 'any passphrase').then(
      () => null,
      (e: unknown) => e as Error,
    );

    expect(err).toBeInstanceOf(Error);
    expect(err?.message).toBe('Corrupted keystore: invalid salt length');
  });

  // EXPECTED RED: an absent or null field is not guarded and surfaces as a bare
  // TypeError from readKeystore. One test per field and entry point, so a guard
  // that covers only some of them flips only those tests.
  const entryPoints = {
    unlock: (m: WalletManager) => m.unlock('dave', 'any passphrase'),
    unlockWithSeedHex: (m: WalletManager) => m.unlockWithSeedHex('dave', 'any passphrase'),
    exportSeedHex: (m: WalletManager) => m.exportSeedHex('dave', 'any passphrase'),
    exportPhrase: (m: WalletManager) => m.exportPhrase('dave', 'any passphrase'),
  };
  for (const field of ['salt', 'nonce', 'tag', 'ciphertext'] as const) {
    for (const [entry, call] of Object.entries(entryPoints)) {
      it.fails(`${entry} rejects a keystore whose ${field} is absent as corrupted`, async () => {
        const { [field]: _dropped, ...rest } = wellFormed();
        await expect(call(await managerWith(rest))).rejects.toThrow(/^Corrupted keystore/);
      });
    }
    it.fails(`unlock rejects a keystore whose ${field} is null as corrupted`, async () => {
      const manager = await managerWith({ ...wellFormed(), [field]: null });
      await expect(manager.unlock('dave', 'any passphrase')).rejects.toThrow(/^Corrupted keystore/);
    });
  }

  // EXPECTED RED: the export paths skip the length guards. One field stands for
  // all four here: each of these pays a full scrypt derivation, and a guard on
  // the export paths would be the same four lines unlock already runs.
  for (const entry of ['exportSeedHex', 'exportPhrase'] as const) {
    it.fails(`${entry} rejects a nonce that is not 12 bytes as corrupted`, async () => {
      const manager = await managerWith({ ...wellFormed(), nonce: new Uint8Array(8) });
      await expect(entryPoints[entry](manager)).rejects.toThrow('Corrupted keystore: invalid nonce length');
    });
  }
});
