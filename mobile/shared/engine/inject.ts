// Injected into DApp pages in Moth's in-app browser: installs `window.midnight.moth`, the
// dapp-connector-api InitialAPI, and `window.cardano.moth`, the CIP-30 bridge, as
// packages/extension/entrypoints/injected.ts does in a tab.
// Calls go to Swift over the `mothConnector` reply handler, which adds the frame's origin.
import type { ConnectedAPI, InitialAPI, KeyMaterialProvider, ProvingProvider } from '@midnightntwrk/dapp-connector-api';
import { decodeBigintJson, encodeBigintJson } from 'moth-ext/messaging/bigint-json';
import { connectorError } from 'moth-ext/connector/errors';
import { createProvingProxy } from 'moth-ext/connector/proving-proxy';
import type { PageClient } from 'moth-ext/messaging/page-transport';
import {
  API_VERSION,
  EXTENSION_METHODS,
  IMPLEMENTED_METHODS,
  WALLET_ICON,
  WALLET_ID,
  WALLET_NAME,
  WALLET_RDNS,
} from 'moth-ext/connector/constants';

type WireError = { code: never; reason: string; cip30?: { code: number; info: string } | { maxSize: number } };
type Reply = { ok: true; resultJson: string } | { ok: false; error: WireError };

// Captured now, so a page cannot swap the channel out after load.
const handler = (window as unknown as {
  webkit?: { messageHandlers?: { mothConnector?: { postMessage(v: unknown): Promise<string> } } };
}).webkit?.messageHandlers?.mothConnector;
const post = handler?.postMessage.bind(handler);

/** A page client over the Swift channel; `toError` shapes failures for the API that asked. */
function pageClient(toError: (error: WireError) => Error): PageClient {
  return {
    async request(method: string, paramsJson: string): Promise<string> {
      if (!post) throw connectorError('Disconnected', 'Moth is not available in this page');
      const reply = JSON.parse(await post({ method, paramsJson })) as Reply;
      if (!reply.ok) throw toError(reply.error);
      return reply.resultJson;
    },
  };
}

const client = pageClient(({ code, reason }) => connectorError(code, reason));

/** A CIP-30 error as the spec shapes it, still an Error for dApps that check. */
const cardanoClient = pageClient((error) => {
  const wire = error.cip30;
  if (!wire) return connectorError(error.code, error.reason);
  const err = new Error(error.reason);
  err.name = 'maxSize' in wire ? 'PaginateError' : 'APIError';
  return Object.assign(err, wire);
});

async function request(method: string, args: unknown[]): Promise<unknown> {
  return decodeBigintJson(await client.request(method, encodeBigintJson(args)));
}

function buildConnectedApi(): ConnectedAPI {
  const api = {} as Record<string, (...args: unknown[]) => Promise<unknown>>;
  for (const method of [...IMPLEMENTED_METHODS, ...EXTENSION_METHODS]) {
    if (method !== 'getProvingProvider') api[method] = (...args: unknown[]) => request(method, args);
  }

  // Functions cannot cross to Swift, so key material is resolved here for each proof; a
  // contract's prover key crosses once, in chunks, and is named by hash after that.
  api.getProvingProvider = async (candidate: unknown): Promise<ProvingProvider> => {
    const keys = candidate as Partial<KeyMaterialProvider> | null;
    if (!keys || typeof keys.getZKIR !== 'function' || typeof keys.getProverKey !== 'function' || typeof keys.getVerifierKey !== 'function') {
      throw connectorError('InvalidRequest', 'getProvingProvider requires a KeyMaterialProvider');
    }
    await request('getProvingProvider', []);
    return createProvingProxy(client, keys as KeyMaterialProvider, { subtle: globalThis.crypto?.subtle });
  };
  return Object.freeze(api) as unknown as ConnectedAPI;
}

const initialApi: InitialAPI = Object.freeze({
  rdns: WALLET_RDNS,
  name: WALLET_NAME,
  icon: WALLET_ICON,
  apiVersion: API_VERSION,
  async connect(networkId: string): Promise<ConnectedAPI> {
    await request('connect', [networkId]);
    return buildConnectedApi();
  },
});

// --- CIP-30 -----------------------------------------------------------------------------

const CIP30_METHODS = [
  'getNetworkId',
  'getBalance',
  'getUtxos',
  'getCollateral',
  'getUsedAddresses',
  'getUnusedAddresses',
  'getChangeAddress',
  'getRewardAddresses',
  'getExtensions',
  'signTx',
  'signData',
  'submitTx',
] as const;

const cardanoCall = async (method: string, args: unknown[]) =>
  decodeBigintJson(await cardanoClient.request(`cardano.${method}`, encodeBigintJson(args)));

/** Built fresh per enable, so revoking an origin leaves no live API behind. */
function buildCip30Api(): Record<string, unknown> {
  const api: Record<string, unknown> = {};
  for (const method of CIP30_METHODS) api[method] = (...args: unknown[]) => cardanoCall(method, args);
  api.experimental = Object.freeze({ getCollateral: api.getCollateral });
  return Object.freeze(api);
}

const cardanoApi = Object.freeze({
  apiVersion: '0.1.0',
  name: WALLET_NAME,
  icon: WALLET_ICON,
  supportedExtensions: [],
  async isEnabled(): Promise<boolean> {
    return Boolean(await cardanoCall('isEnabled', []));
  },
  async enable(extensions?: readonly { cip: number }[]): Promise<Record<string, unknown>> {
    await cardanoCall('enable', [extensions]);
    return buildCip30Api();
  },
});

const cardanoRoot = window as unknown as { cardano?: Record<string, unknown> };
cardanoRoot.cardano = cardanoRoot.cardano ?? {};
Object.defineProperty(cardanoRoot.cardano, WALLET_ID, { value: cardanoApi, writable: false, configurable: false, enumerable: true });

const root = window as unknown as { midnight?: Record<string, unknown> };
root.midnight = root.midnight ?? {};
Object.defineProperty(root.midnight, WALLET_ID, { value: initialApi, writable: false, configurable: false, enumerable: true });
