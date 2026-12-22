// Which ledger reads which bytes, by protocol version.
//
// wallet-sdk 3 runs ledger-v8 below the chain's `forks.v9`, ledger-v9 from it
// and ledger-v10 from `forks.v10`, and every transaction it hands out or takes in is a WalletTransaction
// handle stamped with the protocol version that authored its bytes. Bytes that
// reach moth from outside the SDK — a dApp's transaction, a hex payload on the
// daemon socket — carry no stamp; the facade's adoptTransaction reads them with
// the ledger it is acting at. This module reads what those handles carry, and
// derives the public keys the pre-seed path writes into a snapshot, with the
// ledger that wrote the reference. Importing a ledger loads its WASM, so the modules
// the extension UI bundles must not import this one.

import * as Rx from 'rxjs';
import * as ledgerV8 from '@midnightntwrk/wallet-sdk/ledger/v8';
import * as ledgerV9 from '@midnightntwrk/wallet-sdk/ledger/v9';
import * as ledgerV10 from '@midnightntwrk/wallet-sdk/ledger/v10';
import {ProtocolVersion, WalletTransaction, type AnyTx, type FinalizedTx} from '@midnightntwrk/wallet-sdk';
import {DefaultForkSchedule, type WalletFacade, type WalletKind} from '@midnightntwrk/wallet-sdk/facade';
import {createKeystore as createV1Keystore, PublicKey as V1PublicKey} from '@midnightntwrk/wallet-sdk/unshielded/v1';
import {createKeystore, PublicKey} from '@midnightntwrk/wallet-sdk/unshielded';

export type {AnyTx, FinalizedTx};

/** Where this chain hands over to ledger-v9 and ledger-v10. Moth uses the facade's preset,
 *  so the routing here and the wallets' own hand-over read the same numbers. */
export const forks = DefaultForkSchedule;

/** Which ledger version reads a chain at `version`. */
export type LedgerVersion = 'v8' | 'v9' | 'v10';

/** The ledger whose rules the version's bytes follow. */
export function ledgerVersionAt(version: ProtocolVersion.ProtocolVersion): LedgerVersion {
  return version >= forks.v10 ? 'v10' : version >= forks.v9 ? 'v9' : 'v8';
}

/** The protocol version the facade's wallets are acting at right now. */
export async function activeProtocolVersion(facade: WalletFacade): Promise<ProtocolVersion.ProtocolVersion> {
  const state = await Rx.firstValueFrom(facade.state());
  return state.activeProtocolVersion;
}

/**
 * Where the wallets stand on the protocol version line, as the SDK reports it.
 *
 * `version` is what the facade builds transactions for: the lowest of the three
 * wallets' versions, because nothing the facade builds can span the boundary.
 * Around a fork the wallets disagree for a while, and `phase` says so: `crossing`
 * names the version they are leaving, the one they are heading to, and which
 * wallets have not arrived yet. It resolves on its own as synchronization proceeds.
 */
export interface ProtocolStatus {
  readonly version: ProtocolVersion.ProtocolVersion;
  readonly ledger: LedgerVersion;
  readonly phase:
    | {readonly kind: 'settled'}
    | {
        readonly kind: 'crossing';
        readonly from: ProtocolVersion.ProtocolVersion;
        readonly to: ProtocolVersion.ProtocolVersion;
        readonly behind: readonly WalletKind[];
      };
  readonly wallets: Readonly<Record<WalletKind, ProtocolVersion.ProtocolVersion>>;
}

/** The wallets' protocol status, read off the facade's current state. */
export async function protocolStatus(facade: WalletFacade): Promise<ProtocolStatus> {
  const state = await Rx.firstValueFrom(facade.state());
  const protocol = state.protocol;
  return {
    version: state.activeProtocolVersion,
    ledger: ledgerVersionAt(state.activeProtocolVersion),
    phase:
      protocol._tag === 'Settled'
        ? {kind: 'settled'}
        : {kind: 'crossing', from: protocol.from, to: protocol.to, behind: protocol.behind},
    wallets: state.protocolVersion,
  };
}

const MARKERS = {
  Unproven: ['signature', 'pre-proof', 'pre-binding'],
  Unbound: ['signature', 'proof', 'pre-binding'],
  Finalized: ['signature', 'proof', 'binding'],
} as const;

/**
 * Which ledger reads `bytes` as a transaction at `stage`, if any does.
 *
 * For diagnostics only: the facade's adoptTransaction is what reads bytes for
 * use. It refuses junk and a transaction built across a fork with the same
 * WireFormatError, and asking every ledger is what tells the two apart.
 */
