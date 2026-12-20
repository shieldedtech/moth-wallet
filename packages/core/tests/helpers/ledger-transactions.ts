// Minimal real transactions from each ledger, for tests that need bytes a
// ledger actually reads: one fallible unshielded output and no contract calls.

import * as ledgerV8 from '@midnightntwrk/wallet-sdk/ledger/v8';
import * as ledgerV9 from '@midnightntwrk/wallet-sdk/ledger/v9';
import * as ledgerV10 from '@midnightntwrk/wallet-sdk/ledger/v10';

export const OWNER = 'be5eb2579464f606ed883d18831617302f484e6ce3602b0e2725801b653cd19d';

// With no contract calls, proving only advances the stage marker.
const noProofs = {
  async check(): Promise<never> {
    throw new Error('unexpected proof check');
  },
  async prove(): Promise<never> {
    throw new Error('unexpected proving');
  },
};

/** Not yet proved. */
export function unprovenTransaction(ledger: 'v8'): ledgerV8.UnprovenTransaction;
export function unprovenTransaction(ledger: 'v9'): ledgerV9.UnprovenTransaction;
export function unprovenTransaction(ledger: 'v10'): ledgerV10.UnprovenTransaction;
export function unprovenTransaction(
  ledger: 'v8' | 'v9' | 'v10',
): ledgerV8.UnprovenTransaction | ledgerV9.UnprovenTransaction | ledgerV10.UnprovenTransaction {
  if (ledger === 'v8') {
    const intent = ledgerV8.Intent.new(new Date(Date.now() + 60_000));
    intent.fallibleUnshieldedOffer = ledgerV8.UnshieldedOffer.new(
      [],
      [{owner: OWNER, type: ledgerV8.nativeToken().raw, value: 1n}],
      [],
    );
    return ledgerV8.Transaction.fromParts('preprod', undefined, undefined, intent);
  }
  if (ledger === 'v10') {
    const intent = ledgerV10.Intent.new(new Date(Date.now() + 60_000));
    intent.fallibleUnshieldedOffer = ledgerV10.UnshieldedOffer.new(
      [],
      [{owner: OWNER, type: ledgerV10.nativeToken().raw, value: 1n}],
      [],
    );
    return ledgerV10.Transaction.fromParts('preprod', undefined, undefined, intent);
  }
  const intent = ledgerV9.Intent.new(new Date(Date.now() + 60_000));
  intent.fallibleUnshieldedOffer = ledgerV9.UnshieldedOffer.new(
    [],
    [{owner: OWNER, type: ledgerV9.nativeToken().raw, value: 1n}],
    [],
  );
  return ledgerV9.Transaction.fromParts('preprod', undefined, undefined, intent);
}

/** Proved but not yet bound. */
export async function unboundTransaction(ledger: 'v8' | 'v9' | 'v10'): Promise<{serialize(): Uint8Array; bind(): {serialize(): Uint8Array}}> {
  if (ledger === 'v8') {
    return unprovenTransaction('v8').prove(noProofs, ledgerV8.CostModel.initialCostModel());
  }
  if (ledger === 'v10') {
    return unprovenTransaction('v10').prove({...noProofs, lookupKey: async () => undefined}, ledgerV10.CostModel.initialCostModel());
  }
  return unprovenTransaction('v9').prove({...noProofs, lookupKey: async () => undefined}, ledgerV9.CostModel.initialCostModel());
}

/** Proved and bound: the only shape the network takes. */
export async function finalizedTransaction(ledger: 'v8' | 'v9' | 'v10'): Promise<{serialize(): Uint8Array}> {
  return (await unboundTransaction(ledger)).bind();
}
