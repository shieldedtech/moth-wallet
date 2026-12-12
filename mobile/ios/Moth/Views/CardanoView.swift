import SwiftUI

/// Registers this account's Cardano cNIGHT to generate DUST on Midnight.
struct CardanoView: View {
    @EnvironmentObject private var model: WalletModel
    @State private var status: CardanoStatus?
    @State private var failure: String?
    @State private var submitted: String?
    @State private var confirming: Bool?
    @State private var lockedLovelace = "0"
    @State private var receiver: DustReceiver?
    @State private var confirmingUpdate = false

    var body: some View {
        Form {
            CardanoAccountSection()
            if model.blockfrostProjectId == nil {
                Section {
                    Text("Add a Cardano Blockfrost project ID in Settings to read your Cardano balance and register it.")
                }
            } else if let status {
                Section("Cardano") {
                    LabeledContent("ADA", value: Amount.format(status.lovelace, decimals: Amount.adaDecimals, places: 6))
                    LabeledContent("cNIGHT", value: Amount.format(status.cnight, decimals: Amount.nightDecimals, places: 6))
                    Text(status.address).font(.caption.monospaced()).textSelection(.enabled)
                }
                Section {
                    LabeledContent("Registered", value: status.registered ? "Yes" : "No")
                    if let valid = status.midnightValid {
                        LabeledContent("Seen by Midnight", value: valid ? "Yes" : "Rejected")
                    }
                    if let current = status.currentCapacity, let max = status.maxCapacity {
                        LabeledContent("DUST", value: "\(Amount.format(current, decimals: Amount.dustDecimals, places: 3)) of \(Amount.format(max, decimals: Amount.dustDecimals, places: 3))")
                    }
                    if let seconds = status.secondsRemaining, seconds > 0 {
                        LabeledContent("Starts in", value: Duration.seconds(seconds).formatted(.units(allowed: [.hours, .minutes], width: .abbreviated)))
                    }
                    if status.registered, let target = status.registeredDustAddress, target != model.addresses?.dust {
                        Text("This registration sends DUST to a different Midnight address.").foregroundStyle(.orange)
                    }
                    if status.registrationCount > 1 || status.legacyDustAddress {
                        Text("This stake key has a registration Midnight cannot use. Deregister and register again.").foregroundStyle(.orange)
                    }
                } header: {
                    Text("DUST generation")
                } footer: {
                    Text("Registering maps this account's Cardano stake key to its Midnight DUST address, so its cNIGHT generates DUST for fees.")
                }
                Section(status.registered ? "Generated DUST goes to" : "Send generated DUST to") {
                    DustReceiverPicker(selection: $receiver)
                }
                Section {
                    if status.registered {
                        Button("Send DUST to this account instead") { confirmingUpdate = true }
                            .disabled(receiver == nil || receiver?.isIncomplete == true || receiver?.dustAddress == status.registeredDustAddress)
                        Button("Deregister", role: .destructive) { confirming = false }
                    } else {
                        Button("Register for DUST") { confirming = true }
                            .disabled(status.cnight == "0" || receiver?.isIncomplete == true)
                    }
                }
                if let submitted {
                    Section("Submitted") { Text(submitted).font(.caption.monospaced()).textSelection(.enabled) }
                }
            } else if let failure {
                Section { Text(failure).foregroundStyle(.secondary) }
            } else {
                ProgressView()
            }
        }
        .navigationTitle("Cardano cNIGHT")
        .confirmationDialog(confirming == false ? "Deregister from DUST?" : "Register for DUST?",
                            isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
                            titleVisibility: .visible) {
            Button(confirming == false ? "Deregister and pay fee" : "Register and pay fee", role: confirming == false ? .destructive : nil) {
                if let register = confirming { Task { await act(register: register) } }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(confirmationText)
        }
        .confirmationDialog("Change where DUST goes?", isPresented: $confirmingUpdate, titleVisibility: .visible) {
            Button("Update and pay fee") { Task { await update() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This registration's cNIGHT will generate DUST for \(receiver?.label ?? "the chosen account") instead. One Cardano transaction rewrites the registration; it pays a network fee from your ADA, and the \(Amount.format(lockedLovelace, decimals: Amount.adaDecimals, places: 6)) ADA stays locked with it.\n\nCardano \(model.cardanoNetwork) · \(model.active?.title ?? "")")
        }

        .refreshable { await load() }
        // Reloads when the account or network changes: a status read on one network must
        // never stand beside buttons that act on another.
        .task(id: "\(model.activeName)/\(model.network)/\(model.cardanoAccounts?.activeId ?? "")") { status = nil; await load() }
        .disabled(model.busy)
    }

    /// What the transaction does with the user's ADA and cNIGHT, stated before they sign it.
    private var confirmationText: String {
        let locked = Amount.format(lockedLovelace, decimals: Amount.adaDecimals, places: 6)
        var cardano = "Cardano \(model.cardanoNetwork) · \(model.active?.title ?? "") · \(model.cardanoAccounts?.active?.label ?? "Account 1")"
        if model.cardanoNetwork == "mainnet" { cardano += "\n\n" + MainnetCaveat.short("Cardano mainnet") }
        if confirming == false {
            return "Stops this cNIGHT generating DUST.\n\n"
                + "• Returns the \(locked) ADA the registration locked, less the network fee\n"
                + "• Pays a Cardano network fee from your ADA\n\n\(cardano)"
        }
        let cnight = status.map { Amount.format($0.cnight, decimals: Amount.nightDecimals, places: 6) } ?? "your"
        let destination = receiver.map { $0.name == model.activeName ? "this account" : $0.label } ?? "this account"
        return "Lets this account's cNIGHT generate DUST for \(destination).\n\n"
            + "• Locks \(locked) ADA with the registration; deregistering returns it\n"
            + "• Pays a Cardano network fee from your ADA\n"
            + "• Passes your \(cnight) cNIGHT through the transaction; it stays in your wallet\n\n\(cardano)"
    }

    private func load() async {
        if let lovelace = try? await model.cardanoRegistrationLovelace() { lockedLovelace = lovelace }
        guard model.blockfrostProjectId != nil else { return }
        do {
            status = try await model.cardanoStatus()
            failure = nil
        } catch {
            failure = error.localizedDescription
        }
    }

    private func update() async {
        guard let receiver else { return }
        do {
            submitted = try await model.cardanoUpdate(receiver: receiver.dustAddress)
            await load()
        } catch {
            model.error = error.localizedDescription
            await load()
        }
    }

    private func act(register: Bool) async {
        do {
            let target = register && receiver?.name != model.activeName ? receiver?.dustAddress : nil
            submitted = try await model.cardanoRegister(register, receiver: target)
            await load()
        } catch {
            model.error = error.localizedDescription
            // The chain may have moved since the status was read; show what it says now.
            await load()
        }
    }
}

/// Sends ADA and/or cNIGHT on Cardano, after a confirmation that states both amounts.
struct CardanoSendForm: View {
    @EnvironmentObject private var model: WalletModel
    let registered: Bool
    @Binding var sentHash: String?
    @State private var to = ""
    @State private var ada = ""
    @State private var cnight = ""
    @State private var confirming = false
    @State private var pickingContact = false

    var body: some View {
            Form {
                if model.cardanoNetwork == "mainnet" {
                    Section { Text(MainnetCaveat.short("Cardano mainnet")).font(.footnote).foregroundStyle(.orange) }
                }
                Section("To") {
                    HStack {
                        TextField(model.cardanoNetwork == "mainnet" ? "addr1…" : "addr_test1…", text: $to, axis: .vertical)
                            .font(.body.monospaced())
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        Button { pickingContact = true } label: { Image(systemName: "person.crop.circle") }
                            .accessibilityLabel("Choose a contact")
                    }
                }
                Section {
                    TextField("ADA", text: $ada).keyboardType(.decimalPad)
                    TextField("cNIGHT", text: $cnight).keyboardType(.decimalPad)
                } footer: {
                    Text(registered && !cnight.isEmpty
                         ? "This cNIGHT is registered for DUST. Sending it away reduces the DUST this account generates."
                         : "Sending cNIGHT carries the minimum ADA a Cardano output needs, even if ADA is left empty.")
                }
                if model.blockfrostProjectId == nil {
                    Section { Text("Add a Cardano Blockfrost project ID in Settings to send on Cardano.").foregroundStyle(.secondary) }
                }
                if let sentHash {
                    Section("Submitted") { Text(sentHash).font(.caption.monospaced()).textSelection(.enabled) }
                }
            }
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(model.busy ? "Sending…" : "Review") { confirming = true }
                        .disabled(to.isEmpty || (ada.isEmpty && cnight.isEmpty) || model.busy || amounts == nil
                                  || sentHash != nil || model.blockfrostProjectId == nil)
                }
            }
            .confirmationDialog("Send on Cardano?", isPresented: $confirming, titleVisibility: .visible) {
                Button("Send and pay fee") { Task { await send() } }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("\(summary)\nto \(to.prefix(24))…\n\nPays a Cardano network fee from your ADA.\nCardano \(model.cardanoNetwork) · \(model.active?.title ?? "")")
            }
            .sheet(isPresented: $pickingContact) { ContactPicker(cardano: true) { to = $0.address } }
    }

    /// Lovelace and cNIGHT base units, or nil if either field isn't a valid amount.
    private var amounts: (lovelace: String, cnight: String)? {
        guard let lovelace = Self.baseUnits(ada, decimals: Amount.adaDecimals),
              let cnightUnits = Self.baseUnits(cnight, decimals: Amount.nightDecimals) else { return nil }
        return (lovelace, cnightUnits)
    }

    private var summary: String {
        [ada.isEmpty ? nil : "\(ada) ADA", cnight.isEmpty ? nil : "\(cnight) cNIGHT"].compactMap { $0 }.joined(separator: " and ")
    }

    /// "1.5" with 6 decimals → "1500000"; empty → "0"; nil for anything else.
    static func baseUnits(_ text: String, decimals: Int) -> String? {
        let t = text.trimmingCharacters(in: .whitespaces)
        if t.isEmpty { return "0" }
        let parts = t.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count <= 2, parts.allSatisfy({ $0.allSatisfy(\.isNumber) }), let whole = parts.first else { return nil }
        let fraction = parts.count == 2 ? String(parts[1]) : ""
        guard fraction.count <= decimals, !(whole.isEmpty && fraction.isEmpty) else { return nil }
        let digits = (whole.isEmpty ? "0" : String(whole)) + fraction.padding(toLength: decimals, withPad: "0", startingAt: 0)
        let trimmed = digits.drop { $0 == "0" }
        return trimmed.isEmpty ? "0" : String(trimmed)
    }

    private func send() async {
        guard let amounts else { return }
        do {
            sentHash = try await model.cardanoSend(to: to.trimmingCharacters(in: .whitespacesAndNewlines), lovelace: amounts.lovelace, cnight: amounts.cnight)
            await model.refreshCardano()
        } catch {
            model.error = error.localizedDescription
        }
    }
}

/// Which Cardano account the Cardano screens and DApps use (the extension's account switcher).
struct CardanoAccountSection: View {
    @EnvironmentObject private var model: WalletModel

