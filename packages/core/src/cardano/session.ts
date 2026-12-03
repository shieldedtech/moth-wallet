import type { LucidEvolution, ProtocolParameters } from '@lucid-evolution/lucid';
import { InvalidInputError, NetworkError, WalletError } from '../types/errors.js';
import { usesKupmios, type CardanoNetworkConfig } from './network.js';

/**
 * Default account index in the CIP-1852 path
 * (m/1852'/1815'/account'/role/index).
 *
 * Callers that manage multiple Cardano accounts pass their own. Getting it
 * wrong is quiet rather than loud: the derivation succeeds and produces a
 * perfectly valid address that simply holds none of your cNIGHT, and the
 * failure surfaces as "no cNIGHT found" a step later.
 */
export const DEFAULT_CARDANO_ACCOUNT_INDEX = 0;

export interface CardanoAddresses {
  /** CIP-1852 base address — payment credential with the stake credential attached. */
  readonly address: string;
  /** Reward (stake) address. This is the key the indexer reports DUST against. */
  readonly rewardAddress: string;
  /** Stake key hash, 28 bytes hex. What the registration datum records. */
  readonly stakeKeyHash: string;
  /** Payment key hash, 28 bytes hex. */
  readonly paymentKeyHash: string;
}

/**
 * Moth wallets restored from a raw hex seed have no mnemonic — one never
 * existed. Cardano's CIP-1852 derivation starts from BIP-39 *entropy*, which a
 * 64-byte seed cannot be reversed into, so those wallets have no Cardano
 * identity at all. This is a property of the derivation, not a missing feature.
 */
export class CardanoKeysUnavailableError extends WalletError {
  constructor(walletName: string) {
    super(
      'WALLET_ERROR',
      `Wallet "${walletName}" was imported from a raw hex seed, so it has no Cardano address.`,
    );
    this.name = 'CardanoKeysUnavailableError';
  }
}

export class BlockfrostKeyMissingError extends WalletError {
  constructor() {
    super(
      'INVALID_INPUT',
      'No Blockfrost project id configured. Cardano reads and transactions need one.',
    );
    this.name = 'BlockfrostKeyMissingError';
  }
}

/**
 * Derive a wallet's Cardano addresses. Pure — no network, no provider, so this
 * is safe to call just to show someone where to send ADA.
 */
export async function deriveCardanoAddresses(
  mnemonic: string,
  config: CardanoNetworkConfig,
  accountIndex: number = DEFAULT_CARDANO_ACCOUNT_INDEX,
): Promise<CardanoAddresses> {
  const { walletFromSeed, getAddressDetails } = await import('@lucid-evolution/lucid');
  const seeded = walletFromSeed(mnemonic, {
    addressType: 'Base',
    accountIndex,
    network: config.network,
  });
  if (!seeded.rewardAddress) {
    // Base addresses always carry a stake credential; reaching here would mean
    // Lucid handed back an enterprise address despite being asked for Base.
    throw new InvalidInputError('Cardano derivation produced no reward address');
  }
  const details = getAddressDetails(seeded.address);
  const paymentKeyHash = details.paymentCredential?.hash;
  const stakeKeyHash = details.stakeCredential?.hash;
  if (!paymentKeyHash || !stakeKeyHash) {
    throw new InvalidInputError('Cardano derivation produced an address without both credentials');
  }
  return {
    address: seeded.address,
    rewardAddress: seeded.rewardAddress,
    stakeKeyHash,
    paymentKeyHash,
  };
}

export interface CardanoSession {
  readonly lucid: LucidEvolution;
  readonly addresses: CardanoAddresses;
  readonly config: CardanoNetworkConfig;
}

/** What reading the chain needs: a session without a wallet, as `withCardanoReader` opens. */
export type CardanoReader = Pick<CardanoSession, 'lucid' | 'config'>;

/**
 * Open a Lucid session with the wallet selected, run `fn`, and tear the session
 * down. The chain is read through Kupo and Ogmios when the network has them
 * (local-env), and through Blockfrost otherwise.
 *
 * The mnemonic is handed to Lucid and otherwise not retained here. Callers own
 * the string they pass in and should scrub their own copy — a JS string cannot
 * be zeroed from inside this function.
 */
