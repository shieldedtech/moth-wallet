// Stands in for `cross-fetch` in the proof provider (see fetch-hook.ts), in the shape
// cross-fetch exports. A proof server sends nothing until the proof is done, so this
// fetch never gives up waiting: the provider's own AbortSignal bounds the request.

import { Agent, Headers, Request, Response, fetch as undiciFetch } from 'undici';

const dispatcher = new Agent({ headersTimeout: 0, bodyTimeout: 0 });

const fetch = ((input: Parameters<typeof undiciFetch>[0], init?: Parameters<typeof undiciFetch>[1]) =>
  undiciFetch(input, { ...init, dispatcher })) as unknown as typeof globalThis.fetch;

export default fetch;
export { fetch, Headers, Request, Response };
