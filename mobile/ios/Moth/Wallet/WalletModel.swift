import Foundation
import SwiftUI

struct Addresses: Decodable, Equatable {
    let name: String
    let unshielded: String
    let shielded: String
    let dust: String
    let nightTokenId: String
}

/// A wallet in moth's keystore. Each account is its own wallet with its own recovery phrase.
struct Account: Decodable, Identifiable, Equatable {
    let name: String
    let label: String?
    let network: String
    var id: String { name }
    var title: String { label ?? (name == "main" ? "Main" : name) }
}

struct Transfer: Equatable {
    enum Kind: String { case unshielded, shielded }
    var kind: Kind
    var tokenId: String
    /// Base units, decimal string.
    var amount: String
    var to: String

    var json: [String: Any] { ["type": kind.rawValue, "tokenId": tokenId, "amount": amount, "to": to] }
}

struct ActivityItem: Decodable, Identifiable, Equatable {
    struct Delta: Decodable, Equatable {
        let tokenType: String
        let kind: String
        /// Signed base units, decimal string.
        let amount: String
    }
    let hash: String
    let kind: String
    let status: String
    /// Unix seconds.
    let timestamp: Double?
    let deltas: [Delta]
    let dustDelta: String
    /// True when this wallet spent DUST in the transaction, i.e. paid its fee.
    let paidFee: Bool?
    let counterparty: String?
    let fees: String?
    let pending: Bool
    var id: String { hash }
}

struct CardanoStatus: Decodable, Equatable {
    let address: String
    let rewardAddress: String
    let lovelace: String
    let cnight: String
    let registered: Bool
    let registeredDustAddress: String?
    let currentCapacity: String?
    let maxCapacity: String?
    let secondsRemaining: Double?
    let midnightValid: Bool?
    let registrationCount: Int
    let legacyDustAddress: Bool
}

/// Networks Moth offers, the default for new wallets first; preview syncs fastest.
/// The order and set match the extension (core's SUPPORTED_NETWORKS).
let mothNetworks = ["preview", "preprod", "devnet", "qanet", "local", "undeployed", "mainnet"]

/// Networks carrying real value: offered only with developer mode on, as in the extension.
/// An account already on one always keeps seeing it, so it is never stranded.
let valueBearingNetworks: Set<String> = ["mainnet"]

let networkDescriptions = [
    "mainnet": "Live production network",
    "devnet": "Development and testing",
    "preview": "Preview upcoming changes",
    "preprod": "Pre-production testing",
    "qanet": "Quality assurance network",
    "local": "midnight-node local-env on this machine",
    "undeployed": "Local devnet stack on this machine",
]

/// App state: the accounts, which one is unlocked, and what the engine reports.
@MainActor
final class WalletModel: ObservableObject {
    enum Phase: Equatable {
        case starting
        case failed(String)
        /// No wallet yet.
        case welcome
        /// A new wallet's recovery phrase, shown once for the user to write down.
        case backup(mnemonic: String)
        case locked
        case unlocked
    }

    @Published private(set) var phase: Phase = .starting
    @Published private(set) var accounts: [Account] = []
    @Published private(set) var activeName = UserDefaults.standard.string(forKey: "activeAccount") ?? "main"
    @Published private(set) var addresses: Addresses?
    @Published private(set) var balances: Balances?
    @Published private(set) var status = ""
    @Published var error: String?
    /// An outcome to tell the user that isn't a failure.
    @Published var notice: String?
    @Published private(set) var busy = false
    /// DApp requests waiting for the user, oldest first.
    @Published private(set) var approvals: [ApprovalRequest] = []
    /// Whether the node relay is reachable; nil until the worker first reports.
    @Published private(set) var relay: RelayState?
    private var lastProgressLogged = Date.distantPast

    private(set) var engine: Engine?
    /// Whether the locked screen asks for Face ID when it appears: at launch and after setup
    /// or switching accounts, but not after the user locks the wallet.
    private var promptOnLockedScreen = true
    /// Where a wallet being created goes once its phrase is backed up.
    private var pendingNetwork = mothNetworks[0]

    var active: Account? { accounts.first { $0.name == activeName } }
    var network: String { active?.network ?? mothNetworks[0] }

    func start() async {
        do {
            // Off the main thread: on a fresh install this copies the bundled proving parameters
            // (about 70 MB) and starts the prover, and the UI must keep responding meanwhile.
            let started = Date()
            try await Task.detached(priority: .userInitiated) { try NativeProver.start() }.value
            DebugLog.write("launch: prover started in \(Int(Date().timeIntervalSince(started) * 1000))ms")
            NodeAuthRelay.shared.onStopped = { [weak self] in Task { await self?.nodeRelayStopped() } }
            // Only networks with a node auth header need it; the rest dial the node directly.
            await startNodeRelay()
            let engine = Engine(endpoints: Self.savedEndpoints())
            engine.onEvent = { [weak self] in self?.handle($0) }
            self.engine = engine
            try await refreshAccounts()
            // Needs the loaded engine for each network's node URL; nothing syncs before unlock.
            try await applyNodeAuth()
            if active == nil, let first = accounts.first { setActive(first.name) }
            phase = active == nil ? .welcome : .locked
        } catch {
            phase = .failed(error.localizedDescription)
        }
    }

    private func refreshAccounts() async throws {
        accounts = try await engine!.call("list", as: [Account].self)
    }

    private func setActive(_ name: String) {
        activeName = name
        UserDefaults.standard.set(name, forKey: "activeAccount")
    }

