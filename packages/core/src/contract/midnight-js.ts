// The midnight-js copy, contract and providers one contract operation runs with.
//
// midnight-js accepts a transaction handle only from the copy that made it, and a
// compiled contract checks runtime objects against the compact-runtime its module
// imports, so an operation takes everything from one tree: the contract project's when
// it has midnight-js, else moth's. The artifact's declared runtimes pick the era: 0.16
// (compactc 0.31) is a ledger-8 instance, 0.23 (compactc 0.38) a CompiledContract for
// ledger 9 or, on on-chain runtime 5.0, ledger 10.

import {createRequire} from 'node:module';
import {existsSync, readFileSync, realpathSync} from 'node:fs';
import {basename, join, resolve as resolvePath} from 'node:path';
import {pathToFileURL} from 'node:url';
import type {WalletFacade} from '@midnightntwrk/wallet-sdk/facade';
import type {UnshieldedKeystore} from '@midnightntwrk/wallet-sdk/unshielded';
import {mothHome} from '../storage/home.js';
import {WalletError} from '../types/errors.js';
import {resolveProverConfig, type NetworkConfig} from '../types/network.js';
import {createProofProvider} from '../proof/provider.js';
import {makeContractWalletProviders, type ContractWalletProviderOptions} from './wallet-provider.js';

type Contracts = typeof import('@midnightntwrk/midnight-js/contracts');
type Types = typeof import('@midnightntwrk/midnight-js/types');
type ProtocolV9 = typeof import('@midnightntwrk/midnight-js/protocol/v9');
type NodeZkConfig = typeof import('@midnightntwrk/midnight-js-node-zk-config-provider');
type IndexerProvider = typeof import('@midnightntwrk/midnight-js-indexer-public-data-provider');
type LevelProvider = typeof import('@midnightntwrk/midnight-js-level-private-state-provider');
type HttpProofProvider = typeof import('@midnightntwrk/midnight-js-http-client-proof-provider');

/** midnight-js, as one installed copy. */
export interface MidnightJs {
  /** Where the copy was found: the contract project, or `undefined` for moth's own. */
  readonly projectRoot: string | undefined;
  readonly version: string;
  readonly contracts: Contracts;
  readonly types: Types;
  readonly CompiledContract: ProtocolV9['CompiledContract'];
  readonly NodeZkConfigProvider: NodeZkConfig['NodeZkConfigProvider'];
  readonly indexerPublicDataProvider: IndexerProvider['indexerPublicDataProvider'];
  readonly levelPrivateStateProvider: LevelProvider['levelPrivateStateProvider'];
  readonly httpClientProofProvider: HttpProofProvider['httpClientProofProvider'];
}

/** The provider packages a contract operation needs besides the barrel, all from one copy. */
const PROVIDER_PACKAGES = [
  '@midnightntwrk/midnight-js-node-zk-config-provider',
  '@midnightntwrk/midnight-js-indexer-public-data-provider',
  '@midnightntwrk/midnight-js-level-private-state-provider',
  '@midnightntwrk/midnight-js-http-client-proof-provider',
] as const;

const BARREL_MANIFEST = '@midnightntwrk/midnight-js/package.json';

/** The midnight-js major moth runs contracts with. */
const MIDNIGHT_JS_MAJOR = '7';

/** Where midnight-js was published before 5.0.2, which moth no longer runs. */
const RETIRED_BARREL_MANIFEST = '@midnight-ntwrk/midnight-js/package.json';

function assemble(
  projectRoot: string | undefined,
  version: string,
  [contracts, types, protocol, zkConfig, indexer, level, proof]: [
    Contracts,
    Types,
    ProtocolV9,
    NodeZkConfig,
    IndexerProvider,
    LevelProvider,
    HttpProofProvider,
  ],
): MidnightJs {
  return {
    projectRoot,
    version,
    contracts,
    types,
    CompiledContract: protocol.CompiledContract,
    NodeZkConfigProvider: zkConfig.NodeZkConfigProvider,
    indexerPublicDataProvider: indexer.indexerPublicDataProvider,
    levelPrivateStateProvider: level.levelPrivateStateProvider,
    httpClientProofProvider: proof.httpClientProofProvider,
  };
}

