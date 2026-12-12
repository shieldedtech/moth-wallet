import SwiftUI

struct WelcomeView: View {
    @EnvironmentObject private var model: WalletModel
    @State private var restoring = false
    @State private var network = mothNetworks[0]
    @State private var confirmingValue = false

    var body: some View {
        VStack(spacing: 16) {
            Spacer()
            MothLogo(size: 112)
            Text("Moth").font(.system(size: 48, weight: .bold))
            Text("A Midnight wallet for development and testing.")
                .foregroundStyle(.secondary)
            Text("Unaudited and built for development. New wallets start on a test network.")
                .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
            Spacer()
            NetworkMenu(network: $network)
            Button(model.busy ? "Creating…" : "Create a new wallet") {
                if valueBearingNetworks.contains(network) { confirmingValue = true } else { Task { await model.create(network: network) } }
            }
                .buttonStyle(PrimaryButton())
                .disabled(model.busy)
            Button("I have a recovery phrase or seed") { restoring = true }
                .foregroundStyle(.primary)
                .padding(.vertical, 8)
                .disabled(model.busy)
        }
        .padding(24)
        .sheet(isPresented: $restoring) { RestoreView(network: network) }
        .confirmationDialog("Create a wallet on \(network) — real funds?", isPresented: $confirmingValue, titleVisibility: .visible) {
            Button("Create on \(network)", role: .destructive) { Task { await model.create(network: network) } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(MainnetCaveat.body(network))
        }
    }
}

/// Chooses the network a new or restored wallet starts on; it can be changed later in Settings.
struct NetworkMenu: View {
    @EnvironmentObject private var model: WalletModel
    @Binding var network: String

    var body: some View {
        Picker("Network", selection: $network) {
            ForEach(mothNetworks.filter { !valueBearingNetworks.contains($0) || model.developerMode }, id: \.self) { Text($0).tag($0) }
        }
        .pickerStyle(.menu)
        .accessibilityLabel("Network")
        // A first run has no Settings to reach, so developer mode can be turned on here, as in the
        // extension's setup. Turning it off moves a value-bearing choice back to a test network.
        Toggle("Show networks with real value", isOn: $model.developerMode)
            .font(.footnote)
            .onChange(of: model.developerMode) {
                if !model.developerMode && valueBearingNetworks.contains(network) { network = mothNetworks[0] }
            }
        if valueBearingNetworks.contains(network) {
            MainnetBanner(network: network)
        }
    }
}

struct BackupView: View {
    @EnvironmentObject private var model: WalletModel
    let mnemonic: String
    @State private var confirmed = false
    @State private var captured = UIScreen.main.isCaptured
    @State private var screenshotTaken = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                Text("Your recovery phrase").font(.title2.bold())
                if captured || screenshotTaken {
                    Label(captured ? "Your screen is being recorded or mirrored. Stop before writing these words down."
                                   : "A screenshot of these words is a copy anyone with your photos can use. Delete it.",
                          systemImage: "exclamationmark.triangle.fill")
                        .foregroundStyle(.orange)
                }
                Text("Write these words down, in order, and keep them offline. They are the only way to restore this wallet if you lose this phone. Moth will not show them again.")
                    .foregroundStyle(.secondary)
                PhraseGrid(phrase: mnemonic)
                let words = mnemonic.split(separator: " ")
                Toggle("I have written down all \(words.count) words", isOn: $confirmed)
                Button("Continue") { model.finishBackup() }
                    .buttonStyle(PrimaryButton())
                    .disabled(!confirmed)
            }
            .padding(24)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIScreen.capturedDidChangeNotification)) { _ in
            captured = UIScreen.main.isCaptured
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.userDidTakeScreenshotNotification)) { _ in
            screenshotTaken = true
        }
    }
}

struct RestoreView: View {
    @EnvironmentObject private var model: WalletModel
    @Environment(\.dismiss) private var dismiss
    @State private var phrase = ""
    @State private var network: String
    @State private var fromSeed = false
    @State private var confirmingValue = false

