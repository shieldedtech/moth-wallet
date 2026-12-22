// SPDX-FileCopyrightText: Copyright (C) Shielded Technologies
// SPDX-License-Identifier: Apache-2.0
//
// MIP-0042 network profiles, URL/definition validation, genesis-hash probing,
// and origin-scoped opaque profile IDs.
//
// Pure background module (WASM-free): built-in networks come from core's
// DEFAULT_NETWORKS, while user-added networks live in storage.local under
// `network.profiles` and the active custom selection under `network.activeProfile`.

import { browser, type Browser } from 'wxt/browser';
import {
  DEFAULT_NETWORKS,
  SUPPORTED_NETWORKS,
  isValidNetworkId,
  networkIndexerWsUrl,
  resolveProverConfig,
  serverProver,
  type NetworkConfig,
  type ProverConfig,
  type SubmissionTransport,
} from '@shieldedtech/moth-wallet/types/network';
import { connectorError } from '../connector/errors';
import { getSettings } from './settings';

export const PROFILES_KEY = 'network.profiles';
export const ACTIVE_PROFILE_KEY = 'network.activeProfile';
const PROFILE_IDS_KEY = 'network.profileIds';

const BUILT_IN_LABELS: Record<string, string> = {
  mainnet: 'Mainnet',
  devnet: 'Devnet',
  preview: 'Preview',
  preprod: 'Preprod',
  qanet: 'QA net',
  local: 'Local',
  undeployed: 'Undeployed',
};

const DEFINITION_KEYS = new Set([
  'name',
  'networkId',
  'indexerHttp',
  'indexerWs',
  'node',
  'submitUrl',
  'dust',
]);

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const GENESIS_QUERY = '{ block(offset: { height: 0 }) { hash } }';
const PROBE_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;

export interface ValidatedNetworkDefinition {
  readonly name: string;
  readonly networkId: string;
  readonly indexerHttp: string;
  readonly indexerWs: string;
  readonly transport: SubmissionTransport;
  readonly submissionUrl: string;
  readonly dust: boolean;
}

export interface SavedNetworkProfile extends ValidatedNetworkDefinition {
  readonly key: string;
  readonly genesisHash: string;
  readonly prover?: ProverConfig;
  readonly createdAt: number;
}

export interface NetworkProfile extends ValidatedNetworkDefinition {
  readonly key: string;
  readonly builtIn: boolean;
  readonly genesisHash?: string;
  readonly prover: ProverConfig;
}

interface IssuedProfileIdEntry {
  readonly origin: string;
  readonly profileKey: string;
}

type IssuedProfileIdMap = Record<string, IssuedProfileIdEntry>;

function sessionStore(): Browser.storage.StorageArea {
  return browser.storage.session as Browser.storage.StorageArea;
}

/**
 * Canonical URL key per MIP-0042: scheme, lowercase hostname, effective port,
 * and case-sensitive path ignoring at most one trailing slash and ignoring query.
 */
export function canonicalEndpointKey(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    const path = parsed.pathname.endsWith('/') ? parsed.pathname.slice(0, -1) : parsed.pathname;
    return `${parsed.protocol}//${parsed.host}${path}`;
  } catch {
    return null;
  }
}

export function sameEndpointUrl(left: string, right: string): boolean {
  const a = canonicalEndpointKey(left);
  return a !== null && a === canonicalEndpointKey(right);
}

function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

/**
 * Enforce MIP-0042 URL & destination policy before saving or contacting a URL.
 * Rejects invalid URLs, embedded credentials, fragments, wrong schemes, and
 * non-TLS URLs (except loopback hosts when local development is explicitly enabled).
 */
export function assertDestinationAllowed(
  raw: string,
  label: string,
  expectedScheme: 'http' | 'ws',
  allowLoopback: boolean,
): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw connectorError('InvalidRequest', `${label} must be a valid absolute URL`);
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw connectorError('InvalidRequest', `${label} must not contain embedded credentials`);
  }
  if (parsed.hash !== '') {
    throw connectorError('InvalidRequest', `${label} must not contain a fragment`);
  }
  const secure = expectedScheme === 'http' ? 'https:' : 'wss:';
  const plain = expectedScheme === 'http' ? 'http:' : 'ws:';
  if (parsed.protocol === secure) return parsed;
  if (parsed.protocol === plain && allowLoopback && isLoopbackHost(parsed.hostname)) return parsed;
  throw connectorError(
    'InvalidRequest',
    `${label} must use ${secure.slice(0, -1).toUpperCase()}${allowLoopback ? ' (or loopback for local development)' : ''}`,
  );
}

