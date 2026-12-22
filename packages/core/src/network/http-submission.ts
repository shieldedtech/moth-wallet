// SPDX-FileCopyrightText: Copyright (C) Shielded Technologies
// SPDX-License-Identifier: Apache-2.0
//
// MIP-0042 HTTP transaction submission service.
//
// POSTs finalized transaction bytes as `application/octet-stream` and classifies
// the relay response into:
// - 'included': HTTP 200 with positive integer `height` and integer `status` 0 or 1
// - 'refused': HTTP 200 with `worker_rejected: true`, HTTP 200 with positive integer
//   `height` and another integer `status`, or HTTP 400/413/415
// - 'untaken': HTTP 429, or HTTP 503 with JSON `error` of "busy" or "submission_disabled"
// - 'undetermined': everything else (timeouts, lost replies, 502/504, malformed fields,
//   `status_name` of "panicked" or "outcome_unknown", non-boolean `worker_rejected`)
//
// Refused and untaken responses wrap a NodeClientError inside SubmissionError so
// WalletFacade classifies them as `NotIncluded` and releases reservations attributable
// solely to this submission. Undetermined responses throw a plain Error so inputs stay
// reserved until indexer reconciliation or transaction expiry.

import type {FinalizedTx} from '@midnightntwrk/wallet-sdk';
import {
  SubmissionError,
  SubmissionEvent,
  type SubmissionService,
} from '@midnightntwrk/wallet-sdk/capabilities/submission';
import {NodeClientError} from '@midnightntwrk/wallet-sdk/node-client/effect';

export type HttpSubmissionOutcome = 'included' | 'refused' | 'untaken' | 'undetermined';

const DEFAULT_TIMEOUT_MS = 75_000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Classify a MIP-0042 HTTP relay response from its HTTP status and parsed JSON body. */
export function classifyHttpSubmissionResponse(status: number, body: unknown): HttpSubmissionOutcome {
  if (status === 200) {
    if (!isPlainObject(body)) return 'undetermined';
    if ('worker_rejected' in body && body.worker_rejected !== undefined) {
      if (typeof body.worker_rejected !== 'boolean') return 'undetermined';
      if (body.worker_rejected) return 'refused';
    }
    if (body.status_name === 'panicked' || body.status_name === 'outcome_unknown') {
      return 'undetermined';
    }
    const height = body.height;
    const txStatus = body.status;
    if (typeof height !== 'number' || !Number.isSafeInteger(height) || height <= 0) {
      return 'undetermined';
    }
    if (typeof txStatus !== 'number' || !Number.isSafeInteger(txStatus)) {
      return 'undetermined';
    }
    return txStatus === 0 || txStatus === 1 ? 'included' : 'refused';
  }
  if (status === 400 || status === 413 || status === 415) return 'refused';
  if (status === 429) return 'untaken';
  if (status === 503 && isPlainObject(body) && (body.error === 'busy' || body.error === 'submission_disabled')) {
    return 'untaken';
  }
  return 'undetermined';
}

export function makeHttpSubmissionService(
  submitUrl: string,
  fetchImpl: typeof fetch = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): SubmissionService<FinalizedTx> {
  return {
    submitTransaction: (async (tx: FinalizedTx) => {
      const bytes = tx.serialize();
      let status: number;
      let body: unknown;
      try {
        const response = await fetchImpl(submitUrl, {
          method: 'POST',
          headers: {'content-type': 'application/octet-stream'},
          body: new Uint8Array(bytes),
          credentials: 'omit',
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
        });
        status = response.status;
        const text = await response.text().catch(() => '');
        if (text) {
          try {
            body = JSON.parse(text);
          } catch {
            body = undefined;
          }
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(
          `Transaction submission outcome unknown (${reason}): the transaction may still be included`,
        );
      }

      const outcome = classifyHttpSubmissionResponse(status, body);
      const record = isPlainObject(body) ? body : {};
      const detail = String(record.status_name ?? record.error ?? `HTTP ${status}`);

      if (outcome === 'included') {
        const txHash = typeof record.hash === 'string' ? record.hash : '';
        return SubmissionEvent.Submitted({tx: bytes, txHash});
      }
      if (outcome === 'refused') {
        const message = `The relay refused the transaction (${detail})`;
        throw new SubmissionError({
          message,
          cause: new NodeClientError.TransactionInvalidError({message, txData: bytes}),
        });
      }
      if (outcome === 'untaken') {
        const message = `The relay did not accept the transaction (${detail})`;
        throw new SubmissionError({
          message,
          cause: new NodeClientError.ConnectionError({message}),
        });
      }
      const hashNote = typeof record.hash === 'string' && record.hash ? `, hash ${record.hash}` : '';
      throw new Error(
        `Transaction submission outcome unknown (${detail}${hashNote}): inputs remain reserved until reconciliation or expiry`,
      );
    }) as SubmissionService<FinalizedTx>['submitTransaction'],
    close: async () => {},
  };
}
