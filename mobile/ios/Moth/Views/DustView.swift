import SwiftUI

/// NIGHT → DUST: register this account's NIGHT, choosing which account gets the DUST, or stop.
struct DustView: View {
    @EnvironmentObject private var model: WalletModel
    @State private var receiver: DustReceiver?
    @State private var confirmingDeregister = false

    var body: some View {
        Form {
            Section {
                LabeledContent("DUST", value: model.balances.map { Amount.format($0.dust, decimals: Amount.dustDecimals, places: 6) } ?? "—")
                LabeledContent("NIGHT", value: nightHeld)
            } footer: {
                Text("Registered NIGHT generates DUST over time; DUST pays every Midnight transaction fee. Registering pays its own fee from DUST the NIGHT has already accrued, so newly received NIGHT may need to wait.")
            }
            NightCoinsSection()
            Section("Send generated DUST to") {
                DustReceiverPicker(selection: $receiver)
            }
            Section {
                Button("Register NIGHT for DUST") { Task { await model.registerDust(to: receiver?.name == model.activeName ? nil : receiver?.dustAddress) } }
                    .disabled(model.balances?.synced != true || model.busy || receiver?.isIncomplete == true)
                Button("Stop generating DUST from NIGHT", role: .destructive) { confirmingDeregister = true }
                    .disabled(model.balances?.synced != true || model.busy)
            } footer: {
                Text("To move existing registrations to another account, deregister and register again.")
            }
            Section {
                Button("Rebuild DUST records") { Task { await model.rebuildDust() } }
                    .disabled(model.busy)
            } footer: {
                Text("If registered NIGHT still isn’t generating DUST, rebuilding rescans your records from the chain. It spends nothing, but can take up to an hour. Leave Moth open.")
            }
        }
        .navigationTitle("DUST from NIGHT")
        .confirmationDialog("Stop generating DUST?", isPresented: $confirmingDeregister, titleVisibility: .visible) {
            Button("Deregister and pay fee", role: .destructive) { Task { await model.deregisterDust() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This account's NIGHT stops generating DUST. The transaction pays a DUST fee.")
        }
    }

    private var nightHeld: String {
        guard let night = model.addresses?.nightTokenId, let b = model.balances else { return "—" }
        return Amount.format(b.unshielded[night] ?? "0", decimals: Amount.nightDecimals, places: 6)
    }
}

/// Chooses which account's DUST address receives generated DUST: this account first, any
/// other account on this network, or a typed DUST address (as the extension's address picker
/// allows). A typed address that is not yet a DUST address yields a receiver with an empty
/// `dustAddress`, which callers treat as incomplete.
struct DustReceiverPicker: View {
    @EnvironmentObject private var model: WalletModel
    @Binding var selection: DustReceiver?
    @State private var receivers: [DustReceiver] = []
    @State private var choice = ""
    @State private var typed = ""
    private static let other = "\u{0}other"

    var body: some View {
        Group {
            Picker("Account", selection: $choice) {
                if receivers.isEmpty { Text("This account").tag("") }
                ForEach(receivers) { r in
                    Text(r.name == model.activeName ? "\(r.label) (this account)" : r.label).tag(r.name)
                }
                Text("Other address…").tag(Self.other)
            }
            if choice == Self.other {
                TextField("mn_dust…", text: $typed, axis: .vertical)
                    .font(.caption.monospaced())
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                if !typed.isEmpty && Self.validDust(typed, network: model.network) == nil {
                    Text("Enter a DUST address on \(model.network) (it starts with \(Self.prefix(model.network))).")
                        .font(.caption).foregroundStyle(.orange)
                }
            } else if let selection, selection.name != model.activeName {
                Text(selection.dustAddress).font(.caption2.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
            }
        }
        .onChange(of: choice) { publish() }
        .onChange(of: typed) { publish() }
        .task(id: model.network) {
            receivers = (try? await model.dustReceivers()) ?? []
            if choice != Self.other, !receivers.contains(where: { $0.name == choice }) { choice = receivers.first?.name ?? "" }
            publish()
        }
    }

    private func publish() {
        if choice == Self.other {
            let address = Self.validDust(typed, network: model.network) ?? ""
            selection = DustReceiver(name: Self.other, label: "Other address", dustAddress: address)
        } else {
            selection = receivers.first { $0.name == choice }
        }
    }

    static func prefix(_ network: String) -> String { network == "mainnet" ? "mn_dust1" : "mn_dust_\(network)1" }

    /// The trimmed address if it looks like a DUST address on `network`; the engine checks it fully.
    static func validDust(_ text: String, network: String) -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.hasPrefix(prefix(network)) && trimmed.count > prefix(network).count + 20 ? trimmed : nil
    }
}

extension DustReceiver {
    /// A typed address that is not a DUST address yet.
    var isIncomplete: Bool { dustAddress.isEmpty }
}

/// This account's NIGHT coins, and the extension's "register promptly" warning.
struct NightCoinsSection: View {
    @EnvironmentObject private var model: WalletModel
    @State private var coins: [NightCoin]?
    /// The extension's threshold (dust-register-timing.ts): a coin unregistered this long is stale.
    static let staleAfter: TimeInterval = 60

    var body: some View {
        Section {
            if let coins {
                if coins.isEmpty {
                    Text("No NIGHT coins.").foregroundStyle(.secondary)
                }
                ForEach(Array(coins.enumerated()), id: \.offset) { _, coin in
                    HStack {
                        Text(Amount.format(coin.valueStars, decimals: Amount.nightDecimals, places: 6)).monospacedDigit()
                        Spacer()
                        Text(coin.state).font(.caption).foregroundStyle(coin.registered ? .green : coin.booked ? .secondary : .orange)
                    }
                    .accessibilityElement(children: .combine)
                }
            } else {
                ProgressView()
            }
        } header: {
            Text("NIGHT coins")
        } footer: {
            if staleUnregistered {
                Label("Some of this NIGHT has been sitting unregistered for a while. On some networks, registering NIGHT long after receiving it — rather than right away — has been linked to a rare, serious network fault with no fix but a network reset. It's safest to register NIGHT as soon as it arrives.", systemImage: "exclamationmark.triangle.fill")
                    .foregroundStyle(.red)
            }
        }
        .task(id: "\(model.activeName)/\(model.network)/\(model.balances?.synced == true)/\(model.balances?.unshielded[model.addresses?.nightTokenId ?? ""] ?? "")") {
            guard model.balances?.synced == true else { return }
            coins = try? await model.nightCoins()
        }
    }

    /// The oldest unregistered, unbooked coin with a known arrival time is at least a minute old.
    private var staleUnregistered: Bool {
        let now = Date().timeIntervalSince1970 * 1000
        return (coins ?? []).contains { !$0.registered && !$0.booked && $0.ctimeMs.map { now - $0 >= Self.staleAfter * 1000 } == true }
    }
}