/** Validate a MIP-0042 NetworkDefinition; throws InvalidRequest on any violation. */
export function validateNetworkDefinition(
  input: unknown,
  options: { allowLoopback?: boolean } = {},
): ValidatedNetworkDefinition {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw connectorError('InvalidRequest', 'Network definition must be an object');
  }
  const record = input as Record<string, unknown>;
  const unknown = Object.keys(record).filter((k) => !DEFINITION_KEYS.has(k));
  if (unknown.length > 0) {
    throw connectorError('InvalidRequest', `Unknown network definition field(s): ${unknown.join(', ')}`);
  }

  if (typeof record.name !== 'string') {
    throw connectorError('InvalidRequest', 'name must be a string');
  }
  const name = record.name.trim();
  if (name.length < 1 || name.length > 32) {
    throw connectorError('InvalidRequest', 'name must be 1 to 32 UTF-16 code units');
  }

  if (typeof record.networkId !== 'string' || !isValidNetworkId(record.networkId)) {
    throw connectorError('InvalidRequest', 'networkId must be "mainnet" or a valid Bech32m network segment');
  }

  if (typeof record.indexerHttp !== 'string') {
    throw connectorError('InvalidRequest', 'indexerHttp must be a string');
  }
  if (typeof record.indexerWs !== 'string') {
    throw connectorError('InvalidRequest', 'indexerWs must be a string');
  }

  const hasNode = 'node' in record && record.node !== undefined;
  const hasSubmitUrl = 'submitUrl' in record && record.submitUrl !== undefined;
  if (hasNode === hasSubmitUrl) {
    throw connectorError('InvalidRequest', 'Exactly one of node or submitUrl must be provided');
  }
  const transport: SubmissionTransport = hasSubmitUrl ? 'http' : 'node';
  const submissionRaw = hasSubmitUrl ? record.submitUrl : record.node;
  if (typeof submissionRaw !== 'string') {
    throw connectorError('InvalidRequest', `${hasSubmitUrl ? 'submitUrl' : 'node'} must be a string`);
  }

  if (record.dust !== undefined && typeof record.dust !== 'boolean') {
    throw connectorError('InvalidRequest', 'dust must be a boolean');
  }

  const allowLoopback = options.allowLoopback === true;
  assertDestinationAllowed(record.indexerHttp, 'indexerHttp', 'http', allowLoopback);
  assertDestinationAllowed(record.indexerWs, 'indexerWs', 'ws', allowLoopback);
  assertDestinationAllowed(
    submissionRaw,
    hasSubmitUrl ? 'submitUrl' : 'node',
    hasSubmitUrl ? 'http' : 'ws',
    allowLoopback,
  );

  return {
    name,
    networkId: record.networkId,
    indexerHttp: record.indexerHttp,
    indexerWs: record.indexerWs,
    transport,
    submissionUrl: submissionRaw,
    dust: record.dust !== false,
  };
}

/**
 * Query the HTTP indexer for the height-0 block hash (MIP-0042).
 * Enforces destination policy before every request and before following redirects,
 * omits credentials/cookies, and requires a 64-hex-digit hash.
 */
export async function probeGenesisHash(
  indexerHttp: string,
  options: { allowLoopback?: boolean; fetchImpl?: typeof fetch } = {},
): Promise<string> {
  const allowLoopback = options.allowLoopback === true;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  let currentUrl = assertDestinationAllowed(indexerHttp, 'indexerHttp', 'http', allowLoopback).toString();
  let response: Response | null = null;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
    try {
      response = await fetchImpl(currentUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: GENESIS_QUERY }),
        credentials: 'omit',
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch {
      throw connectorError('InvalidRequest', 'Indexer could not be reached to verify the first block');
    } finally {
      clearTimeout(timer);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers?.get?.('location');
      if (!location || hop === MAX_REDIRECTS) {
        throw connectorError('InvalidRequest', 'Indexer redirect could not be followed');
      }
      const next = new URL(location, currentUrl).toString();
      currentUrl = assertDestinationAllowed(next, 'indexerHttp', 'http', allowLoopback).toString();
      continue;
    }
    break;
  }

  if (!response || !response.ok) {
    throw connectorError('InvalidRequest', `Indexer returned HTTP ${response?.status ?? 'error'} for first block`);
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch {
    throw connectorError('InvalidRequest', 'Indexer returned invalid JSON for first block');
  }
  const data = (json as { data?: { block?: { hash?: unknown } | null }; errors?: unknown[] } | null)?.data;
  const errors = (json as { errors?: unknown[] } | null)?.errors;
  if (Array.isArray(errors) && errors.length > 0) {
    throw connectorError('InvalidRequest', 'Indexer returned a GraphQL error for first block');
  }
  const hash = data?.block?.hash;
  if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/i.test(hash)) {
    throw connectorError('InvalidRequest', 'Indexer returned no valid 64-hex first-block hash');
  }
  return hash.toLowerCase();
}

// ---------------------------------------------------------------------------
// Storage (custom profiles + active selection + origin-scoped profileIds)
// ---------------------------------------------------------------------------

