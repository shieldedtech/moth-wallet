import * as ledger from '@midnightntwrk/ledger-v8';
import {httpClientProvingProvider, httpClientProofProvider} from '@midnight-ntwrk/midnight-js-http-client-proof-provider';
import {
  createProofProviderFromProvingProviders,
  parseContractKeyLocation,
  ZKConfigProvider,
  ZKConfigRegistry,
  type KeyMaterialProvider,
  type ProofProvider,
} from '@midnight-ntwrk/midnight-js/types';
import {
  provingProvider as zkirV2ProvingProvider,
  type KeyMaterialProvider as WasmKeyMaterialProvider,
} from '@midnightntwrk/zkir-v2';
import {ProtocolVersion} from '@midnightntwrk/wallet-sdk';
import * as ledgerV9 from '@midnightntwrk/wallet-sdk/ledger/v9';
import {
  fromV8ProvingProvider,
  fromV9ProvingProvider,
  makeDefaultVersionedProvingService,
  makeVersionedProvingServiceEffect,
  ProvingEpochMismatchError,
  wrapVersionedEffectService,
  type AnyVersionUnboundTransaction,
  type AnyVersionUnprovenTransaction,
  type ProvingServiceEffect,
  type V8UnprovenTransaction,
  type V9UnprovenTransaction,
  type VersionedProvingService,
  type VersionProvingServiceEffect,
} from '@midnightntwrk/wallet-sdk/capabilities/proving';
import {Effect} from 'effect';
import {WasmProver} from '@midnightntwrk/wallet-sdk/prover-client/effect';
import {ProofError} from '../types/errors.js';
import {isLoopbackProofServer, type ProofServerAttestation, type ProverConfig} from '../types/network.js';
import {
  boundProvingProvider,
  contractCircuitPayloads,
  walletCircuitPayloads,
  type AttestedChannel,
  type AttestedSessionModule,
  type ProofPayloadLedger,
  type ServerProverConfig,
} from './attested-channel.js';
import {ProofClient} from './client.js';

/** The facade's proving service: routes each transaction to the backend for the ledger version that authored it. */
export type WalletProvingService = VersionedProvingService<AnyVersionUnboundTransaction, AnyVersionUnprovenTransaction>;

/**
 * Adapter from the connector's key interface to ZKConfigProvider, for proving at one key location.
 * The connector serves keys under the location the ledger names, while midnight-js's proof-server
 * client parses a `contract:<address>/<circuit>?vk=<hash>` location and asks by its bare circuit.
 */
class KeyMaterialZkConfigProvider extends ZKConfigProvider<string> {
  private readonly circuitId: string | undefined;

  constructor(
    private readonly source: KeyMaterialProvider,
    private readonly keyLocation: string,
  ) {
    super();
    this.circuitId = parseContractKeyLocation(keyLocation)?.circuitId;
  }

  private at(circuitId: string): string {
    return circuitId === this.circuitId ? this.keyLocation : circuitId;
  }

  getZKIR(circuitId: string) {
    return this.source.getZKIR(this.at(circuitId)) as ReturnType<ZKConfigProvider<string>['getZKIR']>;
  }

  getProverKey(circuitId: string) {
    return this.source.getProverKey(this.at(circuitId)) as ReturnType<ZKConfigProvider<string>['getProverKey']>;
  }

  getVerifierKey(circuitId: string) {
    return this.source.getVerifierKey(this.at(circuitId)) as ReturnType<ZKConfigProvider<string>['getVerifierKey']>;
  }
}

export type {WasmKeyMaterialProvider};

/**
 * The ZKIR version a circuit is written in, which picks the zkir package that proves it:
 * compactc 0.31 and the SDK's own circuits emit ZKIR v2, compactc 0.36 emits ZKIR v3.
 */
export type ZkirVersion = 'v2' | 'v3';

