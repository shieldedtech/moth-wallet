import SwiftUI
import WebKit

/// An in-app browser whose pages see Moth as `window.midnight.moth`.
struct BrowserView: View {
    @EnvironmentObject private var model: WalletModel
    @StateObject private var browser = DAppBrowser()
    @StateObject private var library = BrowserLibrary()
    @State private var address = ""
    /// The start page covers the web view: at launch with no home page, and after the home
    /// button when home is the start page.
    @State private var showingStart = true
    @State private var started = false
    @FocusState private var editingAddress: Bool

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                HStack {
                    TextField("DApp address", text: $address)
                        .textFieldStyle(.roundedBorder)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($editingAddress)
                        .onSubmit { go(address) }
                    if browser.isLoading {
                        Button { browser.webView.stopLoading() } label: { Image(systemName: "xmark") }
                            .accessibilityLabel("Stop")
                    } else {
                        Button { browser.webView.reload() } label: { Image(systemName: "arrow.clockwise") }
                            .accessibilityLabel("Reload")
                            .disabled(showingStart)
                    }
                    pageMenu
                }
                .padding(8)
                if browser.isLoading {
                    ProgressView(value: browser.progress).tint(Theme.accent)
                }
                if let refusal = browser.refusal {
                    Text(refusal).font(.footnote).foregroundStyle(.orange).padding(.horizontal)
                }
                ZStack {
                    DAppWebView(browser: browser)
                    if showingStart {
                        BrowserStartPage(library: library) { go($0) }
                    }
                }
            }
            .navigationTitle(showingStart ? "Browser" : (browser.title.isEmpty ? "Browser" : browser.title))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItemGroup(placement: .bottomBar) {
                    Button { showingStart = false; browser.webView.goBack() } label: { Image(systemName: "chevron.backward") }
                        .disabled(!browser.canGoBack)
                        .accessibilityLabel("Back")
                    Spacer()
                    Button { showingStart = false; browser.webView.goForward() } label: { Image(systemName: "chevron.forward") }
                        .disabled(!browser.canGoForward)
                        .accessibilityLabel("Forward")
                    Spacer()
                    Button { goHome() } label: { Image(systemName: "house") }
                        .accessibilityLabel("Home")
                    Spacer()
                    Button { library.toggleBookmark(title: browser.title, url: browser.url) } label: {
                        Image(systemName: library.isBookmarked(browser.url) ? "star.fill" : "star")
                    }
                    .disabled(showingStart || browser.url.isEmpty)
                    .accessibilityLabel(library.isBookmarked(browser.url) ? "Remove bookmark" : "Bookmark")
                    Spacer()
                    if let url = URL(string: browser.url), !showingStart {
                        ShareLink(item: url) { Image(systemName: "square.and.arrow.up") }
                    } else {
                        Image(systemName: "square.and.arrow.up").foregroundStyle(.tertiary)
                    }
                }
            }
            .onAppear {
                browser.model = model
                browser.onVisit = { [weak library] title, url in library?.recordVisit(title: title, url: url) }
                // Open the home page once, when the browser first appears.
                if !started {
                    started = true
                    if !library.homePage.isEmpty { go(library.homePage) }
                }
            }
            .onChange(of: browser.url) { if !editingAddress { address = browser.url } }
            .onChange(of: showingStart) { if showingStart && !editingAddress { address = "" } }
        }
    }

    private var pageMenu: some View {
        Menu {
            if !showingStart, !browser.url.isEmpty {
                Button { library.setHomePage(browser.url) } label: { Label("Set this page as home", systemImage: "house") }
            }
            Button { library.setHomePage("") } label: { Label("Use start page as home", systemImage: "list.star") }
                .disabled(library.homePage.isEmpty)
            Button { showingStart = true } label: { Label("Bookmarks and recent", systemImage: "book") }
            if !library.recents.isEmpty {
                Button(role: .destructive) { library.clearRecents() } label: { Label("Clear recent sites", systemImage: "clock.arrow.circlepath") }
            }
        } label: {
            Image(systemName: "ellipsis.circle")
        }
        .accessibilityLabel("Browser options")
    }

    private func go(_ text: String) {
        editingAddress = false
        if browser.open(text) { showingStart = false }
    }

    private func goHome() {
        if library.homePage.isEmpty {
            showingStart = true
        } else {
            go(library.homePage)
        }
    }
}

@MainActor
final class DAppBrowser: NSObject, ObservableObject {
    let webView: WKWebView
    weak var model: WalletModel?
    @Published var url = ""
    @Published var title = ""
    @Published var canGoBack = false
    @Published var canGoForward = false
    @Published var refusal: String?
    @Published var isLoading = false
    @Published var progress = 0.0
    /// Called with each finished main-frame page's title and address, for recent sites.
    var onVisit: ((String, String) -> Void)?
    private var observations: [NSKeyValueObservation] = []

