import CoreImage.CIFilterBuiltins
import SwiftUI
import UniformTypeIdentifiers

/// The unlocked app: wallet, activity, DApp browser and settings, with DApp approvals on top.
struct HomeView: View {
    @EnvironmentObject private var model: WalletModel

    var body: some View {
        TabView {
            WalletTab().tabItem { Label("Wallet", systemImage: "wallet.bifold") }
            ActivityView().tabItem { Label("Activity", systemImage: "clock") }
            BrowserView().tabItem { Label("Browser", systemImage: "globe") }
            SettingsView().tabItem { Label("Settings", systemImage: "gearshape") }
        }
        .sheet(item: Binding(get: { model.approvals.first }, set: { _ in })) { request in
            ApprovalView(request: request).interactiveDismissDisabled()
        }
    }
}

private struct WalletTab: View {
    @EnvironmentObject private var model: WalletModel
    @State private var sheet: Sheet?
    @State private var naming: String?
    @State private var tokenName = ""
    /// Bumped when a token is renamed, so rows read the new name.
    @State private var namesVersion = 0

    enum Sheet: Identifiable {
        case receive
        /// Send, opened on a chain and, from a balance row, on that asset.
        case send(chain: String, kind: Transfer.Kind = .unshielded, token: String? = nil)

        var id: String {
            switch self {
            case .receive: "receive"
            case let .send(chain, kind, token): "send-\(chain)-\(kind.rawValue)-\(token ?? "")"
            }
        }
    }

    var body: some View {
        NavigationStack {
            List {
                if valueBearingNetworks.contains(model.network) {
                    Section { MainnetBanner(network: model.network) }
                }
                Section {
                    SyncStatus()
                } header: {
                    Text("\(model.active?.title ?? "") · \(model.network)")
                }
                Section("Balances") {
                    if let b = model.balances, let night = model.addresses?.nightTokenId {
                        Button { sheet = .send(chain: "midnight", kind: .unshielded, token: night) } label: {
                            BalanceRow(name: "NIGHT", detail: "unshielded",
                                       amount: Amount.format(b.unshielded[night] ?? "0", decimals: Amount.nightDecimals, places: 6))
                        }
                        .buttonStyle(BalanceButtonStyle())
                        ForEach(b.unshielded.keys.filter { $0 != night }.sorted(), id: \.self) { id in
                            Button { sheet = .send(chain: "midnight", kind: .unshielded, token: id) } label: {
                                BalanceRow(name: Token.label(id), detail: "unshielded token", amount: b.unshielded[id] ?? "0")
                            }
                            .buttonStyle(BalanceButtonStyle())
                            .contextMenu { tokenActions(id) }
                        }
                        ForEach(b.shielded.keys.sorted(), id: \.self) { id in
                            Button { sheet = .send(chain: "midnight", kind: .shielded, token: id) } label: {
                                BalanceRow(name: id == night ? "NIGHT" : Token.label(id), detail: "shielded",
                                           amount: id == night ? Amount.format(b.shielded[id] ?? "0", decimals: Amount.nightDecimals, places: 6) : b.shielded[id] ?? "0")
                            }
                            .buttonStyle(BalanceButtonStyle())
                            .contextMenu { if id != night { tokenActions(id) } }
                        }
                        if let cardano = model.cardano {
                            Button { sheet = .send(chain: "cardano") } label: {
                                BalanceRow(name: "cNIGHT", detail: cardano.registered ? "Cardano · generating DUST" : "Cardano",
                                           amount: Amount.format(cardano.cnight, decimals: Amount.nightDecimals, places: 6))
                            }
                            .buttonStyle(BalanceButtonStyle())
                            Button { sheet = .send(chain: "cardano") } label: {
                                BalanceRow(name: "ADA", detail: "Cardano",
                                           amount: Amount.format(cardano.lovelace, decimals: Amount.adaDecimals, places: 6))
                            }
                            .buttonStyle(BalanceButtonStyle())
                        } else if let problem = model.cardanoProblem {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("cNIGHT · ADA").font(.headline)
                                Text(problem).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    } else {
                        Text("Waiting for the first sync update…").foregroundStyle(.secondary)
                    }
                }
                if let b = model.balances {
                    Section {
                        DustSummary(balances: b)
                    } header: {
                        Text("DUST")
                    } footer: {
                        Text("DUST pays Midnight transaction fees. It is generated by registered NIGHT and cNIGHT and can't be sent.")
                    }
                }
                Section {
                    Button { sheet = .receive } label: { Label("Receive", systemImage: "arrow.down.circle") }
                    Button { sheet = .send(chain: "midnight") } label: { Label("Send", systemImage: "arrow.up.circle") }
                    NavigationLink { DustView() } label: { Label("Generate DUST from NIGHT", systemImage: "sparkles") }
                    NavigationLink { CardanoView() } label: { Label("Generate DUST from cNIGHT", systemImage: "link") }
                }
            }
            .navigationTitle("Moth")
            .refreshable { await model.refreshCardano() }
            .task(id: "\(model.activeName)/\(model.network)/\(model.blockfrostProjectId != nil)") { await model.refreshCardano() }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { Task { await model.lock() } } label: { Image(systemName: "lock") }
                        .accessibilityLabel("Lock")
                }
            }
            .sheet(item: $sheet) { sheet in
                switch sheet {
                case .receive: ReceiveView()
                case let .send(chain, kind, token): SendView(chain: chain, kind: kind, token: token)
                }
            }
            .alert("Token name", isPresented: Binding(get: { naming != nil }, set: { if !$0 { naming = nil } })) {
                TextField("Name", text: $tokenName)
                Button("Save") { if let id = naming { Token.setName(tokenName, for: id); namesVersion += 1 } }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Shown instead of the token id on this phone. Leave it empty to show the id.")
            }
            .id(namesVersion)
        }
    }

    @ViewBuilder private func tokenActions(_ id: String) -> some View {
        Button { tokenName = Token.names[id] ?? ""; naming = id } label: { Label("Name this token", systemImage: "pencil") }
        Button { Clipboard.copy(id) } label: { Label("Copy token id", systemImage: "doc.on.doc") }
    }
}

