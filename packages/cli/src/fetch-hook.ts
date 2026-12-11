// midnight-js's indexer client imports `cross-fetch`, which on Node is
// node-fetch 2. From Node 26 node-fetch 2 cannot read a compressed response, and
// every indexer query fails with "Invalid response body … Premature close". The
// SDK takes no fetch of its own, so the indexer client's import of `cross-fetch`,
// in any copy of midnight-js including a contract project's own, is resolved to
// a shim over Node's built-in fetch instead.
//
// Only the indexer client: the proof provider keeps node-fetch, because the
// proof server sends nothing until a proof is done and the built-in fetch gives
// up on headers after 300 s (midnight-js#1212).

import { registerHooks } from 'node:module';

export const FETCH_SHIM_URL = new URL('./fetch-shim.js', import.meta.url).href;

const INDEXER_CLIENT = '/@midnight-ntwrk/midnight-js-indexer-public-data-provider/';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cross-fetch' && context.parentURL?.includes(INDEXER_CLIENT)) {
      return { url: FETCH_SHIM_URL, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
