// Midnight dApp connector API implementation (background side). Dispatches
// `connectorRequest` messages relayed by the content script. The requesting
// origin comes exclusively from the message sender — never from the page.
//
// Orchestration (permission + approval + session gating, error shaping) runs
// here; the actual wallet/ledger work (balances, transfers) is delegated to the
// offscreen document, which owns the WASM.

import type {
  DesiredInput,
  DesiredOutput,
  Configuration,
  ConnectionStatus,
  Signature,
} from '@midnightntwrk/dapp-connector-api';
import type { WalletBalances } from '@shieldedtech/moth-browser';
import {
  networkIndexerWsUrl,
  networkStorageKey,
  resolveProverConfig,
  type SubmissionTransport,
} from '@shieldedtech/moth-wallet/types/network';
import { onMessage, deserializeBalances } from '../messaging/protocol';
import { encodeBigintJson, decodeBigintJson } from '../messaging/bigint-json';
import {
  asCip30Error,
  CIP30_CODES,
  connectorError,
  describeCip30Error,
  describeErrorFields,
  errorCodeFor,
  serializeError,
} from '../connector/errors';
import { NOT_IMPLEMENTED_METHODS, isProtocolKeyLocation, type ConnectorMethod } from '../connector/constants';
import type {
  TransferRequestDTO,
  SwapInputDTO,
  ProvingKeyMaterialDTO,
  ProvingKeyMaterialRefDTO,
  TxSummaryDTO,
} from '../offscreen/messaging';
import { getSettings, getNetworkConfig } from './settings';
import { getSession, type Session } from './session';
import { isAllowed, grant, revoke, listAll } from './permissions';
import {
  requestApproval,
  requestApprovalDecision,
  prepareApprovalPanel,
  getApproval,
  getPendingApproval,
  resolveApproval,
  hasPendingApproval,
  requesterKey,
  trackRequester,
} from './approvals';
import { beginOp, endOp, withTxOp, hasTxOpsInFlight } from './sync-service';
import { recordActivity } from './auto-lock';
import { offscreen } from './offscreen-client';
import { switchToProfile } from './handlers';
import {
  findMatchingProfile,
  getActiveProfile,
  issueProfileId,
  listAllProfiles,
  probeGenesisHash,
  resolveProfileId,
  sameEndpointUrl,
  saveCustomProfileOnce,
  validateNetworkDefinition,
  type NetworkProfile,
} from './network-profiles';
import { createConnection, getConnection, type DocumentTarget } from './connector-sessions';
import type { CardanoSignApprovalPayload } from '../messaging/protocol';

// These methods can display an approval. Their panel-open attempt starts at
// dispatch entry, before any permission/session/storage await consumes the
// user activation relayed synchronously by the content script.
const APPROVAL_METHODS = new Set<ConnectorMethod>([
  'connect',
  'hintUsage',
  'signData',
  'deriveAppSecret',
  'getShieldedCoins',
  'balanceSealedTransaction',
  'balanceUnsealedTransaction',
  'makeIntent',
  'makeTransfer',
]);

// A dapp commonly requests all three balance views together. They are slices
// of the same WalletBalances snapshot, so coalesce concurrent reads for one
// unlocked wallet instead of starting parallel offscreen sync requests.
const pendingBalanceSnapshots = new Map<string, Promise<WalletBalances>>();

// Rejects an empty transaction here, before it can reach an approval prompt or
// start a wallet sync, rather than letting the ledger fail on it later.
function assertTxHex(hex: string): string {
  if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length % 2 !== 0) {
    throw connectorError('InvalidRequest', 'Transaction must be a non-empty hex string');
  }
  return hex;
}

function assertBytes(value: unknown, label: string): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw connectorError('InvalidRequest', `${label} must be a Uint8Array`);
  }
  return value;
}

function assertSha256(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) {
    throw connectorError('InvalidRequest', `${label} must be a lowercase hex SHA-256`);
  }
  return value;
}

function assertKeyMaterial(
  value: unknown,
  keyLocation: string,
): ProvingKeyMaterialDTO | ProvingKeyMaterialRefDTO | null {
  // The wallet supplies the ledger's own circuits; a dApp sends the keys of its contract's.
  if (value === null && isProtocolKeyLocation(keyLocation)) return null;
  if (!value || typeof value !== 'object') {
    throw connectorError('InvalidRequest', 'Proving key material is required');
  }
  const material = value as Partial<ProvingKeyMaterialDTO & ProvingKeyMaterialRefDTO>;
  const zkir = assertBytes(material.zkir, 'ZKIR');
  const verifierKey = assertBytes(material.verifierKey, 'Verifier key');
  // A prover key the page has sent before travels as its hash only.
  if (material.proverKey === undefined && material.proverKeySha256 !== undefined) {
    return { zkir, verifierKey, proverKeySha256: assertSha256(material.proverKeySha256, 'Prover key hash') };
  }
  return { zkir, verifierKey, proverKey: assertBytes(material.proverKey, 'Prover key') };
}

async function requireSession(): Promise<Session> {
  const session = await getSession();
  if (!session) throw connectorError('Disconnected', 'Wallet is locked');
  return session;
}

