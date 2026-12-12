// Page-side slot for the dev inline host. No wallet SDK import: the offscreen
// document loads this module before the worker exists, and that document must
// stay free of ledger WASM. The worker reads the same slot only in its own realm,
// where it stays unset and the postMessage path is used instead.

import type { ProofServerAttestation } from '@shieldedtech/moth-wallet/types/network';

export interface RemoteProofWireRequest {
  op: 'ready' | 'check' | 'prove';
  url: string;
  attestation: ProofServerAttestation;
  kind: 'wallet' | 'contract';
  ledger: 'v8' | 'v9';
  preimageHex?: string;
  keyLocation?: string;
  overwriteBindingInput?: string;
  keyMaterial?: { irHex?: string; proverKeyHex?: string; verifierKeyHex?: string };
}

export interface RemoteProofWireResult {
  check?: (string | null)[];
  proofHex?: string;
}

export type PageProofBridge = (request: RemoteProofWireRequest) => Promise<RemoteProofWireResult>;

let installed: PageProofBridge | null = null;

/** Dev inline host: the page owns sendMessage. The worker never imports it. */
export function setPageProofBridge(bridge: PageProofBridge | null): void {
  installed = bridge;
}

export function pageProofBridge(): PageProofBridge | null {
  return installed;
}
