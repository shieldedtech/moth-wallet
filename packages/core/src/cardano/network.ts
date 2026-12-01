import { validateNetworkUrl } from '../types/network.js';
import type { CardanoBlueprint } from './blueprint.js';

/**
 * Cardano networks the cNIGHT contracts are deployed to. These are Lucid's own
 * network names, spelled exactly as Lucid expects them, so the value can be
 * handed straight to `Lucid(...)` without a translation table.
 *
 * `Custom` is the private Cardano devnet of midnight-node's local-env, paired
 * with Midnight `local`. Lucid has no slot config for it until a session reads
 * one from Ogmios (see session.ts).
 */
export type CardanoNetwork = 'Mainnet' | 'Preprod' | 'Preview' | 'Custom';

export const CARDANO_NETWORKS: readonly CardanoNetwork[] = ['Mainnet', 'Preprod', 'Preview', 'Custom'];

export interface CardanoNetworkConfig {
  readonly network: CardanoNetwork;
  /** Cardano's own network id: 1 for mainnet, 0 for every testnet. */
  readonly networkId: 0 | 1;
  /** Absent on a network read through Kupo and Ogmios instead. */
  readonly blockfrostUrl?: string;
  /**
   * Blockfrost project id. Optional in the type because address and policy
   * derivation are pure and need no API at all — only the paths that actually
   * touch the chain require it, and they say so by name.
   * SECRET — never log it, never include it in diagnostics.
   */
  readonly blockfrostProjectId?: string;
  /**
   * Kupo and Ogmios URLs. When both are set, the chain is read and transactions
   * are submitted through them (Lucid's Kupmios provider), and no Blockfrost
   * project id is needed.
   */
  readonly kupoUrl?: string;
  readonly ogmiosUrl?: string;
  /** cNIGHT minting policy id (hex). */
  readonly cnightPolicyId: string;
  /** cNIGHT asset name, hex-encoded. Empty on the testnet dummy token. */
  readonly cnightAssetName: string;
  /** No public explorer indexes a private devnet. */
  readonly explorerUrl?: string;
  /**
   * Seconds from a transaction's block until Cardano can no longer roll it
   * back, which is when Midnight observes it: k / f slots.
   */
  readonly finalitySeconds: number;
  /**
   * The deployment's compiled contracts, for a network whose scripts are not
   * bundled (local-env compiles its own on every start). See blueprint.ts.
   */
  readonly blueprint?: CardanoBlueprint;
  /**
   * The deployment's NIGHT staking parameters, compiled into `night_staking`
   * (its `config` module), so they cannot be read from the chain. Absent where
   * delegation locks are not deployed.
   */
  readonly staking?: NightStakingParameters;
}

export interface NightStakingParameters {
  /** `lock_deposit_lovelace`: the least ADA a lock holds. */
  readonly lockDepositLovelace: number;
  /** `unbonding_delay_ms`: how long after its unbond a cNIGHT lock can be unlocked. */
  readonly unbondingDelayMs: number;
  /**
   * How far ahead an Unbond's validity interval may end. Its end becomes the
   * lock's `unbond_at`, and the ledger converts it to time only within the
   * stability window (3k/f slots) ahead of the tip.
   */
  readonly unbondWindowMs: number;
}

/** Whether this network is read through Kupo and Ogmios rather than Blockfrost. */
export function usesKupmios(
  config: CardanoNetworkConfig,
): config is CardanoNetworkConfig & { readonly kupoUrl: string; readonly ogmiosUrl: string } {
  return Boolean(config.kupoUrl && config.ogmiosUrl);
}

/** Cardano's public networks: k = 2160 blocks at f = 1/20, about 12 hours. */
const CARDANO_PUBLIC_FINALITY_SECONDS = 43_200;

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
const DEFAULTS: Record<
  CardanoNetwork,
  Omit<CardanoNetworkConfig, 'blockfrostProjectId' | 'blueprint'>
> = {
  Mainnet: {
    network: 'Mainnet',
    networkId: 1,
    blockfrostUrl: 'https://cardano-mainnet.blockfrost.io/api/v0',
    cnightPolicyId: '0691b2fecca1ac4f53cb6dfb00b7013e561d1f34403b957cbb5af1fa',
    cnightAssetName: '4e49474854',
    explorerUrl: 'https://cexplorer.io',
    finalitySeconds: CARDANO_PUBLIC_FINALITY_SECONDS,
  },
  Preprod: {
    network: 'Preprod',
    networkId: 0,
    blockfrostUrl: 'https://cardano-preprod.blockfrost.io/api/v0',
    cnightPolicyId: 'd2dbff622e509dda256fedbd31ef6e9fd98ed49ad91d5c0e07f68af1',
    cnightAssetName: '',
    explorerUrl: 'https://preprod.cexplorer.io',
    finalitySeconds: CARDANO_PUBLIC_FINALITY_SECONDS,
  },
  Preview: {
    network: 'Preview',
    networkId: 0,
    blockfrostUrl: 'https://cardano-preview.blockfrost.io/api/v0',
    cnightPolicyId: 'd2dbff622e509dda256fedbd31ef6e9fd98ed49ad91d5c0e07f68af1',
    cnightAssetName: '',
    explorerUrl: 'https://preview.cexplorer.io',
    finalitySeconds: CARDANO_PUBLIC_FINALITY_SECONDS,
  },
  // midnight-node's local-env: the ports its docker-compose publishes, and the
  // token res/local/cnight-config.json tells the node to observe. Its devnet has
  // k = 5, f = 1 and one-second slots.
  Custom: {
    network: 'Custom',
    networkId: 0,
    kupoUrl: 'http://localhost:1442',
    ogmiosUrl: 'http://localhost:1337',
    cnightPolicyId: 'd2dbff622e509dda256fedbd31ef6e9fd98ed49ad91d5c0e07f68af1',
    cnightAssetName: '4e49474854',
    finalitySeconds: 5,
    // aiken.toml's [config.local]. The stability window is 15 slots.
    staking: { lockDepositLovelace: 2_000_000, unbondingDelayMs: 240_000, unbondWindowMs: 10_000 },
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
    case 'local': return 'Custom';
    default: return null;
  }
}