    /// A name no account and no Keychain key already uses, so creating never shadows an older wallet.
    private func newAccountName() -> String {
        let taken = { (name: String) in self.accounts.contains { $0.name == name } || Vault.exists(for: name) }
        if !taken("main") { return "main" }
        var n = accounts.count + 1
        while taken("account-\(n)") { n += 1 }
        return "account-\(n)"
    }

    // MARK: Accounts

    /// Creates an account with a fresh recovery phrase and shows it for backup.
    func create(network: String? = nil) async {
        await lockIfUnlocked()
        let name = newAccountName()
        let network = network ?? self.network
        await perform {
            let passphrase = try Vault.create(for: name)
            do {
                let created = try await engine!.call("create", [name, passphrase, network], as: Created.self)
                try await refreshAccounts()
                setActive(name)
                pendingNetwork = network
                phase = .backup(mnemonic: created.mnemonic)
            } catch {
                Vault.remove(for: name)
                throw error
            }
        }
    }

    /// The locked screen then asks for Face ID straight away.
    func finishBackup() {
        promptOnLockedScreen = true
        phase = .locked
    }

    func restore(phrase: String, network: String? = nil) async {
        await lockIfUnlocked()
        let words = phrase.lowercased().split(whereSeparator: \.isWhitespace).joined(separator: " ")
        let name = newAccountName()
        let network = network ?? self.network
        await perform {
            let passphrase = try Vault.create(for: name)
            do {
                _ = try await engine!.call("importPhrase", [name, words, passphrase, network], as: Created.Name.self)
            } catch {
                Vault.remove(for: name)
                throw error
            }
            try await refreshAccounts()
            setActive(name)
            promptOnLockedScreen = true
            phase = .locked
        }
    }

    /// Imports an account from a hex seed. It has no recovery phrase, so no Cardano keys.
    func restore(seed: String, network: String? = nil) async {
        await lockIfUnlocked()
        let name = newAccountName()
        let network = network ?? self.network
        await perform {
            let passphrase = try Vault.create(for: name)
            do {
                _ = try await engine!.call("importSeed", [name, seed, passphrase, network], as: Created.Name.self)
            } catch {
                Vault.remove(for: name)
                throw error
            }
            try await refreshAccounts()
            setActive(name)
            promptOnLockedScreen = true
            phase = .locked
        }
    }

    func switchTo(_ account: Account) async {
        guard account.name != activeName else { return }
        await lockIfUnlocked()
        setActive(account.name)
        promptOnLockedScreen = true
        phase = .locked
    }

    /// Shows the new name at once: while a sync is catching up, the engine can take ten seconds
    /// or more to store it and list the accounts again. A refused rename restores the old name.
    func rename(_ account: Account, to label: String) async {
        let trimmed = label.trimmingCharacters(in: .whitespacesAndNewlines)
        // The engine stores an empty name as no label, so the account shows its own name again.
        relabel(account.name, trimmed.isEmpty ? nil : trimmed)
        await perform {
            do {
                try await engine!.run("setLabel", [account.name, label, account.network])
            } catch {
                relabel(account.name, account.label)
                throw error
            }
            try await refreshAccounts()
        }
    }

    private func relabel(_ name: String, _ label: String?) {
        guard let i = accounts.firstIndex(where: { $0.name == name }) else { return }
        accounts[i] = Account(name: name, label: label, network: accounts[i].network)
    }

    /// Removes an account from this phone. Its funds stay on chain, reachable by its phrase.
    func remove(_ account: Account) async {
        await perform {
            if account.name == activeName { await lockIfUnlocked() }
            try await engine!.run("remove", [account.name, account.network])
            Vault.remove(for: account.name)
            try await refreshAccounts()
            if account.name == activeName {
                if let next = accounts.first {
                    setActive(next.name)
                    phase = .locked
                } else {
                    phase = .welcome
                }
            }
        }
    }

    /// Moves the active account to another network; each network keeps its own sync state.
    func setNetwork(_ to: String) async {
        guard phase == .unlocked, to != network else { return }
        await perform {
            balances = nil
            status = "Switching to \(to)…"
            addresses = try await engine!.call("setNetwork", [activeName, network, to], as: Addresses.self)
            try await refreshAccounts()
            try await activateConnector()
        }
        startSync()
    }

    /// Starts sync for the active account without holding `busy`. The engine's `sync` returns
    /// only once every cache is restored, which can take minutes (or, with a broken cache,
    /// never), and the repair actions must stay usable meanwhile.
    private func startSync() {
        syncGeneration += 1
        let generation = syncGeneration, name = activeName, net = network
        guard let engine else { return }
        Task { [weak self] in
            do {
                try await engine.run("sync", [name, net])
            } catch {
                DebugLog.write("sync start failed: \(error.localizedDescription)")
                // A start that a later one (a resync, a network switch, a lock) replaced fails
                // as it is stopped; only the current one's failure is the user's business.
                guard let self, generation == self.syncGeneration, self.phase == .unlocked else { return }
                self.error = error.localizedDescription
            }
        }
    }
    private var syncGeneration = 0

    /// Runs engine work that ends in a sync restart without holding `busy`; failures are
    /// logged and shown, as `perform` does.
    private func unattended(_ label: String, _ work: @escaping (Engine) async throws -> Void) {
        guard let engine else { return }
        Task { [weak self] in
            do {
                try await work(engine)
            } catch {
                DebugLog.write("\(label) failed: \(error.localizedDescription)")
                self?.error = error.localizedDescription
            }
        }
    }

    // MARK: Endpoints

    private static let endpointsKey = "endpoints"

