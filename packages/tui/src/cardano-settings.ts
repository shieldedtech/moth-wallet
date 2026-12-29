import type { CardanoSettings, CardanoSettingSource } from '@shieldedtech/moth-wallet/cardano/config';
import { cardanoApiWarnings, cardanoNetworkFor } from '@shieldedtech/moth-wallet/cardano/network';

/**
 * Cardano settings as the Network screen needs to render them.
 *
 * `blockfrostProjectIdSet` and not the id itself: it is a credential, and the
 * screen never has a reason to show it back. Setting a new one replaces it.
 */
export interface CardanoSettingsView {
  /**
   * The Cardano network this Midnight network pairs with, or null when it has
   * none (devnet, qanet, undeployed). Derived, never chosen.
   */
  readonly effectiveNetwork: string | null;
  /** The API URL in effect, or null when the config could not be resolved. */
  readonly blockfrostUrl: string | null;
  /** Where the URL came from, in words: "default", "saved for Mainnet", ... */
  readonly blockfrostUrlSource: string;
  /** The environment variable that outranks anything saved here, if one is set. */
  readonly blockfrostUrlEnv: string | null;
  readonly blockfrostProjectIdSet: boolean;
  readonly blockfrostProjectIdSource: string | null;
  readonly blockfrostProjectIdEnv: string | null;
  /** Problems that can be told without sending a request. Never contain the key. */
  readonly warnings: readonly string[];
}

export interface CardanoSettingsPatch {
  readonly blockfrostProjectId?: string;
  /** A new API URL, or null to go back to the default. */
  readonly blockfrostUrl?: string | null;
}

/** Where a value came from, in the words the Network screen shows. */
export function describeCardanoSource(source: CardanoSettingSource, cardanoNetwork: string): string {
  switch (source.kind) {
    case 'default': return 'default';
    case 'flag': return 'from a flag';
    case 'env': return `from ${source.name}`;
    case 'config':
      // The unsuffixed keys predate per-network settings. Saying so explains
      // why a value saved for one network shows up on another.
      return source.key === 'blockfrost-url' || source.key === 'blockfrost-project-id'
        ? 'saved, shared by all networks'
        : `saved for ${cardanoNetwork}`;
  }
}

/**
 * Build the screen's view. `loadError` is the message when the config could
 * not be resolved at all (a refused URL, say): the rows still render, so the
 * setting that broke it can be fixed from here.
 */
export function cardanoSettingsView(
  midnightNetworkId: string,
  settings: CardanoSettings | null,
  loadError: string | null,
): CardanoSettingsView {
  const effectiveNetwork = settings?.config.network ?? cardanoNetworkFor(midnightNetworkId);
  if (!settings) {
    return {
      effectiveNetwork,
      blockfrostUrl: null,
      blockfrostUrlSource: '',
      blockfrostUrlEnv: null,
      blockfrostProjectIdSet: false,
      blockfrostProjectIdSource: null,
      blockfrostProjectIdEnv: null,
      // No pair is not a problem to warn about: the section already says so.
      warnings: effectiveNetwork && loadError ? [loadError] : [],
    };
  }
  const net = settings.config.network;
  const { blockfrostUrl: urlSource, blockfrostProjectId: keySource } = settings.sources;
  return {
    effectiveNetwork,
    blockfrostUrl: settings.config.blockfrostUrl,
    blockfrostUrlSource: describeCardanoSource(urlSource, net),
    blockfrostUrlEnv: urlSource.kind === 'env' ? urlSource.name : null,
    blockfrostProjectIdSet: Boolean(settings.config.blockfrostProjectId),
    blockfrostProjectIdSource: keySource ? describeCardanoSource(keySource, net) : null,
    blockfrostProjectIdEnv: keySource?.kind === 'env' ? keySource.name : null,
    warnings: cardanoApiWarnings(settings.config),
  };
}