// The serialization header zkir-v3 requires of a circuit's IR. zkir-v2 accepts only
// `ir-source[v2]` and `ir-source[v2-generic]`, so the header alone names the reader.
const ZKIR_V3_HEADER = new TextEncoder().encode('midnight:ir-source[v3-generic]:');

/** The ZKIR version of a circuit's binary IR (`.bzkir`), read from its header. */
export function zkirVersionOf(ir: Uint8Array): ZkirVersion {
  return ir.length >= ZKIR_V3_HEADER.length && ZKIR_V3_HEADER.every((byte, i) => ir[i] === byte) ? 'v3' : 'v2';
}

/**
 * Builds the local (WASM) prover for one ZKIR version over a key-material source. Injectable
 * because the ledger requests a transaction's proofs concurrently while zkir's in-thread
 * prover serialises them; a host with spare threads (the extension) installs a parallel one.
 */
export type WasmProvingProviderFactory = (keyMaterial: WasmKeyMaterialProvider, zkir: ZkirVersion) => ledger.ProvingProvider;

// zkir-v3 instantiates its WASM on import, so a process that never proves a ZKIR v3
// circuit never loads it.
let zkirV3: Promise<typeof import('@midnightntwrk/zkir-v3')> | undefined;

const zkirProvingProvider: WasmProvingProviderFactory = (keyMaterial, zkir) => {
  if (zkir === 'v2') return zkirV2ProvingProvider(keyMaterial);
  const provider = (zkirV3 ??= import('@midnightntwrk/zkir-v3')).then((module) => module.provingProvider(keyMaterial));
  return {
    check: async (preimage, keyLocation) => (await provider).check(preimage, keyLocation),
    prove: async (preimage, keyLocation, overwriteBindingInput) =>
      (await provider).prove(preimage, keyLocation, overwriteBindingInput),
  };
};

let wasmProvingFactory: WasmProvingProviderFactory = zkirProvingProvider;

/** Replace the local prover for this process; `null` restores zkir's default. */
export function setWasmProvingProviderFactory(factory: WasmProvingProviderFactory | null): void {
  wasmProvingFactory = factory ?? zkirProvingProvider;
}

const sdkKeys: Partial<Record<'v8' | 'v9', WasmKeyMaterialProvider>> = {};

/**
 * The SDK's key material for one ledger version's own circuits: generation 9 for ledger-v8 and
 * 10 for ledger-v9. Their zswap circuits are the same bytes, but a node rejects a DUST spend
 * proved with the other version's keys.
 */
function sdkKeyMaterial(version: 'v8' | 'v9'): WasmKeyMaterialProvider {
  return (sdkKeys[version] ??=
    version === 'v8' ? WasmProver.makeV8KeyMaterialProvider() : WasmProver.makeV9KeyMaterialProvider());
}

// Contract and connector proofs read only zswap circuits from it, which both generations share.
const defaultWasmKeyMaterialProvider = () => sdkKeyMaterial('v9');

type ProvingKeyMaterial = NonNullable<Awaited<ReturnType<WasmKeyMaterialProvider['lookupKey']>>>;

/** Where a local prover reads a contract circuit's keys, by the key location the ledger names it with. */
interface ContractKeys {
  lookup(keyLocation: string): Promise<ProvingKeyMaterial>;
  /** The circuit's IR alone: a contract's prover key runs to tens of MB, and zkir reads it once itself. */
  ir(keyLocation: string): Promise<Uint8Array>;
}

function keysFrom(source: KeyMaterialProvider): ContractKeys {
  return {
    async lookup(keyLocation) {
      const [ir, proverKey, verifierKey] = await Promise.all([
        source.getZKIR(keyLocation),
        source.getProverKey(keyLocation),
        source.getVerifierKey(keyLocation),
      ]);
      return {ir, proverKey, verifierKey};
    },
    ir: (keyLocation) => source.getZKIR(keyLocation),
  };
}

/** A key source for zkir that can also name the ZKIR version of a circuit without reading its keys. */
interface CircuitKeySource extends WasmKeyMaterialProvider {
  zkirVersion(keyLocation: string): Promise<ZkirVersion>;
}

