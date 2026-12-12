// Installed inside the wallet worker (and the dev inline host). The worker must
// not import @webext-core/messaging: the page side calls sendMessage through
// setPageProofBridge. A remote pinned server is proved by the local daemon.
// Loopback never reaches this bridge.

import {
  setRemoteProofBridge,
  type RemoteProofKeyMaterial,
  type RemoteProofRequest,
  type RemoteProofResult,
} from '@shieldedtech/moth-wallet/proof/provider';
import {
  pageProofBridge,
  type RemoteProofWireRequest,
  type RemoteProofWireResult,
} from './proof-bridge-page';

export { setPageProofBridge, type RemoteProofWireRequest, type RemoteProofWireResult } from './proof-bridge-page';

const BRIDGE_TIMEOUT_MS = 6 * 60_000;

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i]!.toString(16).padStart(2, '0');
  return out;
}

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function keyMaterialWire(material: RemoteProofKeyMaterial | undefined): RemoteProofWireRequest['keyMaterial'] | undefined {
  if (!material) return undefined;
  const wire = {
    ...(material.ir ? { irHex: toHex(material.ir) } : {}),
    ...(material.proverKey ? { proverKeyHex: toHex(material.proverKey) } : {}),
    ...(material.verifierKey ? { verifierKeyHex: toHex(material.verifierKey) } : {}),
  };
  return Object.keys(wire).length > 0 ? wire : undefined;
}

export function remoteProofRequestToWire(request: RemoteProofRequest): RemoteProofWireRequest {
  const keyMaterial = keyMaterialWire(request.keyMaterial);
  return {
    op: request.op,
    url: request.url,
    attestation: request.attestation,
    kind: request.kind,
    ledger: request.ledger,
    ...(request.preimage ? { preimageHex: toHex(request.preimage) } : {}),
    ...(request.keyLocation ? { keyLocation: request.keyLocation } : {}),
    ...(request.overwriteBindingInput !== undefined
      ? { overwriteBindingInput: request.overwriteBindingInput.toString() }
      : {}),
    ...(keyMaterial ? { keyMaterial } : {}),
  };
}

export function remoteProofResultFromWire(result: RemoteProofWireResult): RemoteProofResult {
  return {
    ...(result.check
      ? { check: result.check.map((value) => (value === null ? undefined : BigInt(value))) }
      : {}),
    ...(result.proofHex ? { proof: fromHex(result.proofHex) } : {}),
  };
}

function nodeWalletError(url: string): Error {
  return new Error(
    `Checking the proof server at ${url} needs the Node wallet (CLI, TUI, or daemon). The witness was not sent.`,
  );
}

interface Pending {
  resolve: (result: RemoteProofResult) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const pending = new Map<number, Pending>();
let nextId = 1;
let listening = false;

function runningInWorker(): boolean {
  return typeof WorkerGlobalScope !== 'undefined' && typeof self !== 'undefined' && self instanceof WorkerGlobalScope;
}

function onWorkerMessage(event: MessageEvent): void {
  const data = event.data as {
    kind?: string;
    id?: number;
    ok?: boolean;
    result?: RemoteProofWireResult;
    error?: string;
  } | null;
  if (!data || data.kind !== 'remote-proof-result' || typeof data.id !== 'number') return;
  const entry = pending.get(data.id);
  if (!entry) return;
  pending.delete(data.id);
  clearTimeout(entry.timer);
  if (data.ok) entry.resolve(remoteProofResultFromWire(data.result ?? {}));
  else entry.reject(new Error(data.error || 'The local proof bridge failed. The witness was not sent.'));
}

function ensureListener(): void {
  if (listening || typeof self === 'undefined' || typeof self.addEventListener !== 'function') return;
  listening = true;
  self.addEventListener('message', onWorkerMessage as EventListener);
}

function postToPage(url: string, request: RemoteProofWireRequest): Promise<RemoteProofResult> {
  ensureListener();
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Checking the proof server at ${url} timed out. The witness was not sent.`));
    }, BRIDGE_TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    (self as unknown as { postMessage(message: unknown): void }).postMessage({
      kind: 'remote-proof',
      id,
      request,
    });
  });
}

async function dispatch(request: RemoteProofRequest): Promise<RemoteProofResult> {
  const wire = remoteProofRequestToWire(request);
  const onPage = pageProofBridge();
  if (onPage) return remoteProofResultFromWire(await onPage(wire));
  if (runningInWorker()) return postToPage(request.url, wire);
  throw nodeWalletError(request.url);
}

/** Register the bridge createProvingProvider reads for a pinned remote server. */
export function installRemoteProofBridge(): void {
  ensureListener();
  setRemoteProofBridge((request) => dispatch(request));
}