    var body: some View {
        Section {
            if let list = model.cardanoAccounts {
                Picker("Account", selection: Binding(get: { list.activeId }, set: { id in Task { await model.selectCardanoAccount(id) } })) {
                    ForEach(list.accounts) { a in Text(a.kind == "imported" ? "\(a.label) (imported)" : a.label).tag(a.id) }
                }
                NavigationLink { CardanoAccountsView() } label: { Text("Manage Cardano accounts") }
            } else {
                ProgressView()
            }
        } header: {
            Text("Cardano account")
        } footer: {
            Text("Each Cardano account has its own address and stake key, so its own DUST registration. DApps using Moth's Cardano connector see the account chosen here.")
        }
        .task(id: "\(model.activeName)/\(model.network)") { await model.loadCardanoAccounts() }
    }
}

struct CardanoAccountsView: View {
    @EnvironmentObject private var model: WalletModel
    @State private var adding = false
    @State private var importing = false
    @State private var label = ""
    @State private var renaming: CardanoAccountList.Account?
    @State private var removing: CardanoAccountList.Account?

    var body: some View {
        Form {
            Section {
                ForEach(model.cardanoAccounts?.accounts ?? []) { a in
                    HStack {
                        VStack(alignment: .leading) {
                            Text(a.label)
                            Text(a.kind == "imported" ? "Imported phrase" : "Account index \(a.accountIndex) of this wallet's phrase")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        if a.id == model.cardanoAccounts?.activeId { Image(systemName: "checkmark").foregroundStyle(Theme.accent) }
                    }
                    .contentShape(Rectangle())
                    .onTapGesture { Task { await model.selectCardanoAccount(a.id) } }
                    .swipeActions {
                        if a.id != "default" { Button("Remove", role: .destructive) { removing = a } }
                        Button("Rename") { label = a.label; renaming = a }
                    }
                }
            } footer: {
                Text("Swipe an account to rename or remove it.")
            }
            Section {
                Button { label = ""; adding = true } label: { Label("Add account", systemImage: "plus") }
                Button { importing = true } label: { Label("Import a Cardano recovery phrase", systemImage: "square.and.arrow.down") }
            } footer: {
                Text("Added accounts come from this wallet's recovery phrase, so it backs them up. An imported account has its own phrase: restoring this wallet does not restore it, so keep that phrase too.")
            }
        }
        .navigationTitle("Cardano accounts")
        .disabled(model.busy)
        .alert("Add Cardano account", isPresented: $adding) {
            TextField("Name (optional)", text: $label)
            Button("Add") { Task { await model.addCardanoAccount(label: label) } }
            Button("Cancel", role: .cancel) {}
        }
        .alert("Rename Cardano account", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Name", text: $label)
            Button("Save") { if let a = renaming { Task { await model.renameCardanoAccount(a.id, to: label) } } }
            Button("Cancel", role: .cancel) {}
        }
        .confirmationDialog("Remove \(removing?.label ?? "")?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), titleVisibility: .visible) {
            Button("Remove", role: .destructive) { if let a = removing { Task { await model.removeCardanoAccount(a.id) } } }
        } message: {
            Text(removing?.kind == "imported"
                 ? "Moth deletes its only copy of this account's phrase. Its funds stay on Cardano; you need that phrase to add it back."
                 : "Its funds stay on Cardano. Adding an account again derives the same keys.")
        }
        .sheet(isPresented: $importing) { CardanoImportView() }
    }
}

private struct CardanoImportView: View {
    @EnvironmentObject private var model: WalletModel
    @Environment(\.dismiss) private var dismiss
    @State private var phrase = ""
    @State private var label = ""

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name (optional)", text: $label)
                }
                Section {
                    TextEditor(text: $phrase)
                        .frame(minHeight: 140)
                        .font(.body.monospaced())
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .privacySensitive()
                } footer: {
                    Text("A Cardano-only account: it holds ADA and cNIGHT and can register for DUST, but has no Midnight balance. Its phrase is stored encrypted under this wallet's key.")
                }
            }
            .navigationTitle("Import Cardano account")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Import") {
                        Task {
                            await model.importCardanoAccount(phrase: phrase, label: label)
                            if model.error == nil { dismiss() }
                        }
                    }
                    .disabled(phrase.split(whereSeparator: \.isWhitespace).count < 12 || model.busy)
                }
            }
        }
    }
}
