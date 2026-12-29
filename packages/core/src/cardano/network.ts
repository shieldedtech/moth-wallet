/**
 * Cardano networks the cNIGHT contracts are deployed to. These are Lucid's own
 * network names, spelled exactly as Lucid expects them, so the value can be
 * handed straight to `Lucid(...)` without a translation table.
 */
export type CardanoNetwork = 'Mainnet' | 'Preprod' | 'Preview';

export const CARDANO_NETWORKS: readonly CardanoNetwork[] = ['Mainnet', 'Preprod', 'Preview'];

export interface CardanoNetworkConfig {
  readonly network: CardanoNetwork;
  /** Cardano's own network id: 1 for mainnet, 0 for every testnet. */
  readonly networkId: 0 | 1;
  readonly blockfrostUrl: string;
  /**
   * Blockfrost project id. Optional in the type because address and policy
   * derivation are pure and need no API at all — only the paths that actually
   * touch the chain require it, and they say so by name.
   * SECRET — never log it, never include it in diagnostics.
   */
  readonly blockfrostProjectId?: string;
  /** cNIGHT minting policy id (hex). */
  readonly cnightPolicyId: string;
  /** cNIGHT asset name, hex-encoded. Empty on the testnet dummy token. */
  readonly cnightAssetName: string;
  readonly explorerUrl: string;
}

/**
 * Per-network defaults, mirroring the cNIGHT-to-DUST dApp's deployment config.
 *
 * The testnet policy id is the dummy cNIGHT minted by the test scripts, which
 * is why Preview and Preprod share one: it is the same throwaway token on both.
 * Mainnet's is the real asset, and carries a real asset name ("NIGHT") where
 * the dummy has none.
 *
 * All of it is overridable — see `resolveCardanoNetwork` — because a redeploy
 * moves the policy id and a wallet release should not be what gates catching up.
 */
const DEFAULTS: Record<CardanoNetwork, Omit<CardanoNetworkConfig, 'blockfrostProjectId'>> = {
  Mainnet: {
    network: 'Mainnet',
    networkId: 1,
    blockfrostUrl: 'https://cardano-mainnet.blockfrost-m1.dmtr.host/api/v0',
    cnightPolicyId: '0691b2fecca1ac4f53cb6dfb00b7013e561d1f34403b957cbb5af1fa',
    cnightAssetName: '4e49474854',
    explorerUrl: 'https://cexplorer.io',
  },
  Preprod: {
    network: 'Preprod',
    networkId: 0,
    blockfrostUrl: 'https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0',
    cnightPolicyId: 'd2dbff622e509dda256fedbd31ef6e9fd98ed49ad91d5c0e07f68af1',
    cnightAssetName: '',
    explorerUrl: 'https://preprod.cexplorer.io',
  },
  Preview: {
    network: 'Preview',
    networkId: 0,
    blockfrostUrl: 'https://cardano-preview.blockfrost-m1.dmtr.host/api/v0',
    cnightPolicyId: 'd2dbff622e509dda256fedbd31ef6e9fd98ed49ad91d5c0e07f68af1',
    cnightAssetName: '',
    explorerUrl: 'https://preview.cexplorer.io',
  },
};

/**
 * The Cardano network a given Midnight network pairs with, or null when it has
 * none.
 *
 * Derived, never chosen. A registration maps a Cardano stake key to a Midnight
 * DUST key, and only the bridge between *that* pair of chains will ever act on
 * it. Letting the two be selected independently produced exactly one outcome
 * in practice: cNIGHT registered on Cardano Preview against a Midnight preprod
 * wallet, which is well-formed on Cardano, invisible to Midnight, and gives no
 * feedback for the twelve hours you spend waiting for DUST that cannot arrive.
 *
 * devnet, qanet, local and undeployed return null rather than falling back to a
 * testnet. They have no Cardano counterpart, and quietly pointing them at
 * Preview is the same class of mistake with a different pair of names.
 */
export function cardanoNetworkFor(midnightNetworkId: string): CardanoNetwork | null {
  switch (midnightNetworkId) {
    case 'mainnet': return 'Mainnet';
    case 'preprod': return 'Preprod';
    case 'preview': return 'Preview';
    default: return null;
  }
}

/** Thrown when a Midnight network has no Cardano counterpart at all. */
export class CardanoNetworkUnavailableError extends Error {
  constructor(midnightNetworkId: string) {
    super(
      `There is no Cardano network paired with Midnight ${midnightNetworkId}. `
        + 'cNIGHT lives on Cardano mainnet, preprod and preview only.',
    );
    this.name = 'CardanoNetworkUnavailableError';
  }
}

/**
 * Thrown when the Cardano API URL breaks the https rule. The URL is left out of
 * the message because a provider can carry the key in its hostname.
 */
export class CardanoApiUrlRefusedError extends Error {
  constructor() {
    super('The Cardano API URL must be an https:// URL (http:// only for localhost or 127.0.0.1).');
    this.name = 'CardanoApiUrlRefusedError';
  }
}

/**
 * Deployment overrides. Note what is absent: the Cardano network itself, which
 * is derived from the Midnight network and must not be selectable.
 */
export interface CardanoNetworkOverrides {
  readonly blockfrostUrl?: string;
  readonly blockfrostProjectId?: string;
  readonly cnightPolicyId?: string;
  readonly cnightAssetName?: string;
}