    /// Node and indexer URL overrides by network; a network with none uses Moth's presets.
    static func savedEndpoints() -> [String: [String: String]] {
        UserDefaults.standard.dictionary(forKey: endpointsKey) as? [String: [String: String]] ?? [:]
    }

    /// The node and indexer URLs this network uses now, and its presets.
    func endpoints() async throws -> Endpoints {
        try await engine!.call("endpoints", [network], as: Endpoints.self)
    }

    /// Saves node and indexer URLs for this network; an empty field means the preset.
    /// A new indexer clears this account's sync state and resyncs, as in the extension,
    /// because a different indexer can disagree about history.
    func saveEndpoints(nodeUrl: String, indexerUrl: String) async {
        var restart = false
        await perform {
            let node = nodeUrl.trimmingCharacters(in: .whitespacesAndNewlines)
            let indexer = indexerUrl.trimmingCharacters(in: .whitespacesAndNewlines)
            for url in [node, indexer] where !url.isEmpty {
                guard let parsed = URL(string: url), ["http", "https", "ws", "wss"].contains(parsed.scheme?.lowercased() ?? ""),
                      parsed.host != nil, NodeAuthRelay.validPort(parsed) else {
                    throw EndpointError.invalid(url)
                }
            }
            let before = try await endpoints()
            var all = Self.savedEndpoints()
            var entry: [String: String] = [:]
            if !node.isEmpty { entry["nodeUrl"] = node }
            if !indexer.isEmpty { entry["indexerUrl"] = indexer }
            all[network] = entry.isEmpty ? nil : entry
            UserDefaults.standard.set(all, forKey: Self.endpointsKey)
            try await engine!.setEndpoints(all, network: network)
            // A new node URL moves the auth relay's upstream with it.
            try await applyNodeAuth()
            let after = try await endpoints()
            DebugLog.write("endpoints on \(network): node \(after.nodeUrl), indexer \(after.indexerUrl)")
            guard phase == .unlocked else { return }
            if after.indexerUrl != before.indexerUrl {
                balances = nil
                status = "Indexer changed — clearing sync data…"
                try await engine!.run("clearCache", [activeName, network])
                restart = true
            } else if after.nodeUrl != before.nodeUrl {
                // The relay is dialled when sync starts, so restart it on the new node.
                try await engine!.run("stopSync")
                restart = true
            }
        }
        if restart { startSync() }
    }

    // MARK: Node auth header

    private static func nodeAuthKey(_ network: String) -> String { "node-auth-header.\(network)" }

    /// The node auth header for `network`, kept in the Keychain (the extension stores it
    /// unencrypted; here it is at least not in a plain preferences file).
    func nodeAuthHeader(for network: String? = nil) -> NodeAuthRelay.Header? {
        guard let json = Vault.secret(Self.nodeAuthKey(network ?? self.network)) else { return nil }
        return try? JSONDecoder().decode(NodeAuthRelay.Header.self, from: Data(json.utf8))
    }

    /// Saves (or, with an empty name and value, clears) this network's node auth header, and
    /// restarts sync so the node is dialled with it.
    func saveNodeAuthHeader(name: String, value: String) async {
        var restart = false
        await perform {
            let key = Self.nodeAuthKey(network)
            if name.trimmingCharacters(in: .whitespaces).isEmpty && value.trimmingCharacters(in: .whitespaces).isEmpty {
                Vault.removeSecret(key)
            } else {
                guard let header = NodeAuthRelay.validated(name: name, value: value) else { throw EndpointError.invalidHeader }
                let json = try JSONEncoder().encode(header)
                Vault.setSecret(String(decoding: json, as: UTF8.self), for: key)
            }
            objectWillChange.send()
            try await applyNodeAuth()
            DebugLog.write("node auth header on \(network): \(nodeAuthHeader() == nil ? "none" : "set")")
            if phase == .unlocked {
                try await engine!.run("stopSync")
                restart = true
            }
        }
        if restart { startSync() }
    }

    /// Why a network's node auth header isn't being sent, when it isn't; nil otherwise.
    @Published private(set) var nodeAuthProblem: [String: String] = [:]

    /// Starts the relay off the main actor (binding waits up to 3 s); a failure is logged and
    /// shown on the networks that have a header, which then dial their node without it.
    private func startNodeRelay() async {
        do {
            try await Task.detached(priority: .userInitiated) { try NodeAuthRelay.shared.start() }.value
        } catch {
            DebugLog.write("node relay did not start: \(error.localizedDescription)")
        }
    }

    /// The relay's listener stopped (iOS can reclaim it while the app is suspended). Start it
    /// again, point the engine at its new port and, if syncing, restart sync on it.
    private func nodeRelayStopped() async {
        DebugLog.write("node relay stopped; restarting")
        guard engine != nil else { return }
        await startNodeRelay()
        do {
            try await applyNodeAuth()
            guard phase == .unlocked, nodeAuthHeader() != nil else { return }
            try await engine!.run("stopSync")
            startSync()
        } catch {
            DebugLog.write("node relay restart failed: \(error.localizedDescription)")
        }
    }

