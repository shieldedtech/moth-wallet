import { browser } from 'wxt/browser';
// Import from core's pure network-config subpath, NOT the moth-browser barrel:
// the barrel drags in the ledger WASM (top-level await), which cannot exist in
// the service worker's module graph. See lib/offscreen for where WASM lives.
import {
  canonicalNetworkId,
  DEFAULT_NETWORKS,
  isProverConfig,
  proverConfigsEqual,
  resolveProverConfig,
  serverProver,
  type NetworkConfig,
} from '@shieldedtech/moth-wallet/types/network';
import { isCardanoApiUrlAllowed } from '@shieldedtech/moth-wallet/cardano/network';
import type { ExtensionSettings, NetworkEndpoints, NodeAuthHeader } from '../messaging/protocol';
import {
  ACTIVE_PROFILE_KEY,
  PROFILES_KEY,
  savedProfileToNetworkConfig,
  type SavedNetworkProfile,
} from './network-profiles';

const SETTINGS_KEY = 'settings';

export const DEFAULT_SETTINGS: ExtensionSettings = {
  // NOT mainnet. This wallet is unaudited, unsupported and for development, so a
  // fresh install must not land on a network carrying real value. Preprod is the
  // default because it is the network with a bundled pre-seed reference, so a new
  // account syncs in seconds rather than an hour. Existing installs keep whatever
  // they saved — only new ones see this.
  network: 'preprod',
  customEndpoints: null,
  // A real timeout by default. "Never lock" (null) is an explicit opt-in: it also
  // keeps an unlocked wallet syncing, connected to the indexer, with no window open.
  autoLockMinutes: 60,
  // Send-to-name is opt-in: no resolver configured until the user sets one.
  nameResolverUrl: null,
  // Opt-in: warming costs a full chain walk in the background (~71 min on
  // preprod). Never start that without the user asking for it.
  preseedWarming: false,
  // Diagnostic detail is opt-in; the plain warning it augments is not.
  developerMode: false,
  // Cardano follows the Midnight network, always. It does nothing at all
  // until the user supplies a Blockfrost project id.
  blockfrostProjectId: null,
  blockfrostProjectIds: {},
  blockfrostUrls: {},
  blockfrostUrl: null,
  cnightPolicyId: null,
  cnightAssetName: null,
};

/** A per-Cardano-network map, dropping unknown networks and unusable values. */
function parsePerCardanoNetwork(
  value: unknown,
  parse: (entry: unknown) => string | null,
): Record<string, string> {
  if (!value || typeof value !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [network, entry] of Object.entries(value as Record<string, unknown>)) {
    const parsed = parse(entry);
    if (parsed && ['Mainnet', 'Preprod', 'Preview'].includes(network)) out[network] = parsed;
  }
  return out;
}

/**
 * A Blockfrost-compatible base URL, or null. Rejected here so a typo falls
 * back to the default endpoint: a stored URL that core refuses would make
 * every Cardano read throw.
 */
function parseBlockfrostUrl(value: unknown): string | null {
  const text = parseOptionalText(value);
  if (!text) return null;
  const url = text.replace(/\/+$/, '');
  return isCardanoApiUrlAllowed(url) ? url : null;
}

/**
 * Where Cardano reads go for one Cardano network, and the credential sent
 * there. The per-network values win; the legacy single ones are the fallback.
 */
export function blockfrostEndpointFor(
  settings: Pick<
    ExtensionSettings,
    'blockfrostUrls' | 'blockfrostUrl' | 'blockfrostProjectIds' | 'blockfrostProjectId'
  >,
  cardanoNetwork: string,
): { url: string | null; projectId: string | null } {
  return {
    url: settings.blockfrostUrls[cardanoNetwork] ?? settings.blockfrostUrl,
    projectId: settings.blockfrostProjectIds[cardanoNetwork] ?? settings.blockfrostProjectId,
  };
}

