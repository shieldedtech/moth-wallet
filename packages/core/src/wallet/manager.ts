import type { StorageAdapter } from '../storage/adapter.js';
import type { WalletInfo, UnlockedWallet, DerivedKeys, WalletAddresses, AddressEncoding } from '../types/wallet.js';
import { InvalidInputError, WalletError } from '../types/errors.js';
import { generateMnemonic24, validateMnemonic, mnemonicToSeed, hexSeedToUint8Array } from './mnemonic.js';
import { assertHexSeed } from './hex-seed.js';
import type { BackupKind } from '../types/wallet.js';
import { encryptKeystore, decryptKeystore, keystoreNeedsUpgrade, type EncryptedKeystore } from './keystore.js';
import { MIN_PASSPHRASE_LENGTH } from './passphrase-policy.js';
import { planCardanoRekey } from '../cardano/accounts.js';
import { deriveAllAddressesFromSeed, deriveRawKeys, Roles } from './address.js';
import { deriveWalletKeys, type WalletKeys } from '../sync/operations.js';
import { removeWalletSyncArtifacts } from '../sync/wallet-sync.js';
import { canonicalNetworkId } from '../types/network.js';

const CONFIG_KEY = 'config.json';

/** What a passphrase change did beyond the wallet's own keystore. */
export interface ChangePassphraseResult {
  /** Imported Cardano accounts now under the new passphrase. */
  readonly cardanoReencrypted: number;
  /**
   * Imported Cardano accounts left as they were because their phrase did not
   * open with the current passphrase (they were imported under another one).
   */
  readonly cardanoUntouched: readonly { readonly id: string; readonly label: string }[];
}

interface WalletConfig {
  activeWallet: string | null;
  wallets: string[];
  defaultNetwork: string;
  configVersion: number;
}

const DEFAULT_CONFIG: WalletConfig = {
  activeWallet: null,
  wallets: [],
  defaultNetwork: 'devnet',
  configVersion: 1,
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function walletKey(name: string): string {
  return `wallets/${name}.keystore`;
}

// Unencrypted metadata — name, network, and the public receive address. The
// bech32m address is public (it's what you hand out to receive funds), so it's
// safe to store in the clear; it lets the wallet list show a real address
// without unlocking. No private keys or seed material are stored here.
function metaKey(name: string): string {
  return `wallets/${name}.meta`;
}

interface WalletMeta {
  name: string;
  network: string;
  createdAt: string;
  /**
   * Which artifact this wallet's keystore holds, recorded at creation so a UI
   * can tell before decrypting anything. The keystore itself distinguishes them
   * (a hex import is stored as `seed:<hex>`), but only the password reveals
   * that, which is too late to grey out an option.
   *
   * Absent on wallets written before this field: unknown, and deliberately not
   * defaulted — see WalletInfo.backupKind.
   */
  backupKind?: BackupKind;
  /** Public night receive address (bech32m). Absent for wallets created before this field existed. */
  address?: string;
  /**
   * Public shielded and DUST addresses (bech32m), keyed by network.
   *
   * Stored in the clear beside `address` for the same reason: a UI has to be
   * able to name an account as a *destination* without unlocking it. Offering
   * another account as a DUST receiver is exactly that — the account holding
   * the cNIGHT is usually not the one being paid — and `list()` cannot derive
   * these, because deriving needs the seed.
   *
   * Keyed by network, not flattened to the wallet's own one. A DUST key is the
   * same on every network but its bech32m encoding is not, and storing a single
   * string made `list()` hand out (say) the preview encoding while the wallet
   * was on preprod. Derivation produces every network at once, so keeping them
   * all costs nothing.
   *
   * Absent on wallets last written before this field; backfilled on unlock,
   * which is the one moment they can be derived.
   */
  shieldedAddresses?: Record<string, string>;
  dustAddresses?: Record<string, string>;
  /**
   * Chain tip height at creation, for the network the wallet was created on.
   * Superseded by `birthdays`; kept so wallets written before that field are
   * still readable, and migrated on first load. Never written for new wallets.
   * @deprecated use `birthdays`
   */
  birthday?: number;
  /**
   * First-existence height PER network: the chain tip when this wallet first
   * arrived on that network.
   *
   * Per-network because heights are not comparable across chains, and because a
   * single value is destroyed by a network switch — which used to mean a
   * switched wallet had no birthday at all, so the pre-seed guard
   * (`reference.height <= birthday`) could never pass and every sync after a
   * switch walked from genesis.
   *
   * Only ever recorded for wallets this manager CREATED, and only on first
   * arrival at a network, where "no activity before this height" is a fact
   * rather than an assumption. See `createdHere`.
   */
  birthdays?: Record<string, number>;
  /**
   * True when this wallet was generated here, false when it was imported from a
   * mnemonic or seed.
   *
   * An imported wallet may have history on any chain at any height, so it must
   * never be given a birthday — it has to scan from genesis to be sure of its
   * own funds. That distinction used to be implied by `birthday` being present
   * (generate set it, import did not); splitting birthdays per network dissolves
   * that signal, so it is recorded explicitly.
   *
   * Absent on wallets written before this field existed. Those are treated as
   * imported — the conservative reading, since guessing "created" for a restored
   * wallet would let it skip its own history.
   */
  createdHere?: boolean;
  /** User-chosen display label. The `name` stays the immutable storage key. */
  label?: string;
}

/**
 * Read the per-network birthday, migrating the legacy single value.
 *
 * The old `birthday` belonged to whichever network the wallet was on when it
 * was written, which is `meta.network` — it was discarded on any switch, so a
 * stored one cannot refer to anywhere else.
 */
/**
 * Re-key per-network birthdays onto the ids in use today.
 *
 * Colliding keys keep the LOWER height. A wallet can hold a birthday under both
 * a renamed id and its new name — created on one, switched to the other — and
 * letting insertion order decide would pick either. Lower is the safe direction: a birthday below the wallet's true
 * first-existence height only costs scanning, while one above it lets the
 * pre-seed guard (`reference.height <= birthday`) accept a reference newer than
 * the wallet's own history, skipping transactions it needs to see.
 */
function canonicalBirthdays(birthdays: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [id, height] of Object.entries(birthdays)) {
    const key = canonicalNetworkId(id);
    const existing = out[key];
    out[key] = existing === undefined ? height : Math.min(existing, height);
  }
  return out;
}

