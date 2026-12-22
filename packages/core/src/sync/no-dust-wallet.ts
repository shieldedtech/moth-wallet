// SPDX-FileCopyrightText: Copyright (C) Shielded Technologies
// SPDX-License-Identifier: Apache-2.0
//
// Stand-in DUST wallet for DUST-free networks (MIP-0042 `dust: false`).
//
// Always synced with zero balance, zero cap, and empty coin lists so the facade
// never queries DUST endpoints the network does not serve, while still returning
// the wallet-derived DUST address from the seed.

import * as Rx from 'rxjs';
import {DustAddress, DustWalletState, SyncProgress, VariantState} from '@midnightntwrk/wallet-sdk';
import * as ledgerV9 from '@midnightntwrk/wallet-sdk/ledger/v9';
import type {DustWallet} from '@midnightntwrk/wallet-sdk/dust';
import type {DefaultConfiguration} from '@midnightntwrk/wallet-sdk/facade';

const NO_DUST_ERROR = 'This network operates without DUST: transactions pay no DUST fee';

export function createNoDustWallet(
  config: {readonly forks: NonNullable<DefaultConfiguration['forks']>},
  dustSeed: Uint8Array,
): DustWallet {
  const key = ledgerV9.DustSecretKey.fromSeed(dustSeed);
  const publicKey = key.publicKey;
  key.clear();

  const refuse = (): never => {
    throw new Error(NO_DUST_ERROR);
  };
  const refused = async (): Promise<never> => refuse();
  const noop = async (): Promise<void> => {};

  const state = new DustWalletState(config.forks.v9, VariantState.seal('no-dust', null), {
    progress: () => SyncProgress.createSyncProgress({isConnected: true}),
    totalCoins: () => [],
    availableCoins: () => [],
    pendingCoins: () => [],
    publicKey: () => publicKey,
    address: () => new DustAddress(publicKey),
    balance: () => 0n,
    estimateDustGeneration: refuse,
    splitNightUtxos: refuse,
    serialize: () => '',
  });

  return {
    state: new Rx.BehaviorSubject(state),
    start: noop,
    stepSync: noop,
    stop: noop,
    revertTransaction: noop,
    calculateFee: async () => 0n,
    estimateFee: async () => 0n,
    serializeState: async () => '',
    waitForSyncedState: async () => state,
    getAddress: async () => new DustAddress(publicKey),
    createDustGenerationTransaction: refused,
    splitNightUtxosForDustRegistration: refused,
    attachDustRegistration: refused,
    addDustGenerationSignature: refused,
    addDustRegistrationSignature: refused,
    balanceTransactions: refused,
    waitForGeneratedDust: refused,
    ensureFeeCoverage: refused,
  } as unknown as DustWallet;
}