/** Trim to a non-empty string, or null. Used for every optional Cardano field. */
function parseOptionalText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** Accept a stored name-resolver base URL. Must be an http(s) URL; anything
 *  else (including empty) disables send-to-name. Trailing slash trimmed. */
function parseResolverUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const url = value.trim().replace(/\/+$/, '');
  return /^https?:\/\/\S+$/.test(url) ? url : null;
}

/** Accept a stored node auth header. A blank name or value means "none" — the
 *  header is dropped entirely rather than sent empty, which some gateways treat
 *  differently from absent. Header names are restricted to the RFC 7230 token
 *  characters so a malformed one cannot smuggle a second header. */
export function parseNodeAuthHeader(value: unknown): NodeAuthHeader | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as Partial<NodeAuthHeader>;
  if (typeof candidate.name !== 'string' || typeof candidate.value !== 'string') return undefined;
  const name = candidate.name.trim();
  const headerValue = candidate.value.trim();
  if (name === '' || headerValue === '') return undefined;
  if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(name)) return undefined;
  // No CR/LF in the value, for the same reason.
  if (/[\r\n]/.test(headerValue)) return undefined;
  return { name, value: headerValue };
}

function parseEndpoints(value: unknown): NetworkEndpoints | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<NetworkEndpoints> & { proofServerUrl?: unknown };
  if (typeof candidate.nodeUrl !== 'string' || typeof candidate.indexerUrl !== 'string') return null;
  const nodeAuthHeader = parseNodeAuthHeader(candidate.nodeAuthHeader);
  if (isProverConfig(candidate.prover)) {
    return {
      nodeUrl: candidate.nodeUrl,
      indexerUrl: candidate.indexerUrl,
      prover: candidate.prover,
      ...(nodeAuthHeader ? { nodeAuthHeader } : {}),
    };
  }
  // Migrate settings written before prover modalities were introduced.
  if (typeof candidate.proofServerUrl === 'string') {
    return {
      nodeUrl: candidate.nodeUrl,
      indexerUrl: candidate.indexerUrl,
      prover: serverProver(candidate.proofServerUrl),
      ...(nodeAuthHeader ? { nodeAuthHeader } : {}),
    };
  }
  return null;
}

/** Accept a stored auto-lock value, tolerating legacy/absent settings.
 *  `null` is a valid, deliberate value ("Never lock"); `undefined` → default. */
function parseAutoLock(value: unknown): number | null {
  if (value === null) return null;
  return typeof value === 'number' && value > 0 ? value : DEFAULT_SETTINGS.autoLockMinutes;
}

export async function getSettings(): Promise<ExtensionSettings> {
  const stored = await browser.storage.local.get(SETTINGS_KEY);
  const saved = stored[SETTINGS_KEY] as Partial<ExtensionSettings> | undefined;
  const customEndpoints = parseEndpoints(saved?.customEndpoints);
  return {
    // Canonicalised on read: a selection saved under a network id that has since
    // been renamed would otherwise match no preset and fall through to the
    // localhost guess below.
    network: canonicalNetworkId(saved?.network ?? DEFAULT_SETTINGS.network),
    customEndpoints,
    autoLockMinutes: 'autoLockMinutes' in (saved ?? {}) ? parseAutoLock(saved?.autoLockMinutes) : DEFAULT_SETTINGS.autoLockMinutes,
    nameResolverUrl: parseResolverUrl(saved?.nameResolverUrl),
    preseedWarming: saved?.preseedWarming === true,
    developerMode: saved?.developerMode === true,
    blockfrostProjectId: parseOptionalText(saved?.blockfrostProjectId),
    blockfrostProjectIds: parsePerCardanoNetwork(saved?.blockfrostProjectIds, parseOptionalText),
    blockfrostUrls: parsePerCardanoNetwork(saved?.blockfrostUrls, parseBlockfrostUrl),
    blockfrostUrl: parseBlockfrostUrl(saved?.blockfrostUrl),
    cnightPolicyId: parseOptionalText(saved?.cnightPolicyId),
    cnightAssetName:
      // Distinct from the others: the testnet cNIGHT token has an EMPTY asset
      // name, so '' is a meaningful override and only `undefined` means unset.
      typeof saved?.cnightAssetName === 'string' ? saved.cnightAssetName.trim() : null,
  };
}