enum Clipboard {
    /// Copies to this device only (no Universal Clipboard), cleared after two minutes.
    static func copy(_ text: String) {
        UIPasteboard.general.setItems([[UTType.plainText.identifier: text]],
                                      options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(120)])
    }
}

enum Token {
    private static let namesKey = "tokenNames"

    /// Names the user gave tokens on this phone, by token id (the extension keeps the same map).
    static var names: [String: String] { UserDefaults.standard.dictionary(forKey: namesKey) as? [String: String] ?? [:] }

    /// Tokens other than NIGHT have no registry yet: the user's name for one, else a short id.
    static func label(_ id: String) -> String { names[id] ?? "\(id.prefix(8))…" }

    /// Sets (or, when empty, clears) a token's name.
    static func setName(_ name: String, for id: String) {
        var all = names
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        all[id] = trimmed.isEmpty ? nil : String(trimmed.prefix(32))
        UserDefaults.standard.set(all, forKey: namesKey)
    }
}

private struct SyncStatus: View {
    @EnvironmentObject private var model: WalletModel

    var body: some View {
        HStack(spacing: 12) {
            if model.balances?.synced == true {
                Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.accent)
            } else {
                ProgressView()
            }
            VStack(alignment: .leading, spacing: 4) {
                // The progress line names each sub-wallet, so let it wrap rather than truncate.
                Text(model.status.isEmpty ? "Syncing…" : model.status).font(.subheadline)
                    .lineLimit(4).fixedSize(horizontal: false, vertical: true)
                if let b = model.balances, !b.synced {
                    if let p = b.progress {
                        HStack {
                            ProgressView(value: p).tint(Theme.accent)
                            Text("\(Int((p * 100).rounded()))%").font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                        }
                    }
                    if let eta = b.etaSeconds, eta > 0 {
                        Text("About \(Self.duration(eta)) left").font(.caption).foregroundStyle(.secondary)
                    }
                    DisclosureGroup("Details") {
                        part("Shielded", b.fraction(\.shielded, synced: \.shielded))
                        part("Unshielded", b.fraction(\.unshielded, synced: \.unshielded))
                        part("DUST", b.fraction(\.dust, synced: \.dust))
                    }
                    .font(.caption)
                }
                if let relay = model.relay, relay.status == "unreachable" {
                    RelayBanner(relay: relay)
                }
            }
        }
    }

    private func part(_ name: String, _ fraction: Double?) -> some View {
        HStack {
            Text(name).frame(width: 80, alignment: .leading)
            ProgressView(value: fraction ?? 0).tint(Theme.accent)
            Text(fraction.map { "\(Int(($0 * 100).rounded()))%" } ?? "—").monospacedDigit().frame(width: 40, alignment: .trailing)
        }
    }

    static func duration(_ seconds: Double) -> String {
        let f = DateComponentsFormatter()
        f.allowedUnits = seconds >= 3600 ? [.hour, .minute] : seconds >= 60 ? [.minute] : [.second]
        f.unitsStyle = .short
        return f.string(from: seconds) ?? "\(Int(seconds))s"
    }
}