export function ledgerReading(bytes: Uint8Array, stage: WalletTransaction.Stage): LedgerVersion | undefined {
  const [s, p, b] = MARKERS[stage];
  const reads = (deserialize: () => unknown): boolean => {
    try {
      deserialize();
      return true;
    } catch {
      return false;
    }
  };
  if (reads(() => ledgerV8.Transaction.deserialize(s as never, p as never, b as never, bytes))) return 'v8';
  if (reads(() => ledgerV9.Transaction.deserialize(s as never, p as never, b as never, bytes))) return 'v9';
  if (reads(() => ledgerV10.Transaction.deserialize(s as never, p as never, b as never, bytes))) return 'v10';
  return undefined;
}

/**
 * The ledger object a handle carries. The handle erases the ledger type on
 * purpose; callers that need a member of it say which shape they expect.
 */
export function unwrapTransaction<T>(handle: AnyTx): T {
  const version = handle.protocolVersion;
  const carried = WalletTransaction.unwrapWithin<T>(
    handle,
    ProtocolVersion.makeRange(version, ProtocolVersion.ProtocolVersion(version + 1n)),
  );
  if (carried._tag === 'Left') throw carried.left;
  return carried.right;
}

/**
 * The transaction hash of a finalized handle. The facade's submitTransaction
 * resolves to an intent identifier, but indexer queries, tx-history entries and
 * explorers are all keyed by the transaction hash, so moth reports that.
 */
export function transactionHashOf(handle: AnyTx): string {
  return unwrapTransaction<{transactionHash(): string}>(handle).transactionHash();
}

/** The ledger's initial DUST parameters at `version`: the ratio prices DUST capacity in NIGHT,
 *  the decay rate and time-to-cap date how a coin fills. */
export function initialDustParameters(version: ProtocolVersion.ProtocolVersion): {
  nightDustRatio: bigint;
  generationDecayRate: bigint;
  timeToCapSeconds: bigint;
} {
  const parameters = {
    v8: () => ledgerV8.LedgerParameters.initialParameters().dust,
    v9: () => ledgerV9.LedgerParameters.initialParameters().dust,
    v10: () => ledgerV10.LedgerParameters.initialParameters().dust,
  }[ledgerVersionAt(version)]();
  return {
    nightDustRatio: parameters.nightDustRatio,
    generationDecayRate: parameters.generationDecayRate,
    timeToCapSeconds: parameters.timeToCapSeconds,
  };
}

/** Shielded public keys as the ledger at `version` encodes them, as hex. */
export function shieldedPublicKeysAt(
  version: ProtocolVersion.ProtocolVersion,
  seed: Uint8Array,
): {coinPublicKey: string; encryptionPublicKey: string} {
  const keys = {
    v8: () => ledgerV8.ZswapSecretKeys.fromSeed(seed),
    v9: () => ledgerV9.ZswapSecretKeys.fromSeed(seed),
    v10: () => ledgerV10.ZswapSecretKeys.fromSeed(seed),
  }[ledgerVersionAt(version)]();
  try {
    return {coinPublicKey: String(keys.coinPublicKey), encryptionPublicKey: String(keys.encryptionPublicKey)};
  } finally {
    keys.clear();
  }
}

/** The DUST public key as the ledger at `version` encodes it, as a decimal string (snapshots store the bigint that way). */
export function dustPublicKeyAt(version: ProtocolVersion.ProtocolVersion, seed: Uint8Array): string {
  const key = {
    v8: () => ledgerV8.DustSecretKey.fromSeed(seed),
    v9: () => ledgerV9.DustSecretKey.fromSeed(seed),
    v10: () => ledgerV10.DustSecretKey.fromSeed(seed),
  }[ledgerVersionAt(version)]();
  try {
    return key.publicKey.toString();
  } finally {
    key.clear();
  }
}

/**
 * The unshielded public-key bundle a snapshot at `version` stores. Below `forks.v9`
 * the key is a plain hex string; from it, a `{tag, value}` object, which ledger-v10
 * keeps. Each wallet variant reads only its own shape, so a pre-seeded snapshot must
 * match the reference it was copied from.
 */
export function unshieldedPublicKeyAt(
  version: ProtocolVersion.ProtocolVersion,
  secret: Uint8Array,
  networkId: string,
): {publicKey: unknown; addressHex: string; address: string} {
  return ledgerVersionAt(version) !== 'v8'
    ? PublicKey.fromKeyStore(createKeystore({kind: 'schnorr', secret}, networkId))
    : V1PublicKey.fromKeyStore(createV1Keystore(secret, networkId));
}