export async function updateSettings(patch: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
  const current = await getSettings();
  const stored = await browser.storage.local.get(SETTINGS_KEY);
  // Only what a caller actually set is persisted. Writing the whole resolved
  // object baked today's defaults into storage, so no default could move again.
  const next = { ...(stored[SETTINGS_KEY] as Partial<ExtensionSettings> | undefined), ...patch };
  // Endpoint overrides belong to one named network. Callers that change only
  // the id must never carry the previous network's URLs across implicitly.
  if (patch.network && patch.network !== current.network && !('customEndpoints' in patch)) {
    next.customEndpoints = null;
  }
  await browser.storage.local.set({ [SETTINGS_KEY]: next });
  return getSettings();
}

/**
 * Resolve endpoints for a network. When `networkId` is omitted and a custom
 * MIP-0042 profile is active, returns that profile's full NetworkConfig.
 * Otherwise resolves built-in presets with any saved endpoint overrides for
 * the selected built-in network.
 */
export async function getNetworkConfig(networkId?: string): Promise<NetworkConfig> {
  if (networkId === undefined) {
    const stored = await browser.storage.local.get([ACTIVE_PROFILE_KEY, PROFILES_KEY]);
    const activeKey = stored[ACTIVE_PROFILE_KEY];
    const profiles = stored[PROFILES_KEY] as Record<string, SavedNetworkProfile> | undefined;
    if (typeof activeKey === 'string' && profiles && Object.hasOwn(profiles, activeKey)) {
      return savedProfileToNetworkConfig(profiles[activeKey]!);
    }
  }

  const { network: settingsNetwork, customEndpoints } = await getSettings();
  const network = networkId ?? settingsNetwork;
  const base = DEFAULT_NETWORKS[network] ?? {
    id: network,
    nodeUrl: 'ws://localhost:9944',
    // The GraphQL path is part of the endpoint, not decoration: the indexer
    // client posts queries to it, and the bare origin is not a GraphQL endpoint.
    indexerUrl: 'http://localhost:8088/api/v4/graphql',
    prover: serverProver(),
  };
  if (!customEndpoints || network !== settingsNetwork) return base;
  return {
    id: base.id,
    ...(customEndpoints.nodeAuthHeader ? { nodeAuthHeader: customEndpoints.nodeAuthHeader } : {}),
    nodeUrl: customEndpoints.nodeUrl,
    indexerUrl: customEndpoints.indexerUrl,
    prover: customEndpoints.prover,
  };
}

/** Store null when the edited fields still match the named preset. */
export function endpointOverridesFor(network: string, endpoints: NetworkEndpoints): NetworkEndpoints | null {
  const preset = DEFAULT_NETWORKS[network];
  const nodeAuthHeader = parseNodeAuthHeader(endpoints.nodeAuthHeader);
  const normalized = {
    nodeUrl: endpoints.nodeUrl.trim(),
    indexerUrl: endpoints.indexerUrl.trim(),
    prover: endpoints.prover.type === 'server'
      ? serverProver(endpoints.prover.url.trim())
      : endpoints.prover,
    ...(nodeAuthHeader ? { nodeAuthHeader } : {}),
  };
  // An auth header is itself an override. Without this clause a header set
  // against otherwise-default URLs collapses to null and is silently discarded
  // on save — which is the common case, since the endpoint needing the header
  // is the preset one.
  if (
    preset &&
    !nodeAuthHeader &&
    normalized.nodeUrl === preset.nodeUrl &&
    normalized.indexerUrl === preset.indexerUrl &&
    proverConfigsEqual(normalized.prover, resolveProverConfig(preset))
  ) {
    return null;
  }
  return normalized;
}