const ownRequire = createRequire(import.meta.url);

async function ownMidnightJs(): Promise<MidnightJs> {
  const {version} = JSON.parse(readFileSync(ownRequire.resolve(BARREL_MANIFEST), 'utf8')) as {version: string};
  return assemble(
    undefined,
    version,
    await Promise.all([
      import('@midnightntwrk/midnight-js/contracts'),
      import('@midnightntwrk/midnight-js/types'),
      import('@midnightntwrk/midnight-js/protocol/v9'),
      import('@midnightntwrk/midnight-js-node-zk-config-provider'),
      import('@midnightntwrk/midnight-js-indexer-public-data-provider'),
      import('@midnightntwrk/midnight-js-level-private-state-provider'),
      import('@midnightntwrk/midnight-js-http-client-proof-provider'),
    ]),
  );
}

/**
 * Resolves `spec` in the project, naming a restart as the fix when the package is on
 * disk but this process cannot see it. Node remembers a package it once looked for and
 * did not find, so a long-running daemon or TUI misses midnight-js installed after it
 * started (the package resolves, its subpaths do not) until it restarts.
 */
function resolveFreshlyInstalled(projectRequire: NodeJS.Require, projectRoot: string, spec: string): string {
  try {
    return projectRequire.resolve(spec);
  } catch (err) {
    const name = spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/');
    if (!existsSync(join(projectRoot, 'node_modules', name, 'package.json'))) throw err;
    throw new WalletError(
      'INVALID_INPUT',
      `${name} in ${projectRoot} was installed after this moth process started, and the process cannot ` +
        `load it until it restarts. Restart \`moth daemon serve\` or the TUI, and try again.`,
    );
  }
}

/**
 * The midnight-js a contract under `projectRoot` runs on: the project's own copy
 * when it has one, else moth's. A project copy must be 7.x and carry the
 * provider packages too, since a provider from another copy makes handles the
 * project's copy refuses.
 */
export async function loadMidnightJs(projectRoot: string): Promise<MidnightJs> {
  const projectRequire = createRequire(join(projectRoot, 'node_modules', '_virtual.js'));
  let manifest: string;
  try {
    manifest = realpathSync(projectRequire.resolve(BARREL_MANIFEST));
  } catch {
    refuseRetiredMidnightJs(projectRequire, projectRoot);
    return ownMidnightJs();
  }
  if (manifest === realpathSync(ownRequire.resolve(BARREL_MANIFEST))) return ownMidnightJs();

  const {version} = JSON.parse(readFileSync(manifest, 'utf8')) as {version: string};
  if (version.split('.')[0] !== MIDNIGHT_JS_MAJOR) {
    throw new WalletError(
      'INVALID_INPUT',
      `The contract project at ${projectRoot} has @midnightntwrk/midnight-js ${version}, and moth runs ` +
        `contracts with midnight-js ${MIDNIGHT_JS_MAJOR}. Upgrade the project to midnight-js ${MIDNIGHT_JS_MAJOR}.`,
    );
  }
  const resolve = (spec: string) => resolveFreshlyInstalled(projectRequire, projectRoot, spec);
  const resolved = new Map<string, string>();
  const missing: string[] = [];
  for (const spec of PROVIDER_PACKAGES) {
    try {
      resolved.set(spec, resolve(spec));
    } catch (err) {
      if (err instanceof WalletError) throw err;
      missing.push(spec);
    }
  }
  if (missing.length > 0) {
    throw new WalletError(
      'INVALID_INPUT',
      `The contract project at ${projectRoot} has midnight-js ${version} but not ${missing.join(', ')}. ` +
        `Contract operations take every midnight-js provider from the project's copy; add them at ${version}.`,
    );
  }
  const load = (path: string) => import(pathToFileURL(path).href);
  return assemble(
    projectRoot,
    version,
    (await Promise.all([
      load(resolve('@midnightntwrk/midnight-js/contracts')),
      load(resolve('@midnightntwrk/midnight-js/types')),
      load(resolve('@midnightntwrk/midnight-js/protocol/v9')),
      ...PROVIDER_PACKAGES.map((spec) => load(resolved.get(spec)!)),
    ])) as Parameters<typeof assemble>[2],
  );
}