/**
 * Resolve every network id a meta record carries to the id in use today.
 *
 * `birthdays` is re-keyed whatever the wallet's own network is, NOT only when
 * that network was the renamed one. A wallet that has since moved elsewhere
 * still holds the old key, and leaving it there means the next return trip looks
 * like a first arrival to `setNetwork` and gets stamped with the current tip —
 * a birthday far above the truth, with the consequence described above.
 */
function canonicalMeta(meta: WalletMeta): WalletMeta {
  const network = canonicalNetworkId(meta.network);
  const birthdays = meta.birthdays ? canonicalBirthdays(meta.birthdays) : undefined;
  const birthdaysChanged =
    birthdays !== undefined &&
    (Object.keys(birthdays).length !== Object.keys(meta.birthdays!).length ||
      Object.entries(birthdays).some(([id, height]) => meta.birthdays![id] !== height));
  if (network === meta.network && !birthdaysChanged) return meta;

  const migrated: WalletMeta = { ...meta, network, ...(birthdays ? { birthdays } : {}) };
  // The stored address was derived for the OLD id, so its bech32m prefix names a
  // network this wallet is no longer reported on — shown in an account list, it
  // invites a receive on the wrong encoding. Dropped rather than re-derived,
  // which would need the seed: `list()` renders "(locked)", an already-handled
  // state, and the next unlock backfills the right address.
  if (network !== meta.network) delete migrated.address;
  return migrated;
}

function birthdayFor(meta: WalletMeta, network: string): number | undefined {
  if (meta.birthdays && meta.birthdays[network] !== undefined) return meta.birthdays[network];
  if (meta.birthday !== undefined && meta.network === network) return meta.birthday;
  return undefined;
}

export class WalletManager {
  private readonly storage: StorageAdapter;

  constructor(storage: StorageAdapter) {
    this.storage = storage;
  }

  private async loadConfig(): Promise<WalletConfig> {
    const data = await this.storage.read(CONFIG_KEY);
    // Deep-copy the default: a shallow `{ ...DEFAULT_CONFIG }` shares the
    // `wallets` array with the module-level constant, so the first generate()
    // on empty storage would push into DEFAULT_CONFIG itself and every later
    // fresh manager would then see that wallet as already existing.
    if (!data) return { ...DEFAULT_CONFIG, wallets: [...DEFAULT_CONFIG.wallets] };
    const config = JSON.parse(decoder.decode(data)) as WalletConfig;
    return { ...config, defaultNetwork: canonicalNetworkId(config.defaultNetwork) };
  }