export async function withCardanoSession<T>(
  mnemonic: string,
  config: CardanoNetworkConfig,
  fn: (session: CardanoSession) => Promise<T>,
  accountIndex: number = DEFAULT_CARDANO_ACCOUNT_INDEX,
): Promise<T> {
  const addresses = await deriveCardanoAddresses(mnemonic, config, accountIndex);
  const lucid = await openLucid(config);

  // Must match the index the addresses above were derived at, or the session
  // would sign for one account while reporting another's address.
  lucid.selectWallet.fromSeed(mnemonic, {
    addressType: 'Base',
    accountIndex,
  });

  return fn({ lucid, addresses, config });
}

/** One JSON-RPC call to Ogmios over HTTP. */
export async function ogmios<T>(ogmiosUrl: string, method: string, params?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(ogmiosUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new NetworkError(`Could not reach Ogmios at ${ogmiosUrl}.`, err);
  }
  const body = (await response.json().catch(() => null)) as { result?: T } | null;
  if (!response.ok || body?.result === undefined) {
    throw new NetworkError(`Ogmios at ${ogmiosUrl} could not answer ${method}.`);
  }
  return body.result;
}

interface EraSummary {
  readonly start: { readonly time: { readonly seconds: number }; readonly slot: number };
  readonly parameters: { readonly slotLength: { readonly milliseconds: number } };
}

/**
 * Lucid's slot config for the `Custom` network, read from the devnet itself.
 *
 * Lucid ships it zeroed, and converts every validity bound with it, so without
 * this a time-bounded transaction would name slots in 1970. A devnet restarts
 * with a new system start, so it is read per session, never cached. The current
 * era's start is the anchor: earlier eras may have had other slot lengths.
 */
export async function loadCustomSlotConfig(ogmiosUrl: string): Promise<void> {
  const [startTime, eras] = await Promise.all([
    ogmios<string>(ogmiosUrl, 'queryNetwork/startTime'),
    ogmios<EraSummary[]>(ogmiosUrl, 'queryLedgerState/eraSummaries'),
  ]);
  const current = eras.at(-1);
  const systemStart = Date.parse(startTime);
  if (!current || Number.isNaN(systemStart)) {
    throw new NetworkError(`Ogmios at ${ogmiosUrl} returned no usable era summary.`);
  }
  const { SLOT_CONFIG_NETWORK } = await import('@lucid-evolution/lucid');
  SLOT_CONFIG_NETWORK.Custom = {
    zeroTime: systemStart + current.start.time.seconds * 1000,
    zeroSlot: current.start.slot,
    slotLength: current.parameters.slotLength.milliseconds,
  };
}

/** An Ogmios rational, "577/10000", as a number. */
function ratio(value: string): number {
  const [numerator, denominator = 1] = value.split('/').map(Number);
  const result = numerator! / denominator;
  if (!Number.isFinite(result)) throw new NetworkError(`Ogmios returned an unreadable ratio "${value}".`);
  return result;
}

interface OgmiosProtocolParameters {
  readonly minFeeCoefficient: number;
  readonly minFeeConstant: { readonly ada: { readonly lovelace: number } };
  readonly maxTransactionSize: { readonly bytes: number };
  readonly maxValueSize: { readonly bytes: number };
  readonly stakeCredentialDeposit: { readonly ada: { readonly lovelace: number } };
  readonly stakePoolDeposit: { readonly ada: { readonly lovelace: number } };
  readonly delegateRepresentativeDeposit: { readonly ada: { readonly lovelace: number } };
  readonly governanceActionDeposit: { readonly ada: { readonly lovelace: number } };
  readonly scriptExecutionPrices: { readonly memory: string; readonly cpu: string };
  readonly maxExecutionUnitsPerTransaction: { readonly memory: number; readonly cpu: number };
  readonly minUtxoDepositCoefficient: number;
  readonly collateralPercentage: number;
  readonly maxCollateralInputs: number;
  readonly minFeeReferenceScripts: { readonly base: number };
  readonly plutusCostModels: Readonly<Record<'plutus:v1' | 'plutus:v2' | 'plutus:v3', number[]>>;
}