    /// Routes every network that has a node auth header through the loopback relay, and the
    /// rest straight to their node, then gives the engine the result.
    private func applyNodeAuth() async throws {
        guard let engine else { return }
        if mothNetworks.contains(where: { nodeAuthHeader(for: $0) != nil }), !NodeAuthRelay.shared.isRunning {
            await startNodeRelay()
        }
        var problems: [String: String] = [:]
        var all = Self.savedEndpoints()
        for network in mothNetworks {
            var entry = all[network] ?? [:]
            entry["nodeRelayUrl"] = nil
            if let header = nodeAuthHeader(for: network) {
                // The engine's own answer, so presets live in one place (core's network table).
                try await engine.setEndpoints(all.merging([network: entry]) { $1 }, network: network)
                let node = try await engine.call("endpoints", [network], as: Endpoints.self).nodeUrl
                if let relay = NodeAuthRelay.shared.register(network: network, upstream: node, header: header) {
                    entry["nodeRelayUrl"] = relay
                } else {
                    problems[network] = NodeAuthRelay.shared.isRunning
                        ? "Moth can't send the header to \(node). Check the node URL."
                        : "Moth couldn't start the relay that adds the header, so it connects to the node without it. Restart Moth to try again."
                    DebugLog.write("node auth header on \(network) not applied: relay \(NodeAuthRelay.shared.isRunning ? "running" : "not running")")
                }
            } else {
                NodeAuthRelay.shared.unregister(network: network)
            }
            all[network] = entry.isEmpty ? nil : entry
        }
        nodeAuthProblem = problems
        for network in mothNetworks { try await engine.setEndpoints(all, network: network) }
    }

    // MARK: Repair

    /// Rescans this account's shielded coins; DUST is kept, so it is quicker than a resync.
    /// The worker's rebuild restarts sync before it answers, so this does not hold `busy`.
    func rebuildShielded() async {
        guard phase == .unlocked else { return }
        DebugLog.write("rebuild shielded on \(network)")
        let name = activeName, net = network
        unattended("rebuild shielded") { engine in
            let result = try await engine.call("rebuildShielded", [name, net], as: Rebuild.self)
            if !result.started { self.notice = "A transaction is in progress. Try again once it settles." }
        }
    }

    /// Rescans this account's DUST records; spends nothing, but can take up to an hour.
    func rebuildDust() async {
        guard phase == .unlocked else { return }
        DebugLog.write("rebuild DUST on \(network)")
        let name = activeName, net = network
        unattended("rebuild DUST") { engine in
            let result = try await engine.call("rebuildDust", [name, net], as: Rebuild.self)
            if !result.started { self.notice = "A transaction is in progress. Try again once it settles." }
        }
    }

    /// Dials the node again now instead of waiting for the next retry.
    func retryRelay() async {
        await perform {
            relay = try await engine!.call("relayRetry", as: RelayState.self)
        }
    }

    /// Clears the active account's cached sync state on this network and syncs from the
    /// start of the chain (the extension's "Clear cache and resync").
    func resync() async {
        guard phase == .unlocked else { return }
        let net = network
        await perform {
            balances = nil
            status = "Clearing cache…"
            DebugLog.write("resync from scratch on \(net)")
            // Stops the running sync first (bounded wait), even one stuck restoring its cache.
            try await engine!.run("resetCache", [activeName, net])
            DebugLog.write("cache cleared on \(net)")
        }
        startSync()
    }

    /// The active account's recovery phrase, after Face ID or the passcode.
    func recoveryPhrase() async throws -> String {
        let passphrase = try await Vault.passphrase(for: activeName, reason: "Show your recovery phrase")
        return try await engine!.call("exportPhrase", [activeName, passphrase, network], as: ExportedPhrase.self).value
    }

    /// The active account's hex seed (for a phrase account, the seed its phrase derives).
    func hexSeed() async throws -> String {
        let passphrase = try await Vault.passphrase(for: activeName, reason: "Show your hex seed")
        return try await engine!.call("exportPhrase", [activeName, passphrase, network, "seed"], as: ExportedPhrase.self).value
    }

    // MARK: Developer mode

    /// Shows value-bearing networks (mainnet) and endpoint detail, as the extension's setting does.
    @Published var developerMode = UserDefaults.standard.bool(forKey: "developerMode") {
        didSet { UserDefaults.standard.set(developerMode, forKey: "developerMode") }
    }

    /// Networks to offer: value-bearing ones only in developer mode, plus the current one.
    var selectableNetworks: [String] {
        mothNetworks.filter { !valueBearingNetworks.contains($0) || developerMode || $0 == network }
    }

    // MARK: Diagnostics and status

    /// This account's NIGHT coins (engine `nightCoins`).
    func nightCoins() async throws -> [NightCoin] {
        try await engine!.call("nightCoins", [activeName, network], as: [NightCoin].self)
    }

    func preseedStatus() async throws -> PreseedStatus {
        try await engine!.call("preseedStatus", [network], as: PreseedStatus.self)
    }

    func preseedWarm() async {
        await perform { _ = try await engine!.call("preseedWarm", [network], as: Rebuild.self) }
    }

    func protocolStatus() async throws -> ProtocolStatus? {
        try await engine!.call("protocolStatus", as: ProtocolStatus?.self)
    }

    /// Request counts by host and recent failures, as pretty-printed JSON for the diagnostics view.
    func requestStats() async throws -> String {
        try await engine!.call("requestStatsJson", as: String.self)
    }

    func resetRequestStats() async {
        try? await engine?.run("requestStatsReset")
    }

    // MARK: Security options

    /// Ask for Face ID before anything that spends or signs (option 1).
    @Published var faceIDForTransactions = UserDefaults.standard.bool(forKey: "faceIDForTransactions") {
        didSet { UserDefaults.standard.set(faceIDForTransactions, forKey: "faceIDForTransactions") }
    }

    /// Wallet keys open with Face ID only, never the device passcode (option 2).
    @Published private(set) var faceIDOnly = Vault.policy == .biometryOnly

