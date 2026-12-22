import type { NetworkConfig } from '@shieldedtech/moth-browser';
import {
  networkStorageKey,
  proverConfigsEqual,
  resolveProverConfig,
} from '@shieldedtech/moth-wallet/types/network';

/** Whether a sync engine started with `a` talks to the same profile, endpoints and prover as one started with `b`. */
export function sameEndpoints(a: NetworkConfig, b: NetworkConfig): boolean {
  return (
    a.id === b.id &&
    networkStorageKey(a) === networkStorageKey(b) &&
    a.nodeUrl === b.nodeUrl &&
    a.indexerUrl === b.indexerUrl &&
    a.indexerWsUrl === b.indexerWsUrl &&
    (a.submissionTransport ?? 'node') === (b.submissionTransport ?? 'node') &&
    (a.dust !== false) === (b.dust !== false) &&
    a.genesisHash === b.genesisHash &&
    proverConfigsEqual(resolveProverConfig(a), resolveProverConfig(b))
  );
}
