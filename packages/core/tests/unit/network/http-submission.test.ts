// SPDX-FileCopyrightText: Copyright (C) Shielded Technologies
// SPDX-License-Identifier: Apache-2.0

import {afterEach, describe, expect, it, vi} from 'vitest';
import {classifySubmissionFailure} from '@midnightntwrk/wallet-sdk/capabilities/submission';
import * as ledgerV9 from '@midnightntwrk/wallet-sdk/ledger/v9';
import {
  classifyHttpSubmissionResponse,
  makeHttpSubmissionService,
  type HttpSubmissionOutcome,
} from '../../../src/network/http-submission.js';
import {IndexerClient} from '../../../src/network/indexer-client.js';
import {createNoDustWallet} from '../../../src/sync/no-dust-wallet.js';

describe('MIP-0042 HTTP submission response classification', () => {
  it.each<[number, unknown, HttpSubmissionOutcome]>([
    // Concrete table from MIP-0042
    [200, {status: 0, height: 42}, 'included'],
    [200, {status: 1, height: 42}, 'included'],
    [200, {worker_rejected: true}, 'refused'],
    [200, {status: 2, height: 42, worker_rejected: false}, 'refused'],
    [503, {error: 'busy'}, 'untaken'],
    [200, {status: 0, height: 42, status_name: 'outcome_unknown'}, 'undetermined'],
    [200, {height: 42}, 'undetermined'],
    [504, undefined, 'undetermined'],
    // Additional spec boundaries
    [503, {error: 'submission_disabled'}, 'untaken'],
    [503, {error: 'other'}, 'undetermined'],
    [400, {}, 'refused'],
    [413, {}, 'refused'],
    [415, {}, 'refused'],
    [429, {}, 'untaken'],
    [200, {status: 0, height: 42, status_name: 'panicked'}, 'undetermined'],
    [200, {worker_rejected: 'yes', status: 0, height: 42}, 'undetermined'],
    [200, {status: '0', height: 42}, 'undetermined'],
    [200, {status: 0, height: 0}, 'undetermined'],
    [200, {status: 0, height: 1.5}, 'undetermined'],
    [200, null, 'undetermined'],
    [200, [], 'undetermined'],
  ])('HTTP %i with %j -> %s', (status, body, expected) => {
    expect(classifyHttpSubmissionResponse(status, body)).toBe(expected);
  });
});

describe('makeHttpSubmissionService', () => {
  const fakeTx = {serialize: () => new Uint8Array([0xde, 0xad, 0xbe, 0xef])} as never;

  function mockFetch(status: number, body?: unknown) {
    return vi.fn<typeof fetch>().mockResolvedValue(
      new Response(body === undefined ? '' : JSON.stringify(body), {status}),
    );
  }

  it('POSTs raw transaction bytes as application/octet-stream and resolves on inclusion', async () => {
    const fetchImpl = mockFetch(200, {status: 0, height: 42, hash: 'aa'.repeat(32)});
    const service = makeHttpSubmissionService('https://relay.example/tx', fetchImpl);

    const event = await service.submitTransaction(fakeTx, 'Finalized');
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://relay.example/tx',
      expect.objectContaining({
        method: 'POST',
        headers: {'content-type': 'application/octet-stream'},
      }),
    );
    expect(event._tag).toBe('Submitted');
  });

  it('classifies definitive rejections and untaken responses as NotIncluded (releases reservations)', async () => {
    for (const [status, body] of [
      [200, {worker_rejected: true}],
      [200, {status: 2, height: 42, worker_rejected: false}],
      [503, {error: 'busy'}],
    ] as const) {
      const service = makeHttpSubmissionService('https://relay.example/tx', mockFetch(status, body));
      const err = await service.submitTransaction(fakeTx, 'Finalized').catch((e: unknown) => e);
      expect(classifySubmissionFailure(err)._tag).toBe('NotIncluded');
    }
  });

  it('classifies uncertain responses and network failures as Undetermined (retains reservations)', async () => {
    for (const [status, body] of [
      [200, {status: 0, height: 42, status_name: 'outcome_unknown'}],
      [200, {height: 42}],
      [504, undefined],
    ] as const) {
      const service = makeHttpSubmissionService('https://relay.example/tx', mockFetch(status, body));
      const err = await service.submitTransaction(fakeTx, 'Finalized').catch((e: unknown) => e);
      expect(classifySubmissionFailure(err)._tag).toBe('Undetermined');
    }

    const fetchFail = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('network down'));
    const service = makeHttpSubmissionService('https://relay.example/tx', fetchFail);
    const err = await service.submitTransaction(fakeTx, 'Finalized').catch((e: unknown) => e);
    expect(classifySubmissionFailure(err)._tag).toBe('Undetermined');
  });
});

describe('MIP-0042 core helpers', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('IndexerClient.getGenesisHash normalizes a valid 64-hex hash and rejects missing/malformed responses', async () => {
    const hash = 'AB'.repeat(32);
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({data: {block: {hash}}}), {status: 200}),
    ) as unknown as typeof fetch;
    const client = new IndexerClient('https://indexer.example/graphql');
    await expect(client.getGenesisHash()).resolves.toBe(hash.toLowerCase());

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({data: {block: {hash: 'not-hex'}}}), {status: 200}),
    ) as unknown as typeof fetch;
    await expect(client.getGenesisHash()).rejects.toThrow(/first-block hash/i);
  });

  it('createNoDustWallet reports synced zero balance, wallet-derived address, and refuses DUST operations', async () => {
    const seed = new Uint8Array(32).fill(7);
    const wallet = createNoDustWallet({forks: {v9: {ledger: ledgerV9} as never} as never}, seed);
    const state = await wallet.waitForSyncedState();
    expect(state.balance(new Date())).toBe(0n);
    expect(state.progress.isStrictlyComplete()).toBe(true);
    expect(state.totalCoins).toEqual([]);
    expect(state.availableCoins).toEqual([]);
    expect(state.pendingCoins).toEqual([]);
    expect(await wallet.calculateFee([] as never)).toBe(0n);
    expect(await wallet.estimateFee([] as never)).toBe(0n);
    expect((await wallet.getAddress()).publicKey).toEqual(state.address.publicKey);
    await expect(wallet.createDustGenerationTransaction(new Date(), new Date(), [], {} as never, {} as never)).rejects.toThrow(
      /without DUST/i,
    );
  });
});