async function requireConnected(origin: string, connectionId?: string): Promise<Session> {
  const active = await getActiveProfile();
  if (connectionId !== undefined) {
    const conn = await getConnection(connectionId);
    if (!conn || conn.origin !== origin || conn.profileKey !== active.key) {
      throw connectorError('Disconnected', 'This connection has ended; connect again');
    }
    if (!(await isAllowed(origin, active.key))) {
      throw connectorError('Disconnected', 'This connection has ended; connect again');
    }
    return requireSession();
  }
  if (!(await isAllowed(origin, active.key))) {
    throw connectorError('PermissionRejected', `${origin} is not authorized; call connect() first`);
  }
  return requireSession();
}

/** Display data for an `addNetwork` approval (MIP-0042). */
export interface AddNetworkApprovalPayload {
  name: string;
  networkId: string;
  indexerHttp: string;
  indexerWs: string;
  transport: SubmissionTransport;
  submissionUrl: string;
  dust: boolean;
  genesisHash: string;
}

/** One candidate profile offered in a multi-match `connect` approval (MIP-0042). */
export interface ConnectChoicePayload {
  key: string;
  name: string;
  networkId: string;
  transport: SubmissionTransport;
  submissionUrl: string;
  indexerHttp: string;
  indexerWs: string;
  genesisHash?: string;
}

/** Display data for a `connect` approval. */
export interface ConnectApprovalPayload {
  networkId: string;
  profileKey?: string;
  profileName?: string;
  submissionUrl?: string;
  switchFrom?: string;
  choices?: ConnectChoicePayload[];
}