/**
 * Refuses a project that has only the retired `@midnight-ntwrk/midnight-js`. Its contracts were
 * compiled for a runtime moth's midnight-js no longer runs, and its providers would make handles
 * moth's copy refuses, so running it on moth's copy would only fail later and less clearly.
 */
function refuseRetiredMidnightJs(projectRequire: NodeJS.Require, projectRoot: string): void {
  let manifest: string;
  try {
    manifest = projectRequire.resolve(RETIRED_BARREL_MANIFEST);
  } catch {
    return;
  }
  const {version} = JSON.parse(readFileSync(manifest, 'utf8')) as {version: string};
  throw new WalletError(
    'INVALID_INPUT',
    `The contract project at ${projectRoot} has @midnight-ntwrk/midnight-js ${version}, which is retired. ` +
      `moth runs contracts with @midnightntwrk/midnight-js ${MIDNIGHT_JS_MAJOR}: move the project's midnight-js ` +
      `packages to the @midnightntwrk scope at ${MIDNIGHT_JS_MAJOR}.x and recompile its contracts with compactc 0.38.`,
  );
}

/** The indexer's public data provider, from the given copy of midnight-js. */
export function publicDataProviderFor(midnightJs: MidnightJs, network: Pick<NetworkConfig, 'indexerUrl'>) {
  return midnightJs.indexerPublicDataProvider({
    queryURL: network.indexerUrl,
    subscriptionURL: network.indexerUrl.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:') + '/ws',
  });
}

/** The ledger era a contract runs on. */
export type ContractEra = 'v8' | 'v9' | 'v10';

/**
 * The era midnight-js places a contract on, by the runtimes its artifacts declare. compactc 0.38
 * declares compact-runtime 0.23 for both of its ledgers, so the on-chain runtime its manifest
 * names tells them apart: 4.0 is ledger 9, 5.0 ledger 10, and none at all reads as ledger 9.
 */
export function contractEraOf(runtimeVersion: string, onchainRuntimeVersion?: string): ContractEra {
  if (runtimeVersion.startsWith('0.16.')) return 'v8';
  if (runtimeVersion.startsWith('0.23.')) {
    if (onchainRuntimeVersion === undefined || onchainRuntimeVersion.startsWith('4.0')) return 'v9';
    if (onchainRuntimeVersion.startsWith('5.0')) return 'v10';
    throw new WalletError(
      'INVALID_INPUT',
      `The contract was compiled for on-chain runtime ${onchainRuntimeVersion}. midnight-js ${MIDNIGHT_JS_MAJOR} runs ` +
        `compactc 0.38 contracts on on-chain runtime 4.0 (ledger 9) or 5.0 (ledger 10).`,
    );
  }
  throw new WalletError(
    'INVALID_INPUT',
    `The contract was compiled for compact-runtime ${runtimeVersion}. midnight-js ${MIDNIGHT_JS_MAJOR} runs contracts ` +
      `compiled for runtime 0.16 (compactc 0.31, ledger 8) or 0.23 (compactc 0.38, ledger 9 or 10); recompile it with one of those.`,
  );
}