function wasmKeyMaterialProvider(contract: ContractKeys): CircuitKeySource {
  const defaults = defaultWasmKeyMaterialProvider();
  return {
    // Native wallet circuits come from the SDK-maintained key source. Contract
    // circuits fall through to the dApp/artifact keys supplied by callers.
    lookupKey: async (keyLocation) => (await defaults.lookupKey(keyLocation)) ?? contract.lookup(keyLocation),
    getParams: (k) => defaults.getParams(k),
    async zkirVersion(keyLocation) {
      const builtIn = await defaults.lookupKey(keyLocation);
      return zkirVersionOf(builtIn ? builtIn.ir : await contract.ir(keyLocation));
    },
  };
}

/**
 * A local prover that hands each circuit to the zkir for its IR's version. The circuit, not the
 * transaction, decides: a ledger-8 contract called after the fork puts ZKIR v2 circuits in a
 * ledger-9 transaction.
 */
function zkirDispatchingProvider(keys: CircuitKeySource): ledger.ProvingProvider & Pick<CircuitKeySource, 'lookupKey'> {
  const provers = new Map<ZkirVersion, ledger.ProvingProvider>();
  const proverFor = async (keyLocation: string) => {
    const zkir = await keys.zkirVersion(keyLocation);
    let prover = provers.get(zkir);
    if (!prover) provers.set(zkir, (prover = wasmProvingFactory(keys, zkir)));
    return prover;
  };
  return {
    check: async (preimage, keyLocation) => (await proverFor(keyLocation)).check(preimage, keyLocation),
    prove: async (preimage, keyLocation, overwriteBindingInput) =>
      (await proverFor(keyLocation)).prove(preimage, keyLocation, overwriteBindingInput),
    lookupKey: (keyLocation) => keys.lookupKey(keyLocation),
  };
}

let attestedChannelFactory: ((config: ServerProverConfig) => Promise<AttestedChannel>) | null = null;

/** Test seam. `null` restores the local attestation session. */
export function setAttestedChannelFactory(
  factory: ((config: ServerProverConfig) => Promise<AttestedChannel>) | null,
): void {
  attestedChannelFactory = factory;
}

/** Circuit keys a browser cannot post itself, carried to the local daemon instead. */
export interface RemoteProofKeyMaterial {
  readonly ir?: Uint8Array;
  readonly proverKey?: Uint8Array;
  readonly verifierKey?: Uint8Array;
}

/**
 * One proving operation the browser asks the local daemon to run.
 * The witness leaves this process only inside this request, and only for that daemon.
 */
export interface RemoteProofRequest {
  readonly op: 'ready' | 'check' | 'prove';
  readonly url: string;
  readonly attestation: ProofServerAttestation;
  readonly kind: 'wallet' | 'contract';
  readonly ledger: 'v8' | 'v9';
  readonly preimage?: Uint8Array;
  readonly keyLocation?: string;
  readonly overwriteBindingInput?: bigint;
  readonly keyMaterial?: RemoteProofKeyMaterial;
}

export interface RemoteProofResult {
  readonly check?: readonly (bigint | undefined)[];
  readonly proof?: Uint8Array;
}

/** Installed by a host that can reach the local daemon. `null` means the witness stays here. */
export type RemoteProofBridge = (request: RemoteProofRequest) => Promise<RemoteProofResult>;

let remoteProofBridge: RemoteProofBridge | null = null;

export function setRemoteProofBridge(bridge: RemoteProofBridge | null): void {
  remoteProofBridge = bridge;
}

/**
 * `plain` is the loopback proof server, which has no quote to check.
 * `attested` is a pinned https server checked in this Node process.
 * `bridge` is that same server when this process cannot see the peer certificate
 * and a local daemon bridge is installed. Any other remote server throws before
 * a witness can be posted.
 */
