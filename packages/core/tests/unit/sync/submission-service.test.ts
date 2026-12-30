// A send must not wait on a node that is not there (#341): the wait is bounded,
// the failure says nothing was sent, and the facade reads it as releasable.

import {afterEach, describe, expect, it} from 'vitest';
import {Duration, Effect, Stream} from 'effect';
import type {FinalizedTx} from '@midnightntwrk/wallet-sdk';
import {classifySubmissionFailure, type SubmissionService} from '@midnightntwrk/wallet-sdk/capabilities/submission';
import {NodeClient, NodeClientError, SubmissionEvent} from '@midnightntwrk/wallet-sdk/node-client/effect';
import {makeSubmittedOnlySubmissionService} from '../../../src/sync/submission-service.js';
import {errorChainMessage} from '../../../src/types/errors.js';

const NODE = new URL('ws://node.example:9944');
const transaction = {serialize: () => new Uint8Array([1, 2, 3])} as unknown as FinalizedTx;

type Sent = ReturnType<NodeClient.Service['sendMidnightTransaction']>;

/** A node client whose only working call is the submission, answered by `send`. */
const clientSending = (send: () => Sent): NodeClient.Service =>
  ({sendMidnightTransaction: send}) as unknown as NodeClient.Service;

const submitted = (): Sent =>
  Stream.make(SubmissionEvent.Submitted({tx: transaction.serialize() as never, txHash: '0xabc'}));

const services: SubmissionService<FinalizedTx>[] = [];
const service = (...args: Parameters<typeof makeSubmittedOnlySubmissionService>) => {
  const made = makeSubmittedOnlySubmissionService(...args);
  services.push(made);
  return made;
};
afterEach(async () => {
  await Promise.all(services.splice(0).map((made) => made.close()));
});

const rejectionOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => {
      throw new Error('expected the submission to be rejected');
    },
    (rejection: unknown) => rejection
  );

describe('makeSubmittedOnlySubmissionService', () => {
  it("resolves once the pool has the transaction, though the facade asks for 'Finalized'", async () => {
    const submission = service(NODE, {makeClient: () => Effect.succeed(clientSending(submitted))});

    const event = await submission.submitTransaction(transaction, 'Finalized');

    expect(event._tag).toBe('Submitted');
  });

  it('fails a send within the bound when nothing listens at the node URL, as never sent', async () => {
    const closedPort = new URL('ws://127.0.0.1:1');
    const submission = service(closedPort, {connectTimeout: Duration.seconds(2)});

    const started = Date.now();
    const rejection = await rejectionOf(submission.submitTransaction(transaction, 'Finalized'));

    expect(Date.now() - started).toBeLessThan(10_000);
    expect(classifySubmissionFailure(rejection)._tag).toBe('NotIncluded');
    expect(errorChainMessage(rejection)).toContain('ws://127.0.0.1:1/ could not be reached');
    expect(errorChainMessage(rejection)).toContain('not sent');
  });

  it('sends through a node that comes back, without being rebuilt', async () => {
    let builds = 0;
    const submission = service(NODE, {
      connectTimeout: Duration.seconds(10),
      makeClient: () =>
        ++builds === 1
          ? Effect.fail(new NodeClientError.ConnectionError({message: 'Could not connect'}))
          : Effect.succeed(clientSending(submitted)),
    });

    const event = await submission.submitTransaction(transaction, 'Finalized');

    expect(event._tag).toBe('Submitted');
    expect(builds).toBe(2);
  });

  it('reports a connection lost after the client was built as never sent, naming the node', async () => {
    const lost = (): Sent =>
      Stream.fail(new NodeClientError.ConnectionError({message: 'Could not connect before the timeout elapsed'}));
    const submission = service(NODE, {makeClient: () => Effect.succeed(clientSending(lost))});

    const rejection = await rejectionOf(submission.submitTransaction(transaction, 'Finalized'));

    expect(classifySubmissionFailure(rejection)._tag).toBe('NotIncluded');
    expect(errorChainMessage(rejection)).toContain('ws://node.example:9944/ could not be reached');
  });

  it("leaves a failure after the bytes were sent undetermined, under the SDK's own message", async () => {
    const dropped = (): Sent =>
      Stream.fail(
        new NodeClientError.SubmissionError({
          message: 'Transaction submission failed',
          txData: transaction.serialize() as never,
          cause: new Error('disconnected from ws://node.example:9944: 1006'),
        })
      );
    const submission = service(NODE, {makeClient: () => Effect.succeed(clientSending(dropped))});

    const rejection = await rejectionOf(submission.submitTransaction(transaction, 'Finalized'));

    expect(classifySubmissionFailure(rejection)._tag).toBe('Undetermined');
    expect(errorChainMessage(rejection)).toMatch(/^Transaction submission error: /);
  });

  it('fails a send made after close instead of leaving it waiting', async () => {
    const submission = service(NODE, {makeClient: () => Effect.never});
    await submission.close();

    const rejection = await rejectionOf(submission.submitTransaction(transaction, 'Finalized'));

    expect(errorChainMessage(rejection)).toContain('closed before it connected');
  });
});
