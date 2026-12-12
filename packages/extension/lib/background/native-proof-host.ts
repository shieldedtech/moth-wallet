// Service worker side of the local proof bridge. Chrome native messaging only:
// connectNative to tech.shielded.moth, one JSON message, then disconnect.
// No localhost port. If the host or the session is missing, the witness stays here.

import { browser } from 'wxt/browser';
import type { ProofServerAttestation } from '@shieldedtech/moth-wallet/types/network';
import { getSession } from './session';
import { getNetworkConfig } from './settings';

export const NATIVE_PROOF_HOST = 'tech.shielded.moth';

/** One hex field must fit in Chrome's 1MB native message, with room for the rest. */
const MAX_HEX_CHARS = 800_000;
const TIMEOUT_MS = 6 * 60_000;

export interface DaemonProveWitnessRequest {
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

export interface DaemonProveWitnessResponse {
  check?: (string | null)[];
  proofHex?: string;
}

function nodeWalletError(url: string): Error {
  return new Error(
    `Checking the proof server at ${url} needs the Node wallet (CLI, TUI, or daemon). The witness was not sent.`,
  );
}

function assertHexBudget(data: DaemonProveWitnessRequest): void {
  const fields = [
    data.preimageHex,
    data.keyMaterial?.irHex,
    data.keyMaterial?.proverKeyHex,
    data.keyMaterial?.verifierKeyHex,
  ];
  if (fields.some((field) => typeof field === 'string' && field.length > MAX_HEX_CHARS)) {
    throw new Error('The circuit keys are too large for the local bridge and the witness was not sent.');
  }
}

interface NativeFrame {
  id?: string;
  ok?: boolean;
  result?: DaemonProveWitnessResponse;
  error?: string;
}

interface NativePort {
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: {
    addListener(listener: (message: unknown) => void): void;
    removeListener(listener: (message: unknown) => void): void;
  };
  onDisconnect: {
    addListener(listener: () => void): void;
    removeListener(listener: () => void): void;
  };
}

function connectProofHost(): NativePort {
  const runtime = browser.runtime as typeof browser.runtime & {
    connectNative?(host: string): NativePort;
  };
  if (typeof runtime.connectNative !== 'function') {
    throw new Error('native messaging is unavailable');
  }
  return runtime.connectNative(NATIVE_PROOF_HOST);
}

export async function daemonProveWitness(data: DaemonProveWitnessRequest): Promise<DaemonProveWitnessResponse> {
  assertHexBudget(data);
  const session = await getSession();
  if (!session) throw nodeWalletError(data.url);
  const network = await getNetworkConfig();
  const id = crypto.randomUUID();

  let port: NativePort;
  try {
    port = connectProofHost();
  } catch {
    throw nodeWalletError(data.url);
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (): boolean => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      port.onMessage.removeListener(onMessage);
      port.onDisconnect.removeListener(onDisconnect);
      try {
        port.disconnect();
      } catch {
        // The host already closed the port.
      }
      return true;
    };
    const timer = setTimeout(() => {
      if (!finish()) return;
      reject(new Error(`Checking the proof server at ${data.url} timed out. The witness was not sent.`));
    }, TIMEOUT_MS);
    const onMessage = (message: unknown) => {
      const frame = message as NativeFrame;
      if (!frame || frame.id !== id) return;
      if (!finish()) return;
      if (frame.ok) {
        resolve({
          ...(frame.result?.check ? { check: frame.result.check } : {}),
          ...(frame.result?.proofHex ? { proofHex: frame.result.proofHex } : {}),
        });
        return;
      }
      reject(new Error(frame.error || nodeWalletError(data.url).message));
    };
    const onDisconnect = () => {
      if (!finish()) return;
      reject(nodeWalletError(data.url));
    };
    port.onMessage.addListener(onMessage);
    port.onDisconnect.addListener(onDisconnect);
    try {
      port.postMessage({
        id,
        method: 'proveWitness',
        networkId: network.id,
        walletName: session.walletName,
        params: data,
      });
    } catch {
      if (!finish()) return;
      reject(nodeWalletError(data.url));
    }
  });
}