function serverTransport(config: ServerProverConfig): 'plain' | 'attested' | 'bridge' {
  if (config.attestation) {
    let protocol: string;
    try {
      protocol = new URL(config.url).protocol;
    } catch {
      throw new ProofError(`Invalid proof server URL "${config.url}"`);
    }
    if (protocol !== 'https:') {
      throw new ProofError(
        `Attested proof server URL "${config.url}" must use https so the witness is sent on the pinned channel.`,
      );
    }
    if (typeof process !== 'undefined' && process.versions?.node) return 'attested';
    if (remoteProofBridge) return 'bridge';
    throw new ProofError(
      `Checking the proof server at ${config.url} needs the Node wallet (CLI, TUI, or daemon).`,
    );
  }
  if (isLoopbackProofServer(config.url)) return 'plain';
  throw new ProofError(
    `Proof server ${config.url} has no measurement pin, so the witness stays in this process.`,
  );
}

function requireAttestation(config: ServerProverConfig): ProofServerAttestation {
  if (!config.attestation) {
    throw new ProofError(`Proof server ${config.url} has no measurement pin, so the witness stays in this process.`);
  }
  return config.attestation;
}

function installedBridge(url: string): RemoteProofBridge {
  if (!remoteProofBridge) {
    throw new ProofError(`Checking the proof server at ${url} needs the Node wallet (CLI, TUI, or daemon).`);
  }
  return remoteProofBridge;
}

/** Keys the ledger would have put in the proof-server body. A miss leaves them out of the bridge request. */
async function contractKeyMaterial(
  keys: KeyMaterialProvider,
  keyLocation: string,
  op: 'check' | 'prove',
): Promise<RemoteProofKeyMaterial | undefined> {
  try {
    if (op === 'check') return {ir: await keys.getZKIR(keyLocation)};
    const [ir, proverKey, verifierKey] = await Promise.all([
      keys.getZKIR(keyLocation),
      keys.getProverKey(keyLocation),
      keys.getVerifierKey(keyLocation),
    ]);
    return {ir, proverKey, verifierKey};
  } catch {
    return undefined;
  }
}

/**
 * Proving provider that forwards the preimage to the installed bridge.
 * It never opens a socket and never posts the witness itself.
 */
function bridgeProvingProvider(
  config: ServerProverConfig,
  options: {readonly kind: 'wallet' | 'contract'; readonly ledger: 'v8' | 'v9'; readonly keyMaterial?: KeyMaterialProvider},
): ledger.ProvingProvider {
  const attestation = requireAttestation(config);
  const call = async (
    op: 'check' | 'prove',
    preimage: Uint8Array,
    keyLocation: string,
    overwriteBindingInput?: bigint,
  ): Promise<RemoteProofResult> => {
    const keyMaterial = options.kind === 'contract' && options.keyMaterial
      ? await contractKeyMaterial(options.keyMaterial, keyLocation, op)
      : undefined;
    return installedBridge(config.url)({
      op,
      url: config.url,
      attestation,
      kind: options.kind,
      ledger: options.ledger,
      preimage,
      keyLocation,
      ...(overwriteBindingInput !== undefined ? {overwriteBindingInput} : {}),
      ...(keyMaterial ? {keyMaterial} : {}),
    });
  };
  return {
    async check(preimage: Uint8Array, keyLocation: string) {
      const result = await call('check', preimage, keyLocation);
      return result.check ? [...result.check] : [];
    },
    async prove(preimage: Uint8Array, keyLocation: string, overwriteBindingInput?: bigint) {
      const result = await call('prove', preimage, keyLocation, overwriteBindingInput);
      if (!result.proof) throw new ProofError(`Proof server ${config.url} returned no proof.`);
      return result.proof;
    },
  };
}

async function openAttestedChannel(config: ServerProverConfig): Promise<AttestedChannel> {
  if (!config.attestation) {
    throw new ProofError(`Proof server ${config.url} has no measurement pin, so the witness stays in this process.`);
  }
  if (attestedChannelFactory) return attestedChannelFactory(config);
  // Non-literal so the browser bundle does not pull in the Node TLS session.
  const specifier = './attested-session.js';
  const loaded = await (import(specifier) as Promise<AttestedSessionModule>);
  return loaded.openAttestedProofChannel({ ...config, attestation: config.attestation });
}

