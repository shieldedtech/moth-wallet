// Types
export * from './types/index.js';
export type { NetworkConfig, NetworkEndpoints, ProverConfig, SubmissionTransport } from './types/network.js';
export {
  canonicalNetworkId,
  DEFAULT_NETWORKS,
  SUPPORTED_NETWORKS,
  validateNetworkUrl,
  validateNetworkConfig,
  networkStorageKey,
  networkIndexerWsUrl,
  isValidNetworkId,
  serverProver,
  resolveProverConfig,
  isProverConfig,
  proverConfigsEqual,
  describeProver,
} from './types/network.js';

// Wallet
export { WalletManager } from './wallet/manager.js';
export {
  NIGHT_DENOMINATION,
  DUST_DENOMINATION,
  formatBalance,
  formatDustBalance,
} from './wallet/balance-format.js';
export { generateMnemonic24, validateMnemonic, mnemonicToSeed, hexSeedToUint8Array } from './wallet/mnemonic.js';
export {
  checkHexSeed,
  assertHexSeed,
  describeHexSeedProblem,
  MIN_SEED_BYTES,
  MAX_SEED_BYTES,
  CANONICAL_SEED_BYTES,
  type HexSeedCheck,
  type HexSeedProblem,
} from './wallet/hex-seed.js';
export { Roles } from './wallet/address.js';
export { encryptKeystore, decryptKeystore, type EncryptedKeystore } from './wallet/keystore.js';
export {
  parseNightAmount,
  formatNightAmount,
  InvalidAmountError,
  STARS_PER_NIGHT,
  NIGHT_DECIMALS,
} from './wallet/night-amount.js';
export { deriveAllAddressesFromSeed, deriveRawKeys, deriveShieldedPublicKeys, decodeBech32mAddress } from './wallet/address.js';
export { signMessage, signedMessageBytes, type SignEncoding, type SignedMessage, type SignatureScheme } from './wallet/sign-message.js';
export { deriveAppSecret } from './wallet/app-secret.js';
export { loadBatchFile, executeBatchTransfer, batchExitCode, type BatchTransferEntry, type BatchTransferResult, type BatchTransferSummary } from './wallet/batch-transfer.js';

// Storage
export type { StorageAdapter } from './storage/adapter.js';
export { FilesystemStorageAdapter } from './storage/fs-adapter.js';
export { mothHome, MOTH_HOME_ENV } from './storage/home.js';

// Network
export { JsonRpcNodeClient, type NodeClient } from './network/node-client.js';
export { IndexerClient } from './network/indexer-client.js';
export {
  classifyHttpSubmissionResponse,
  makeHttpSubmissionService,
  type HttpSubmissionOutcome,
} from './network/http-submission.js';
export type { Block, ContractAction, DustGenerationStatus, TransactionInfo } from './network/indexer-client.js';

// Proof
export { ProofClient, type ProofServerStatus } from './proof/client.js';
export {
  createProvingProvider,
  createProofProvider,
  createWalletProvingService,
  ensureProverReady,
  setWasmProvingProviderFactory,
  type WasmProvingProviderFactory,
  type WasmKeyMaterialProvider,
} from './proof/provider.js';

// Sync
export {
  startWalletSync, formatNight, NIGHT_TOKEN_ID, clearSyncCache, clearDustSyncCache, clearShieldedSyncCache, resolveSyncStore,
  EMPTY_COINS, EMPTY_SUB_PROGRESS, type WalletSyncOptions,
  type WalletBalances, type SyncedWallet, type DustGeneration, type SyncProgress,
  type SubWalletSyncProgress, type SubWalletProgress, type WalletCoinDetails,
  type ShieldedCoinInfo, type UnshieldedCoinInfo, type DustCoinInfo,
} from './sync/wallet-sync.js';
export type {DustFeePass} from './sync/dust-transacting.js';
export {
  COIN_SELECTION_STRATEGIES, parseCoinSelectionStrategy, type CoinSelectionStrategy,
} from './sync/coin-selection.js';
export {
  dustGenerationSources,
  secondsUntilFull,
  walletGeneratingNight,
  type DustGenerationSources,
} from './sync/dust-generation.js';
export {
  summarizeTransaction, summarizeConnectorTransaction, decodeConnectorTransaction,
  type TransactionSummary, type TxTokenAmount,
} from './sync/tx-summary.js';
export {
  // Union of both lines: main's build/estimate/submit + batch types the
  // extension imports, plus v8's derive-and-drop walletKeys write paths.
  sendTokens, sendTokensWithKeys, deriveWalletKeys,
  buildTransferTransaction, estimateTransferFee, submitFinalizedTransaction,
  designateForDust, designateForDustWithKeys, estimateDustRegistration,
  dedesignateFromDust, dedesignateFromDustWithKeys,
  buildDustRegistration, buildDustDeregistration,
  listNightUtxos,
  // Transactions travel as version-stamped handles; these read hashes and bytes
  // through the ledger version the wallets are acting at.
  transactionHashOf, activeProtocolVersion, protocolStatus,
  type SendRequest, type TxStage, type NightUtxo, type FinalizedTransaction, type UnprovenTransaction,
  type TokenKindsToBalance, type WalletKeys, type ProtocolStatus, type LedgerVersion,
} from './sync/operations.js';
export {
  InMemorySyncStateStore, syncStateKey, emptyRefStateKey, emptyRefMnemonicKey, emptyRefHeightKey,
  type SyncStateStore, type WalletPart,
} from './sync/sync-store.js';
export {
  deriveActivity, deriveActivityEntry, sortActivity,
  type ActivityEntry, type ActivityDelta, type ActivityKind, type ActivityStatus,
} from './sync/activity.js';
export {
  estimateRegistrationAffordability,
  describeWait,
  DustRegistrationNotYetError,
  type DustGenerationSlice,
  type DustRegistrationEstimate,
} from './sync/dust-registration-estimate.js';
export {
  isDustSpendProofRejection, diagnoseSubmissionFailure, dustSpendHealthTracker,
  resetDustSpendHealthTrackers, DustSpendHealthTracker, DustLedgerWedgedError,
  DEFAULT_WEDGE_THRESHOLD, submitWithHealthTracking,
  type DustLedgerHealthContext, type SubmitHealthContext,
} from './sync/dust-ledger-health.js';
export {
  readEventWitness,
  readEventWitnessRetrying,
  WITNESS_RETRY_DELAYS_MS,
  compareWitness,
  verifyCursorWitness,
  type CursorWitness,
  type WitnessStream,
  type WitnessVerdict,
  type WitnessRetryOptions,
} from './sync/cursor-witness.js';
export {
  createTimingRecorder,
  createMemoryTimingStore,
  DEFAULT_MAX_ENTRIES,
  type TimingEntry,
  type TimingSource,
  type TimingStore,
  type TimingRecorder,
} from './diagnostics/timings.js';
export { createFileTimingStore } from './diagnostics/file-timing-store.js';
export {
  exportReference,
  importReference,
  ReferenceImportError,
  REFERENCE_PARTS,
  type PortableReference,
  type ReferenceManifest,
} from './sync/preseed-portable.js';
export { chainTip } from './sync/chain-tip.js';
export { ensureEmptyRefCache, warmEmptyRefCache, clearEmptyRefCache, refreshEmptyRefCache, preseedReferenceStatus, preSeedNewWallet, type WarmProgress } from './sync/preseed.js';