  private async saveConfig(config: WalletConfig): Promise<void> {
    await this.storage.write(CONFIG_KEY, encoder.encode(JSON.stringify(config, null, 2)));
  }

  private async saveMeta(meta: WalletMeta): Promise<void> {
    await this.storage.write(metaKey(meta.name), encoder.encode(JSON.stringify(meta)));
  }

  /**
   * Every read of a wallet's network goes through here, so a renamed network is
   * canonicalised once rather than at each call site. It matters most on unlock:
   * the meta record's network becomes the wallet-wide selection, so a stale id
   * here would reassert itself over a migrated selection on every unlock.
   *
   * The stored bytes are left alone — the record is rewritten only when
   * something else is already saving it.
   */
  private async loadMeta(name: string): Promise<WalletMeta | null> {
    const data = await this.storage.read(metaKey(name));
    if (!data) return null;
    return canonicalMeta(JSON.parse(decoder.decode(data)) as WalletMeta);
  }

  private validateName(name: string): void {
    if (!/^[a-zA-Z0-9_-]+$/.test(name)) {
      throw new WalletError('WALLET_ERROR', `Invalid wallet name "${name}": must match [a-zA-Z0-9_-]+`);
    }
  }

  private seedToHex(seed: Uint8Array): string {
    return Array.from(seed).map((b: number) => b.toString(16).padStart(2, '0')).join('');
  }

  private deriveAddressesFromSeed(seedHex: string): WalletAddresses {
    return deriveAllAddressesFromSeed(seedHex);
  }

  /** Public night receive address, preferring the wallet's own network. */
  private primaryAddress(addresses: WalletAddresses, network?: string): string {
    const bech32m = addresses.nightExternal.bech32m;
    return (
      (network ? bech32m[network] : undefined) ??
      bech32m['devnet'] ??
      bech32m['preprod'] ??
      Object.values(bech32m)[0] ??
      ''
    );
  }

  async generate(
    name: string,
    passphrase: string,
    network = 'devnet',
    birthday?: number,
    // Optionally persist a caller-supplied phrase instead of a fresh one. The
    // setup flow shows the words before asking for a password, then hands the
    // same phrase back here so the stored wallet matches what the user wrote down.
    mnemonic?: string,
  ): Promise<WalletInfo & { mnemonic: string }> {
    // A caller-supplied id (a --network flag, a picker selection) is about to be
    // persisted, so a retired name is resolved here rather than written back out.
    network = canonicalNetworkId(network);
    this.validateName(name);
    const config = await this.loadConfig();

    if (config.wallets.includes(name)) {
      throw new WalletError('WALLET_ERROR', `Wallet "${name}" already exists`);
    }

    if (mnemonic !== undefined && !validateMnemonic(mnemonic)) {
      throw new WalletError('INVALID_INPUT', 'Invalid BIP-39 mnemonic');
    }
    const phrase = mnemonic ?? generateMnemonic24();
    const seed = await mnemonicToSeed(phrase);
    const seedHex = this.seedToHex(seed);
    const addresses = this.deriveAddressesFromSeed(seedHex);
    const address = this.primaryAddress(addresses, network);

    const keystore = await encryptKeystore(phrase, passphrase);
    await this.storage.write(walletKey(name), encoder.encode(JSON.stringify(keystore)));

    const meta: WalletMeta = {
      name,
      network,
      createdAt: new Date().toISOString(),
      address,
      shieldedAddresses: addresses.zswap.bech32m,
      dustAddresses: addresses.dust.bech32m,
      createdHere: true,
      backupKind: 'mnemonic',
      ...(birthday !== undefined ? { birthdays: { [network]: birthday } } : {}),
    };
    await this.saveMeta(meta);

    config.wallets.push(name);
    if (!config.activeWallet) config.activeWallet = name;
    await this.saveConfig(config);

    seed.fill(0);

    return { name, address, addresses, network, active: config.activeWallet === name, mnemonic: phrase, birthday };
  }