function attestedProvingProvider(
  config: ServerProverConfig,
  payloads: ReturnType<typeof contractCircuitPayloads>,
): ledger.ProvingProvider {
  return boundProvingProvider(() => openAttestedChannel(config), payloads);
}

/** Build the low-level provider used by contracts and the dApp connector. */
export function createProvingProvider(
  config: ProverConfig,
  keyMaterialProvider: KeyMaterialProvider,
): ledger.ProvingProvider {
  if (config.type === 'server') {
    const transport = serverTransport(config);
    if (transport === 'attested') {
      return attestedProvingProvider(config, contractCircuitPayloads(keyMaterialProvider));
    }
    // The browser cannot see the peer certificate. The bridge carries the witness
    // to the local daemon, which posts it only after the pin matches.
    if (transport === 'bridge') {
      return bridgeProvingProvider(config, {kind: 'contract', ledger: 'v8', keyMaterial: keyMaterialProvider});
    }
    // A client per key location, since each answers its circuit from that location's keys.
    const clients = new Map<string, ledger.ProvingProvider>();
    const clientFor = (keyLocation: string) => {
      let client = clients.get(keyLocation);
      if (!client) {
        client = httpClientProvingProvider(config.url, new KeyMaterialZkConfigProvider(keyMaterialProvider, keyLocation));
        clients.set(keyLocation, client);
      }
      return client;
    };
    return {
      check: (preimage, keyLocation) => clientFor(keyLocation).check(preimage, keyLocation),
      prove: (preimage, keyLocation, overwriteBindingInput) =>
        clientFor(keyLocation).prove(preimage, keyLocation, overwriteBindingInput),
    };
  }
  return zkirDispatchingProvider(wasmKeyMaterialProvider(keysFrom(keyMaterialProvider)));
}

/**
 * The midnight-js pieces a contract proof provider is built from. midnight-js
 * takes a transaction handle only from its own installed copy, so a contract
 * that runs on its project's midnight-js is proved with that copy's.
 */
export interface ProofProviderKit {
  readonly httpClientProofProvider: typeof httpClientProofProvider;
  readonly createProofProviderFromProvingProviders: typeof createProofProviderFromProvingProviders;
  readonly ZKConfigRegistry: typeof ZKConfigRegistry;
  readonly parseContractKeyLocation: typeof parseContractKeyLocation;
}

const ownProofProviderKit: ProofProviderKit = {
  httpClientProofProvider,
  createProofProviderFromProvingProviders,
  ZKConfigRegistry,
  parseContractKeyLocation,
};

/**
 * A contract's keys under the locations the ledger names them with. midnight-js 5 names a call's
 * circuit `contract:<address>/<circuit>?vk=<hash>` in both eras, which resolves through its
 * verifier-key join as its proof-server client does; a bare circuit name is read as it stands.
 */
function keysFromZkConfig(zkConfigProvider: ZKConfigProvider<string>, kit: ProofProviderKit): ContractKeys {
  const registry = new kit.ZKConfigRegistry([zkConfigProvider]);
  const bare = keysFrom(zkConfigProvider.asKeyMaterialProvider());
  return {
    async lookup(keyLocation) {
      const config = await registry.resolveKeyLocation(keyLocation);
      return config ? {ir: config.zkir, proverKey: config.proverKey, verifierKey: config.verifierKey} : bare.lookup(keyLocation);
    },
    ir: (keyLocation) => bare.ir(kit.parseContractKeyLocation(keyLocation)?.circuitId ?? keyLocation),
  };
}

function keyMaterialFrom(keys: ContractKeys): KeyMaterialProvider {
  return {
    getZKIR: async (keyLocation) => (await keys.lookup(keyLocation)).ir,
    getProverKey: async (keyLocation) => (await keys.lookup(keyLocation)).proverKey,
    getVerifierKey: async (keyLocation) => (await keys.lookup(keyLocation)).verifierKey,
  };
}

