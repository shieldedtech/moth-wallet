import type { StorageAdapter } from '../storage/adapter.js';
import {
  CardanoApiUrlRefusedError,
  CardanoNetworkUnavailableError,
  cardanoNetworkFor,
  resolveCardanoNetwork,
  type CardanoNetworkConfig,
  type CardanoNetworkOverrides,
} from './network.js';

/**
 * Storage key for a network's Blockfrost project id.
 *
 * Per network, because a Blockfrost project id is issued for one network and
 * rejected by the others — a preview key against the preprod endpoint is a
 * 403, not a fallback. A single shared key meant switching networks silently
 * carried the wrong credential.
 */
export function blockfrostProjectIdKey(cardanoNetwork: string): string {
  return `blockfrost-project-id-${cardanoNetwork.toLowerCase()}`;
}

/** Environment variable holding a network's Blockfrost project id. */
export function blockfrostProjectIdEnv(cardanoNetwork: string): string {
  return `MOTH_BLOCKFROST_PROJECT_ID_${cardanoNetwork.toUpperCase()}`;
}

/**
 * Storage key for a network's Cardano API URL.
 *
 * Per network for the same reason as the project id: every provider serves
 * each Cardano network at its own URL, so one shared URL is wrong for every
 * network but one.
 */
export function blockfrostUrlKey(cardanoNetwork: string): string {
  return `blockfrost-url-${cardanoNetwork.toLowerCase()}`;
}

/** Environment variable holding a network's Cardano API URL. */
export function blockfrostUrlEnv(cardanoNetwork: string): string {
  return `MOTH_BLOCKFROST_URL_${cardanoNetwork.toUpperCase()}`;
}

/** Where a Cardano setting's effective value came from. */
export type CardanoSettingSource =
  | { readonly kind: 'flag' }
  | { readonly kind: 'env'; readonly name: string }
  | { readonly kind: 'config'; readonly key: string }
  | { readonly kind: 'default' };

/** The resolved config, plus where its API URL and key came from. */
export interface CardanoSettings {
  readonly config: CardanoNetworkConfig;
  readonly sources: {
    readonly blockfrostUrl: CardanoSettingSource;
    /** Null when no key is set anywhere. */
    readonly blockfrostProjectId: CardanoSettingSource | null;
  };
}

/**
 * Precedence for every Cardano setting: explicit override (a CLI flag), then
 * environment, then stored config, then the deployment default for whichever
 * Cardano network pairs with the Midnight one.
 *
 * Shared by the CLI, the TUI and `daemon serve` so a `moth config set` is
 * honoured identically wherever the transaction is actually built — three
 * copies of this ladder would drift, and the symptom would be a registration
 * against the wrong policy id.
 */
export async function loadCardanoConfig(
  storage: Pick<StorageAdapter, 'read'>,
  midnightNetworkId: string,
  overrides: CardanoNetworkOverrides = {},
): Promise<CardanoNetworkConfig> {
  return (await loadCardanoSettings(storage, midnightNetworkId, overrides)).config;
}

/**
 * {@link loadCardanoConfig}, also saying where the API URL and key came from,
 * so a settings screen can show what is in effect and why an edit there may
 * not take: an environment variable outranks anything saved.
 */
export async function loadCardanoSettings(
  storage: Pick<StorageAdapter, 'read'>,
  midnightNetworkId: string,
  overrides: CardanoNetworkOverrides = {},
): Promise<CardanoSettings> {
  const decoder = new TextDecoder();
  const persisted = async (key: string): Promise<string | undefined> => {
    try {
      const data = await storage.read(`config/${key}`);
      return data ? decoder.decode(data) : undefined;
    } catch {
      return undefined;
    }
  };

  type Step = { source: CardanoSettingSource; read: () => Promise<string | undefined> | string | undefined };
  const env = (name: string): Step => ({ source: { kind: 'env', name }, read: () => process.env[name] });
  const stored = (key: string): Step => ({ source: { kind: 'config', key }, read: () => persisted(key) });
  const first = async (steps: Step[]): Promise<{ value: string; source: CardanoSettingSource } | null> => {
    for (const step of steps) {
      const value = await step.read();
      if (value) return { value, source: step.source };
    }
    return null;
  };

  // No cardano-network override, by design: the pairing is derived from the
  // Midnight network. See cardanoNetworkFor.
  // Needed before resolution: the URL and project id are looked up by Cardano
  // network. Null here means this Midnight network has no counterpart, and
  // resolveCardanoNetwork is what reports that.
  const cardanoNetwork = cardanoNetworkFor(midnightNetworkId) ?? '';

  // Looked up per network first, for both. The unsuffixed key and env var are
  // kept as a fallback so a single-network setup made before the split keeps
  // working.
  const url = await first([
    { source: { kind: 'flag' }, read: () => overrides.blockfrostUrl },
    env(blockfrostUrlEnv(cardanoNetwork)),
    stored(blockfrostUrlKey(cardanoNetwork)),
    env('MOTH_BLOCKFROST_URL'),
    stored('blockfrost-url'),
  ]);
  // Not overridable by flag anywhere: a credential passed as a flag is
  // readable from the process list by any other user on the machine.
  const projectId = await first([
    env(blockfrostProjectIdEnv(cardanoNetwork)),
    stored(blockfrostProjectIdKey(cardanoNetwork)),
    env('MOTH_BLOCKFROST_PROJECT_ID'),
    stored('blockfrost-project-id'),
  ]);

  const config = resolveCardanoNetwork(midnightNetworkId, {
    blockfrostUrl: url?.value,
    blockfrostProjectId: projectId?.value,
    cnightPolicyId: overrides.cnightPolicyId ?? (await persisted('cnight-policy-id')),
    cnightAssetName: overrides.cnightAssetName ?? (await persisted('cnight-asset-name')),
  });
  return {
    config,
    sources: {
      blockfrostUrl: url?.source ?? { kind: 'default' },
      blockfrostProjectId: projectId?.source ?? null,
    },
  };
}

/**
 * The Cardano config, or why Cardano is off: the Midnight network has no
 * Cardano pair, or the configured API URL breaks the https rule. Either way
 * the caller carries on without Cardano; any other failure is thrown.
 */
export async function loadCardanoConfigOrReason(
  storage: Pick<StorageAdapter, 'read'>,
  midnightNetworkId: string,
): Promise<{ config: CardanoNetworkConfig } | { config: null; unavailable: string }> {
  try {
    return { config: await loadCardanoConfig(storage, midnightNetworkId) };
  } catch (err) {
    if (err instanceof CardanoNetworkUnavailableError) {
      return { config: null, unavailable: `${midnightNetworkId} has no Cardano network` };
    }
    if (err instanceof CardanoApiUrlRefusedError) return { config: null, unavailable: err.message };
    throw err;
  }
}
