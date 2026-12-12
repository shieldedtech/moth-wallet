// Stands in for `cross-fetch` (see fetch-hook.ts) with Node's built-in fetch,
// in the shape cross-fetch exports: the function as default and as `fetch`,
// plus the classes that go with it.

const fetch: typeof globalThis.fetch = (input, init) => globalThis.fetch(input, init);

export default fetch;
export { fetch };
export const Headers = globalThis.Headers;
export const Request = globalThis.Request;
export const Response = globalThis.Response;