/** Ledger-v9 frames a proof-server body differently from ledger-v8, so a remote pin uses both. */
const ledgerV9Payloads: ProofPayloadLedger = {
  createCheckPayload: (preimage, ir) => ledgerV9.createCheckPayload(preimage, ir),
  createProvingPayload: (preimage, overwriteBindingInput, keyMaterial) =>
    ledgerV9.createProvingPayload(preimage, overwriteBindingInput, keyMaterial),
  parseCheckResult: (result) => ledgerV9.parseCheckResult(result),
};

const emptyKeyMaterial: KeyMaterialProvider = {
  getZKIR: async () => new Uint8Array(),
  getProverKey: async () => new Uint8Array(),
  getVerifierKey: async () => new Uint8Array(),
};

/**
 * The Node-side prover the daemon runs for a witness the browser already built.
 * This process is Node, so the pinned session runs here.
 * Contract keys that the request omitted become empty bytes.
 */
export function createAttestedProvingProvider(
  config: ServerProverConfig,
  options: {readonly kind: 'wallet' | 'contract'; readonly ledger: 'v8' | 'v9'; readonly keyMaterial?: KeyMaterialProvider},
): ledger.ProvingProvider {
  const payloadsApi = options.ledger === 'v9' ? ledgerV9Payloads : undefined;
  const payloads = options.kind === 'wallet'
    ? walletCircuitPayloads(payloadsApi)
    : contractCircuitPayloads(options.keyMaterial ?? emptyKeyMaterial, payloadsApi);
  return options.ledger === 'v9'
    ? boundProvingProvider(() => openAttestedChannel(config), payloads, ledgerV9Payloads)
    : boundProvingProvider(() => openAttestedChannel(config), payloads);
}

/**
 * Build the Midnight.js proof provider for contracts of both ledger eras. In process, each
 * circuit is proved by the zkir for its IR: zkir-v2 for compactc 0.31, zkir-v3 for compactc 0.36.
 * A remote proof server posts only after its local attestation session is open, with each era's
 * own payload framing. A loopback server stays on midnight-js's HTTP client.
 */
export function createProofProvider(
  config: ProverConfig,
  zkConfigProvider: ZKConfigProvider<string>,
  kit: ProofProviderKit = ownProofProviderKit,
): ProofProvider {
  if (config.type === 'server') {
    const transport = serverTransport(config);
    if (transport === 'attested' || transport === 'bridge') {
      const keys = keysFromZkConfig(zkConfigProvider, kit);
      const material = keyMaterialFrom(keys);
      const v8 = transport === 'attested'
        ? attestedProvingProvider(config, contractCircuitPayloads(material))
        : bridgeProvingProvider(config, {kind: 'contract', ledger: 'v8', keyMaterial: material});
      const v9 = transport === 'attested'
        ? {
            ...boundProvingProvider(
              () => openAttestedChannel(config),
              contractCircuitPayloads(material, ledgerV9Payloads),
              ledgerV9Payloads,
            ),
            lookupKey: (keyLocation: string) => keys.lookup(keyLocation),
          }
        : {
            ...bridgeProvingProvider(config, {kind: 'contract', ledger: 'v9', keyMaterial: material}),
            lookupKey: (keyLocation: string) => keys.lookup(keyLocation),
          };
      return kit.createProofProviderFromProvingProviders({v8, v9});
    }
    return kit.httpClientProofProvider({url: config.url, zkConfigProvider});
  }
  const provider = zkirDispatchingProvider(wasmKeyMaterialProvider(keysFromZkConfig(zkConfigProvider, kit)));
  return kit.createProofProviderFromProvingProviders({v8: provider, v9: provider});
}

type EitherLike<R> = {readonly _tag: 'Left'; readonly left: unknown} | {readonly _tag: 'Right'; readonly right: R};

