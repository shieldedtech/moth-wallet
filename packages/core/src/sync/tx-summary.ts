// What a dApp-supplied transaction asks of the wallet, read off the transaction
// itself before the wallet balances it.
//
// The connector's balance{Sealed,Unsealed}Transaction hands the wallet a
// transaction the dApp built. The wallet then covers whatever the transaction
// is short of — inputs for every deficit, plus fees — so the deficit IS the
// amount that leaves the wallet, and the user needs to see it before approving.
// The ledger reports it directly: `Transaction.imbalances(segment)` is the
// surplus or deficit per token type for one segment, no key material needed.
//
// Sign convention (verified against each ledger in tests/unit/sync/tx-summary.test.ts):
// negative means the segment spends more than it provides — the wallet must
// supply that much — and positive means the segment provides more than it
// spends, which the wallet collects as change. Segments are summed, because the
// approval question is "what does this cost me overall": segment 0 is the
// guaranteed section; every intent (and every fallible Zswap offer) occupies its
// own numbered segment.
//
// The bytes follow one ledger version's rules, and a dApp does not say which.
// The caller passes the protocol version the wallets are acting at when it has
// one; the approval prompt can run before a wallet is synced, and then the bytes
// are tried as ledger-v10 first — where every new chain begins and every forked
// chain ends up — then as ledger-v9 and ledger-v8.

import * as ledgerV8 from '@midnightntwrk/wallet-sdk/ledger/v8';
import * as ledgerV9 from '@midnightntwrk/wallet-sdk/ledger/v9';
import * as ledgerV10 from '@midnightntwrk/wallet-sdk/ledger/v10';
import type {ProtocolVersion} from '@midnightntwrk/wallet-sdk';
import {ledgerVersionAt} from './ledger-routing.js';

/** One token amount the balancing step moves in or out of the wallet. */
export interface TxTokenAmount {
  kind: 'shielded' | 'unshielded' | 'dust';
  /** Raw token type as hex; empty for DUST, which has a single type. */
  tokenId: string;
  /** Always positive; direction is given by which list it sits in. */
  amount: bigint;
}

export interface TransactionSummary {
  /** Deficits: what the wallet must put in, and so what leaves it. */
  spends: TxTokenAmount[];
  /** Surpluses: what the wallet receives back as change. */
  receives: TxTokenAmount[];
  /** Contract calls, deploys and maintenance updates across all intents. */
  contractActions: number;
  /** `contractActions` by kind, so a deploy is never presented as a call. */
  contractCalls: number;
  contractDeploys: number;
  maintenanceUpdates: number;
}

/** A token type as every ledger version describes one. */
export type SummaryTokenType = {tag: 'shielded' | 'unshielded'; raw: string} | {tag: 'dust'};

/**
 * A contract action, described by the one field each kind has and the others lack: `entryPoint` (a call),
 * `initialState` (a deploy), `updates` (a maintenance update). It is structural on purpose. A caller may build its
 * transaction with its own copy of a ledger package, whose classes are distinct from the ones loaded here and whose
 * types are not assignable to them, and its actions must still be summarized.
 */
type ContractActionShape =
  | {readonly entryPoint: unknown}
  | {readonly initialState: unknown}
  | {readonly updates: unknown};

/** The members the summary reads; every ledger version's transactions have them. */
export interface SummarizableTransaction {
  readonly intents?: Map<number, {readonly actions: ReadonlyArray<ContractActionShape>}>;
  readonly fallibleOffer?: Map<number, unknown>;
  imbalances(segment: number): Map<SummaryTokenType, bigint>;
}

function decodeV8(txBytes: Uint8Array, sealed: boolean): SummarizableTransaction {
  const Transaction = ledgerV8.Transaction;
  return sealed
    ? Transaction.deserialize<ledgerV8.SignatureEnabled, ledgerV8.Proof, ledgerV8.Binding>(
        'signature',
        'proof',
        'binding',
        txBytes
      )
    : Transaction.deserialize<ledgerV8.SignatureEnabled, ledgerV8.Proof, ledgerV8.PreBinding>(
        'signature',
        'proof',
        'pre-binding',
        txBytes
      );
}

function decodeV9(txBytes: Uint8Array, sealed: boolean): SummarizableTransaction {
  const Transaction = ledgerV9.Transaction;
  return sealed
    ? Transaction.deserialize<ledgerV9.SignatureEnabled, ledgerV9.Proof, ledgerV9.Binding>(
        'signature',
        'proof',
        'binding',
        txBytes
      )
    : Transaction.deserialize<ledgerV9.SignatureEnabled, ledgerV9.Proof, ledgerV9.PreBinding>(
        'signature',
        'proof',
        'pre-binding',
        txBytes
      );
}