// Serialize competing profile switches so two connects can never interleave.
let switchChain: Promise<unknown> = Promise.resolve();
function oneSwitchAtATime<T>(run: () => Promise<T>): Promise<T> {
  const next = switchChain.then(run, run);
  switchChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function assertNotBusyForSwitch(): void {
  if (hasPendingApproval() || hasTxOpsInFlight()) {
    throw connectorError('InternalError', 'Wallet is busy with another request; finish it before switching networks');
  }
}

interface ParsedConnectSelector {
  named: boolean;
  networkId: string | null;
  profileId: string | null;
  endpoint: string | null;
}

function parseConnectArgs(params: unknown[]): ParsedConnectSelector {
  const rawNetworkId = params[0];
  const rawOptions = params[1];
  const named = rawNetworkId !== undefined && rawNetworkId !== null;
  if (named && (typeof rawNetworkId !== 'string' || rawNetworkId === '')) {
    throw connectorError('InvalidRequest', 'connect networkId must be a non-empty string');
  }

  let profileId: string | null = null;
  let endpoint: string | null = null;

  if (rawOptions !== undefined) {
    if (rawOptions === null || typeof rawOptions !== 'object' || Array.isArray(rawOptions)) {
      throw connectorError('InvalidRequest', 'connect options must be an object');
    }
    const opts = rawOptions as Record<string, unknown>;
    const unknownKeys = Object.keys(opts).filter((k) => k !== 'profileId' && k !== 'endpoint');
    if (unknownKeys.length > 0) {
      throw connectorError('InvalidRequest', `Unknown connect option(s): ${unknownKeys.join(', ')}`);
    }
    const hasProfileId = 'profileId' in opts && opts.profileId !== undefined;
    const hasEndpoint = 'endpoint' in opts && opts.endpoint !== undefined;
    if (hasProfileId && hasEndpoint) {
      throw connectorError('InvalidRequest', 'Specify at most one of profileId or endpoint');
    }
    if (hasProfileId) {
      if (!named) {
        throw connectorError('InvalidRequest', 'profileId cannot be supplied without a networkId');
      }
      if (typeof opts.profileId !== 'string' || opts.profileId === '') {
        throw connectorError('InvalidRequest', 'profileId must be a non-empty string');
      }
      profileId = opts.profileId;
    }
    if (hasEndpoint) {
      if (typeof opts.endpoint !== 'string') {
        throw connectorError('InvalidRequest', 'endpoint must be an absolute URL string');
      }
      if (named) {
        try {
          new URL(opts.endpoint);
        } catch {
          throw connectorError('InvalidRequest', 'endpoint must be a valid absolute URL');
        }
        endpoint = opts.endpoint;
      }
    }
  }

  return { named, networkId: named ? (rawNetworkId as string) : null, profileId, endpoint };
}

async function resolveConnectCandidates(
  origin: string,
  selector: ParsedConnectSelector,
): Promise<{ active: NetworkProfile; candidates: NetworkProfile[] }> {
  const active = await getActiveProfile();
  if (!selector.named) {
    return { active, candidates: [active] };
  }
  const networkId = selector.networkId!;
  if (selector.profileId !== null) {
    const resolved = await resolveProfileId(origin, selector.profileId);
    if (!resolved || resolved.networkId !== networkId) {
      throw connectorError('InvalidRequest', `Unknown or invalid profileId for network "${networkId}"`);
    }
    return { active, candidates: [resolved] };
  }
  const all = await listAllProfiles();
  const candidates = all.filter(
    (p) =>
      p.networkId === networkId &&
      (selector.endpoint === null || sameEndpointUrl(p.submissionUrl, selector.endpoint)),
  );
  if (candidates.length === 0) {
    throw connectorError(
      'InvalidRequest',
      `No saved network matches "${networkId}"${selector.endpoint ? ` at ${selector.endpoint}` : ''}`,
    );
  }
  return { active, candidates };
}

async function assertGenesisUnchanged(profile: NetworkProfile): Promise<void> {
  if (!profile.genesisHash) return;
  const { developerMode } = await getSettings();
  let liveHash: string;
  try {
    liveHash = await probeGenesisHash(profile.indexerHttp, { allowLoopback: developerMode });
  } catch {
    throw connectorError('InternalError', 'Saved network indexer could not be verified');
  }
  if (liveHash !== profile.genesisHash.toLowerCase()) {
    throw connectorError(
      'InternalError',
      'Saved network first-block hash changed; use of saved state is blocked',
    );
  }
}

async function assertUsableWallet(networkId: string): Promise<Session | null> {
  const session = await getSession();
  if (session) return session;
  if (typeof offscreen.walletList === 'function') {
    const wallets = await offscreen.walletList(networkId).catch(() => []);
    if (wallets.length === 0) {
      throw connectorError('InternalError', 'No wallet available; create or import one first');
    }
  }
  return null;
}

// Grant the origin on the active profile, prompting the user first when it isn't
// already granted there or the wallet is locked. Shared by connect() and hintUsage().
async function ensureConnected(
  origin: string,
  profile: NetworkProfile,
  senderTabId?: number,
  preparedPanel?: Promise<boolean>,
  requester?: string,
): Promise<void> {
  const allowed = await isAllowed(origin, profile.key);
  const session = await assertUsableWallet(profile.networkId);
  if (!allowed || !session) {
    const payload: ConnectApprovalPayload = {
      networkId: profile.networkId,
      profileKey: profile.key,
      profileName: profile.name,
      submissionUrl: profile.submissionUrl,
    };
    const approved = await requestApproval('connect', origin, payload, senderTabId, preparedPanel, requester);
    if (!approved) throw connectorError('Rejected', 'User rejected the connection request');
    await requireSession();
  }
  await grant(origin, profile.networkId, Date.now(), profile.key);
}

async function connectOnActive(
  origin: string,
  active: NetworkProfile,
  senderTabId?: number,
  preparedPanel?: Promise<boolean>,
  requester?: string,
  docTarget?: DocumentTarget,
): Promise<{ connectionId: string }> {
  await assertGenesisUnchanged(active);
  await ensureConnected(origin, active, senderTabId, preparedPanel, requester);
  const conn = await createConnection(origin, active.key, active.networkId, docTarget);
  return { connectionId: conn.connectionId };
}

async function handleConnect(
  origin: string,
  params: unknown[],
  senderTabId?: number,
  preparedPanel?: Promise<boolean>,
  requester?: string,
  docTarget?: DocumentTarget,
): Promise<{ connectionId: string }> {
  const selector = parseConnectArgs(params);
  const initial = await resolveConnectCandidates(origin, selector);
  if (initial.candidates.some((c) => c.key === initial.active.key)) {
    return connectOnActive(origin, initial.active, senderTabId, preparedPanel, requester, docTarget);
  }

  return oneSwitchAtATime(async () => {
    // Re-read inside the switch mutex: an earlier switch may already have selected a match.
    const { active, candidates } = await resolveConnectCandidates(origin, selector);
    if (candidates.some((c) => c.key === active.key)) {
      return connectOnActive(origin, active, senderTabId, preparedPanel, requester, docTarget);
    }

    assertNotBusyForSwitch();

    const session = await assertUsableWallet(active.networkId);

    let target: NetworkProfile | null = null;
    if (candidates.length === 1) {
      target = candidates[0]!;
    } else {
      const granted: NetworkProfile[] = [];
      for (const candidate of candidates) {
        if (await isAllowed(origin, candidate.key)) granted.push(candidate);
      }
      if (granted.length === 1) target = granted[0]!;
    }

    const alreadyGranted = target !== null && (await isAllowed(origin, target.key));
    const needsPrompt = !alreadyGranted || !session;

    if (needsPrompt) {
      const payload: ConnectApprovalPayload = target
        ? {
            networkId: target.networkId,
            profileKey: target.key,
            profileName: target.name,
            submissionUrl: target.submissionUrl,
            switchFrom: active.name,
          }
        : {
            networkId: selector.networkId!,
            switchFrom: active.name,
            choices: candidates.map((c) => ({
              key: c.key,
              name: c.name,
              networkId: c.networkId,
              transport: c.transport,
              submissionUrl: c.submissionUrl,
              indexerHttp: c.indexerHttp,
              indexerWs: c.indexerWs,
              ...(c.genesisHash ? { genesisHash: c.genesisHash } : {}),
            })),
          };
      if (payload.choices) {
        const decision = await requestApprovalDecision('connect', origin, payload, senderTabId, preparedPanel, requester);
        if (!decision.approved) throw connectorError('Rejected', 'User rejected the connection request');
        target = candidates.find((c) => c.key === decision.choice) ?? null;
        if (!target) throw connectorError('Rejected', 'No target network was selected');
      } else {
        const approved = await requestApproval('connect', origin, payload, senderTabId, preparedPanel, requester);
        if (!approved) throw connectorError('Rejected', 'User rejected the connection request');
      }
    }

    // Recheck session, busy state, selector validity, and chain identity before committing.
    if (!(await getSession())) {
      throw connectorError('InternalError', 'Wallet is locked');
    }
    assertNotBusyForSwitch();
    const rechecked = await resolveConnectCandidates(origin, selector);
    const committedTarget = rechecked.candidates.find((c) => c.key === target!.key);
    if (!committedTarget) {
      throw connectorError('InvalidRequest', 'Target network profile is no longer available');
    }
    await assertGenesisUnchanged(committedTarget);

    await switchToProfile(committedTarget);
    await grant(origin, committedTarget.networkId, Date.now(), committedTarget.key);
    const conn = await createConnection(origin, committedTarget.key, committedTarget.networkId, docTarget);
    return { connectionId: conn.connectionId };
  });
}

async function handleAddNetwork(
  origin: string,
  params: unknown[],
  senderTabId?: number,
  requester?: string,
): Promise<{ status: 'added' | 'exists'; profileId: string }> {
  const { developerMode } = await getSettings();
  const def = validateNetworkDefinition(params[0], { allowLoopback: developerMode });

  const existing = await findMatchingProfile(def);
  if (existing) {
    const profileId = await issueProfileId(origin, existing.key);
    return { status: 'exists', profileId };
  }

  const genesisHash = await probeGenesisHash(def.indexerHttp, { allowLoopback: developerMode });
  const payload: AddNetworkApprovalPayload = {
    name: def.name,
    networkId: def.networkId,
    indexerHttp: def.indexerHttp,
    indexerWs: def.indexerWs,
    transport: def.transport,
    submissionUrl: def.submissionUrl,
    dust: def.dust,
    genesisHash,
  };
  const approved = await requestApproval('addNetwork', origin, payload, senderTabId, undefined, requester);
  if (!approved) throw connectorError('Rejected', 'User declined to add the network');

  const { status, profile } = await saveCustomProfileOnce(def, genesisHash);
  const profileId = await issueProfileId(origin, profile.key);
  return { status, profileId };
}

async function syncedBalances(session: Session): Promise<WalletBalances> {
  const network = await getNetworkConfig();
  const prover = resolveProverConfig(network);
  const key = [
    session.walletName,
    String(session.unlockedAt),
    networkStorageKey(network),
    network.id,
    network.nodeUrl,
    network.indexerUrl,
    networkIndexerWsUrl(network),
    prover.type,
    prover.type === 'server' ? prover.url : '',
  ].join('\u0000');
  const pending = pendingBalanceSnapshots.get(key);
  if (pending) return pending;

  const loading = offscreen
    .balancesGet({
      seedHex: session.seedHex,
      walletName: session.walletName,
      network,
    })
    .then(deserializeBalances);
  pendingBalanceSnapshots.set(key, loading);

  const clear = () => {
    if (pendingBalanceSnapshots.get(key) === loading) pendingBalanceSnapshots.delete(key);
  };
  void loading.then(clear, clear);
  return loading;
}

function addressFor(session: Session, role: keyof Session['addresses'], networkId: string): string {
  const encoded = session.addresses[role]?.bech32m ?? {};
  return encoded[networkId] ?? Object.values(encoded)[0] ?? '';
}

/** Display data for a `balance` approval. `summary` is null when the transaction
 *  could not be read; the screen then says so instead of showing nothing. */
export interface BalanceApprovalPayload {
  sealed: boolean;
  payFees: boolean;
  summary: TxSummaryDTO | null;
}

/** Display data for a `transfer` approval (makeTransfer / makeIntent). */
export interface TransferApprovalPayload {
  outputs: Array<{ kind: string; type: string; value: string; recipient: string }>;
  /** What the wallet contributes to a `makeIntent`; absent for `makeTransfer`,
   *  where the outputs themselves are what the user sends. */
  inputs?: Array<{ kind: string; type: string; value: string }>;
  payFees: boolean;
}

// Connector options default to the wallet paying fees; only an explicit false opts out.
function payFeesOption(options: unknown): boolean {
  const value = (options as { payFees?: unknown } | null | undefined)?.payFees;
  if (value !== undefined && typeof value !== 'boolean') {
    throw connectorError('InvalidRequest', 'payFees must be a boolean');
  }
  return value !== false;
}

// Shared by balanceSealedTransaction / balanceUnsealedTransaction: validate the
// tx hex, read what the transaction takes from the wallet, prompt for approval
// with that in view (balancing spends wallet funds to cover fees and
// imbalances), then balance + prove in the offscreen host. `sealed` selects the
// input binding stage.
async function balance(
  origin: string,
  sealed: boolean,
  params: unknown[],
  senderTabId?: number,
  preparedPanel?: Promise<boolean>,
  requester?: string,
  connectionId?: string,
): Promise<{ tx: string }> {
  const session = await requireConnected(origin, connectionId);
  const tx = assertTxHex(String(params[0] ?? ''));
  const network = await getNetworkConfig();
  const payFees = network.dust === false ? false : payFeesOption(params[1]);
  // The user is about to authorize spending, so the approval must say what
  // leaves the wallet. A summary that cannot be produced (a stage the ledger
  // won't decode) is not a reason to hide the request: the screen states
  // plainly that the amounts are unknown, and balancing itself will surface
  // the underlying error if the user goes ahead.
  let summary: TxSummaryDTO | null = null;
  try {
    summary = await offscreen.txSummary({ network, txHex: tx, sealed });
    // Without fee payment the wallet leaves DUST imbalances for another payer.
    if (!payFees) summary = { ...summary, spends: summary.spends.filter((entry) => entry.kind !== 'dust') };
  } catch {
    summary = null;
  }
  const payload: BalanceApprovalPayload = { sealed, payFees, summary };
  const approved = await requestApproval('balance', origin, payload, senderTabId, preparedPanel, requester);
  if (!approved) throw connectorError('Rejected', 'User rejected the transaction');

  return withTxOp(async () => {
    const { txHex } = await offscreen.balanceTransaction({
      seedHex: session.seedHex,
      walletName: session.walletName,
      network,
      txHex: tx,
      sealed,
      payFees,
    });
    return { tx: txHex };
  });
}

export async function dispatch(
  origin: string,
  method: ConnectorMethod,
  params: unknown[],
  senderTabId?: number,
  requester?: string,
  connectionId?: string,
  docTarget?: DocumentTarget,
): Promise<unknown> {
  const preparedPanel = APPROVAL_METHODS.has(method) ? prepareApprovalPanel(senderTabId) : undefined;
  const releaseRequester = trackRequester(requester);
  beginOp();
  try {
    const result = await dispatchMethod(
      origin,
      method,
      params,
      senderTabId,
      preparedPanel,
      requester,
      connectionId,
      docTarget ?? (requester ? { documentKey: requester, tabId: senderTabId } : undefined),
    );
    // A connected dApp talking to the wallet is usually the user at work, even with
    // the panel closed, so it extends the session — up to a ceiling (auto-lock.ts).
    const active = await getActiveProfile();
    if (await isAllowed(origin, active.key)) await recordActivity(Date.now(), { byUser: false });
    return result;
  } finally {
    endOp();
    releaseRequester();
  }
}

async function dispatchMethod(
  origin: string,
  method: ConnectorMethod,
  params: unknown[],
  senderTabId?: number,
  preparedPanel?: Promise<boolean>,
  requester?: string,
  connectionId?: string,
  docTarget?: DocumentTarget,
): Promise<unknown> {
  // CIP-30 shares this transport and its origin permissions, but not its
  // method namespace: `cardano.*` is the Cardano bridge, everything else is the
  // Midnight connector. Two wallets behind one relay, deliberately separate so
  // a dApp on one chain can never reach the other's methods.
  if (method.startsWith('cardano.')) {
    return dispatchCip30(origin, method.slice('cardano.'.length), params, senderTabId, requester);
  }

  if ((NOT_IMPLEMENTED_METHODS as readonly string[]).includes(method)) {
    throw connectorError('InternalError', `${method} is not implemented by Moth (reference wallet MVP)`);
  }

  switch (method) {
    case 'addNetwork':
      return handleAddNetwork(origin, params, senderTabId, requester);

    case 'connect':
      return handleConnect(origin, params, senderTabId, preparedPanel, requester, docTarget);

    case 'hintUsage': {
      // The dApp hints which methods it intends to use so the wallet can ask
      // the user for permission ahead of time. Moth grants per origin all at
      // once, so we treat a hint as a connection request: prompt when the
      // origin isn't already connected and resolve only after the user grants
      // (spec: "resolve the promise only after the user has granted the
      // permissions"). Already-connected origins resolve without a prompt.
      const active = await getActiveProfile();
      if (connectionId !== undefined) {
        const conn = await getConnection(connectionId);
        if (!conn || conn.origin !== origin || conn.profileKey !== active.key) {
          throw connectorError('Disconnected', 'This connection has ended; connect again');
        }
      }
      await ensureConnected(origin, active, senderTabId, preparedPanel, requester);
      return undefined;
    }

    case 'getConnectionStatus': {
      const active = await getActiveProfile();
      const session = await getSession();
      const allowed = await isAllowed(origin, active.key);
      if (connectionId !== undefined) {
        const conn = await getConnection(connectionId);
        const live = Boolean(conn && conn.origin === origin && conn.profileKey === active.key && allowed && session);
        const status: ConnectionStatus = live
          ? { status: 'connected', networkId: conn!.networkId }
          : { status: 'disconnected' };
        return status;
      }
      const status: ConnectionStatus =
        allowed && session
          ? { status: 'connected', networkId: active.networkId }
          : { status: 'disconnected' };
      return status;
    }

    case 'getConfiguration': {
      await requireConnected(origin, connectionId);
      const network = await getNetworkConfig();
      const prover = resolveProverConfig(network);
      const configuration: Configuration = {
        indexerUri: network.indexerUrl,
        indexerWsUri: networkIndexerWsUrl(network),
        ...(prover.type === 'server' ? { proverServerUri: prover.url } : {}),
        substrateNodeUri: network.nodeUrl,
        networkId: network.id,
      };
      return configuration;
    }

    case 'getProvingProvider': {
      await requireConnected(origin, connectionId);
      // The callable provider remains in the page; this handshake verifies the
      // connection before the injected proxy returns it.
      return true;
    }

    case 'provingProviderCheck':
    case 'provingProviderProve': {
      await requireConnected(origin, connectionId);
      const serializedPreimage = assertBytes(params[0], 'Serialized preimage');
      const keyLocation = params[1];
      if (typeof keyLocation !== 'string' || keyLocation === '') {
        throw connectorError('InvalidRequest', 'Circuit key location must be a non-empty string');
      }
      const keyMaterial = assertKeyMaterial(params[2], keyLocation);
      const network = await getNetworkConfig();
      if (method === 'provingProviderCheck') {
        return offscreen.provingProviderCheck({network, origin, serializedPreimage, keyLocation, keyMaterial});
      }
      const overwriteBindingInput = params[3];
      if (overwriteBindingInput !== undefined && typeof overwriteBindingInput !== 'bigint') {
        throw connectorError('InvalidRequest', 'overwriteBindingInput must be a bigint');
      }
      return withTxOp(() =>
        offscreen.provingProviderProve({
          network,
          origin,
          serializedPreimage,
          keyLocation,
          keyMaterial,
          overwriteBindingInput,
        }),
      );
    }

    case 'proverKeyPut': {
      await requireConnected(origin, connectionId);
      const [sha256, uploadId, index, count, chunk] = params;
      if (typeof uploadId !== 'string' || uploadId === '' || uploadId.length > 64) {
        throw connectorError('InvalidRequest', 'Prover key upload needs an upload id');
      }
      if (!Number.isInteger(index) || !Number.isInteger(count)) {
        throw connectorError('InvalidRequest', 'Prover key upload needs an integer chunk index and count');
      }
      return offscreen.proverKeyPut({
        origin,
        sha256: assertSha256(sha256, 'Prover key hash'),
        uploadId,
        index: index as number,
        count: count as number,
        chunk: assertBytes(chunk, 'Prover key chunk'),
      });
    }

    case 'getShieldedBalances': {
      const session = await requireConnected(origin, connectionId);
      return (await syncedBalances(session)).shielded;
    }

    // Asks every time, as deriveAppSecret does: the list shows the site every
    // shielded coin, nonces included, which totals alone never did.
    case 'getShieldedCoins': {
      const session = await requireConnected(origin, connectionId);
      const approved = await requestApproval('shieldedCoins', origin, {}, senderTabId, preparedPanel, requester);
      if (!approved) throw connectorError('Rejected', 'User rejected sharing shielded coins');
      const network = await getNetworkConfig();
      return decodeBigintJson(
        await offscreen.shieldedCoinsGet({ seedHex: session.seedHex, walletName: session.walletName, network }),
      );
    }

    case 'getUnshieldedBalances': {
      const session = await requireConnected(origin, connectionId);
      return (await syncedBalances(session)).unshielded;
    }

    case 'getDustBalance': {
      const session = await requireConnected(origin, connectionId);
      const network = await getNetworkConfig();
      if (network.dust === false) return { cap: 0n, balance: 0n };
      const balances = await syncedBalances(session);
      return { cap: balances.dustGeneration?.limit ?? 0n, balance: balances.dust };
    }

    case 'getShieldedAddresses': {
      const session = await requireConnected(origin, connectionId);
      const network = await getNetworkConfig();
      return {
        shieldedAddress: addressFor(session, 'zswap', network.id),
        shieldedCoinPublicKey: session.shieldedCoinPublicKey,
        shieldedEncryptionPublicKey: session.shieldedEncryptionPublicKey,
      };
    }

    case 'getUnshieldedAddress': {
      const session = await requireConnected(origin, connectionId);
      const network = await getNetworkConfig();
      return { unshieldedAddress: addressFor(session, 'nightExternal', network.id) };
    }

    case 'getDustAddress': {
      const session = await requireConnected(origin, connectionId);
      const network = await getNetworkConfig();
      return { dustAddress: addressFor(session, 'dust', network.id) };
    }

    case 'getTxHistory': {
      const session = await requireConnected(origin, connectionId);
      const pageNumber = Number(params[0]);
      const pageSize = Number(params[1]);
      if (!Number.isInteger(pageNumber) || pageNumber < 0 || !Number.isInteger(pageSize) || pageSize <= 0) {
        throw connectorError('InvalidRequest', 'getTxHistory requires pageNumber (>= 0) and pageSize (>= 1)');
      }
      const network = await getNetworkConfig();
      return offscreen.txHistoryGet({
        seedHex: session.seedHex,
        walletName: session.walletName,
        network,
        pageNumber,
        pageSize,
      });
    }

    case 'signData': {
      const session = await requireConnected(origin, connectionId);
      const data = params[0];
      const options = (params[1] ?? {}) as { encoding?: unknown; keyType?: unknown };
      if (typeof data !== 'string') {
        throw connectorError('InvalidRequest', 'signData requires the data as a string');
      }
      if (options.keyType !== 'unshielded') {
        throw connectorError('InvalidRequest', 'signData supports only keyType "unshielded"');
      }
      const encoding = options.encoding;
      if (encoding !== 'hex' && encoding !== 'base64' && encoding !== 'text') {
        throw connectorError('InvalidRequest', 'signData encoding must be "hex", "base64", or "text"');
      }
      // Signing uses the same key that authorizes transactions, so each request
      // needs explicit user consent (the offscreen host applies the
      // domain-separation prefix that keeps a message from being a valid tx).
      const approved = await requestApproval(
        'signData',
        origin,
        { encoding, message: data },
        senderTabId,
        preparedPanel,
        requester,
      );
      if (!approved) throw connectorError('Rejected', 'User rejected the signing request');

      const network = await getNetworkConfig();
      return withTxOp(async () => {
        try {
          const signed: Signature = await offscreen.signData({ seedHex: session.seedHex, network, data, encoding });
          return signed;
        } catch (err) {
          // The realistic failure here is malformed hex/base64 input.
          throw connectorError('InvalidRequest', (err as Error).message ?? 'Failed to sign data');
        }
      });
    }

    // Wallet extension method (not in dapp-connector-api). Derives a
    // deterministic, private, per-(origin, domain) app secret. See
    // specs/003-derive-app-secret.
    case 'deriveAppSecret': {
      const session = await requireConnected(origin, connectionId);
      const domain = params[0];
      // Short printable-ASCII label — reject control chars / oversized input.
      if (
        typeof domain !== 'string' ||
        domain.length === 0 ||
        domain.length > 128 ||
        // eslint-disable-next-line no-control-regex
        /[^\x20-\x7e]/.test(domain)
      ) {
        throw connectorError(
          'InvalidRequest',
          'deriveAppSecret requires a short printable-ASCII domain string (1–128 chars)',
        );
      }
      const approved = await requestApproval(
        'deriveAppSecret',
        origin,
        { domain },
        senderTabId,
        preparedPanel,
        requester,
      );
      if (!approved) throw connectorError('Rejected', 'User rejected the derivation request');

      // CRITICAL: origin comes from the connection session (bound by the
      // wallet), NEVER from params — that is what stops site B deriving
      // site A's secret. Do not add an origin parameter.
      return await offscreen.deriveAppSecret({ seedHex: session.seedHex, origin, domain });
    }

    case 'balanceSealedTransaction':
      return balance(origin, true, params, senderTabId, preparedPanel, requester, connectionId);

    case 'balanceUnsealedTransaction':
      return balance(origin, false, params, senderTabId, preparedPanel, requester, connectionId);

    case 'makeIntent': {
      const session = await requireConnected(origin, connectionId);
      const inputs = (params[0] ?? []) as DesiredInput[];
      const outputs = (params[1] ?? []) as DesiredOutput[];
      const network = await getNetworkConfig();
      const payFees = network.dust === false ? false : payFeesOption(params[2]);
      if (!Array.isArray(inputs) || !Array.isArray(outputs) || inputs.length + outputs.length === 0) {
        throw connectorError('InvalidRequest', 'makeIntent requires at least one input or output');
      }
      const inputDtos: SwapInputDTO[] = inputs.map((input) => {
        if (input.kind !== 'shielded' && input.kind !== 'unshielded') {
          throw connectorError('InvalidRequest', `Unknown input kind: ${String(input.kind)}`);
        }
        return { type: input.kind, tokenId: input.type, amount: String(input.value) };
      });
      const outputDtos: TransferRequestDTO[] = outputs.map((out) => {
        if (out.kind !== 'shielded' && out.kind !== 'unshielded') {
          throw connectorError('InvalidRequest', `Unknown output kind: ${String(out.kind)}`);
        }
        return { type: out.kind, tokenId: out.type, amount: String(out.value), to: out.recipient };
      });

      const approved = await requestApproval(
        'transfer',
        origin,
        {
          inputs: inputs.map((input) => ({ kind: input.kind, type: input.type, value: input.value.toString() })),
          outputs: outputs.map((out) => ({ ...out, value: out.value.toString() })),
          payFees,
        } satisfies TransferApprovalPayload,
        senderTabId,
        preparedPanel,
        requester,
      );
      if (!approved) throw connectorError('Rejected', 'User rejected the transaction');

      return withTxOp(async () => {
        const { txHex } = await offscreen.makeIntent({
          seedHex: session.seedHex,
          walletName: session.walletName,
          network,
          inputs: inputDtos,
          outputs: outputDtos,
          payFees,
        });
        return { tx: txHex };
      });
    }

    case 'makeTransfer': {
      const session = await requireConnected(origin, connectionId);
      const outputs = (params[0] ?? []) as DesiredOutput[];
      const network = await getNetworkConfig();
      const payFees = network.dust === false ? false : payFeesOption(params[1]);
      if (!Array.isArray(outputs) || outputs.length === 0) {
        throw connectorError('InvalidRequest', 'makeTransfer requires at least one desired output');
      }
      const requests: TransferRequestDTO[] = outputs.map((out) => {
        if (out.kind !== 'shielded' && out.kind !== 'unshielded') {
          throw connectorError('InvalidRequest', `Unknown output kind: ${String(out.kind)}`);
        }
        return { type: out.kind, tokenId: out.type, amount: String(out.value), to: out.recipient };
      });

      const approved = await requestApproval(
        'transfer',
        origin,
        {
          outputs: outputs.map((out) => ({ ...out, value: out.value.toString() })),
          payFees,
        } satisfies TransferApprovalPayload,
        senderTabId,
        preparedPanel,
        requester,
      );
      if (!approved) throw connectorError('Rejected', 'User rejected the transfer');

      return withTxOp(async () => {
        const { txHex } = await offscreen.transferBuild({
          seedHex: session.seedHex,
          walletName: session.walletName,
          network,
          requests,
          payFees,
        });
        return { tx: txHex };
      });
    }

    case 'submitTransaction': {
      const session = await requireConnected(origin, connectionId);
      const txHex = assertTxHex(String(params[0] ?? ''));
      const network = await getNetworkConfig();
      return withTxOp(async () => {
        await offscreen.transferSubmit({
          seedHex: session.seedHex,
          walletName: session.walletName,
          network,
          txHex,
        });
        return undefined;
      });
    }

    default:
      throw connectorError('InvalidRequest', `Unknown method: ${String(method)}`);
  }
}

function senderOrigin(sender: { origin?: string; url?: string } | undefined): string | null {
  if (sender?.origin) return sender.origin;
  if (sender?.url) {
    try {
      return new URL(sender.url).origin;
    } catch {
      return null;
    }
  }
  return null;
}

export function registerConnectorHandlers(): void {
  onMessage('connectorRequest', async ({ data, sender }) => {
    const origin = senderOrigin(sender?.tab ? { url: sender.tab.url } : sender);
    if (!origin) {
      return { ok: false as const, error: serializeError('InvalidRequest', 'Could not determine request origin') };
    }
    try {
      const params = decodeBigintJson<unknown[]>(data.paramsJson);
      const reqKey = requesterKey(sender);
      const docTarget: DocumentTarget = {
        documentKey: reqKey,
        tabId: sender?.tab?.id,
        frameId: sender?.frameId,
        documentId: (sender as { documentId?: string } | undefined)?.documentId,
      };
      const result = await dispatch(
        origin,
        data.method as ConnectorMethod,
        params,
        sender?.tab?.id,
        reqKey,
        data.connectionId,
        docTarget,
      );
      return { ok: true as const, resultJson: encodeBigintJson(result ?? null) };
    } catch (err) {
      // A CIP-30 error is a plain object with a NUMERIC code (or only
      // `maxSize`), so the Midnight path below would stringify it to
      // "[object Object]" and lose `info`. Carry it through intact instead.
      const cip30 = asCip30Error(err);
      if (cip30) {
        const reason = describeCip30Error(cip30);
        return { ok: false as const, error: { ...serializeError('InternalError', reason), cip30 } };
      }
      const code = errorCodeFor(err);
      const base = (err as { reason?: string; message?: string }).reason ?? (err as Error).message ?? String(err);
      // Fold the error's structured fields into the reason. Without this a DApp
      // only ever sees the message, and SDK errors keep the useful part (e.g.
      // InsufficientFundsError's tokenType and amount) in their fields.
      const detail = describeErrorFields(err);
      const reason = detail ? `${base} [${detail}]` : base;
      return { ok: false as const, error: serializeError(code, reason) };
    }
  });

  onMessage('approvalGet', async ({ data }) => {
    const approval = await getApproval(data.id);
    const session = await getSession();
    return { approval, locked: !session };
  });

  onMessage('approvalResolve', async ({ data }) => {
    resolveApproval(data.id, data.approved, data.choice);
    // Deciding an approval is the user at work, and resets the dApp ceiling.
    if (await getSession()) await recordActivity(Date.now());
  });

  onMessage('approvalPending', async () => {
    const approval = await getPendingApproval();
    const session = await getSession();
    return { approval, locked: !session };
  });

  onMessage('networkConfigGet', async () => {
    const network = await getNetworkConfig();
    return {
      id: network.id,
      nodeUrl: network.nodeUrl,
      indexerUrl: network.indexerUrl,
      prover: resolveProverConfig(network),
    };
  });

  onMessage('permissionsList', () => listAll());

  onMessage('permissionsRevoke', async ({ data }) => {
    await revoke(data.origin);
  });
}


/** CIP-30 methods that only derive, so they need no Blockfrost project id. */
const CIP30_OFFLINE = new Set([
  'getNetworkId',
  'getUsedAddresses',
  'getUnusedAddresses',
  'getChangeAddress',
  'getRewardAddresses',
  // Answered from a constant: it must work before a project id is configured,
  // because dApps call it during feature detection, ahead of any chain read.
  'getExtensions',
]);

/** CIP-30 methods that spend or sign, and so must be approved every time. */
const CIP30_SIGNING = new Set(['signTx', 'signData', 'submitTx']);

/**
 * Route one CIP-30 call.
 *
 * `enable` is the only method that may prompt for authorization; everything
 * else requires the origin to already hold a grant, exactly as CIP-30 says.
 * Signing methods additionally take a per-call approval: a granted origin may
 * read addresses freely, but must not be able to sign silently.
 */
async function dispatchCip30(
  origin: string,
  method: string,
  params: unknown[],
  senderTabId?: number,
  requester?: string,
): Promise<unknown> {
  const { requireCardano } = await import('./cardano-session');

  if (method === 'isEnabled') return isAllowed(origin);

  if (method === 'enable') {
    const active = await getActiveProfile();
    await ensureConnected(origin, active, senderTabId, undefined, requester);
    // Fail here rather than at the first getBalance: a dApp that enabled
    // successfully reasonably assumes the wallet can answer.
    await requireCardano(false);
    return true;
  }

  // Past this point every rejection is reported in CIP-30's own vocabulary
  // rather than the Midnight connector's. A Cardano dApp switches on these
  // numbers, and a string code like 'Rejected' matches none of its branches.
  if (!(await isAllowed(origin))) {
    throw { code: CIP30_CODES.apiRefused, info: `${origin} is not authorized; call enable() first` };
  }

  // Resolved before any prompt and reused to sign, so the key that signs is the
  // one the approval named, even if the active account changes meanwhile.
  const context = await requireCardano(!CIP30_OFFLINE.has(method));

  if (CIP30_SIGNING.has(method)) {
    // Decoded before the prompt: an approval the user cannot read is a blind signature.
    const preview = await offscreen.cardanoDescribeSigning({
      mnemonic: context.mnemonic,
      config: context.config,
      method: method as 'signTx' | 'signData' | 'submitTx',
      params,
      accountIndex: context.accountIndex,
    });
    const approved = await requestApproval(
      'cardanoSign',
      origin,
      {
        method,
        cardanoNetwork: context.config.network,
        walletName: context.session.walletName,
        accountLabel: context.account.label,
        accountKind: context.account.kind,
        preview,
      } satisfies CardanoSignApprovalPayload,
      senderTabId,
      undefined,
      requester,
    );
    if (!approved) {
      // Each signing method has its own "user said no" code; APIError.Refused
      // is not one of them, and a dApp waiting on TxSignError would hang.
      const info = 'User rejected the request';
      if (method === 'signTx') throw { code: CIP30_CODES.txSignUserDeclined, info };
      if (method === 'signData') throw { code: CIP30_CODES.dataSignUserDeclined, info };
      throw { code: CIP30_CODES.txSendRefused, info };
    }
  }

  const { config, mnemonic, accountIndex } = context;
  const run = () => offscreen.cardanoCip30({ mnemonic, config, method, params, accountIndex });
  return CIP30_SIGNING.has(method) ? withTxOp(run) : run();
}