export interface OpenContractOptions {
  /** The `managed/<contract>` directory compactc wrote. */
  artifactPath: string;
  /** The contract's project, whose node_modules may hold its own midnight-js. Defaults to two levels above the artifact. */
  projectDir?: string;
  network: NetworkConfig;
  facade: WalletFacade;
  keystore: UnshieldedKeystore;
  coinPublicKey: string;
  encryptionPublicKey: string;
  /** The contract's witnesses, or a factory of them that takes the wallet provider. Omitted: it has none. */
  witnesses?: object | ((walletProvider: unknown) => object);
  /** The DUST deadline and pre-submit check the wallet providers apply; see wallet-provider.ts. */
  walletHooks?: Pick<ContractWalletProviderOptions, 'dustSettleDeadline' | 'beforeSubmit'>;
}

export interface ContractSession {
  readonly midnightJs: MidnightJs;
  readonly era: ContractEra;
  readonly contractName: string;
  /** What midnight-js takes as `compiledContract` for this era. */
  readonly compiledContract: any;
  /** The provider set, including `config`, every provider from `midnightJs`. */
  readonly providers: any;
}

/** Load a compiled contract and build the providers one operation on it runs with. */
export async function openContract(options: OpenContractOptions): Promise<ContractSession> {
  const {artifactPath: managedDir, network, facade, keystore, coinPublicKey, encryptionPublicKey} = options;
  const midnightJs = await loadMidnightJs(options.projectDir?.trim() || resolvePath(managedDir, '..', '..'));

  // compactc 0.31 writes no integrity manifest, so a bundle without one is
  // accepted; a manifest that is there must still cover every artifact.
  const zkConfigProvider = new midnightJs.NodeZkConfigProvider(managedDir, {verify: 'require-if-present'});
  const era = contractEraOf(
    await zkConfigProvider.getArtifactRuntimeVersion(),
    await zkConfigProvider.getArtifactOnchainRuntimeVersion(),
  );
  const prover = resolveProverConfig(network);

  const contractName = basename(managedDir);
  const contractJs = join(managedDir, 'contract', 'index.js');
  if (!existsSync(contractJs)) {
    throw new WalletError('INVALID_INPUT', `No compiled contract at ${contractJs}`);
  }
  const contractModule: any = await import(pathToFileURL(contractJs).href);

  const {walletProvider, midnightProvider} = makeContractWalletProviders({
    facade,
    keystore,
    coinPublicKey,
    encryptionPublicKey,
    factories: midnightJs.types,
    ...options.walletHooks,
  });
  const unshieldedAddress = String(keystore.getBech32Address());
  const providers = {
    privateStateProvider: midnightJs.levelPrivateStateProvider({
      midnightDbName: join(mothHome(), 'level-db', network.id, encryptionPublicKey.slice(0, 16)),
      privateStateStoreName: contractName + '-state',
      privateStoragePasswordProvider: () => unshieldedAddress,
      accountId: unshieldedAddress,
    }),
    publicDataProvider: publicDataProviderFor(midnightJs, network),
    zkConfigProvider,
    proofProvider: createProofProvider(prover, zkConfigProvider, {
      httpClientProofProvider: midnightJs.httpClientProofProvider,
      createProofProviderFromProvingProviders: midnightJs.types.createProofProviderFromProvingProviders,
      ZKConfigRegistry: midnightJs.types.ZKConfigRegistry,
      parseContractKeyLocation: midnightJs.types.parseContractKeyLocation,
    }),
    walletProvider,
    midnightProvider,
    // One hour, as midnight-js's own testkit configures it.
    config: {networkId: network.id, ttlSeconds: 3600},
  };

  const witnesses = typeof options.witnesses === 'function' ? options.witnesses(walletProvider) : options.witnesses;
  // Ledger 9 and ledger 10 contracts share compact-js's era-free CompiledContract.
  const {CompiledContract} = midnightJs;
  const compiledContract =
    era === 'v8'
      ? new contractModule.Contract(witnesses ?? {})
      : (CompiledContract.make(contractName, contractModule.Contract) as any).pipe(
          witnesses ? (CompiledContract as any).withWitnesses(witnesses) : (CompiledContract as any).withVacantWitnesses,
          (CompiledContract as any).withCompiledFileAssets(managedDir),
        );

  return {midnightJs, era, contractName, compiledContract, providers};
}
