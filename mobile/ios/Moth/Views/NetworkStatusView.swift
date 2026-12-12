import SwiftUI

/// The extension's protocol card and "Speed up new accounts" (pre-seed) setting, for the
/// network in use.
struct NetworkStatusView: View {
    @EnvironmentObject private var model: WalletModel
    @State private var protocolStatus: ProtocolStatus?
    @State private var protocolKnown = false
    @State private var preseed: PreseedStatus?

    var body: some View {
        Form {
            Section {
                if !protocolKnown {
                    Text("Reading the wallet…").foregroundStyle(.secondary)
                } else if let p = protocolStatus {
                    LabeledContent("Protocol version", value: String(p.version)).monospacedDigit()
                    LabeledContent("Ledger", value: p.ledger == "v9" ? "ledger-v9 · from the v9 fork" : "ledger-v8 · below the v9 fork")
                    LabeledContent("Status", value: phase(p.phase))
                    LabeledContent("Wallets", value: "shielded \(p.wallets.shielded) · unshielded \(p.wallets.unshielded) · dust \(p.wallets.dust)")
                        .font(.caption)
                } else {
                    Text("Known once this account is syncing. The version is what the wallet reports, not a setting.")
                        .foregroundStyle(.secondary)
                }
            } header: {
                Text("Protocol · \(model.network)")
            } footer: {
                Text("The wallet reads the protocol version from the chain as it syncs, and it decides which ledger transactions are built for: ledger-v8 below the v9 fork, ledger-v9 from it. Around a fork the three wallets cross one by one; until they all have, nothing that spans both sides can be built.")
            }

            Section {
                LabeledContent("Speed up new accounts", value: preseedLabel)
                if let preseed, !preseed.ready, !preseed.bundled, !preseed.building {
                    Button("Prepare \(model.network)") {
                        Task {
                            await model.preseedWarm()
                            await load()
                        }
                    }
                    .disabled(model.busy)
                }
                if let preseed, preseed.building, preseed.total > 0 {
                    ProgressView(value: Double(preseed.applied), total: Double(preseed.total)).tint(Theme.accent)
                }
            } footer: {
                Text(preseedDescription)
            }
        }
        .navigationTitle("Network status")
        .refreshable { await load() }
        .task(id: model.network) {
            // Pre-seed builds take tens of minutes; poll while this screen is open.
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    private func load() async {
        protocolStatus = try? await model.protocolStatus()
        protocolKnown = true
        preseed = try? await model.preseedStatus()
    }

    private func phase(_ phase: ProtocolStatus.Phase) -> String {
        guard phase.kind == "crossing" else { return "Settled" }
        return "Crossing from \(phase.from.map(String.init) ?? "?") to \(phase.to.map(String.init) ?? "?") · waiting on \((phase.behind ?? []).joined(separator: ", "))"
    }

    private var preseedLabel: String {
        guard let preseed else { return "—" }
        if preseed.ready { return "Ready" }
        if preseed.bundled { return "Included" }
        if preseed.building {
            return preseed.total > 0 ? "Preparing \(Int(Double(preseed.applied) / Double(preseed.total) * 100))%" : "Preparing"
        }
        return "Off"
    }

    private var preseedDescription: String {
        let n = model.network
        guard let preseed else { return "" }
        if preseed.ready { return "\(n) is prepared. New accounts start syncing in seconds instead of scanning the whole chain." }
        if preseed.bundled { return "\(n) comes prepared with this release and installs the next time you unlock. There is nothing to do here." }
        if preseed.building { return "Preparing \(n) in the background. It takes about an hour and continues whenever Moth is open and unlocked. Accounts created after it finishes start in seconds." }
        return "This release ships nothing prepared for \(n), so new accounts scan the whole chain — about an hour. Prepare it once in the background; accounts created after it finishes start in seconds."
    }
}
