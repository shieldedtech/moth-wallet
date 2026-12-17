import SwiftUI

struct SettingsView: View {
    @EnvironmentObject private var model: WalletModel
    @State private var sites: [ConnectedSite] = []
    @State private var projectId = ""
    @State private var renaming: Account?
    @State private var newLabel = ""
    @State private var removing: Account?
    @State private var restoring = false
    @State private var showingPhrase = false
    @State private var confirmingFaceIDOnly = false
    @State private var confirmingResync = false
    @State private var showingSeed = false
    /// A value-bearing network awaiting the "real funds" confirmation.
    @State private var pendingValueNetwork: String?

    var body: some View {
        NavigationStack {
            Form {
                Section("Accounts") {
                    ForEach(model.accounts) { account in
                        HStack {
                            // Borderless, so tapping the row and the menu are separate targets.
                            Button { Task { await model.switchTo(account) } } label: {
                                HStack {
                                    VStack(alignment: .leading) {
                                        Text(account.title).foregroundStyle(.primary)
                                        Text(account.network).font(.caption).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    if account.name == model.activeName { Image(systemName: "checkmark").foregroundStyle(Theme.accent) }
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.borderless)
                            Menu {
                                accountActions(account)
                            } label: {
                                Image(systemName: "ellipsis.circle").imageScale(.large)
                            }
                            .accessibilityLabel("\(account.title) options")
                        }
                        .contextMenu { accountActions(account) }
                        .swipeActions {
                            Button("Remove", role: .destructive) { removing = account }
                            Button("Rename") { rename(account) }
                        }
                    }
                    Button { Task { await model.create() } } label: { Label("New account", systemImage: "plus") }
                    Button { restoring = true } label: { Label("Import a recovery phrase or seed", systemImage: "square.and.arrow.down") }
                }

                Section {
                    Button { showingPhrase = true } label: { Label("Show recovery phrase", systemImage: "key") }
                    Button { showingSeed = true } label: { Label("Show hex seed", systemImage: "number") }
                } footer: {
                    Text("For \(model.active?.title ?? "this account"). Needs Face ID or your passcode.")
                }

                Section {
                    Toggle("Face ID for every transaction", isOn: $model.faceIDForTransactions)
                } header: {
                    Text("Security")
                } footer: {
                    Text("Asks for Face ID again before each send, DUST or Cardano transaction, and before approving a DApp request that spends or signs. Protects you if someone picks up your phone while Moth is unlocked. The cost is one extra Face ID per transaction. \(model.faceIDOnly ? "Only Face ID is accepted." : "Your passcode works if Face ID fails.")")
                }

                Section {
                    Toggle("Face ID only, no passcode", isOn: Binding(
                        get: { model.faceIDOnly },
                        set: { on in
                            if on { confirmingFaceIDOnly = true } else { Task { await model.setFaceIDOnly(false) } }
                        }))
                        .disabled(model.busy || (!model.faceIDOnly && !Vault.biometryAvailable))
                } footer: {
                    Text(Vault.biometryAvailable || model.faceIDOnly
                         ? "Moth's keys open only with your face; your phone passcode no longer unlocks Moth. Protects against someone who knows your passcode, the usual way phones are broken into. If Face ID is reset or its enrolled face changes, iOS destroys these keys for good and every account must be restored from its recovery phrase."
                         : "Set up Face ID in iOS Settings to use this.")
                }

                Section {
                    Picker("Auto-lock", selection: $model.autoLockMinutes) {
                        Text("After 1 minute").tag(1)
                        Text("After 5 minutes").tag(5)
                        Text("After 15 minutes").tag(15)
                        Text("After 30 minutes").tag(30)
                        Text("After 1 hour").tag(60)
                        Text("Never").tag(0)
                    }
                    NavigationLink { AddressBookView() } label: { Label("Address book", systemImage: "person.2") }
                } footer: {
                    Text("Moth also locks whenever it goes to the background.")
                }

                Section {
                    Picker("Network", selection: Binding(get: { model.network }, set: { network in
                        if valueBearingNetworks.contains(network) { pendingValueNetwork = network } else { Task { await model.setNetwork(network) } }
                    })) {
                        ForEach(model.selectableNetworks, id: \.self) { n in
                            VStack(alignment: .leading) {
                                Text(n)
                                if let about = networkDescriptions[n] { Text(about).font(.caption).foregroundStyle(.secondary) }
                            }
                            .tag(n)
                        }
                    }
                    .pickerStyle(.navigationLink)
                    NavigationLink { EndpointsView() } label: { Label("Endpoint URLs", systemImage: "server.rack") }
                    NavigationLink { NetworkStatusView() } label: { Label("Network status", systemImage: "waveform.path.ecg") }
                    Toggle("Developer mode", isOn: $model.developerMode)
                } header: {
                    Text("Network")
                } footer: {
                    Text("Moves this account to another network. Each network keeps its own sync state, so switching back is quick. \(model.developerMode ? "Developer mode shows networks with real value and endpoint detail in connection warnings." : "Networks with real value are hidden. This wallet is unaudited and unsupported — turn on Developer mode to show them.")")
                }

                Section {
                    Button("Rebuild shielded coins") { Task { await model.rebuildShielded() } }
                        .disabled(model.busy)
                } footer: {
                    Text("Scan the chain again for this account’s shielded coins, if a shielded balance looks wrong or stale. DUST is kept, so this is much faster than a full resync.")
                }

                Section {
                    Button("Clear cache and resync", role: .destructive) { confirmingResync = true }
                        .disabled(model.busy)
                } footer: {
                    Text("Forget everything synced for this account on the current chain and scan the chain again from the start.")
                }

                Section {
                    SecureField("Blockfrost project ID", text: $projectId)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .onSubmit { model.setBlockfrostProjectId(projectId) }
                    Button("Save") { model.setBlockfrostProjectId(projectId) }
                } header: {
                    Text("Cardano")
                } footer: {
                    Text("Needed to read and register cNIGHT. Use a Cardano \(model.cardanoNetwork) project (its ID starts with \"\(model.cardanoNetwork)\"), because this account is on Midnight \(model.network). Moth keeps one project ID per Cardano network.")
                }

                Section("Connected sites") {
                    if sites.isEmpty {
                        Text("No DApps are connected.").foregroundStyle(.secondary)
                    }
                    ForEach(sites) { site in
                        VStack(alignment: .leading) {
                            Text(site.origin)
                            Text(site.networkId).font(.caption).foregroundStyle(.secondary)
                        }
                        .swipeActions {
                            Button("Disconnect", role: .destructive) {
                                Task {
                                    await model.disconnect(site.origin)
                                    await loadSites()
                                }
                            }
                        }
                    }
                }

                Section {
                    NavigationLink { LogsView() } label: { Label("Logs", systemImage: "doc.text") }
                    Button("Lock Moth") { Task { await model.lock() } }
                }
            }
            .navigationTitle("Settings")
            .task(id: model.cardanoNetwork) {
                projectId = model.blockfrostProjectId ?? ""
                await loadSites()
            }
            .alert("Rename account", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
                TextField("Name", text: $newLabel)
                Button("Save") { if let account = renaming { Task { await model.rename(account, to: newLabel) } } }
                Button("Cancel", role: .cancel) {}
            }
            .confirmationDialog("Remove \(removing?.title ?? "")?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), titleVisibility: .visible) {
                Button("Remove from this phone", role: .destructive) { if let account = removing { Task { await model.remove(account) } } }
            } message: {
                Text("Its funds stay on chain. You need its recovery phrase to add it back.")
            }
            .confirmationDialog("Clear cache and resync?", isPresented: $confirmingResync, titleVisibility: .visible) {
                Button("Clear & resync", role: .destructive) { Task { await model.resync() } }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Moth deletes this account’s synced state, cached balances, pending activity and the prepared reference for \(model.network), then syncs from the beginning of the chain. Nothing on chain changes and your funds stay where they are. On a network that was reset, the balance will reflect the new chain.")
            }
            .sheet(isPresented: $restoring) { RestoreView() }
            .sheet(isPresented: $showingPhrase) { ShowPhraseView() }
            .sheet(isPresented: $showingSeed) { ShowPhraseView(seed: true) }
            .confirmationDialog("Switch to \(pendingValueNetwork ?? "") — real funds?", isPresented: Binding(get: { pendingValueNetwork != nil }, set: { if !$0 { pendingValueNetwork = nil } }), titleVisibility: .visible) {
                Button("Switch", role: .destructive) { if let n = pendingValueNetwork { Task { await model.setNetwork(n) } } }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("\(pendingValueNetwork ?? "") carries real value. This wallet is experimental, unaudited and comes with no support or warranty — it is intended for development and testing. Anything you lose here is unrecoverable. Do not use it to hold funds you care about.")
            }
            .confirmationDialog("Use Face ID only?", isPresented: $confirmingFaceIDOnly, titleVisibility: .visible) {
                Button("I've written down every phrase — turn on") { Task { await model.setFaceIDOnly(true) } }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Your phone passcode will no longer open Moth.\n\nIf Face ID is reset or removed, or its enrolled face changes (including adding an alternate appearance), iOS permanently deletes the keys Moth uses, and every account on this phone must be restored from its recovery phrase. Moth cannot recover them for you.\n\nWrite down the recovery phrase of every account first (Show recovery phrase, above).")
            }
        }
    }

    @ViewBuilder private func accountActions(_ account: Account) -> some View {
        Button { rename(account) } label: { Label("Rename", systemImage: "pencil") }
        Button(role: .destructive) { removing = account } label: { Label("Remove from this phone", systemImage: "trash") }
    }

    private func rename(_ account: Account) {
        newLabel = account.title
        renaming = account
    }

    private func loadSites() async {
        sites = (try? await model.connectedSites()) ?? []
    }
}

/// The node and indexer this network uses (the extension's Network config → Endpoint URLs).
struct EndpointsView: View {
    @EnvironmentObject private var model: WalletModel
    @State private var current: Endpoints?
    @State private var nodeUrl = ""
    @State private var indexerUrl = ""
    @State private var confirmingIndexer = false
    @State private var headerName = ""
    @State private var headerValue = ""

    var body: some View {
        Form {
            Section {
                TextField(current?.defaults.nodeUrl ?? "Node URL", text: $nodeUrl)
                    .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
            } header: {
                Text("Node URL")
            }
            Section {
                TextField(current?.defaults.indexerUrl ?? "Indexer URL", text: $indexerUrl)
                    .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
            } header: {
                Text("Indexer URL")
            } footer: {
                Text("Leave a field empty to use Moth’s default for \(model.network). Changing the indexer clears local sync data and resyncs this account. Switching networks keeps each network’s synced state, so switching back resumes where it left off. Other endpoint edits keep the current sync state.")
            }
            Section {
                Button("Save") {
                    if indexerChanged { confirmingIndexer = true } else { Task { await save() } }
                }
                .disabled(model.busy || !changed)
                Button("Use defaults") { nodeUrl = ""; indexerUrl = "" }
                    .disabled(nodeUrl.isEmpty && indexerUrl.isEmpty)
            } footer: {
                Text("Proving always uses the prover built into Moth.")
            }
            Section {
                TextField("Header name", text: $headerName)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                SecureField("Header value", text: $headerValue)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                Button("Save header") { Task { await model.saveNodeAuthHeader(name: headerName, value: headerValue); await load() } }
                    .disabled(model.busy || !headerChanged)
                if model.nodeAuthHeader() != nil {
                    Button("Remove header", role: .destructive) {
                        headerName = ""; headerValue = ""
                        Task { await model.saveNodeAuthHeader(name: "", value: ""); await load() }
                    }
                    .disabled(model.busy)
                }
            } header: {
                Text("Node auth header")
            } footer: {
                VStack(alignment: .leading, spacing: 6) {
                    if let problem = model.nodeAuthProblem[model.network] {
                        Label(problem, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                    }
                    Text("Optional. Some node endpoints rate-limit and refuse connections without an operator-issued header. Sent only to the node, never to the indexer. Moth keeps it in this phone’s Keychain, for \(model.network) only; treat it as a shared secret. \(current?.relayed == true ? "In use: Moth connects to the node through a relay on this phone that adds the header." : "")")
                }
            }
        }
        .navigationTitle("Endpoint URLs")
        .task { await load() }
        .confirmationDialog("Change indexer and resync?", isPresented: $confirmingIndexer, titleVisibility: .visible) {
            Button("Save & resync", role: .destructive) { Task { await save() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Changing the indexer clears this account’s local sync state and cached balances, because a different indexer can disagree about history. The resync reuses this network’s prepared reference where there is one, so it is usually quick.")
        }
    }

    /// What the fields would resolve to: an empty field is the default.
    private func resolved(_ field: String, _ fallback: String?) -> String {
        field.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? (fallback ?? "") : field.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var indexerChanged: Bool {
        guard let current else { return false }
        return resolved(indexerUrl, current.defaults.indexerUrl) != current.indexerUrl
    }

    private var headerChanged: Bool {
        let saved = model.nodeAuthHeader()
        return headerName != (saved?.name ?? "") || headerValue != (saved?.value ?? "")
    }

    private var changed: Bool {
        guard let current else { return false }
        return indexerChanged || resolved(nodeUrl, current.defaults.nodeUrl) != current.nodeUrl
    }

    private func load() async {
        let header = model.nodeAuthHeader()
        headerName = header?.name ?? ""
        headerValue = header?.value ?? ""
        guard let endpoints = try? await model.endpoints() else { return }
        current = endpoints
        nodeUrl = endpoints.nodeUrl == endpoints.defaults.nodeUrl ? "" : endpoints.nodeUrl
        indexerUrl = endpoints.indexerUrl == endpoints.defaults.indexerUrl ? "" : endpoints.indexerUrl
    }

    private func save() async {
        await model.saveEndpoints(nodeUrl: nodeUrl, indexerUrl: indexerUrl)
        await load()
    }
}