    override init() {
        let config = WKWebViewConfiguration()
        // DApp storage lives apart from the engine's, which holds the encrypted keystore.
        config.websiteDataStore = WKWebsiteDataStore(forIdentifier: UUID(uuidString: "6D07C0DE-0000-4000-8000-00000000DA99")!)
        if let source = try? String(contentsOf: Bundle.main.resourceURL!.appendingPathComponent("engine/inject.js"), encoding: .utf8) {
            config.userContentController.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .page))
        }
        webView = WKWebView(frame: .zero, configuration: config)
        webView.accessibilityIdentifier = "dapp"
        super.init()
        config.userContentController.addScriptMessageHandler(ConnectorHandler(self), contentWorld: .page, name: "mothConnector")
        webView.navigationDelegate = self
        #if DEBUG
        webView.isInspectable = true
        #endif
        observations = [
            webView.observe(\.url) { [weak self] web, _ in MainActor.assumeIsolated { self?.url = web.url?.absoluteString ?? "" } },
            webView.observe(\.title) { [weak self] web, _ in MainActor.assumeIsolated { self?.title = web.title ?? "" } },
            webView.observe(\.canGoBack) { [weak self] web, _ in MainActor.assumeIsolated { self?.canGoBack = web.canGoBack } },
            webView.observe(\.canGoForward) { [weak self] web, _ in MainActor.assumeIsolated { self?.canGoForward = web.canGoForward } },
            webView.observe(\.isLoading) { [weak self] web, _ in MainActor.assumeIsolated { self?.isLoading = web.isLoading } },
            webView.observe(\.estimatedProgress) { [weak self] web, _ in MainActor.assumeIsolated { self?.progress = web.estimatedProgress } },
        ]
    }

    /// Loads `text` as an address; false if it is not one Moth will open.
    @discardableResult
    func open(_ text: String) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty else { return false }
        let candidate = trimmed.contains("://") ? trimmed : "https://\(trimmed)"
        guard let url = URL(string: candidate) else {
            refusal = "That isn't a web address."
            return false
        }
        refusal = Self.refusal(for: url)
        guard refusal == nil else { return false }
        webView.load(URLRequest(url: url))
        return true
    }

    /// Why a page may not talk to Moth, or nil if it may.
    static func refusal(for url: URL) -> String? {
        guard let host = url.host else { return "That address has no host." }
        let local = host == "localhost" || host == "127.0.0.1"
        if url.scheme == "https" { return nil }
        if url.scheme == "http" && local { return nil }
        return "DApps must be served over https (or http on localhost for development)."
    }

    /// The origin a connector call is attributed to, from WebKit's own record of the frame.
    static func origin(of frame: WKFrameInfo) -> String? {
        let o = frame.securityOrigin
        guard frame.isMainFrame, !o.host.isEmpty else { return nil }
        let defaultPort = (o.protocol == "https" && o.port == 443) || (o.protocol == "http" && o.port == 80)
        return o.port == 0 || defaultPort ? "\(o.protocol)://\(o.host)" : "\(o.protocol)://\(o.host):\(o.port)"
    }
}

extension DAppBrowser: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard action.targetFrame?.isMainFrame != false, let url = action.request.url else { return .allow }
        if url.scheme == "about" { return .allow }
        if let reason = Self.refusal(for: url) {
            refusal = reason
            return .cancel
        }
        refusal = nil
        return .allow
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let url = webView.url?.absoluteString else { return }
        onVisit?(webView.title ?? "", url)
    }
}

/// Receives `window.webkit.messageHandlers.mothConnector.postMessage(...)` and replies with
/// the engine's answer. The page's own claims about its origin are never used.
private final class ConnectorHandler: NSObject, WKScriptMessageHandlerWithReply {
    weak var browser: DAppBrowser?
    init(_ browser: DAppBrowser) { self.browser = browser }

    @MainActor
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard let origin = DAppBrowser.origin(of: message.frameInfo),
              let url = URL(string: origin), DAppBrowser.refusal(for: url) == nil else {
            return (WalletModel.connectorFailure("PermissionRejected", "This page cannot use Moth."), nil)
        }
        guard let body = message.body as? [String: Any], let method = body["method"] as? String,
              let paramsJson = body["paramsJson"] as? String, let model = browser?.model else {
            return (WalletModel.connectorFailure("InvalidRequest", "Malformed request"), nil)
        }
        return (await model.connectorRequest(origin: origin, method: method, paramsJson: paramsJson), nil)
    }
}

private struct DAppWebView: UIViewRepresentable {
    let browser: DAppBrowser
    func makeUIView(context: Context) -> WKWebView { browser.webView }
    func updateUIView(_ view: WKWebView, context: Context) {}
}