  async import(name: string, mnemonic: string, passphrase: string, network = 'devnet'): Promise<WalletInfo> {
    // A caller-supplied id (a --network flag, a picker selection) is about to be
    // persisted, so a retired name is resolved here rather than written back out.
    network = canonicalNetworkId(network);
    this.validateName(name);

    if (!validateMnemonic(mnemonic)) {
      throw new WalletError('INVALID_INPUT', 'Invalid BIP-39 mnemonic');
    }

    const config = await this.loadConfig();
    if (config.wallets.includes(name)) {
      throw new WalletError('WALLET_ERROR', `Wallet "${name}" already exists`);
    }

    const seed = await mnemonicToSeed(mnemonic);
    const seedHex = this.seedToHex(seed);
    const addresses = this.deriveAddressesFromSeed(seedHex);
    const address = this.primaryAddress(addresses, network);

    const keystore = await encryptKeystore(mnemonic, passphrase);
    await this.storage.write(walletKey(name), encoder.encode(JSON.stringify(keystore)));

    const meta: WalletMeta = {
      name, network, createdAt: new Date().toISOString(), address,
      shieldedAddresses: addresses.zswap.bech32m,
      dustAddresses: addresses.dust.bech32m,
      createdHere: false, backupKind: 'mnemonic',
    };
    await this.saveMeta(meta);

    config.wallets.push(name);
    if (!config.activeWallet) config.activeWallet = name;
    await this.saveConfig(config);

    seed.fill(0);

    return { name, address, addresses, network, active: config.activeWallet === name };
  }

  async importFromSeed(name: string, hexSeed: string, passphrase: string, network = 'devnet'): Promise<WalletInfo> {
    // Shape-checked before anything is derived or written. There was no
    // validation here at all: a malformed seed reached the SDK and surfaced as
    // a bare 'Invalid seed', and one that was merely the wrong *length* was
    // accepted outright — silently producing a different wallet. A hex seed has
    // no checksum, so shape is the only thing that can be checked; that makes
    // checking it worth more here, not less. See wallet/hex-seed.ts.
    hexSeed = assertHexSeed(hexSeed);
    // A caller-supplied id (a --network flag, a picker selection) is about to be
    // persisted, so a retired name is resolved here rather than written back out.
    network = canonicalNetworkId(network);
    const addresses = this.deriveAddressesFromSeed(hexSeed);
    const address = this.primaryAddress(addresses, network);

    const keystore = await encryptKeystore(`seed:${hexSeed}`, passphrase);

    this.validateName(name);
    const config = await this.loadConfig();
    if (config.wallets.includes(name)) {
      throw new WalletError('WALLET_ERROR', `Wallet "${name}" already exists`);
    }

    await this.storage.write(walletKey(name), encoder.encode(JSON.stringify(keystore)));
    const meta: WalletMeta = {
      name, network, createdAt: new Date().toISOString(), address,
      shieldedAddresses: addresses.zswap.bech32m,
      dustAddresses: addresses.dust.bech32m,
      createdHere: false, backupKind: 'seed',
    };
    await this.saveMeta(meta);

    config.wallets.push(name);
    if (!config.activeWallet) config.activeWallet = name;
    await this.saveConfig(config);

    return { name, address, addresses, network, active: config.activeWallet === name };
  }

  /** Read and revive a wallet's keystore from storage (JSON round-trips
   *  Uint8Array fields as index-keyed objects). */
  private async readKeystore(name: string): Promise<EncryptedKeystore> {
    const keystoreData = await this.storage.read(walletKey(name));
    if (!keystoreData) {
      throw new WalletError('WALLET_ERROR', `Wallet "${name}" not found`);
    }
    const keystore = JSON.parse(decoder.decode(keystoreData)) as EncryptedKeystore;
    return {
      ...keystore,
      salt: new Uint8Array(Object.values(keystore.salt)),
      nonce: new Uint8Array(Object.values(keystore.nonce)),
      ciphertext: new Uint8Array(Object.values(keystore.ciphertext)),
      tag: new Uint8Array(Object.values(keystore.tag)),
    };
  }

  /**
   * The birthday this wallet asserts for a SPECIFIC network.
   *
   * `list()` resolves against the wallet's own `meta.network`, which is wrong for
   * a sync driven by `--network`: birthdays are per-network (see `birthdays`), so
   * asking about the wallet's default network returns a height belonging to a
   * different chain, or nothing at all. Callers about to sync must ask about the
   * network they are syncing.
   *
   * Never throws. A wallet with no meta, or an unreadable one, asserts nothing —
   * and "no claim" means scan from genesis, which is slow but never wrong.
   */
  async birthdayOn(name: string, networkId: string): Promise<number | undefined> {
    try {
      const meta = await this.loadMeta(name);
      return meta ? birthdayFor(meta, networkId) : undefined;
    } catch {
      return undefined;
    }
  }