/**
 * The protocol parameters, read from Ogmios and converted the way Lucid's
 * Kupmios provider converts them.
 *
 * Lucid's own read fails against Ogmios v7, which local-env runs: Lucid
 * validates the response against the v6 schema, which has
 * `maxReferenceScriptsSize` where v7 has `maxReferenceScriptsSizePerTransaction`,
 * and refuses the whole answer for a field it never uses.
 */
export async function ogmiosProtocolParameters(ogmiosUrl: string): Promise<ProtocolParameters> {
  const p = await ogmios<OgmiosProtocolParameters>(ogmiosUrl, 'queryLedgerState/protocolParameters');
  return {
    minFeeA: p.minFeeCoefficient,
    minFeeB: p.minFeeConstant.ada.lovelace,
    maxTxSize: p.maxTransactionSize.bytes,
    maxValSize: p.maxValueSize.bytes,
    keyDeposit: BigInt(p.stakeCredentialDeposit.ada.lovelace),
    poolDeposit: BigInt(p.stakePoolDeposit.ada.lovelace),
    drepDeposit: BigInt(p.delegateRepresentativeDeposit.ada.lovelace),
    govActionDeposit: BigInt(p.governanceActionDeposit.ada.lovelace),
    priceMem: ratio(p.scriptExecutionPrices.memory),
    priceStep: ratio(p.scriptExecutionPrices.cpu),
    maxTxExMem: BigInt(p.maxExecutionUnitsPerTransaction.memory),
    maxTxExSteps: BigInt(p.maxExecutionUnitsPerTransaction.cpu),
    coinsPerUtxoByte: BigInt(p.minUtxoDepositCoefficient),
    collateralPercentage: p.collateralPercentage,
    maxCollateralInputs: p.maxCollateralInputs,
    minFeeRefScriptCostPerByte: p.minFeeReferenceScripts.base,
    costModels: {
      PlutusV1: [...p.plutusCostModels['plutus:v1']],
      PlutusV2: [...p.plutusCostModels['plutus:v2']],
      PlutusV3: [...p.plutusCostModels['plutus:v3']],
    },
  };
}

/** A Lucid instance on the network's provider, no wallet selected. */
async function openLucid(config: CardanoNetworkConfig): Promise<LucidEvolution> {
  const kupmios = usesKupmios(config);
  if (!kupmios && !config.blockfrostProjectId) throw new BlockfrostKeyMissingError();

  const { Lucid, Blockfrost, Kupmios } = await import('@lucid-evolution/lucid');

  let lucid: LucidEvolution;
  if (kupmios) {
    if (config.network === 'Custom') await loadCustomSlotConfig(config.ogmiosUrl);
    try {
      // Preset, so Lucid never asks Kupmios: see ogmiosProtocolParameters.
      lucid = await Lucid(new Kupmios(config.kupoUrl, config.ogmiosUrl), config.network, {
        presetProtocolParameters: await ogmiosProtocolParameters(config.ogmiosUrl),
      });
    } catch (err) {
      throw new NetworkError(
        `Could not reach Kupo at ${config.kupoUrl} or Ogmios at ${config.ogmiosUrl}.`,
        err,
      );
    }
  } else {
    try {
      lucid = await Lucid(
        new Blockfrost(config.blockfrostUrl!, config.blockfrostProjectId),
        config.network,
      );
    } catch (err) {
      throw new NetworkError(
        `Could not reach Blockfrost at ${config.blockfrostUrl}. Check the URL and project id.`,
        err,
      );
    }
  }

  return lucid;
}

/**
 * Read the chain without a wallet: for what needs no keys, such as listing pools
 * and the registration set.
 */
export async function withCardanoReader<T>(
  config: CardanoNetworkConfig,
  fn: (reader: CardanoReader) => Promise<T>,
): Promise<T> {
  return fn({ lucid: await openLucid(config), config });
}