let profileMutationChain: Promise<unknown> = Promise.resolve();

function serializeProfileMutation<T>(fn: () => Promise<T>): Promise<T> {
  const run = profileMutationChain.then(fn, fn);
  profileMutationChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export async function listCustomProfiles(): Promise<Record<string, SavedNetworkProfile>> {
  const stored = await browser.storage.local.get(PROFILES_KEY);
  const raw = stored[PROFILES_KEY];
  if (!raw || typeof raw !== 'object') return {};
  return raw as Record<string, SavedNetworkProfile>;
}

async function saveCustomProfiles(profiles: Record<string, SavedNetworkProfile>): Promise<void> {
  await browser.storage.local.set({ [PROFILES_KEY]: profiles });
}

export async function getCustomProfile(key: string): Promise<SavedNetworkProfile | null> {
  const all = await listCustomProfiles();
  return Object.hasOwn(all, key) ? all[key]! : null;
}

export async function getActiveCustomProfileKey(): Promise<string | null> {
  const stored = await browser.storage.local.get(ACTIVE_PROFILE_KEY);
  const key = stored[ACTIVE_PROFILE_KEY];
  return typeof key === 'string' && key !== '' ? key : null;
}

export async function setActiveCustomProfileKey(key: string | null): Promise<void> {
  if (key === null) {
    await browser.storage.local.remove(ACTIVE_PROFILE_KEY);
  } else {
    await browser.storage.local.set({ [ACTIVE_PROFILE_KEY]: key });
  }
}

function toWsUrl(url: string): string {
  return url.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:');
}

export function builtInProfile(
  id: string,
  customEndpoints: { nodeUrl: string; indexerUrl: string; prover: ProverConfig } | null = null,
): NetworkProfile {
  const preset = DEFAULT_NETWORKS[id] ?? {
    id,
    nodeUrl: 'ws://localhost:9944',
    indexerUrl: 'http://localhost:8088/api/v4/graphql',
    prover: serverProver(),
  };
  const nodeUrl = customEndpoints?.nodeUrl ?? preset.nodeUrl;
  const indexerHttp = customEndpoints?.indexerUrl ?? preset.indexerUrl;
  const prover = customEndpoints?.prover ?? resolveProverConfig(preset);
  return {
    key: id,
    builtIn: true,
    name: BUILT_IN_LABELS[id] ?? id,
    networkId: id,
    indexerHttp,
    indexerWs: networkIndexerWsUrl({ indexerUrl: indexerHttp }),
    transport: 'node',
    // Built-in presets store https:// RPC URLs; normalize to ws(s):// so
    // MIP-0042 addNetwork/endpoint lookups with wss:// match built-in profiles.
    submissionUrl: toWsUrl(nodeUrl),
    dust: true,
    prover,
  };
}

export function savedProfileToNetworkConfig(saved: SavedNetworkProfile): NetworkConfig {
  return {
    id: saved.networkId,
    nodeUrl: saved.submissionUrl,
    indexerUrl: saved.indexerHttp,
    indexerWsUrl: saved.indexerWs,
    submissionTransport: saved.transport,
    dust: saved.dust,
    storageKey: saved.key,
    genesisHash: saved.genesisHash,
    prover: saved.prover ?? { type: 'wasm' },
  };
}

function toProfile(saved: SavedNetworkProfile): NetworkProfile {
  return {
    ...saved,
    builtIn: false,
    prover: saved.prover ?? { type: 'wasm' },
  };
}

export function profileToNetworkConfig(profile: NetworkProfile): NetworkConfig {
  if (!profile.builtIn) {
    return {
      id: profile.networkId,
      nodeUrl: profile.submissionUrl,
      indexerUrl: profile.indexerHttp,
      indexerWsUrl: profile.indexerWs,
      submissionTransport: profile.transport,
      dust: profile.dust,
      storageKey: profile.key,
      ...(profile.genesisHash ? { genesisHash: profile.genesisHash } : {}),
      prover: profile.prover,
    };
  }
  const preset = DEFAULT_NETWORKS[profile.key];
  return {
    id: profile.networkId,
    nodeUrl: preset && toWsUrl(preset.nodeUrl) === profile.submissionUrl ? preset.nodeUrl : profile.submissionUrl,
    indexerUrl: profile.indexerHttp,
    prover: profile.prover,
  };
}

/** All saved profiles: built-in networks first, then user-added profiles. */
export async function listAllProfiles(): Promise<NetworkProfile[]> {
  const [settings, custom] = await Promise.all([getSettings(), listCustomProfiles()]);
  const builtIns = SUPPORTED_NETWORKS.map((id) =>
    builtInProfile(id, id === settings.network ? settings.customEndpoints : null),
  );
  const added = Object.values(custom).map(toProfile);
  return [...builtIns, ...added];
}

/** The currently selected profile (custom if active and present, else built-in). */
export async function getActiveProfile(): Promise<NetworkProfile> {
  const [settings, activeKey, custom] = await Promise.all([
    getSettings(),
    getActiveCustomProfileKey(),
    listCustomProfiles(),
  ]);
  if (activeKey && Object.hasOwn(custom, activeKey)) {
    return toProfile(custom[activeKey]!);
  }
  return builtInProfile(settings.network, settings.customEndpoints);
}

/** Whether a profile matches a validated definition per MIP-0042 lookup rules. */
export function profileMatchesDefinition(
  profile: NetworkProfile,
  def: ValidatedNetworkDefinition,
): boolean {
  return (
    profile.networkId === def.networkId &&
    profile.transport === def.transport &&
    sameEndpointUrl(profile.indexerHttp, def.indexerHttp) &&
    sameEndpointUrl(profile.indexerWs, def.indexerWs) &&
    sameEndpointUrl(profile.submissionUrl, def.submissionUrl)
  );
}

export async function findMatchingProfile(
  def: ValidatedNetworkDefinition,
): Promise<NetworkProfile | null> {
  const profiles = await listAllProfiles();
  return profiles.find((p) => profileMatchesDefinition(p, def)) ?? null;
}

/**
 * Atomically persist a newly approved profile once. Concurrent calls for the
 * same definition create a single profile: the first returns `added`, and any
 * subsequent caller returns `exists` with that profile.
 */
export function saveCustomProfileOnce(
  def: ValidatedNetworkDefinition,
  genesisHash: string,
): Promise<{ status: 'added' | 'exists'; profile: NetworkProfile }> {
  return serializeProfileMutation(async () => {
    const existing = await findMatchingProfile(def);
    if (existing) return { status: 'exists', profile: existing };

    const all = await listCustomProfiles();
    const key = `profile-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const saved: SavedNetworkProfile = {
      ...def,
      key,
      genesisHash: genesisHash.toLowerCase(),
      prover: { type: 'wasm' },
      createdAt: Date.now(),
    };
    await saveCustomProfiles({ ...all, [key]: saved });
    return { status: 'added', profile: toProfile(saved) };
  });
}

/** Remove a saved custom profile and invalidate every profileId issued for it. */
export function removeCustomProfile(key: string): Promise<boolean> {
  return serializeProfileMutation(async () => {
    const all = await listCustomProfiles();
    if (!Object.hasOwn(all, key)) return false;
    const { [key]: _removed, ...rest } = all;
    await saveCustomProfiles(rest);
    await invalidateProfileIds(key);
    if ((await getActiveCustomProfileKey()) === key) {
      await setActiveCustomProfileKey(null);
    }
    return true;
  });
}

// ---------------------------------------------------------------------------
// Origin-scoped opaque profileIds (MIP-0042)
// ---------------------------------------------------------------------------

async function loadProfileIds(): Promise<IssuedProfileIdMap> {
  const stored = await sessionStore().get(PROFILE_IDS_KEY);
  const raw = stored[PROFILE_IDS_KEY];
  return raw && typeof raw === 'object' ? (raw as IssuedProfileIdMap) : {};
}

async function saveProfileIds(map: IssuedProfileIdMap): Promise<void> {
  await sessionStore().set({ [PROFILE_IDS_KEY]: map });
}

/** Issue (or return existing) opaque origin-scoped profileId for (origin, profileKey). */
export function issueProfileId(origin: string, profileKey: string): Promise<string> {
  return serializeProfileMutation(async () => {
    const map = await loadProfileIds();
    for (const [id, entry] of Object.entries(map)) {
      if (entry.origin === origin && entry.profileKey === profileKey) return id;
    }
    const id = crypto.randomUUID();
    await saveProfileIds({ ...map, [id]: { origin, profileKey } });
    return id;
  });
}

/** Resolve an origin-scoped profileId to a live saved profile, or null if invalid/foreign/stale. */
export async function resolveProfileId(
  origin: string,
  profileId: string,
): Promise<NetworkProfile | null> {
  const map = await loadProfileIds();
  const entry = Object.hasOwn(map, profileId) ? map[profileId] : undefined;
  if (!entry || entry.origin !== origin) return null;
  const profiles = await listAllProfiles();
  return profiles.find((p) => p.key === entry.profileKey) ?? null;
}

/** Invalidate all issued profileIds pointing at `profileKey`. */
export async function invalidateProfileIds(profileKey: string): Promise<void> {
  const map = await loadProfileIds();
  let changed = false;
  const next: IssuedProfileIdMap = {};
  for (const [id, entry] of Object.entries(map)) {
    if (entry.profileKey === profileKey) {
      changed = true;
    } else {
      next[id] = entry;
    }
  }
  if (changed) await saveProfileIds(next);
}