    /// Re-protects every account's key; asks for Face ID once.
    func setFaceIDOnly(_ on: Bool) async {
        await perform {
            try await Vault.changePolicy(to: on ? .biometryOnly : .userPresence,
                                         wallets: accounts.map(\.name),
                                         reason: on ? "Require Face ID for Moth" : "Allow your passcode for Moth")
            faceIDOnly = Vault.policy == .biometryOnly
        }
        faceIDOnly = Vault.policy == .biometryOnly
    }

    /// Confirms the user is present before a transaction, when option 1 is on.
    private func authorize(_ reason: String) async throws {
        guard faceIDForTransactions else { return }
        try await Vault.confirmPresence(reason: reason)
    }

    // MARK: Auto-lock

    /// Minutes of inactivity before Moth locks; 0 means never. The extension defaults to 60.
    @Published var autoLockMinutes = UserDefaults.standard.object(forKey: "autoLockMinutes") as? Int ?? 15 {
        didSet { UserDefaults.standard.set(autoLockMinutes, forKey: "autoLockMinutes") }
    }
    private var lastActivity = Date()
    private var idleWatcher: Task<Void, Never>?

    /// Called on touches and DApp requests; an approval waiting for the user also counts as active.
    func noteActivity() {
        lastActivity = Date()
    }

