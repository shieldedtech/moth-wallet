// Path containment for the filesystem storage adapter (CWE-22 / CWE-73).
//
// Every read, write, delete and list on FilesystemStorageAdapter turns a
// caller-supplied key into a real path through safePath, and the adapter suite
// at the end pins that it still does. Wallet names reach that key —
// `wallets/<name>.keystore` — so a key that escapes the base directory is a key
// that reads or overwrites a file outside ~/.moth.
//
// validatePathSegment, beside it, does not match its doc comment: the comment
// says it rejects path separators, and it does not; its `..` check is a
// substring match, so it also rejects ordinary filenames. Both are noted on the
// tests below, which are written against the observed contract, not the comment.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { safePath, validatePathSegment } from '../../../src/storage/safe-path.js';
import { FilesystemStorageAdapter } from '../../../src/storage/fs-adapter.js';

const BASE = resolve('/tmp/moth-base');

describe('safePath containment', () => {
  it('resolves a plain key inside the base directory', () => {
    expect(safePath(BASE, 'config.json')).toBe(resolve(BASE, 'config.json'));
  });

  it('accepts nested keys, which the wallet layout depends on', () => {
    // `wallets/<name>.keystore` and `sync/<network>/<wallet>/<part>.dat` are
    // both real key shapes — separators inside a key are ordinary, not an attack.
    expect(safePath(BASE, 'wallets/alice.keystore')).toBe(resolve(BASE, 'wallets/alice.keystore'));
    expect(safePath(BASE, 'sync/devnet/alice/state.dat')).toBe(resolve(BASE, 'sync/devnet/alice/state.dat'));
  });

  it('rejects traversal that climbs out of the base directory', () => {
    expect(() => safePath(BASE, '../../etc/passwd')).toThrow('Path escapes base directory: ../../etc/passwd');
    // A bare `..` is the parent directory itself, not something inside it.
    expect(() => safePath(BASE, '..')).toThrow('Path escapes base directory: ..');
  });

  it('rejects traversal disguised by a leading real segment', () => {
    // The dangerous shape: a key that looks scoped to `wallets/` but is not.
    expect(() => safePath(BASE, 'wallets/../../x')).toThrow('Path escapes base directory');
  });

  it('rejects an absolute key rather than honouring it', () => {
    // resolve() lets a later absolute segment discard the base entirely, so
    // this is containment doing the work, not string prefixing.
    expect(() => safePath(BASE, '/etc/passwd')).toThrow('Path escapes base directory');
  });

  it('allows traversal that cancels out and stays inside', () => {
    // Not an escape: normalize() collapses it back under the base. Rejecting
    // this would be safe but stricter than the guard's stated job.
    expect(safePath(BASE, 'wallets/../config.json')).toBe(resolve(BASE, 'config.json'));
  });

  it('names the offending key in the error, and only the key', () => {
    // The key can carry a wallet name. The message must be actionable without
    // echoing the base directory, which is an absolute path on the user's disk.
    const err = (() => {
      try {
        safePath(BASE, '../secrets');
        return null;
      } catch (e) {
        return e as Error;
      }
    })();

    expect(err).not.toBeNull();
    expect(err!.message).toBe('Path escapes base directory: ../secrets');
    expect(err!.message).not.toContain(BASE);
  });

  it('treats an empty key as the base directory itself', () => {
    // Documented here because it is surprising and currently unreachable in
    // practice: no caller passes an empty key. If one ever does, it gets a
    // directory where it asked for a file, rather than an error.
    expect(safePath(BASE, '')).toBe(BASE);
  });
});

describe('validatePathSegment', () => {
  // NOTE: this function is exported but has no callers — FilesystemStorageAdapter
  // relies on safePath alone. It is tested because it is public API of the
  // package, and because an untested unused guard is the kind of thing that
  // gets wired in later on the assumption that it works.

  it('rejects an empty or whitespace-only segment', () => {
    expect(() => validatePathSegment('')).toThrow('Path segment cannot be empty');
    expect(() => validatePathSegment('   ')).toThrow('Path segment cannot be empty');
  });

  it('rejects a traversal segment', () => {
    expect(() => validatePathSegment('..')).toThrow('Path segment contains traversal: ..');
    expect(() => validatePathSegment('a/../b')).toThrow('Path segment contains traversal: a/../b');
  });

  it('rejects an absolute segment in either separator style', () => {
    expect(() => validatePathSegment('/etc/passwd')).toThrow('Path segment is absolute: /etc/passwd');
    expect(() => validatePathSegment('\\windows\\system32')).toThrow('Path segment is absolute: \\windows\\system32');
  });

  it('rejects any segment containing "..", including a legitimate filename', () => {
    // Deliberately conservative: the check is a substring match, not a path-part
    // match, so `..hidden` is refused even though it traverses nothing. Pinned
    // as-is — for a traversal guard, over-rejecting is the safe direction, but
    // it means this function cannot be used for arbitrary user filenames.
    expect(() => validatePathSegment('..hidden')).toThrow('Path segment contains traversal');
    expect(() => validatePathSegment('report..2026')).toThrow('Path segment contains traversal');
  });

  it('accepts an ordinary segment, and a nested one', () => {
    // The doc comment says it rejects path separators; it does not. Nested
    // segments pass. Asserted so the comment and the behaviour cannot drift
    // further apart unnoticed.
    expect(() => validatePathSegment('alice.keystore')).not.toThrow();
    expect(() => validatePathSegment('wallets/alice.keystore')).not.toThrow();
  });
});

describe('FilesystemStorageAdapter keeps every key inside its base directory', () => {
  // A real directory with a file beside the base, so an adapter that stopped
  // routing keys through safePath would find something to read, overwrite,
  // delete or list instead of failing on a missing path.
  let root: string;
  let adapter: FilesystemStorageAdapter;
  const outside = () => join(root, 'outside.txt');

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'moth-safe-path-'));
    mkdirSync(join(root, 'base'));
    writeFileSync(outside(), 'not the wallet\'s');
    adapter = new FilesystemStorageAdapter(join(root, 'base'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('refuses to read, write or delete a key that escapes', async () => {
    await expect(adapter.read('../outside.txt')).rejects.toThrow('Path escapes base directory');
    await expect(adapter.write('../outside.txt', new Uint8Array([1]))).rejects.toThrow(
      'Path escapes base directory',
    );
    await expect(adapter.delete('../outside.txt')).rejects.toThrow('Path escapes base directory');
    expect(existsSync(outside())).toBe(true);
  });

  it('refuses to list a prefix that escapes', async () => {
    await expect(adapter.list('..')).rejects.toThrow('Path escapes base directory');
  });

  it('reports an escaping key as absent rather than throwing from exists', async () => {
    // exists() swallows every error, the containment one included. Pinned so a
    // caller that relies on it for a yes/no answer keeps getting one.
    expect(await adapter.exists('../outside.txt')).toBe(false);
  });
});