/// The node can't be reached: balances still update, but sending can't (extension relay-status).
private struct RelayBanner: View {
    @EnvironmentObject private var model: WalletModel
    let relay: RelayState

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Label(relay.reason == "forbidden" ? "The node refused the connection" : "Can’t reach the node",
                  systemImage: "exclamationmark.triangle.fill")
                .font(.subheadline.weight(.semibold)).foregroundStyle(.orange)
            Text(relay.reason == "forbidden"
                 ? "This endpoint is rejecting this wallet. Sending is unavailable; balances are unaffected."
                 : "Balances are up to date, but sending is unavailable until the connection returns.")
                .font(.caption)
            Text(detail).font(.caption2).foregroundStyle(.secondary)
            Button("Retry now") { Task { await model.retryRelay() } }
                .font(.caption).disabled(model.busy)
        }
        .padding(.top, 4)
    }

    private var detail: String {
        var parts = [relay.httpStatus.map { "HTTP \($0)" } ?? "No response",
                     relay.attempts == 1 ? "1 attempt" : "\(relay.attempts) attempts"]
        if let next = relay.nextRetryAt {
            let seconds = Int((next / 1000 - Date().timeIntervalSince1970).rounded())
            parts.append(seconds > 0 ? "next retry in \(seconds)s" : "retrying now")
        }
        return parts.joined(separator: " · ")
    }
}

private struct BalanceRow: View {
    let name: String
    let detail: String
    let amount: String

    var body: some View {
        HStack {
            VStack(alignment: .leading) {
                Text(name).font(.headline).foregroundStyle(.primary)
                Text(detail).font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            Text(amount).font(.body.monospacedDigit()).foregroundStyle(.primary)
            Image(systemName: "arrow.up.right").font(.caption).foregroundStyle(.tertiary)
        }
        .contentShape(Rectangle())
    }
}

/// Balance rows open Send but read as rows, not links.
private struct BalanceButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.5 : 1)
    }
}

/// DUST balance against its capacity, and what generates it.
private struct DustSummary: View {
    let balances: Balances

    var body: some View {
        let generation = balances.dustGeneration
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("DUST").font(.headline)
                Spacer()
                Text(Amount.format(balances.dust, decimals: Amount.dustDecimals, places: 6)).font(.body.monospacedDigit())
            }
            if let g = generation, g.registered, let limit = Double(g.limit), limit > 0 {
                ProgressView(value: min(1, (Double(balances.dust) ?? 0) / limit)).tint(Theme.accent)
                    .accessibilityLabel("DUST capacity used")
                detail("Max capacity", Amount.format(g.limit, decimals: Amount.dustDecimals, places: 3) + " DUST")
                detail("Generating", Amount.format(g.ratePerDay, decimals: Amount.dustDecimals, places: 3) + " DUST a day")
                if let fill = g.fillTime, fill > Date().timeIntervalSince1970, (Double(balances.dust) ?? 0) < limit {
                    HStack {
                        Text("Full").foregroundStyle(.secondary)
                        Spacer()
                        Text(Date(timeIntervalSince1970: fill), style: .relative)
                    }
                    .font(.caption)
                }
                detail("Backed by this account", Amount.format(g.registeredNight, decimals: Amount.nightDecimals, places: 2) + " NIGHT")
                if let others = backingFromElsewhere(g), others != "0" {
                    detail("Backed by cNIGHT or other accounts", Amount.format(others, decimals: Amount.nightDecimals, places: 2) + " NIGHT")
                }
            } else {
                Text("Not generating. Register NIGHT or cNIGHT below to generate DUST.").font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    private func detail(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label).foregroundStyle(.secondary)
            Spacer()
            Text(value).monospacedDigit()
        }
        .font(.caption)
    }

    /// NIGHT-equivalent backing beyond this account's own registered NIGHT, in STAR.
    private func backingFromElsewhere(_ g: Balances.DustGeneration) -> String? {
        guard let designated = Decimal(string: g.designated), let own = Decimal(string: g.registeredNight), designated > own else { return nil }
        return NSDecimalNumber(decimal: designated - own).stringValue
    }
}

