import * as ledger from '@midnight-ntwrk/ledger-v8';
import type { KeyMaterialProvider } from '@midnight-ntwrk/midnight-js/types';
import type { ProofServerAttestation, ProverConfig } from '../types/network.js';

export type ServerProverConfig = Extract<ProverConfig, { readonly type: 'server' }>;

/** A proof-server connection whose quote already matched the stored pin. */
export interface AttestedChannel {
  check(body: Uint8Array): Promise<Uint8Array>;
  prove(body: Uint8Array): Promise<Uint8Array>;
  ready(): Promise<void>;
}

export interface AttestedSessionModule {
  openAttestedProofChannel(
    config: ServerProverConfig & { readonly attestation: ProofServerAttestation },
  ): Promise<AttestedChannel>;
}

interface CircuitPayloads {
  checkPayload(preimage: Uint8Array, keyLocation: string): Promise<Uint8Array>;
  provePayload(
    preimage: Uint8Array,
    keyLocation: string,
    overwriteBindingInput?: bigint,
  ): Promise<Uint8Array>;
}

/** The ledger-version-specific framing of a proof-server body. v8 and v9 do not share one. */
export interface ProofPayloadLedger {
  createCheckPayload(serializedPreimage: Uint8Array, ir?: Uint8Array): Uint8Array;
  createProvingPayload(
    serializedPreimage: Uint8Array,
    overwriteBindingInput?: bigint,
    keyMaterial?: {ir: Uint8Array; proverKey: Uint8Array; verifierKey: Uint8Array},
  ): Uint8Array;
  parseCheckResult(result: Uint8Array): (bigint | undefined)[];
}

const ledgerV8Payloads: ProofPayloadLedger = {
  createCheckPayload: (preimage, ir) => ledger.createCheckPayload(preimage, ir),
  createProvingPayload: (preimage, overwriteBindingInput, keyMaterial) =>
    ledger.createProvingPayload(preimage, overwriteBindingInput, keyMaterial),
  parseCheckResult: (result) => ledger.parseCheckResult(result),
};

/**
 * Circuit prover that posts `/check` and `/prove` only after `open` resolves.
 * `open` is the local attestation session. A rejection there returns before
 * either endpoint is called.
 */
export function boundProvingProvider(
  open: () => Promise<AttestedChannel>,
  payloads: CircuitPayloads,
  ledgerApi: ProofPayloadLedger = ledgerV8Payloads,
): ledger.ProvingProvider {
  return {
    async check(serializedPreimage: Uint8Array, keyLocation: string): Promise<(bigint | undefined)[]> {
      const channel = await open();
      const body = await payloads.checkPayload(serializedPreimage, keyLocation);
      return ledgerApi.parseCheckResult(await channel.check(body));
    },

    async prove(
      serializedPreimage: Uint8Array,
      keyLocation: string,
      overwriteBindingInput?: bigint,
    ): Promise<Uint8Array> {
      const channel = await open();
      const body = await payloads.provePayload(serializedPreimage, keyLocation, overwriteBindingInput);
      return channel.prove(body);
    },
  };
}

/** Wallet circuits. The proof server already has their keys, so the payload is the preimage alone. */
export function walletCircuitPayloads(ledgerApi: ProofPayloadLedger = ledgerV8Payloads): CircuitPayloads {
  return {
    checkPayload: (preimage) => Promise.resolve(ledgerApi.createCheckPayload(preimage)),
    provePayload: (preimage, _keyLocation, overwriteBindingInput) =>
      Promise.resolve(ledgerApi.createProvingPayload(preimage, overwriteBindingInput)),
  };
}

/**
 * Contract circuits. The payload carries the circuit keys, matching
 * midnight-js `httpClientProvingProvider`: the IR on `/check`, and the full
 * key material on `/prove`.
 */
export function contractCircuitPayloads(
  keys: KeyMaterialProvider,
  ledgerApi: ProofPayloadLedger = ledgerV8Payloads,
): CircuitPayloads {
  return {
    async checkPayload(preimage, keyLocation) {
      let ir: Uint8Array | undefined;
      try {
        ir = await keys.getZKIR(keyLocation);
      } catch {
        ir = undefined;
      }
      return ledgerApi.createCheckPayload(preimage, ir);
    },
    async provePayload(preimage, keyLocation, overwriteBindingInput) {
      let material: {ir: Uint8Array; proverKey: Uint8Array; verifierKey: Uint8Array} | undefined;
      try {
        const [ir, proverKey, verifierKey] = await Promise.all([
          keys.getZKIR(keyLocation),
          keys.getProverKey(keyLocation),
          keys.getVerifierKey(keyLocation),
        ]);
        material = { ir, proverKey, verifierKey };
      } catch {
        material = undefined;
      }
      return ledgerApi.createProvingPayload(preimage, overwriteBindingInput, material);
    },
  };
}