  async unlock(name: string, passphrase: string): Promise<UnlockedWallet> {
    const decrypted = await this.openKeystore(name, passphrase);
    return this.completeUnlock(name, decrypted);
  }

  /**
   * `unlock()` plus the serializable seed from one keystore decrypt, for the extension's
   * key-holder (the same D-KM-3 opt-in as `exportSeedHex`, without paying scrypt twice).
   * The returned `UnlockedWallet` is as seed-free as `unlock()`'s.
   */
  async unlockWithSeedHex(name: string, passphrase: string): Promise<{ unlocked: UnlockedWallet; seedHex: string }> {
    const decrypted = await this.openKeystore(name, passphrase);
    const seedHex = await this.seedHexOf(decrypted);
    const unlocked = await this.completeUnlock(name, decrypted);
    return { unlocked, seedHex };
  }

  /** Read, validate and decrypt a wallet's keystore; upgrades weak KDF parameters in place. */
  private async openKeystore(name: string, passphrase: string): Promise<string> {
    const restored = await this.readKeystore(name);

    // Validate field lengths before attempting decryption (CWE-20).
    // Prevents crafted keystores from reaching the cipher with invalid parameters.
    if (restored.salt.length !== 32) throw new WalletError('WALLET_ERROR', 'Corrupted keystore: invalid salt length');
    if (restored.nonce.length !== 12) throw new WalletError('WALLET_ERROR', 'Corrupted keystore: invalid nonce length');
    if (restored.tag.length !== 16) throw new WalletError('WALLET_ERROR', 'Corrupted keystore: invalid auth tag length');
    if (restored.ciphertext.length === 0) throw new WalletError('WALLET_ERROR', 'Corrupted keystore: empty ciphertext');

    const decrypted = await decryptKeystore(restored, passphrase);

    // Transparent KDF upgrade: re-encrypt with stronger scrypt parameters if needed.
    // This runs once per v1 keystore, after the first successful unlock.
    if (keystoreNeedsUpgrade(restored)) {
      try {
        const upgraded = await encryptKeystore(decrypted, passphrase);
        const blob = new TextEncoder().encode(JSON.stringify(upgraded));
        // Must be walletKey(name) (`wallets/<name>.keystore`), not
        // `wallets/<name>`: the latter wrote to a phantom key, so the upgrade
        // never persisted and re-ran on every unlock. unlock() reads
        // walletKey(name), so write the re-encrypted keystore back there.
        await this.storage.write(walletKey(name), blob);
      } catch {
        // Non-fatal — the wallet still works with the old parameters
      }
    }
    return decrypted;
  }

  /** The hex seed behind a decrypted keystore payload (`seed:` hex, or a BIP-39 phrase). */
  private async seedHexOf(decrypted: string): Promise<string> {
    if (decrypted.startsWith('seed:')) return decrypted.slice(5);
    const seed = await mnemonicToSeed(decrypted);
    const seedHex = this.seedToHex(seed);
    seed.fill(0);
    return seedHex;
  }

