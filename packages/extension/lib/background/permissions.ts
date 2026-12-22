// Per-origin, per-profile dApp connection grants, persisted in storage.local.
//
// MIP-0042 scopes grants to the profile: a connection grant on one L2 or
// network gives the site no rights on another. Legacy grants stored under
// `permissions.origins` are migrated lazily into their `networkId` bucket.

import { browser } from 'wxt/browser';

const LEGACY_PERMISSIONS_KEY = 'permissions.origins';
const PROFILE_PERMISSIONS_KEY = 'permissions.byProfile';

export interface OriginGrant {
  networkId: string;
  grantedAt: number;
  /** Profile key this grant belongs to (equals networkId for built-in networks). */
  profileKey?: string;
}

type GrantsByOrigin = Record<string, OriginGrant>;
type GrantsByProfile = Record<string, GrantsByOrigin>;

async function loadByProfile(): Promise<GrantsByProfile> {
  const stored = await browser.storage.local.get([PROFILE_PERMISSIONS_KEY, LEGACY_PERMISSIONS_KEY]);
  const byProfile = (stored[PROFILE_PERMISSIONS_KEY] as GrantsByProfile | undefined) ?? {};
  const legacy = stored[LEGACY_PERMISSIONS_KEY] as GrantsByOrigin | undefined;
  if (!legacy || Object.keys(legacy).length === 0) return byProfile;

  // Merge legacy flat grants into their networkId profile bucket once.
  const merged: GrantsByProfile = {};
  for (const [pk, origins] of Object.entries(byProfile)) merged[pk] = { ...origins };
  for (const [origin, entry] of Object.entries(legacy)) {
    const pk = entry.profileKey ?? entry.networkId;
    merged[pk] ??= {};
    merged[pk]![origin] ??= { ...entry, profileKey: pk };
  }
  await browser.storage.local.set({ [PROFILE_PERMISSIONS_KEY]: merged });
  await browser.storage.local.remove(LEGACY_PERMISSIONS_KEY);
  return merged;
}

async function saveByProfile(grants: GrantsByProfile): Promise<void> {
  await browser.storage.local.set({ [PROFILE_PERMISSIONS_KEY]: grants });
}

/**
 * Whether `origin` is granted. When `profileKey` is supplied, checks ONLY that
 * profile (MIP-0042 profile scoping); when omitted, checks any profile.
 */
export async function isAllowed(origin: string, profileKey?: string): Promise<boolean> {
  const byProfile = await loadByProfile();
  if (profileKey !== undefined) {
    return Object.hasOwn(byProfile, profileKey) && Object.hasOwn(byProfile[profileKey]!, origin);
  }
  return Object.values(byProfile).some((origins) => Object.hasOwn(origins, origin));
}

export async function grant(
  origin: string,
  networkId: string,
  now: number = Date.now(),
  profileKey: string = networkId,
): Promise<void> {
  const byProfile = await loadByProfile();
  const bucket = { ...(byProfile[profileKey] ?? {}) };
  bucket[origin] = { networkId, grantedAt: now, ...(profileKey !== networkId ? { profileKey } : {}) };
  await saveByProfile({ ...byProfile, [profileKey]: bucket });
}

/** Revoke `origin` on a specific profile, or across all profiles if omitted. */
export async function revoke(origin: string, profileKey?: string): Promise<void> {
  const byProfile = await loadByProfile();
  const next: GrantsByProfile = {};
  for (const [pk, origins] of Object.entries(byProfile)) {
    if (profileKey !== undefined && pk !== profileKey) {
      next[pk] = origins;
      continue;
    }
    const { [origin]: _removed, ...rest } = origins;
    if (Object.keys(rest).length > 0) next[pk] = rest;
  }
  await saveByProfile(next);
}

/** Drop every grant belonging to a removed profile. */
export async function revokeProfile(profileKey: string): Promise<void> {
  const byProfile = await loadByProfile();
  if (!Object.hasOwn(byProfile, profileKey)) return;
  const { [profileKey]: _removed, ...rest } = byProfile;
  await saveByProfile(rest);
}

export async function listAll(): Promise<Record<string, OriginGrant>> {
  const byProfile = await loadByProfile();
  const flat: Record<string, OriginGrant> = {};
  for (const origins of Object.values(byProfile)) {
    for (const [origin, entry] of Object.entries(origins)) {
      if (!flat[origin] || entry.grantedAt > flat[origin]!.grantedAt) {
        flat[origin] = entry;
      }
    }
  }
  return flat;
}