function assertHex(value: string, label: string): void {
  if (!/^[0-9a-fA-F]*$/.test(value)) {
    throw new Error(`${label} must be hex-encoded, got "${value}"`);
  }
  if (value.length % 2 !== 0) {
    throw new Error(`${label} must have an even number of hex digits, got "${value}"`);
  }
}

/** Hosts a Cardano API may be reached on over plain http: the key never leaves the machine. */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1']);

/**
 * Whether `url` may serve as the Cardano API base URL. The API key travels with
 * every request, so only https is accepted, except to this machine.
 */
export function isCardanoApiUrlAllowed(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === 'https:') return parsed.hostname !== '';
  return parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname);
}

/**
 * blockfrost.io project ids start with the network they serve. Demeter keys
 * start with "blockfrost1", so the prefix alone tells the two apart.
 */
const BLOCKFROST_IO_PROJECT_ID = /^(mainnet|preprod|preview)/;

/**
 * The Cardano network a blockfrost.io project id was issued for, read from its
 * prefix, or null for any other provider's key (Demeter's included). Never
 * returns any part of the key beyond that.
 */
export function blockfrostIoKeyNetwork(projectId: string): CardanoNetwork | null {
  const match = BLOCKFROST_IO_PROJECT_ID.exec(projectId);
  if (!match) return null;
  return CARDANO_NETWORKS.find((n) => n.toLowerCase() === match[1]) ?? null;
}

/** blockfrost.io's own base URL for a Cardano network. */
export function blockfrostIoUrl(network: CardanoNetwork): string {
  return `https://cardano-${network.toLowerCase()}.blockfrost.io/api/v0`;
}

/**
 * Why the configured URL and key will not work together, before anything is
 * sent: a blockfrost.io key issued for another network (a 403 every time), or
 * a blockfrost.io key with a URL off blockfrost.io (refused before sending).
 * Empty when nothing is wrong that can be told without a request.
 */
export function cardanoApiWarnings(config: CardanoNetworkConfig): string[] {
  const key = config.blockfrostProjectId;
  if (!key) return [];
  const warnings: string[] = [];
  const keyNetwork = blockfrostIoKeyNetwork(key);
  if (keyNetwork && keyNetwork !== config.network) {
    warnings.push(
      `The API key is a blockfrost.io key for ${keyNetwork}, but Cardano here is ${config.network}. `
      + `blockfrost.io will refuse it: use a ${config.network} key.`,
    );
  } else if (isBlockfrostIoKeyForOtherHost(config.blockfrostUrl, key)) {
    warnings.push(
      'The API key is a blockfrost.io key, but the API URL is not on blockfrost.io, so the key will not be sent. '
      + `Set the API URL to ${blockfrostIoUrl(config.network)}, or use a key from the URL's provider.`,
    );
  }
  return warnings;
}

/**
 * True when `projectId` is a blockfrost.io project id and `url` is not on
 * blockfrost.io, so sending it would hand blockfrost.io's key to another provider.
 */
export function isBlockfrostIoKeyForOtherHost(url: string, projectId: string): boolean {
  if (!BLOCKFROST_IO_PROJECT_ID.test(projectId)) return false;
  let hostname: string;
  try {
    hostname = new URL(url).hostname;
  } catch {
    return true;
  }
  return hostname !== 'blockfrost.io' && !hostname.endsWith('.blockfrost.io');
}

/**
 * Build the effective Cardano config for a Midnight network, applying any
 * overrides on top of the deployment defaults.
 */
export function resolveCardanoNetwork(
  midnightNetworkId: string,
  overrides: CardanoNetworkOverrides = {},
): CardanoNetworkConfig {
  const network = cardanoNetworkFor(midnightNetworkId);
  if (!network) throw new CardanoNetworkUnavailableError(midnightNetworkId);
  const base = DEFAULTS[network];

  const blockfrostUrl = overrides.blockfrostUrl ?? base.blockfrostUrl;
  if (!isCardanoApiUrlAllowed(blockfrostUrl)) throw new CardanoApiUrlRefusedError();

  const cnightPolicyId = overrides.cnightPolicyId ?? base.cnightPolicyId;
  assertHex(cnightPolicyId, 'cNIGHT policy id');
  if (cnightPolicyId.length !== 56) {
    throw new Error(`cNIGHT policy id must be 28 bytes (56 hex chars), got ${cnightPolicyId.length}`);
  }

  const cnightAssetName = overrides.cnightAssetName ?? base.cnightAssetName;
  assertHex(cnightAssetName, 'cNIGHT asset name');

  return {
    ...base,
    blockfrostUrl,
    cnightPolicyId,
    cnightAssetName,
    ...(overrides.blockfrostProjectId ? { blockfrostProjectId: overrides.blockfrostProjectId } : {}),
  };
}

/** Lucid's "unit": the policy id and asset name concatenated. */
export function cnightUnit(config: CardanoNetworkConfig): string {
  return config.cnightPolicyId + config.cnightAssetName;
}

export function explorerTxUrl(config: CardanoNetworkConfig, txHash: string): string {
  return `${config.explorerUrl}/tx/${txHash}`;
}

export function explorerAddressUrl(config: CardanoNetworkConfig, address: string): string {
  return `${config.explorerUrl}/addr/${address}`;
}