struct ReceiveView: View {
    @EnvironmentObject private var model: WalletModel
    @Environment(\.dismiss) private var dismiss
    @State private var kind = "unshielded"
    @State private var cardanoAddress: String?
    @State private var cardanoError: String?

    var body: some View {
        NavigationStack {
            VStack(spacing: 20) {
                Picker("Address", selection: $kind) {
                    Text("Unshielded").tag("unshielded")
                    Text("Shielded").tag("shielded")
                    Text("DUST").tag("dust")
                    Text("Cardano").tag("cardano")
                }
                .pickerStyle(.segmented)
                if kind == "dust" {
                    Text("Give this to someone registering NIGHT or cNIGHT, so its DUST is generated for this account.")
                        .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
                }
                if kind == "cardano" {
                    Text("Receives ADA and cNIGHT on Cardano \(model.cardanoNetwork), from the same recovery phrase.")
                        .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
                    if let cardanoError {
                        Text(cardanoError).font(.footnote).foregroundStyle(.orange).multilineTextAlignment(.center)
                    }
                }
                if let address {
                    QRCode(text: address).frame(width: 240, height: 240)
                    Text(address).font(.caption.monospaced()).textSelection(.enabled).multilineTextAlignment(.center)
                    Button { Clipboard.copy(address) } label: { Label("Copy address", systemImage: "doc.on.doc") }
                        .buttonStyle(PrimaryButton())
                }
                Spacer()
            }
            .padding(24)
            .task(id: kind) {
                guard kind == "cardano", cardanoAddress == nil else { return }
                do {
                    cardanoAddress = try await model.cardanoAddress()
                } catch {
                    cardanoError = error.localizedDescription
                }
            }
            .navigationTitle("Receive")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }

    private var address: String? {
        switch kind {
        case "shielded": model.addresses?.shielded
        case "dust": model.addresses?.dust
        case "cardano": cardanoAddress
        default: model.addresses?.unshielded
        }
    }
}

private struct QRCode: View {
    let text: String

    var body: some View {
        if let image {
            Image(uiImage: image).interpolation(.none).resizable().scaledToFit()
        }
    }

    private var image: UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 8, y: 8)),
              let cg = CIContext().createCGImage(output, from: output.extent) else { return nil }
        return UIImage(cgImage: cg)
    }
}

/// One recipient in a send: what, how much, to whom.
private struct SendLine: Identifiable, Equatable {
    let id = UUID()
    var kind = Transfer.Kind.unshielded
    var token: String?
    var to = ""
    var amount = ""
}

struct SendView: View {
    @EnvironmentObject private var model: WalletModel
    @Environment(\.dismiss) private var dismiss
    @State private var chain: String
    @State private var lines: [SendLine]

    init(chain: String = "midnight", kind: Transfer.Kind = .unshielded, token: String? = nil) {
        _chain = State(initialValue: chain)
        _lines = State(initialValue: [SendLine(kind: kind, token: token)])
    }
    @State private var fee: String?
    @State private var sentHash: String?
    @State private var pickingContactFor: UUID?