    private func watchIdle() {
        idleWatcher?.cancel()
        idleWatcher = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(20))
                guard let self, self.phase == .unlocked, self.autoLockMinutes > 0, self.approvals.isEmpty, !self.busy else { continue }
                if Date().timeIntervalSince(self.lastActivity) > Double(self.autoLockMinutes * 60) {
                    DebugLog.write("auto-lock after \(self.autoLockMinutes) min idle")
                    await self.lock()
                }
            }
        }
    }

    // MARK: Address book

    @Published private(set) var contacts: [Contact] = Contact.load()

    func saveContact(_ contact: Contact) {
        contacts.removeAll { $0.id == contact.id }
        contacts.append(contact)
        contacts.sort { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
        Contact.save(contacts)
    }

    func deleteContact(_ contact: Contact) {
        contacts.removeAll { $0.id == contact.id }
        Contact.save(contacts)
    }

    // MARK: Lock

    /// Called by the locked screen when it appears; true at most once per prompt-worthy moment.
    func shouldPromptOnAppear() -> Bool {
        defer { promptOnLockedScreen = false }
        return promptOnLockedScreen && !busy
    }

    func unlock() async {
        await perform {
            let passphrase = try await Vault.passphrase(for: activeName, reason: "Unlock your Moth wallet")
            // The relay may have been stopped while the app was in the background.
            if nodeAuthHeader() != nil, !NodeAuthRelay.shared.isRunning { try await applyNodeAuth() }
            addresses = try await engine!.call("unlock", [activeName, passphrase, network], as: Addresses.self)
            try await activateConnector()
            phase = .unlocked
            noteActivity()
            watchIdle()
            status = "Starting sync…"
        }
        if phase == .unlocked { startSync() }
    }

    func lock() async {
        guard phase == .unlocked else { return }
        promptOnLockedScreen = false
        await lockIfUnlocked()
        phase = .locked
    }

    private func lockIfUnlocked() async {
        guard phase == .unlocked else { return }
        try? await engine?.run("connector.setActive", [NSNull(), NSNull()])
        try? await engine?.run("lock", [activeName])
        approvals = []
        balances = nil
        addresses = nil
        cardano = nil
        cardanoProblem = nil
        cardanoAccounts = nil
    }

    // MARK: Transactions

    /// Converts what the user typed to base units: NIGHT in NIGHT, other tokens as integers.
    func baseUnits(_ text: String, tokenId: String) async throws -> String {
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        if tokenId == addresses?.nightTokenId {
            return try await engine!.call("parseNight", [trimmed], as: String.self)
        }
        guard !trimmed.isEmpty, trimmed.allSatisfy(\.isNumber) else { throw EngineError.script("Enter a whole number of base units.") }
        return trimmed
    }

    /// The DUST fee for `transfer`, in SPECK.
    /// The DUST fee for one transaction carrying all `transfers`, in SPECK.
    func estimateFee(_ transfers: [Transfer]) async throws -> String {
        busy = true
        defer { busy = false }
        let result = try await engine!.call("estimateFee", [activeName, network, transfers.map(\.json)], as: Fee.self)
        // The worker answers {fee: null, reason: "in-flight"} while another transaction holds the coins.
        guard let fee = result.fee else {
            throw EndpointError.feeUnavailable(result.reason == "in-flight"
                ? "Another transaction is still in progress. Try again once it settles."
                : "The fee can't be estimated right now. Try again shortly.")
        }
        return fee
    }

    /// Sends all `transfers` in one transaction.
    func send(_ transfers: [Transfer]) async throws -> String {
        try await authorize("Approve this send")
        busy = true
        defer { busy = false }
        return try await engine!.call("send", [activeName, network, transfers.map(\.json)], as: Sent.self).txHash
    }

    /// Every account's DUST address on this network, this account first.
    func dustReceivers() async throws -> [DustReceiver] {
        let all = try await engine!.call("receiverAccounts", [network], as: [DustReceiver].self)
        return all.filter { $0.name == activeName } + all.filter { $0.name != activeName && !$0.dustAddress.isEmpty }
    }

    func deregisterDust() async {
        await perform {
            try await authorize("Approve DUST deregistration")
            let hash = try await engine!.call("deregisterDust", [activeName, network], as: Sent.self).txHash
            notice = "Deregistration submitted (\(hash.prefix(12))…). This NIGHT stops generating DUST once it is on chain."
        }
    }

    /// Registers this account's NIGHT for DUST, sent to `dustAddress` or, if nil, to this account.
    func registerDust(to dustAddress: String? = nil) async {
        await perform {
            try await authorize("Approve DUST registration")
            let result = try await engine!.call("registerDust", [activeName, network, dustAddress ?? NSNull()], as: Registered.self)
            notice = Self.describe(result, nightHeld: (balances?.unshielded[addresses?.nightTokenId ?? ""] ?? "0") != "0")
        }
    }

    private static func describe(_ result: Registered, nightHeld: Bool) -> String {
        if let hash = result.txHash { return "DUST registration submitted (\(hash.prefix(12))…). DUST starts accruing once it is on chain." }
        guard let wait = result.notYet else {
            return nightHeld ? "All of this account's NIGHT is already registered for DUST." : "This account has no NIGHT to register."
        }
        let need = Amount.format(wait.feeSpecks, decimals: Amount.dustDecimals, places: 6)
        let have = Amount.format(wait.availableSpecks, decimals: Amount.dustDecimals, places: 6)
        guard let seconds = wait.secondsUntilAffordable else {
            return "Registering costs \(need) DUST, more than this NIGHT can ever generate. Hold more NIGHT and try again."
        }
        let eta = Duration.seconds(seconds).formatted(.units(allowed: [.days, .hours, .minutes], width: .wide, maximumUnitCount: 2))
        return "Registration pays its own fee from the DUST this NIGHT has generated since it arrived. "
            + "It needs \(need) DUST and has \(have) so far, about \(eta) to go. Nothing was spent; try again then."
    }

    func activity() async throws -> [ActivityItem] {
        try await engine!.call("activity", [activeName, network], as: [ActivityItem].self)
    }

    // MARK: Cardano

    static let blockfrostKey = "cardano-blockfrost-project-id"

    /// One project ID per Cardano network, as in the extension. Blockfrost IDs are network-bound,
    /// so preview and preprod accounts each need their own.
    private var blockfrostKeyForNetwork: String { "\(Self.blockfrostKey).\(cardanoNetwork)" }

    /// This account's Cardano network's project ID. The single ID older builds stored is used
    /// when it is for this network, so upgrading loses nothing.
    var blockfrostProjectId: String? {
        if let id = Vault.secret(blockfrostKeyForNetwork) { return id }
        guard let legacy = Vault.secret(Self.blockfrostKey), legacy.hasPrefix(cardanoNetwork) else { return nil }
        return legacy
    }

    func setBlockfrostProjectId(_ value: String) {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            Vault.removeSecret(blockfrostKeyForNetwork)
            if Vault.secret(Self.blockfrostKey)?.hasPrefix(cardanoNetwork) == true { Vault.removeSecret(Self.blockfrostKey) }
        } else {
            Vault.setSecret(trimmed, for: blockfrostKeyForNetwork)
        }
        objectWillChange.send()
        if phase == .unlocked { Task { try? await activateConnector() } }
    }

    /// The Cardano network this account's Midnight network pairs with.
    var cardanoNetwork: String { network == "preview" ? "preview" : network == "mainnet" ? "mainnet" : "preprod" }

    /// The project ID for this account's Cardano network, or an error saying what is wrong with it.
    private func checkedProjectId() throws -> String {
        guard let projectId = blockfrostProjectId else { throw EngineError.script("Add a Cardano Blockfrost project ID in Settings first.") }
        // Blockfrost project IDs start with the network they serve.
        if !projectId.hasPrefix(cardanoNetwork) {
            let theirs = ["mainnet", "preprod", "preview"].first { projectId.hasPrefix($0) }
            throw EngineError.script(theirs.map { "That Blockfrost project is for Cardano \($0), but this account is on Midnight \(network), which pairs with Cardano \(cardanoNetwork). Create a Cardano \(cardanoNetwork) project at blockfrost.io." }
                ?? "That doesn't look like a Cardano Blockfrost project ID. It should start with \"\(cardanoNetwork)\". Midnight Blockfrost projects don't work here.")
        }
        return projectId
    }

    /// The latest Cardano status for the active account, while a Blockfrost project is configured.
    @Published private(set) var cardano: CardanoStatus?
    @Published private(set) var cardanoProblem: String?

    func cardanoStatus() async throws -> CardanoStatus {
        let projectId = try checkedProjectId()
        let status = try await engine!.call("cardanoStatus", [activeName, network, projectId], as: CardanoStatus.self)
        cardano = status
        cardanoProblem = nil
        return status
    }

    /// Refreshes `cardano` for the Balances list; problems are kept for display, not raised.
    func refreshCardano() async {
        guard phase == .unlocked, blockfrostProjectId != nil else {
            cardano = nil
            cardanoProblem = nil
            return
        }
        do {
            _ = try await cardanoStatus()
        } catch {
            cardano = nil
            cardanoProblem = error.localizedDescription
        }
    }

    /// This account's Cardano base address on its paired network; derived locally, no Blockfrost.
    func cardanoAddress() async throws -> String {
        try await engine!.call("cardanoAddresses", [activeName, network], as: CardanoAddress.self).address
    }

    /// Lovelace a registration locks with its auth token (moth core's LOVELACE_FOR_REGISTRATION).
    func cardanoRegistrationLovelace() async throws -> String {
        try await engine!.call("cardanoRegistrationLovelace", as: String.self)
    }

    /// Registers this account's Cardano cNIGHT to generate DUST into its Midnight DUST address.
    func cardanoRegister(_ register: Bool, receiver: String? = nil) async throws -> String {
        let projectId = try checkedProjectId()
        try await authorize(register ? "Approve Cardano registration" : "Approve Cardano deregistration")
        busy = true
        defer { busy = false }
        if register {
            return try await engine!.call("cardanoRegister", [activeName, network, projectId, receiver ?? NSNull()], as: Sent.self).txHash
        }
        return try await engine!.call("cardanoDeregister", [activeName, network, projectId], as: Sent.self).txHash
    }

    /// Points this account's existing registration at another DUST address.
    func cardanoUpdate(receiver: String) async throws -> String {
        let projectId = try checkedProjectId()
        try await authorize("Approve changing where DUST goes")
        busy = true
        defer { busy = false }
        return try await engine!.call("cardanoUpdate", [activeName, network, projectId, receiver], as: Sent.self).txHash
    }

    /// Sends ADA (lovelace) and cNIGHT (base units) on Cardano.
    func cardanoSend(to: String, lovelace: String, cnight: String) async throws -> String {
        let projectId = try checkedProjectId()
        try await authorize("Approve this Cardano send")
        busy = true
        defer { busy = false }
        return try await engine!.call("cardanoSend", [activeName, network, projectId, to, lovelace, cnight], as: Sent.self).txHash
    }

    // MARK: Cardano accounts

    /// This wallet's Cardano accounts on its network, and which one Cardano screens and CIP-30 use.
    @Published private(set) var cardanoAccounts: CardanoAccountList?

    func loadCardanoAccounts() async {
        cardanoAccounts = try? await engine!.call("cardanoAccounts", [activeName, network], as: CardanoAccountList.self)
    }

    private func changeCardanoAccounts(_ work: () async throws -> CardanoAccountList) async {
        await perform {
            cardanoAccounts = try await work()
            cardano = nil
        }
        await refreshCardano()
    }

    func addCardanoAccount(label: String) async {
        await changeCardanoAccounts {
            try await engine!.call("cardanoAccountAdd", [activeName, network, label.isEmpty ? NSNull() : label], as: CardanoAccountList.self)
        }
    }

    /// Imports a Cardano-only account from its own phrase, encrypted under this wallet's passphrase.
    func importCardanoAccount(phrase: String, label: String) async {
        await changeCardanoAccounts {
            let passphrase = try await Vault.passphrase(for: activeName, reason: "Import a Cardano account")
            return try await engine!.call("cardanoAccountImport", [activeName, network, phrase, passphrase, label.isEmpty ? NSNull() : label],
                                          as: CardanoAccountList.self)
        }
    }

    func selectCardanoAccount(_ id: String) async {
        await changeCardanoAccounts { try await engine!.call("cardanoAccountSelect", [activeName, network, id], as: CardanoAccountList.self) }
    }

    func renameCardanoAccount(_ id: String, to label: String) async {
        await perform {
            cardanoAccounts = try await engine!.call("cardanoAccountRename", [activeName, network, id, label], as: CardanoAccountList.self)
        }
    }

    func removeCardanoAccount(_ id: String) async {
        await changeCardanoAccounts { try await engine!.call("cardanoAccountRemove", [activeName, network, id], as: CardanoAccountList.self) }
    }

    // MARK: DApp connector

    /// Points the connector at the active account, with its Cardano network's Blockfrost project
    /// so CIP-30 can read the chain.
    private func activateConnector() async throws {
        try await engine!.run("connector.setActive", [activeName, network, blockfrostProjectId ?? NSNull()])
    }

    /// Answers one DApp call; `origin` comes from the requesting frame, never from the page.
    func connectorRequest(origin: String, method: String, paramsJson: String) async -> String {
        noteActivity()
        guard let engine else { return Self.connectorFailure("Disconnected", "Moth is starting") }
        do {
            return try await engine.call("connector.request", [origin, method, paramsJson], as: String.self)
        } catch {
            return Self.connectorFailure("InternalError", error.localizedDescription)
        }
    }

    static func connectorFailure(_ code: String, _ reason: String) -> String {
        let reply: [String: Any] = ["ok": false, "error": ["code": code, "reason": reason]]
        let data = (try? JSONSerialization.data(withJSONObject: reply)) ?? Data()
        return String(data: data, encoding: .utf8) ?? ""
    }

    /// Answers a DApp request. Approving one that spends or signs needs Face ID when option 1 is
    /// on; if the user cancels Face ID, the request stays open.
    func respond(to approval: ApprovalRequest, approved: Bool) async {
        if approved, ["balance", "transfer", "submit", "signData", "deriveAppSecret", "shieldedCoins", "cardanoSign"].contains(approval.kind) {
            do {
                try await authorize("Approve \(approval.origin)'s request")
            } catch VaultError.canceled {
                return
            } catch {
                self.error = error.localizedDescription
                return
            }
        }
        approvals.removeAll { $0.id == approval.id }
        try? await engine?.run("connector.resolve", [approval.id, approved])
    }

    func connectedSites() async throws -> [ConnectedSite] {
        try await engine!.call("connector.grants", as: [ConnectedSite].self)
    }

    func disconnect(_ origin: String) async {
        try? await engine?.run("connector.revoke", [origin])
    }

    // MARK: Plumbing

    private func perform(_ work: () async throws -> Void) async {
        busy = true
        defer { busy = false }
        do {
            try await work()
        } catch VaultError.canceled {
            // Face ID was dismissed; stay where we are. Logged, because a cancel leaves no other trace.
            DebugLog.write("canceled")
        } catch {
            DebugLog.write("error \(error.localizedDescription)")
            self.error = error.localizedDescription
        }
    }

    private func handle(_ event: EngineEvent) {
        switch event {
        case .balances(let b):
            balances = b
            if b.synced { status = "Synced" }
        case .syncMessage(let message):
            // moth prefixes progress lines with ○/●; the status line doesn't need them.
            let line = message.trimmingCharacters(in: CharacterSet(charactersIn: "○● "))
            // Progress lines arrive many times a second; one a minute is enough to tell a slow
            // sync from a stalled one in the log.
            if !line.hasPrefix("syncing") {
                DebugLog.write("sync \(line)")
            } else if Date().timeIntervalSince(lastProgressLogged) >= 60 {
                lastProgressLogged = Date()
                DebugLog.write("sync \(line)")
            }
            status = line
        case .txStage(let stage):
            DebugLog.write("tx stage \(stage)")
            status = stage
        case .approval(let request):
            approvals.append(request)
        case .relayState(let state):
            if state.status != relay?.status { DebugLog.write("relay \(state.status) \(state.reason ?? "") attempts=\(state.attempts)") }
            relay = state
        case .workerError(let message):
            DebugLog.write("worker \(message)")
            error = message
            approvals = []
            balances = nil
            addresses = nil
            if phase == .unlocked { phase = .locked }
        }
    }
}