  /** Everything unlock() does after the decrypt: derive, backfill meta, build the seed-free bundle. */
  private async completeUnlock(name: string, decrypted: string): Promise<UnlockedWallet> {
    // Derive the seed into the typed key bundle, then drop the raw
    // string immediately. The seedHex variable stays scoped to this
    // function — never escapes to the UnlockedWallet object.
    // See docs/spec/wallet-service/05-key-management.md D-KM-3.
    const backupKind: BackupKind = decrypted.startsWith('seed:') ? 'seed' : 'mnemonic';
    let seedHex = await this.seedHexOf(decrypted);

    const addresses = this.deriveAddressesFromSeed(seedHex);
    const meta = await this.loadMeta(name);
    const network = meta?.network ?? (await this.loadConfig()).defaultNetwork;
    const address = this.primaryAddress(addresses, network);
    // Backfill the public address for wallets created before it was stored (or
    // re-derive it after a network change), so the account list can show it
    // without another unlock.
    //
    // backupKind rides along on the same write. It is recorded at creation for
    // new wallets, but an existing wallet has no way to learn it without the
    // password — the keystore is what distinguishes a `seed:` payload from a
    // mnemonic. Unlock is the one moment that knowledge exists, so it is
    // persisted here rather than left unknown for ever. Written only when
    // missing or wrong, so a normal unlock does not touch storage.
    // Backfilled on the same write: every network's public shielded and DUST
    // address, so this account can be named as a destination while locked, on
    // whichever network the caller is looking at.
    const shieldedAddresses = addresses.zswap.bech32m;
    const dustAddresses = addresses.dust.bech32m;
    const addressesStale =
      meta?.shieldedAddresses?.[network] !== shieldedAddresses[network]
      || meta?.dustAddresses?.[network] !== dustAddresses[network];
    if (meta && (meta.address !== address || meta.backupKind !== backupKind || addressesStale)) {
      await this.saveMeta({ ...meta, address, backupKind, shieldedAddresses, dustAddresses });
    }
    const rawKeys = deriveRawKeys(seedHex);
    const keys: DerivedKeys = {
      nightExternal: rawKeys[Roles.NightExternal],
      nightInternal: rawKeys[Roles.NightInternal],
      dust: rawKeys[Roles.Dust],
      zswap: rawKeys[Roles.Zswap],
      metadata: rawKeys[Roles.Metadata],
    };
    const walletKeys: WalletKeys = deriveWalletKeys(seedHex);
    // Seed is no longer needed — overwrite the local variable.
    seedHex = '';

    let locked = false;
    // Actually scrub key material — not just flip a flag. Zero every byte array
    // so a compromised process can't recover them after lock. Best-effort and
    // idempotent: a throw on one buffer must not stop the rest.
    const lock = (): void => {
      if (locked) return;
      locked = true;
      for (const b of [
        keys.nightExternal,
        keys.nightInternal,
        keys.dust,
        keys.zswap,
        keys.metadata,
        walletKeys.shielded,
        walletKeys.unshielded,
        walletKeys.dust,
      ]) {
        try {
          b.fill(0);
        } catch {
          /* not a writable view — ignore */
        }
      }
    };
    return {
      name,
      label: meta?.label,
      network,
      address,
      addresses,
      keys,
      walletKeys,
      lock,
    };
  }

  /**
   * Recover the raw BIP-39 hex seed for a wallet.
   *
   * This is the ONE deliberate exception to Option A's derive-and-drop
   * (D-KM-3): the common `unlock()` path derives `walletKeys` and drops the
   * seed so `UnlockedWallet` is seed-free, and the daemon/CLI/multi-tenant
   * host never see raw seed material. But the browser extension's offscreen
   * document is the key-holder, and Chrome tears it down and recreates it at
   * will — the WASM `walletKeys` cannot cross the runtime-message boundary, so
   * the offscreen needs a *serializable* secret the background can re-supply to
   * rebuild the key bundle after each restart. That secret is the seed.
   *
   * Kept off `unlock()` on purpose so the seed-free invariant holds for every
   * caller that doesn't explicitly opt in here; `unlockWithSeedHex` serves a caller
   * that needs the seed and the bundle from one password entry.
   * See docs/spec/wallet-service/05-key-management.md D-KM-3.
   */
  async exportSeedHex(name: string, passphrase: string): Promise<string> {
    const restored = await this.readKeystore(name);
    const decrypted = await decryptKeystore(restored, passphrase);
    return this.seedHexOf(decrypted);
  }

  /**
   * Recover the wallet's backup secret for a user-facing reveal: the original
   * BIP-39 mnemonic when the wallet has one, or the raw hex seed for wallets
   * imported from hex (no mnemonic ever existed). Passphrase-gated by the
   * keystore decrypt itself — a wrong passphrase rejects. Same deliberate
   * D-KM-3 opt-in rationale as exportSeedHex above.
   */
  async exportPhrase(
    name: string,
    passphrase: string,
  ): Promise<{ kind: 'mnemonic' | 'seed'; value: string }> {
    const restored = await this.readKeystore(name);
    const decrypted = await decryptKeystore(restored, passphrase);
    if (decrypted.startsWith('seed:')) return { kind: 'seed', value: decrypted.slice(5) };
    return { kind: 'mnemonic', value: decrypted };
  }