/** The SDK reports a configuration it cannot honour as an Either; here that is a thrown error. */
function orThrow<R>(either: EitherLike<R>): R {
  if (either._tag === 'Left') {
    throw either.left instanceof Error ? either.left : new Error(String((either.left as {message?: string})?.message ?? either.left));
  }
  return either.right;
}

/** One proving backend per ledger epoch, shared by the attested session and the local bridge. */
function walletServiceFromProviders(
  v8Provider: ledger.ProvingProvider,
  v9Provider: ledger.ProvingProvider & Pick<WasmKeyMaterialProvider, 'lookupKey'>,
  forks: ProtocolVersion.ForkSchedule,
): WalletProvingService {
  const v8Epoch = ProtocolVersion.epochOf(ProtocolVersion.MinSupportedVersion, forks.v9);
  const v9Epoch = ProtocolVersion.epochOf(forks.v9, forks.v9);
  const services = orThrow(
    ProtocolVersion.makeRegistry<VersionProvingServiceEffect>([
      ...(forks.v9 > ProtocolVersion.MinSupportedVersion
        ? [
            {
              range: v8Epoch,
              value: onlyFrom(fromV8ProvingProvider(v8Provider), isV8Transaction, v8Epoch),
            },
          ]
        : []),
      {
        range: v9Epoch,
        value: onlyFrom(fromV9ProvingProvider(v9Provider), isV9Transaction, v9Epoch),
      },
    ]),
  );
  return wrapVersionedEffectService(makeVersionedProvingServiceEffect(services));
}

/**
 * A remote proof server, proved per ledger version on the pinned channel.
 * Loopback keeps the SDK's own server client, which frames each version itself.
 */
function attestedWalletProvingService(config: ServerProverConfig, forks: ProtocolVersion.ForkSchedule): WalletProvingService {
  const v8Provider = attestedProvingProvider(config, walletCircuitPayloads());
  const v9Keys = sdkKeyMaterial('v9');
  const v9Provider = {
    ...boundProvingProvider(() => openAttestedChannel(config), walletCircuitPayloads(ledgerV9Payloads), ledgerV9Payloads),
    lookupKey: (keyLocation: string) => v9Keys.lookupKey(keyLocation),
  };
  return walletServiceFromProviders(v8Provider, v9Provider, forks);
}

/** Same routing as the attested wallet service, but each provider asks the local daemon. */
function bridgeWalletProvingService(config: ServerProverConfig, forks: ProtocolVersion.ForkSchedule): WalletProvingService {
  const v8Provider = bridgeProvingProvider(config, {kind: 'wallet', ledger: 'v8'});
  const v9Keys = sdkKeyMaterial('v9');
  const v9Provider = {
    ...bridgeProvingProvider(config, {kind: 'wallet', ledger: 'v9'}),
    lookupKey: (keyLocation: string) => v9Keys.lookupKey(keyLocation),
  };
  return walletServiceFromProviders(v8Provider, v9Provider, forks);
}

/**
 * Build the wallet facade's proving service, with a backend per ledger version.
 * A transaction is proved by the backend for the ledger version that authored
 * its bytes, and the boundary between the two is the chain's fork schedule.
 */