function decodeV10(txBytes: Uint8Array, sealed: boolean): SummarizableTransaction {
  const Transaction = ledgerV10.Transaction;
  return sealed
    ? Transaction.deserialize<ledgerV10.SignatureEnabled, ledgerV10.Proof, ledgerV10.Binding>(
        'signature',
        'proof',
        'binding',
        txBytes
      )
    : Transaction.deserialize<ledgerV10.SignatureEnabled, ledgerV10.Proof, ledgerV10.PreBinding>(
        'signature',
        'proof',
        'pre-binding',
        txBytes
      );
}

const DECODERS = {v8: decodeV8, v9: decodeV9, v10: decodeV10} as const;

/**
 * Deserialize a transaction at the stage the connector accepts for balancing:
 * signed and proven, sealed (bound) or unsealed (pre-binding). Same markers the
 * balancing path in operations.ts uses, so what is summarized is exactly what
 * will be balanced. `protocolVersion` names the ledger; see the module header
 * for what happens without one.
 */
export function decodeConnectorTransaction(
  txBytes: Uint8Array,
  sealed: boolean,
  protocolVersion?: ProtocolVersion.ProtocolVersion,
): SummarizableTransaction {
  if (protocolVersion !== undefined) {
    return DECODERS[ledgerVersionAt(protocolVersion)](txBytes, sealed);
  }
  let firstError: unknown;
  for (const decode of [decodeV10, decodeV9, decodeV8]) {
    try {
      return decode(txBytes, sealed);
    } catch (err) {
      firstError ??= err;
    }
  }
  throw firstError;
}

/** Every segment id the transaction carries: the guaranteed section plus one per intent / fallible offer. */
function segmentIds(tx: SummarizableTransaction): number[] {
  const ids = new Set<number>([0]);
  for (const id of tx.intents?.keys() ?? []) ids.add(id);
  for (const id of tx.fallibleOffer?.keys() ?? []) ids.add(id);
  return [...ids].sort((a, b) => a - b);
}

function tokenKey(type: SummaryTokenType): string {
  return type.tag === 'dust' ? 'dust' : `${type.tag}:${type.raw}`;
}

function toTokenAmount(type: SummaryTokenType, amount: bigint): TxTokenAmount {
  return type.tag === 'dust'
    ? {kind: 'dust', tokenId: '', amount}
    : {kind: type.tag, tokenId: type.raw, amount};
}

/**
 * Sum the per-segment imbalances into what the wallet pays and what it gets
 * back. Fees are not included: they are computed only once the wallet has
 * balanced and proven its own segment, and they are always paid in DUST.
 *
 * Throws on a contract action of a kind it does not know, rather than count it
 * as one it does: an approval prompt must not present an unknown action as a
 * call.
 */
export function summarizeTransaction(tx: SummarizableTransaction): TransactionSummary {
  const totals = new Map<string, {type: SummaryTokenType; amount: bigint}>();
  for (const segment of segmentIds(tx)) {
    for (const [type, delta] of tx.imbalances(segment)) {
      const key = tokenKey(type);
      const entry = totals.get(key) ?? {type, amount: 0n};
      entry.amount += delta;
      totals.set(key, entry);
    }
  }

  const spends: TxTokenAmount[] = [];
  const receives: TxTokenAmount[] = [];
  for (const {type, amount} of totals.values()) {
    if (amount < 0n) spends.push(toTokenAmount(type, -amount));
    else if (amount > 0n) receives.push(toTokenAmount(type, amount));
  }

  let contractCalls = 0;
  let contractDeploys = 0;
  let maintenanceUpdates = 0;
  for (const intent of tx.intents?.values() ?? []) {
    for (const action of intent.actions) {
      // Told apart by field, not class: an action built by another copy of a ledger is no instance of ours.
      if ('entryPoint' in action) contractCalls += 1;
      else if ('initialState' in action) contractDeploys += 1;
      else if ('updates' in action) maintenanceUpdates += 1;
      else {
        // A kind a later ledger adds must be named here, not shown as a call.
        const unknown: never = action;
        throw new Error(`Unrecognised contract action: ${String(unknown)}`);
      }
    }
  }

  return {
    spends,
    receives,
    contractActions: contractCalls + contractDeploys + maintenanceUpdates,
    contractCalls,
    contractDeploys,
    maintenanceUpdates,
  };
}

/** Decode + summarize in one step, for the connector's approval prompt. */
export function summarizeConnectorTransaction(
  txBytes: Uint8Array,
  sealed: boolean,
  protocolVersion?: ProtocolVersion.ProtocolVersion,
): TransactionSummary {
  return summarizeTransaction(decodeConnectorTransaction(txBytes, sealed, protocolVersion));
}
