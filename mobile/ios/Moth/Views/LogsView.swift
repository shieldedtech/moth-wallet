import SwiftUI

struct LogsView: View {
    @EnvironmentObject private var model: WalletModel
    @State private var text = ""

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                Text(text.isEmpty ? "No log entries yet." : text)
                    .font(.caption.monospaced())
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding()
                Color.clear.frame(height: 1).id("end")
            }
            .onAppear {
                text = DebugLog.read()
                proxy.scrollTo("end")
            }
        }
        .navigationTitle("Logs")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { text = DebugLog.read() }
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                NavigationLink { DiagnosticsView() } label: { Image(systemName: "stethoscope") }
                    .accessibilityLabel("Diagnostics")
                ShareLink(item: DebugLog.url) { Image(systemName: "square.and.arrow.up") }
                    .accessibilityLabel("Share logs")
                Button("Clear", role: .destructive) {
                    DebugLog.clear()
                    text = ""
                }
            }
        }
    }
}

/// The extension's debug page: what Moth is talking to and how often, for reports.
struct DiagnosticsView: View {
    @EnvironmentObject private var model: WalletModel
    @State private var stats = ""
    @State private var endpoints: Endpoints?

    var body: some View {
        List {
            Section("Environment") {
                LabeledContent("Moth", value: "\(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?") (\(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"))")
                LabeledContent("iOS", value: UIDevice.current.systemVersion)
                LabeledContent("Network", value: model.network)
                LabeledContent("Synced", value: model.balances.map { $0.synced ? "yes" : "no" } ?? "—")
                if let endpoints {
                    LabeledContent("Node", value: endpoints.nodeUrl).font(.caption)
                    LabeledContent("Indexer", value: endpoints.indexerUrl).font(.caption)
                }
                LabeledContent("Prover", value: "built in")
            }
            Section {
                Text(stats.isEmpty ? "No requests recorded." : stats)
                    .font(.caption2.monospaced())
                    .textSelection(.enabled)
            } header: {
                Text("Requests by host")
            } footer: {
                Text("Counts the wallet engine's requests to the node and indexer, and its recent failures. Nothing here leaves the phone unless you share it.")
            }
        }
        .navigationTitle("Diagnostics")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                ShareLink(item: report) { Image(systemName: "square.and.arrow.up") }
                    .accessibilityLabel("Share diagnostics")
                Button("Reset") { Task { await model.resetRequestStats(); await load() } }
            }
        }
    }

    private var report: String {
        "network \(model.network)\nnode \(endpoints?.nodeUrl ?? "?")\nindexer \(endpoints?.indexerUrl ?? "?")\n\n\(stats)"
    }

    private func load() async {
        endpoints = try? await model.endpoints()
        stats = (try? await model.requestStats()) ?? ""
    }
}