export function createWalletProvingService(config: ProverConfig, forks: ProtocolVersion.ForkSchedule): WalletProvingService {
  if (config.type === 'server') {
    const transport = serverTransport(config);
    if (transport === 'attested') return attestedWalletProvingService(config, forks);
    if (transport === 'bridge') return bridgeWalletProvingService(config, forks);
    // One proof server under every key: the SDK drives it with each ledger
    // version on its own side of the fork.
    return orThrow(makeDefaultVersionedProvingService({provingServerUrl: new URL(config.url)}, forks));
  }

  // The SDK's in-process prover works on bytes and serves both ledger versions
  // with the same published circuits. It spawns the package's proof-worker.js,
  // which Node resolves from node_modules.
  if (typeof process !== 'undefined' && process.versions?.node) {
    return orThrow(makeDefaultVersionedProvingService({provers: {v8: {kind: 'wasm'}, v9: {kind: 'wasm'}}}, forks));
  }

  // Browser bundles do not emit the SDK's proof-worker.js, so prove through the
  // installed factory instead (the extension plugs its proof-worker pool in there),
  // framed by each ledger version on its own side of the fork, with that version's
  // key material. The SDK publishes its circuits as ZKIR v2 for both versions.
  const v9Keys = sdkKeyMaterial('v9');
  const v9Provider = wasmProvingFactory(v9Keys, 'v2');
  const v8Epoch = ProtocolVersion.epochOf(ProtocolVersion.MinSupportedVersion, forks.v9);
  const v9Epoch = ProtocolVersion.epochOf(forks.v9, forks.v9);
  const services = orThrow(
    ProtocolVersion.makeRegistry<VersionProvingServiceEffect>([
      // A chain born on ledger-v9 has no ledger-v8 epoch to register.
      ...(forks.v9 > ProtocolVersion.MinSupportedVersion
        ? [
            {
              range: v8Epoch,
              value: onlyFrom(
                fromV8ProvingProvider(wasmProvingFactory(sdkKeyMaterial('v8'), 'v2')),
                isV8Transaction,
                v8Epoch,
              ),
            },
          ]
        : []),
      {
        range: v9Epoch,
        value: onlyFrom(
          // Delegated, not spread: zkir's default provider is a wasm-bindgen class
          // whose check/prove live on its prototype.
          fromV9ProvingProvider({
            check: (preimage, keyLocation) => v9Provider.check(preimage, keyLocation),
            prove: (preimage, keyLocation, overwriteBindingInput) =>
              v9Provider.prove(preimage, keyLocation, overwriteBindingInput),
            lookupKey: (keyLocation) => v9Keys.lookupKey(keyLocation),
          }),
          isV9Transaction,
          v9Epoch,
        ),
      },
    ]),
  );
  return wrapVersionedEffectService(makeVersionedProvingServiceEffect(services));
}

const isV8Transaction = (transaction: AnyVersionUnprovenTransaction): transaction is V8UnprovenTransaction =>
  transaction instanceof ledger.Transaction;

const isV9Transaction = (transaction: AnyVersionUnprovenTransaction): transaction is V9UnprovenTransaction =>
  transaction instanceof ledgerV9.Transaction;

/**
 * Admits only its own ledger version's transactions, as the SDK's registry entries
 * do: one whose stamp and bytes disagree is refused, never handed to a ledger that
 * cannot read it.
 */
function onlyFrom<TProven extends AnyVersionUnboundTransaction, TUnproven extends AnyVersionUnprovenTransaction>(
  service: ProvingServiceEffect<TProven, TUnproven>,
  isOwn: (transaction: AnyVersionUnprovenTransaction) => transaction is TUnproven,
  epoch: ProtocolVersion.ProtocolVersion.Range,
): VersionProvingServiceEffect {
  return {
    prove: (transaction) =>
      isOwn(transaction)
        ? service.prove(transaction)
        : Effect.fail(
            new ProvingEpochMismatchError({
              message: `The proving backend registered for protocol versions [${epoch[0]}, ${epoch[1]}) was handed a transaction built by the other ledger version.`,
              epoch,
            }),
          ),
  };
}

/** Proof servers need a preflight; local WASM proving has no remote health check. */
export async function ensureProverReady(config: ProverConfig): Promise<void> {
  if (config.type !== 'server') return;
  const transport = serverTransport(config);
  if (transport === 'attested') {
    await (await openAttestedChannel(config)).ready();
    return;
  }
  if (transport === 'bridge') {
    await installedBridge(config.url)({
      op: 'ready',
      url: config.url,
      attestation: requireAttestation(config),
      kind: 'wallet',
      ledger: 'v9',
    });
    return;
  }
  await new ProofClient(config.url).ensureReady();
}