/// An account DUST can be sent to (engine `receiverAccounts`).
struct DustReceiver: Decodable, Identifiable, Hashable {
    let name: String
    let label: String
    let dustAddress: String
    var id: String { name }
}

/// A saved recipient. Addresses are public, so contacts live in UserDefaults.
struct Contact: Codable, Identifiable, Equatable {
    var id = UUID()
    var name: String
    var address: String

    var kind: String {
        if address.hasPrefix("mn_shield-addr") { return "shielded" }
        if address.hasPrefix("mn_addr") { return "unshielded" }
        if address.hasPrefix("addr") { return "Cardano" }
        return "address"
    }

    private static let key = "contacts"

    static func load() -> [Contact] {
        guard let data = UserDefaults.standard.data(forKey: key) else { return [] }
        return (try? JSONDecoder().decode([Contact].self, from: data)) ?? []
    }

    static func save(_ contacts: [Contact]) {
        UserDefaults.standard.set(try? JSONEncoder().encode(contacts), forKey: key)
    }
}

struct ConnectedSite: Decodable, Identifiable, Equatable {
    let origin: String
    let networkId: String
    let grantedAt: Double
    var id: String { origin }
}

private struct Created: Decodable {
    struct Name: Decodable { let name: String }
    let name: String
    let mnemonic: String
}
private struct Fee: Decodable { let fee: String?; let reason: String? }
private struct Rebuild: Decodable { let started: Bool }

