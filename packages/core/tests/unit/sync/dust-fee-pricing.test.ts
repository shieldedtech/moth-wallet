// Pins what moth's DUST fee rests on. Balancing prices a transaction before it
// is proved, so that price must still cover the proven transaction, and the fee
// must follow what the transaction carries rather than a flat sum.

import {describe, expect, it} from 'vitest';
import * as ledgerV8 from '@midnightntwrk/wallet-sdk/ledger/v8';
import * as ledgerV9 from '@midnightntwrk/wallet-sdk/ledger/v9';
import {
  DUST_COST_PARAMETERS,
  TerminatingDustTransacting,
  TerminatingDustTransactingV2,
} from '../../../src/sync/dust-transacting.js';

const OWNER = 'be5eb2579464f606ed883d18831617302f484e6ce3602b0e2725801b653cd19d';
const SEED = new Uint8Array(32).fill(7);
const config = {networkId: 'preprod', costParameters: DUST_COST_PARAMETERS} as never;
const noContext = () => ({}) as never;

interface Priced {
  fees(params: never): bigint;
}
interface Unproven {
  eraseProofs(): Priced;
  mockProve(): Priced;
}

// A shielded output, which carries a proof, beside an unshielded offer with `outputs` outputs.
const variants = [
  {
    name: 'V1 (ledger-v8)',
    params: ledgerV8.LedgerParameters.initialParameters(),
    transfer: (outputs: number): Unproven => {
      const keys = ledgerV8.ZswapSecretKeys.fromSeed(SEED);
      const coin = ledgerV8.createShieldedCoinInfo(ledgerV8.shieldedToken().raw, 1n);
      const shielded = ledgerV8.ZswapOutput.new(coin, 0, keys.coinPublicKey, keys.encryptionPublicKey);
      const intent = ledgerV8.Intent.new(new Date(Date.now() + 60_000));
      intent.guaranteedUnshieldedOffer = ledgerV8.UnshieldedOffer.new(
        [],
        Array.from({length: outputs}, () => ({owner: OWNER, type: ledgerV8.nativeToken().raw, value: 1n})),
        [],
      );
      return ledgerV8.Transaction.fromParts('preprod', ledgerV8.ZswapOffer.fromOutput(shielded, coin.type, coin.value), undefined, intent);
    },
    charge: (tx: Priced, params: unknown) =>
      new TerminatingDustTransacting(config, noContext).calculateFee(tx as never, params as never),
  },
  {
    name: 'V2 (ledger-v9)',
    params: ledgerV9.LedgerParameters.initialParameters(),
    transfer: (outputs: number): Unproven => {
      const keys = ledgerV9.ZswapSecretKeys.fromSeed(SEED);
      const coin = ledgerV9.createShieldedCoinInfo(ledgerV9.shieldedToken().raw, 1n);
      const shielded = ledgerV9.ZswapOutput.new(coin, 0, keys.coinPublicKey, keys.encryptionPublicKey);
      const intent = ledgerV9.Intent.new(new Date(Date.now() + 60_000));
      intent.guaranteedUnshieldedOffer = ledgerV9.UnshieldedOffer.new(
        [],
        Array.from({length: outputs}, () => ({owner: OWNER, type: ledgerV9.nativeToken().raw, value: 1n})),
        [],
      );
      return ledgerV9.Transaction.fromParts('preprod', ledgerV9.ZswapOffer.fromOutput(shielded, coin.type, coin.value), undefined, intent);
    },
    charge: (tx: Priced, params: unknown) =>
      new TerminatingDustTransactingV2(config, noContext).calculateFee(tx as never, params as never),
  },
] as const;

describe.each(variants)('DUST fee pricing, $name', (variant) => {
  // What balancing charges: the proof-erased form, through moth's cost parameters.
  const charged = (outputs: number) => variant.charge(variant.transfer(outputs).eraseProofs(), variant.params);
  const proven = (outputs: number) => variant.transfer(outputs).mockProve().fees(variant.params as never);

  it('charges more for a transaction that carries more', () => {
    expect(charged(2)).toBeGreaterThan(charged(1));
    expect(charged(5)).toBeGreaterThan(charged(2));
  });

  it("covers the proven transaction's price, by a margin on that price rather than a flat sum", () => {
    for (const outputs of [1, 2, 5]) {
      const price = proven(outputs);
      const fee = charged(outputs);
      expect(fee, `${outputs} outputs`).toBeGreaterThan(price);
      // A flat sum on top of the price shows as a ratio well above the block margin's.
      expect(Number((fee * 100n) / price), `${outputs} outputs`).toBeGreaterThanOrEqual(110);
      expect(Number((fee * 100n) / price), `${outputs} outputs`).toBeLessThanOrEqual(130);
    }
  });
});