    init(network: String? = nil) {
        _network = State(initialValue: network ?? mothNetworks[0])
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Restore from", selection: $fromSeed) {
                        Text("Recovery phrase").tag(false)
                        Text("Hex seed").tag(true)
                    }
                    .pickerStyle(.segmented)
                    NetworkMenu(network: $network)
                }
                Section {
                    TextEditor(text: $phrase)
                        .frame(minHeight: 140)
                        .font(.body.monospaced())
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .privacySensitive()
                } footer: {
                    Text(fromSeed
                         ? "Enter the 64-character hex seed. A seed-imported account has no recovery phrase, so it has no Cardano keys. A restored wallet scans the chain from the start, so its first sync takes longer."
                         : "Enter your 24 words separated by spaces. A restored wallet scans the chain from the start, so its first sync takes longer.")
                }
            }
            .navigationTitle("Restore")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Restore") {
                        if valueBearingNetworks.contains(network) { confirmingValue = true } else { restore() }
                    }
                    .disabled(!looksValid || model.busy)
                }
            }
            .confirmationDialog("Restore on \(network) — real funds?", isPresented: $confirmingValue, titleVisibility: .visible) {
                Button("Restore on \(network)", role: .destructive) { restore() }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text(MainnetCaveat.body(network))
            }
        }
    }

    private func restore() {
        Task {
            if fromSeed { await model.restore(seed: phrase, network: network) } else { await model.restore(phrase: phrase, network: network) }
            if model.error == nil { dismiss() }
        }
    }
}

extension RestoreView {
    private var looksValid: Bool {
        if fromSeed {
            let hex = phrase.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "^0[xX]", with: "", options: .regularExpression)
            return hex.count == 64 && hex.allSatisfy(\.isHexDigit)
        }
        return phrase.split(whereSeparator: \.isWhitespace).count >= 12
    }
}

/// A recovery phrase as numbered words, two columns.
struct PhraseGrid: View {
    let phrase: String

    var body: some View {
        LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], alignment: .leading, spacing: 10) {
            ForEach(Array(phrase.split(separator: " ").enumerated()), id: \.offset) { index, word in
                HStack(spacing: 8) {
                    Text("\(index + 1)").foregroundStyle(.secondary).monospacedDigit().frame(width: 24, alignment: .trailing)
                    Text(word).font(.body.monospaced())
                }
            }
        }
        .padding()
        .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
        .privacySensitive()
    }
}

/// Shows the active account's recovery phrase again, for writing it down.
struct ShowPhraseView: View {
    /// Shows the hex seed (for a phrase account, the seed its phrase derives) instead.
    var seed = false
    @EnvironmentObject private var model: WalletModel
    @Environment(\.dismiss) private var dismiss
    @State private var phrase: String?
    @State private var captured = UIScreen.main.isCaptured

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Text(seed ? "Anyone who sees this seed can take this account's Midnight funds. It does not restore Cardano keys; the recovery phrase does." : "Write these words down, in order, and keep them offline. Anyone who sees them can take this account's funds.")
                        .foregroundStyle(.secondary)
                    if captured {
                        Label("Your screen is being recorded or mirrored.", systemImage: "exclamationmark.triangle.fill")
                            .foregroundStyle(.orange)
                    }
                    if let phrase {
                        if !seed && phrase.contains(" ") {
                            PhraseGrid(phrase: phrase)
                        } else {
                            if !seed { Text("This account was imported from a seed, not a phrase:").foregroundStyle(.secondary) }
                            Text(phrase).font(.body.monospaced()).textSelection(.enabled).privacySensitive()
                        }
                    } else {
                        ProgressView()
                    }
                }
                .padding(24)
            }
            .navigationTitle(seed ? "Hex seed" : "Recovery phrase")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .task {
                do {
                    phrase = try await (seed ? model.hexSeed() : model.recoveryPhrase())
                } catch {
                    if case VaultError.canceled = error {} else { model.error = error.localizedDescription }
                    dismiss()
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: UIScreen.capturedDidChangeNotification)) { _ in
                captured = UIScreen.main.isCaptured
            }
        }
    }
}