/// The node and indexer URLs a network uses (engine `endpoints`).
struct Endpoints: Decodable {
    struct Defaults: Decodable { let nodeUrl: String; let indexerUrl: String }
    let defaults: Defaults
    let nodeUrl: String
    let indexerUrl: String
    /// The engine dials the node through the auth relay.
    let relayed: Bool?
}

enum EndpointError: LocalizedError {
    case invalid(String)
    case feeUnavailable(String)
    case invalidHeader

    var errorDescription: String? {
        switch self {
        case .invalid(let url): return "\(url) isn't a valid http(s) or ws(s) URL with a port from 1 to 65535."
        case .feeUnavailable(let message): return message
        case .invalidHeader: return "A header needs a name of letters, digits and -_.!#$%&'*+^`|~ (not Host, Content-Length, Transfer-Encoding, Connection, Upgrade or a Sec-WebSocket header), and a value on one line."
        }
    }
}
/// One NIGHT coin (engine `nightCoins`, the extension's NightCoinRow).
struct NightCoin: Decodable {
    let valueStars: String
    let registered: Bool
    let booked: Bool
    /// When the coin arrived, epoch ms.
    let ctimeMs: Double?

    var state: String { registered ? "Registered" : booked ? "In a pending transaction" : "Not registered" }
}

/// A network's pre-seed reference (engine `preseedStatus`).
struct PreseedStatus: Decodable {
    let ready: Bool
    let height: Int?
    let bundled: Bool
    let building: Bool
    let applied: Int
    let total: Int
}

/// Where the wallets stand on the protocol version line (engine `protocolStatus`).
struct ProtocolStatus: Decodable {
    struct Phase: Decodable {
        let kind: String
        let from: Int?
        let to: Int?
        let behind: [String]?
    }
    struct Wallets: Decodable { let shielded: Int; let unshielded: Int; let dust: Int }
    let version: Int
    let ledger: String
    let phase: Phase
    let wallets: Wallets
}

/// A wallet's Cardano accounts (moth core's CardanoAccountList).
struct CardanoAccountList: Decodable, Equatable {
    struct Account: Decodable, Identifiable, Equatable {
        let id: String
        let label: String
        /// "derived" (an index of the wallet's own phrase) or "imported" (its own phrase).
        let kind: String
        let accountIndex: Int
    }
    let accounts: [Account]
    let activeId: String

    var active: Account? { accounts.first { $0.id == activeId } ?? accounts.first }
}

private struct CardanoAddress: Decodable { let address: String }
private struct ExportedPhrase: Decodable { let kind: String; let value: String }
private struct Sent: Decodable { let txHash: String }
private struct Registered: Decodable {
    struct NotYet: Decodable {
        let feeSpecks: String
        let availableSpecks: String
        let secondsUntilAffordable: Double?
    }
    let txHash: String?
    let notYet: NotYet?
}