    var body: some View {
        NavigationStack {
            Group {
                if chain == "cardano" {
                    CardanoSendForm(registered: model.cardano?.registered == true, sentHash: $sentHash)
                } else {
                    midnightForm
                }
            }
            .safeAreaInset(edge: .top) {
                Picker("Network", selection: $chain) {
                    Text("Midnight").tag("midnight")
                    Text("Cardano").tag("cardano")
                }
                .pickerStyle(.segmented)
                .padding(.horizontal)
                .padding(.vertical, 8)
                .background(.bar)
                .disabled(sentHash != nil)
            }
            .navigationTitle("Send")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(sentHash == nil ? "Cancel" : "Done") { dismiss() } }
            }
        }
    }

    private var midnightForm: some View {
            Form {
                if valueBearingNetworks.contains(model.network) {
                    Section { Text(MainnetCaveat.short(model.network)).font(.footnote).foregroundStyle(.orange) }
                }
                if model.balances?.synced != true {
                    Section { Text("Waiting for Midnight to finish syncing.").foregroundStyle(.secondary) }
                }
                ForEach($lines) { $line in
                    Section {
                        Picker("Kind", selection: $line.kind) {
                            Text("Unshielded").tag(Transfer.Kind.unshielded)
                            Text("Shielded").tag(Transfer.Kind.shielded)
                        }
                        .pickerStyle(.segmented)
                        let held = tokens(line.kind)
                        if held.isEmpty {
                            Text("No \(line.kind.rawValue) tokens held.").foregroundStyle(.secondary)
                        } else {
                            Picker("Token", selection: $line.token) {
                                ForEach(held, id: \.self) { id in
                                    Text("\(name(id)) — \(heldAmount(id, line.kind))").tag(Optional(id))
                                }
                            }
                        }
                        HStack {
                            TextField(line.kind == .unshielded ? "mn_addr…" : "mn_shield-addr…", text: $line.to, axis: .vertical)
                                .font(.body.monospaced())
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                            Button { pickingContactFor = line.id } label: { Image(systemName: "person.crop.circle") }
                                .accessibilityLabel("Choose a contact")
                        }
                        TextField(isNight(line) ? "Amount in NIGHT" : "Amount in base units", text: $line.amount)
                            .keyboardType(isNight(line) ? .decimalPad : .numberPad)
                    } header: {
                        HStack {
                            Text(lines.count > 1 ? "Recipient \((lines.firstIndex(of: line) ?? 0) + 1)" : "Recipient")
                            Spacer()
                            if lines.count > 1 {
                                Button("Remove", role: .destructive) { lines.removeAll { $0.id == line.id } }
                                    .font(.caption)
                            }
                        }
                    }
                    .onAppear { if line.token == nil { line.token = tokens(line.kind).first } }
                    .onChange(of: line.kind) { line.token = tokens(line.kind).first }
                }
                Section {
                    Button { lines.append(SendLine(token: tokens(.unshielded).first)) } label: { Label("Add recipient", systemImage: "plus") }
                } footer: {
                    if let fee {
                        Text("Fee for the whole transaction: \(Amount.format(fee, decimals: Amount.dustDecimals, places: 6)) DUST")
                    } else if lines.count > 1 {
                        Text("All recipients are paid in one transaction, with one fee.")
                    }
                }
                if let sentHash {
                    Section("Submitted") { Text(sentHash).font(.caption.monospaced()).textSelection(.enabled) }
                }
            }
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(model.busy ? "Working…" : fee == nil ? "Review" : "Send") { Task { await send() } }
                        .disabled(!ready || model.busy || sentHash != nil || model.balances?.synced != true)
                }
            }
            .onChange(of: lines) { fee = nil }
            .sheet(item: Binding(get: { pickingContactFor.map { PickTarget(id: $0) } }, set: { pickingContactFor = $0?.id })) { target in
                ContactPicker { contact in
                    if let index = lines.firstIndex(where: { $0.id == target.id }) {
                        lines[index].to = contact.address
                        if contact.kind == "shielded" { lines[index].kind = .shielded }
                        if contact.kind == "unshielded" { lines[index].kind = .unshielded }
                    }
                }
            }
    }

    private struct PickTarget: Identifiable { let id: UUID }

    private var ready: Bool {
        !lines.isEmpty && lines.allSatisfy { $0.token != nil && !$0.to.trimmingCharacters(in: .whitespaces).isEmpty && !$0.amount.isEmpty }
    }

    /// Tokens held of a kind, NIGHT first.
    private func tokens(_ kind: Transfer.Kind) -> [String] {
        let held = (kind == .unshielded ? model.balances?.unshielded : model.balances?.shielded) ?? [:]
        let night = model.addresses?.nightTokenId
        return held.keys.sorted { ($0 == night ? 0 : 1, $0) < ($1 == night ? 0 : 1, $1) }
    }

    private func isNight(_ line: SendLine) -> Bool { line.token != nil && line.token == model.addresses?.nightTokenId }

    private func name(_ id: String) -> String { id == model.addresses?.nightTokenId ? "NIGHT" : Token.label(id) }

    private func heldAmount(_ id: String, _ kind: Transfer.Kind) -> String {
        let base = (kind == .unshielded ? model.balances?.unshielded[id] : model.balances?.shielded[id]) ?? "0"
        return id == model.addresses?.nightTokenId ? Amount.format(base, decimals: Amount.nightDecimals, places: 6) : base
    }

    private func send() async {
        do {
            var transfers: [Transfer] = []
            for line in lines {
                guard let token = line.token else { return }
                let base = try await model.baseUnits(line.amount, tokenId: token)
                transfers.append(Transfer(kind: line.kind, tokenId: token, amount: base, to: line.to.trimmingCharacters(in: .whitespacesAndNewlines)))
            }
            // The first tap shows the fee; the second sends.
            guard fee != nil else {
                fee = try await model.estimateFee(transfers)
                return
            }
            sentHash = try await model.send(transfers)
        } catch {
            model.error = error.localizedDescription
        }
    }
}
