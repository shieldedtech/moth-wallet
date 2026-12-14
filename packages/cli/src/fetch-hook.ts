// midnight-js's indexer client and proof provider import `cross-fetch`, which on
// Node is node-fetch 2. From Node 26 node-fetch 2 cannot read a response body at
// all, and every request fails with "Invalid response body … Premature close". The
// SDK takes no fetch of its own, so both clients' import of `cross-fetch`, in any
// copy of midnight-js including a contract project's own, is resolved to a shim.
//
// The indexer client gets Node's built-in fetch. The proof provider gets undici's,
// with no timeouts, because the built-in fetch gives up after 300 s without
// headers and a proof server sends none until a proof is done (midnight-js#1212).

import { registerHooks } from 'node:module';

export const FETCH_SHIM_URL = new URL('./fetch-shim.js', import.meta.url).href;
export const PROOF_FETCH_SHIM_URL = new URL('./proof-fetch-shim.js', import.meta.url).href;

const SHIMS: ReadonlyArray<readonly [client: string, shim: string]> = [
  ['/@midnight-ntwrk/midnight-js-indexer-public-data-provider/', FETCH_SHIM_URL],
  ['/@midnight-ntwrk/midnight-js-http-client-proof-provider/', PROOF_FETCH_SHIM_URL],
];

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cross-fetch') {
      const shim = SHIMS.find(([client]) => context.parentURL?.includes(client))?.[1];
      if (shim) return { url: shim, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
