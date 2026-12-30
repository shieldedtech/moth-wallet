// The facade's submission service, built on the SDK's node client instead of
// the SDK's default service, which waits for a node without limit. Free of
// node:* imports and side effects, like wallet-sync, so it bundles for the browser.

import {Cause, Duration, Effect, Exit, Fiber, Schedule, Scope} from 'effect';
import {SerializedTransaction, type FinalizedTx} from '@midnightntwrk/wallet-sdk';
import {SubmissionError, type SubmissionService} from '@midnightntwrk/wallet-sdk/capabilities/submission';
import {NodeClient, NodeClientError, PolkadotNodeClient} from '@midnightntwrk/wallet-sdk/node-client/effect';

/** How long a submission waits for a connection to the node before it fails unsent. */
export const NODE_CONNECT_TIMEOUT = Duration.seconds(30);

/** The pause between attempts to build the node client while the node is away. */
const CLIENT_BUILD_RETRY_DELAY = Duration.seconds(1);

type MakeNodeClient = (config: {
  nodeURL: URL;
  reconnectionTimeout: Duration.Duration;
}) => Effect.Effect<NodeClient.Service, NodeClientError.NodeClientError, Scope.Scope>;

export interface SubmissionServiceOptions {
  /** Bounds each wait for the node: for the client to be built, and for its socket to reopen. */
  readonly connectTimeout?: Duration.Duration;
  /** Builds the node client; the SDK's Polkadot client unless a test supplies its own. */
  readonly makeClient?: MakeNodeClient;
}

/**
 * A submission service that resolves once the node's pool has the transaction
 * ('Submitted'), whatever level the facade asks for, and fails within
 * `connectTimeout` when the node cannot be reached.
 *
 * `WalletFacade.submitTransaction` always asks for 'Finalized', which holds a
 * send for a block or more; in the extension that outlasts the message port the
 * reply travels on. Inclusion is reported afterwards by sync and history.
 *
 * A wait for the node that times out fails with the node client's
 * `ConnectionError`, raised before any bytes are sent, so the facade releases
 * the coins the transaction booked.
 */
export function makeSubmittedOnlySubmissionService(
  relayURL: URL,
  options: SubmissionServiceOptions = {}
): SubmissionService<FinalizedTx> {
  const connectTimeout = options.connectTimeout ?? NODE_CONNECT_TIMEOUT;
  const makeClient: MakeNodeClient = options.makeClient ?? ((config) => PolkadotNodeClient.make(config));
  const node = relayURL.toString();

  // The client is built in the background, and a build that times out is followed by another,
  // so a node that comes back is picked up without a restart.
  const scope = Effect.runSync(Scope.make());
  const clientBuild = Effect.suspend(() => makeClient({nodeURL: relayURL, reconnectionTimeout: connectTimeout})).pipe(
    Effect.retry(Schedule.spaced(CLIENT_BUILD_RETRY_DELAY)),
    Effect.provideService(Scope.Scope, scope),
    Effect.runFork
  );

  const client = Fiber.await(clientBuild).pipe(
    Effect.timeoutFail({
      duration: connectTimeout,
      onTimeout: () =>
        new NodeClientError.ConnectionError({
          message: `Could not connect to ${node} within ${Duration.toSeconds(connectTimeout)} seconds`,
        }),
    }),
    // Only `close` interrupts the build, and a build it interrupted never produces a client.
    Effect.flatMap((exit) =>
      Exit.isFailure(exit) && Cause.isInterruptedOnly(exit.cause)
        ? Effect.fail(
            new NodeClientError.ConnectionError({
              message: `The submission service was closed before it connected to ${node}`,
            })
          )
        : exit
    )
  );

  const submit = (transaction: FinalizedTx) =>
    NodeClient.sendMidnightTransactionAndWait(SerializedTransaction.from(transaction), 'Submitted').pipe(
      Effect.provideServiceEffect(NodeClient.NodeClient, client),
      Effect.mapError(
        (cause) =>
          new SubmissionError({
            message:
              cause._tag === 'ConnectionError'
                ? `The node at ${node} could not be reached, so the transaction was not sent`
                : 'Transaction submission error',
            cause,
          })
      ),
      Effect.runPromise
    );

  return {
    submitTransaction: submit as SubmissionService<FinalizedTx>['submitTransaction'],
    close: () =>
      Fiber.interrupt(clientBuild).pipe(
        Effect.zipRight(Scope.close(scope, Exit.void)),
        Effect.ignoreLogged,
        Effect.runPromise
      ),
  };
}