  /**
   * Change the passphrase a wallet is encrypted under.
   *
   * Every secret held under the old passphrase moves together: the wallet's own
   * keystore and the phrase of each imported Cardano account. Leaving the latter
   * behind would make those accounts vanish silently at the next unlock, because
   * the unlock helpers skip an imported account they cannot decrypt.
   *
   * Nothing is written until everything has decrypted and re-encrypted, so a
   * wrong passphrase or an unreadable file changes nothing. Storage has no
   * multi-key transaction, so the writes are ordered for recovery instead:
   * Cardano keystores first, the wallet keystore last. A write that fails puts
   * back what was already written. A process that dies between writes leaves the
   * wallet on the old passphrase with some imported accounts on the new one, and
   * running the same change again finishes it: accounts already on the new
   * passphrase are recognised and kept.
   *
   * Sessions are unaffected. No surface keeps the passphrase or a key derived
   * from it after unlock, so an unlocked wallet stays unlocked and the new
   * passphrase applies from the next unlock.
   */
  async changePassphrase(
    name: string,
    currentPassphrase: string,
    newPassphrase: string,
  ): Promise<ChangePassphraseResult> {
    this.validateName(name);
    if (newPassphrase.length < MIN_PASSPHRASE_LENGTH) {
      throw new InvalidInputError(
        `The new passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`,
      );
    }
    if (newPassphrase === currentPassphrase) {
      throw new InvalidInputError('The new passphrase is the same as the current one.');
    }

    // Verifies the current passphrase (a wrong one throws decryptKeystore's
    // error, which every surface already recognises) and validates the file.
    const decrypted = await this.openKeystore(name, currentPassphrase);
    const walletBlob = encoder.encode(
      JSON.stringify(await encryptKeystore(decrypted, newPassphrase)),
    );
    const plan = await planCardanoRekey(this.storage, name, currentPassphrase, newPassphrase);

    const written: { key: string; previous: Uint8Array }[] = [];
    try {
      for (const rewrite of plan.rewrites) {
        await this.storage.write(rewrite.key, rewrite.next);
        written.push(rewrite);
      }
      await this.storage.write(walletKey(name), walletBlob);
    } catch (err) {
      for (const { key, previous } of written.reverse()) {
        await this.storage.write(key, previous).catch(() => {});
      }
      throw new WalletError(
        'WALLET_ERROR',
        `Could not save the new passphrase; "${name}" still opens with the current one.`,
        err,
      );
    }

    return {
      cardanoReencrypted: plan.rewrites.length + plan.alreadyCurrent.length,
      cardanoUntouched: plan.untouched.map(({ id, label }) => ({ id, label })),
    };
  }

  async remove(name: string): Promise<void> {
    const config = await this.loadConfig();
    if (!config.wallets.includes(name)) {
      throw new WalletError('WALLET_ERROR', `Wallet "${name}" not found`);
    }

    // Read meta BEFORE deleting it so we know which network's sync
    // artifacts to clean. A wallet records exactly one network at
    // generation; subsequent unlocks always run on that same id.
    let networkId: string | null = null;
    try {
      const metaBuf = await this.storage.read(metaKey(name));
      if (metaBuf) {
        const meta = JSON.parse(new TextDecoder().decode(metaBuf)) as WalletMeta;
        networkId = meta.network ?? null;
      }
    } catch {
      /* meta unreadable — proceed; cache cleanup is best-effort anyway */
    }

    await this.storage.delete(walletKey(name));
    await this.storage.delete(metaKey(name));

    // Clean per-wallet sync artifacts (~/.moth/sync/<network>/<name>/
    // and the matching .sock). Without this, regenerating a wallet
    // under the same name would silently inherit stale sync state
    // belonging to the prior seed — a real footgun observed during
    // 2026-06-22 debugging. See docs/spec/wallet-service/COMMANDS.md
    // §"Wallet lifecycle" for the full list of what remove touches.
    if (networkId) {
      await removeWalletSyncArtifacts(name, networkId);
    }

    config.wallets = config.wallets.filter(w => w !== name);
    if (config.activeWallet === name) {
      config.activeWallet = config.wallets[0] ?? null;
    }
    await this.saveConfig(config);
  }