// Contract
export { loadContractArtifact, type ContractArtifact } from './contract/artifact-loader.js';
export { loadWitnessProvider, type WitnessProvider } from './contract/witness-loader.js';
export { deployContract, type DeployOptions } from './contract/deploy.js';
export { callCircuit, type CallOptions } from './contract/call.js';
export {
  insertVerifierKey, type InsertVerifierKeyOptions,
  insertVerifierKeys, type InsertVerifierKeysOptions,
  type BatchEntryResult, type BatchInsertResult,
  replaceAuthority, type ReplaceAuthorityOptions, type ReplaceAuthorityResult,
  readAuthority, authorityKeyText, type AuthorityDescription, type AuthorityKey, type AuthoritySigner,
} from './contract/maintenance.js';
export { queryContractState, type ContractState } from './contract/state.js';
export {
  deployFungibleToken,
  mintFungibleToken,
  type DeployFungibleTokenOptions,
  type MintFungibleTokenOptions,
} from './contract/fungible-token.js';
export {
  bundledContractBuild,
  bundledContractForDeploy,
  bundledContractForAddress,
  type BundledContractName,
  type BundledContractBuild,
} from './contract/bundled.js';
export type { ContractEra } from './contract/midnight-js.js';
export { parseArgs, toPositionalArgs } from './contract/args-parser.js';
export {
  resolveInitialPrivateState,
  type ResolveInitialPrivateStateOptions,
} from './contract/initial-private-state.js';

// Providers — bridge SDK interfaces with our infrastructure
export { createMidnightProvider } from './providers/midnight-provider.js';

// Daemon — opt-in Unix-socket RPC for sharing a live wallet between the TUI
// host and CLI clients. L1 perms enforced at the socket; L3 confirmation is
// the host's responsibility (see packages/tui).
export {
  startDaemon, connectDaemon, connectDaemonTcp, connectDaemonBind, daemonSocketPath,
  PROTOCOL_VERSION as DAEMON_PROTOCOL_VERSION,
  DaemonProtocolError, ConfirmationQueue,
  buildWalletHandlers,
  AuditLog,
  ApiKeyStore,
  parseSubmitTransactionParams, parseTransferTokensParams,
  parseCallCircuitParams, parseDeployContractParams,
  parseDustRegisterParams, parseDustDeregisterParams,
  parseInsertVerifierKeyParams, parseInsertVerifierKeysBatchParams,
  shortenHex, shortenAddress,
  type DaemonHandle, type DaemonOptions, type DaemonClient, type DaemonBind,
  type RpcHandler, type ConnectionContext, type RpcErrorCode,
  type AuthHandler, type AuthResult, type Scope,
  type ConfirmationRequest, type ConfirmationQueueOptions,
  type WalletHandlerDeps,
  type DaemonGetStateResult,
  type DaemonSubmitTransactionParams, type DaemonSubmitTransactionResult,
  type DaemonTransferTokensParams, type DaemonTransferTokensResult,
  type DaemonCallCircuitParams, type DaemonCallCircuitResult,
  type DaemonDeployContractParams, type DaemonDeployContractResult,
  type DaemonDustRegisterParams, type DaemonDustRegisterResult,
  type DaemonDustDeregisterParams, type DaemonDustDeregisterResult,
  type DaemonInsertVerifierKeyParams, type DaemonInsertVerifierKeyResult,
  type DaemonInsertVerifierKeysBatchParams, type DaemonInsertVerifierKeysBatchResult,
  type AuditEntry, type AuditRpcEntry, type AuditLifecycleEntry,
  type AuditDecision, type AuditLogOptions,
  type ApiKeyRecord, type ApiKeyGenerated, type ApiKeyAuthResult,
} from './daemon/index.js';
export { unshieldedSplit, describeReservation, type SpendableSplit } from './wallet/spendable.js';
export { dustCapacityLines, dustCapacityReport, type DustCapacityReport } from './wallet/dust-capacity.js';
export { shieldedCoinRows, type ShieldedCoinRow } from './wallet/shielded-coins.js';