/** Thrown when a Midnight network has no Cardano counterpart at all. */
export class CardanoNetworkUnavailableError extends Error {
  constructor(midnightNetworkId: string) {
    super(
      `There is no Cardano network paired with Midnight ${midnightNetworkId}. `
        + 'cNIGHT lives on Cardano mainnet, preprod and preview, and on local-env\'s devnet.',
    );
    this.name = 'CardanoNetworkUnavailableError';
  }
}

/**
 * Deployment overrides. Note what is absent: the Cardano network itself, which
 * is derived from the Midnight network and must not be selectable.
 */
export interface CardanoNetworkOverrides {
  readonly blockfrostUrl?: string;
  readonly blockfrostProjectId?: string;
  readonly kupoUrl?: string;
  readonly ogmiosUrl?: string;
  readonly cnightPolicyId?: string;
  readonly cnightAssetName?: string;
  /** Accepted only for `Custom`: see blueprint.ts on why a public network's scripts are pinned. */
  readonly blueprint?: CardanoBlueprint;
}

function assertHex(value: string, label: string): void {
  if (!/^[0-9a-fA-F]*$/.test(value)) {
    throw new Error(`${label} must be hex-encoded, got "${value}"`);
  }
  if (value.length % 2 !== 0) {
    throw new Error(`${label} must have an even number of hex digits, got "${value}"`);
  }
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
  if (blockfrostUrl !== undefined) validateNetworkUrl(blockfrostUrl, 'Blockfrost URL');
  const kupoUrl = overrides.kupoUrl ?? base.kupoUrl;
  if (kupoUrl !== undefined) validateNetworkUrl(kupoUrl, 'Kupo URL');
  const ogmiosUrl = overrides.ogmiosUrl ?? base.ogmiosUrl;
  if (ogmiosUrl !== undefined) validateNetworkUrl(ogmiosUrl, 'Ogmios URL');
  if (Boolean(kupoUrl) !== Boolean(ogmiosUrl)) {
    throw new Error('Kupo and Ogmios URLs go together: set both or neither.');
  }
  if (!blockfrostUrl && !kupoUrl) {
    throw new Error(`No way to reach Cardano ${network}: set a Blockfrost URL or Kupo and Ogmios URLs.`);
  }
  if (overrides.blueprint && network !== 'Custom') {
    throw new Error(
      `A contract blueprint is accepted only for local-env's devnet; ${network} uses the scripts the bridge watches.`,
    );
  }

  const cnightPolicyId = overrides.cnightPolicyId ?? base.cnightPolicyId;
  assertHex(cnightPolicyId, 'cNIGHT policy id');
  if (cnightPolicyId.length !== 56) {
    throw new Error(`cNIGHT policy id must be 28 bytes (56 hex chars), got ${cnightPolicyId.length}`);
  }

  const cnightAssetName = overrides.cnightAssetName ?? base.cnightAssetName;
  assertHex(cnightAssetName, 'cNIGHT asset name');

  return {
    ...base,
    ...(blockfrostUrl ? { blockfrostUrl } : {}),
    ...(kupoUrl && ogmiosUrl ? { kupoUrl, ogmiosUrl } : {}),
    cnightPolicyId,
    cnightAssetName,
    ...(overrides.blockfrostProjectId ? { blockfrostProjectId: overrides.blockfrostProjectId } : {}),
    ...(overrides.blueprint ? { blueprint: overrides.blueprint } : {}),
  };
}

/** Lucid's "unit": the policy id and asset name concatenated. */
export function cnightUnit(config: CardanoNetworkConfig): string {
  return config.cnightPolicyId + config.cnightAssetName;
}

export function explorerTxUrl(config: CardanoNetworkConfig, txHash: string): string | undefined {
  return config.explorerUrl && `${config.explorerUrl}/tx/${txHash}`;
}

export function explorerAddressUrl(config: CardanoNetworkConfig, address: string): string | undefined {
  return config.explorerUrl && `${config.explorerUrl}/addr/${address}`;
}