  /**
   * List wallets. Returns the name, network and public receive address (stored
   * in the clear at create/import time). The full per-role address set and any
   * key material still require unlock — only the primary night address is here.
   */
  async list(): Promise<WalletInfo[]> {
    const config = await this.loadConfig();
    const wallets: WalletInfo[] = [];
    const emptyAddr: AddressEncoding = { hex: '', bech32m: {} };
    const lockedAddresses: WalletAddresses = {
      nightExternal: emptyAddr, nightInternal: emptyAddr,
      dust: emptyAddr, zswap: emptyAddr, metadata: emptyAddr,
    };

    for (const name of config.wallets) {
      const meta = await this.loadMeta(name);
      const network = meta?.network ?? config.defaultNetwork;
      // Only the addresses stored in the clear. Everything else stays empty —
      // this is still a locked view, not a derived one.
      const publicAddresses: WalletAddresses = {
        ...lockedAddresses,
        ...(meta?.shieldedAddresses
          ? { zswap: { hex: '', bech32m: meta.shieldedAddresses } }
          : {}),
        ...(meta?.dustAddresses ? { dust: { hex: '', bech32m: meta.dustAddresses } } : {}),
      };
      wallets.push({
        name,
        address: meta?.address ?? '(locked)',
        addresses: publicAddresses,
        network,
        active: config.activeWallet === name,
        birthday: meta ? birthdayFor(meta, meta.network) : undefined,
        label: meta?.label,
        backupKind: meta?.backupKind,
      });
    }
    return wallets;
  }

  async getActive(): Promise<string | null> {
    const config = await this.loadConfig();
    return config.activeWallet;
  }

  async setActive(name: string): Promise<void> {
    const config = await this.loadConfig();
    if (!config.wallets.includes(name)) {
      throw new WalletError('WALLET_ERROR', `Wallet "${name}" not found`);
    }
    config.activeWallet = name;
    await this.saveConfig(config);
  }

  /**
   * Set or clear a wallet's display label. Labels are presentation-only
   * metadata: the wallet keeps its immutable `name` (the storage key), so
   * keystores, sync caches and sessions all stay valid across renames.
   * An empty (or whitespace-only) label reverts to showing the name.
   */
  async setLabel(name: string, label: string): Promise<void> {
    const meta = await this.loadMeta(name);
    if (!meta) {
      throw new WalletError('WALLET_ERROR', `Wallet "${name}" not found`);
    }
    const trimmed = label.trim();
    const { label: _cleared, ...rest } = meta;
    await this.saveMeta(trimmed ? { ...rest, label: trimmed } : rest);
  }

  /**
   * Move a wallet to another network. Only this wallet's metadata changes —
   * other wallets keep their own networks. The public address and chain
   * birthday are network-scoped, so the old values are discarded. A caller
   * that already has the unlocked seed may provide the newly derived public
   * address to keep the locked account list immediately useful.
   */
  async setNetwork(name: string, network: string, address?: string, birthday?: number): Promise<void> {
    // A caller-supplied id (a --network flag, a picker selection) is about to be
    // persisted, so a retired name is resolved here rather than written back out.
    network = canonicalNetworkId(network);
    const meta = await this.loadMeta(name);
    if (!meta) {
      throw new WalletError('WALLET_ERROR', `Wallet "${name}" not found`);
    }
    if (meta.network === network) {
      if (address !== undefined && address !== meta.address) await this.saveMeta({ ...meta, address });
      return;
    }
    // The legacy single `birthday` is folded into the per-network map before it
    // is dropped, so a wallet written before `birthdays` existed keeps the value
    // for the network it earned it on. Dropping it outright — which is what this
    // used to do — left the wallet with no birthday anywhere, and the pre-seed
    // guard (`reference.height <= birthday`) can never pass without one, so
    // every sync after a switch walked from genesis.
    const birthdays = { ...(meta.birthdays ?? {}) };
    if (meta.birthday !== undefined && birthdays[meta.network] === undefined) {
      birthdays[meta.network] = meta.birthday;
    }

    // First arrival at `network`: record the caller-supplied first-existence
    // height. Two guards, both load-bearing:
    //
    //   createdHere — an imported wallet may hold funds on any chain at any
    //   height, so it never gets a birthday and always scans from genesis. A
    //   wallet written before this field existed has it undefined, which reads
    //   as imported: the conservative answer, since the cost of being wrong that
    //   way is a slow sync, and the cost of the other way is invisible funds.
    //
    //   birthdays[network] === undefined — only the FIRST arrival counts.
    //   Returning to a network reuses the height recorded then, because the
    //   wallet may have transacted there before leaving; overwriting it with a
    //   later tip would skip that history.
    if (birthday !== undefined && meta.createdHere === true && birthdays[network] === undefined) {
      birthdays[network] = birthday;
    }

    const { address: _staleAddress, birthday: _staleBirthday, ...rest } = meta;
    await this.saveMeta({
      ...rest,
      network,
      ...(Object.keys(birthdays).length > 0 ? { birthdays } : {}),
      ...(address ? { address } : {}),
    });
  }
}
