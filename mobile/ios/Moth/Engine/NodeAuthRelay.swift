import Foundation
import Network

/// Adds the node auth header to the engine's node traffic (the extension's node-auth-header.ts).
///
/// The engine reaches the node over a WebSocket and over HTTP JSON-RPC, and a web page can set
/// headers on neither: `new WebSocket(url)` takes none, and the extension adds the header with a
/// declarativeNetRequest rule that WKWebView has no equivalent of. So when a network has a header,
/// the engine dials this loopback relay instead. For each connection the relay rewrites the first
/// request's head (Host set to the node, the auth header added), opens TLS to the node, and then
/// copies bytes both ways, so WebSocket frames pass through untouched.
///
/// The credential goes to the node host only. A route's path starts with a random token made at
/// launch, so another page or app that finds the port cannot use the credential, and DApps are
/// given the real node URL (host.ts `publicNodeUrl`), never the relay's.
final class NodeAuthRelay: @unchecked Sendable {
    static let shared = NodeAuthRelay()

    struct Header: Codable, Equatable {
        let name: String
        let value: String
    }

    private struct Route {
        let upstream: URL
        let header: Header
    }

    /// Everything below is read and written on `queue`.
    private let queue = DispatchQueue(label: "moth.node-auth-relay")
    private var listener: NWListener?
    /// The port the system gave the listener; it changes when the listener is restarted.
    private var port: UInt16?
    private var routes: [String: Route] = [:]
    /// One stable token per network for this launch, so re-registering keeps the engine's URL.
    private var tokens: [String: String] = [:]

    /// Called on the main queue when a listener that was running stops, e.g. after iOS reclaims
    /// its socket while the app is suspended. Routes handed out before then point at a dead port.
    var onStopped: (() -> Void)?

    /// The longest request head accepted; a node request's head is a few hundred bytes.
    private static let maxHead = 32 * 1024
    /// How long a client may take to send its request head.
    private static let headTimeout: TimeInterval = 15

    var isRunning: Bool { queue.sync { listener != nil } }

    /// Starts listening on a loopback port the system chooses, and waits (up to 3 s) until it is
    /// bound. Blocks the calling thread, so call it off the main actor.
    func start() throws {
        if isRunning { return }
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        let listener = try NWListener(using: parameters)
        listener.newConnectionHandler = { [weak self] connection in self?.accept(connection) }
        // Wait for the port: a route handed out for a listener that never bound would send the
        // engine to a dead (or someone else's) port.
        let settled = DispatchSemaphore(value: 0)
        var failure: Error?
        var ready = false
        listener.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            switch state {
            case .ready:
                ready = true
                if self.listener === listener { self.port = listener.port?.rawValue }
                settled.signal()
            case .failed(let error):
                DebugLog.write("node relay failed: \(error.localizedDescription)")
                listener.cancel()
                if !ready { failure = error; settled.signal(); return }
                self.stopped(listener)
            case .cancelled:
                if ready { self.stopped(listener) }
            default:
                break
            }
        }
        queue.sync { self.listener = listener }
        listener.start(queue: queue)
        if settled.wait(timeout: .now() + 3) == .timedOut {
            failure = failure ?? NWError.posix(.ETIMEDOUT)
        }
        if let failure {
            listener.cancel()
            queue.sync { if self.listener === listener { self.listener = nil; self.port = nil } }
            throw failure
        }
    }

    /// On `queue`: forgets a listener that stopped after it was ready, and says so.
    private func stopped(_ listener: NWListener) {
        guard self.listener === listener else { return }
        self.listener = nil
        port = nil
        DispatchQueue.main.async { [weak self] in self?.onStopped?() }
    }

    /// Routes `network`'s node traffic through the relay with `header`, and returns the URL the
    /// engine should dial; nil (and no route) when the relay isn't running or the upstream URL
    /// is unusable.
    func register(network: String, upstream: String, header: Header) -> String? {
        guard let url = URL(string: upstream), let scheme = url.scheme?.lowercased(),
              ["http", "https", "ws", "wss"].contains(scheme), url.host != nil,
              Self.validPort(url) else { return nil }
        return queue.sync {
            guard listener != nil, let port else { return nil }
            let token = tokens[network] ?? Self.randomToken()
            tokens[network] = token
            routes[token] = Route(upstream: url, header: header)
            return "http://127.0.0.1:\(port)/\(token)"
        }
    }

    func unregister(network: String) {
        queue.sync {
            if let token = tokens[network] { routes[token] = nil }
        }
    }

    /// Whether `url`'s port, if it names one, is a TCP port. `URL` accepts any number.
    static func validPort(_ url: URL) -> Bool {
        url.port.map { (1...65535).contains($0) } ?? true
    }

    private static func randomToken() -> String {
        var bytes = [UInt8](repeating: 0, count: 16)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return bytes.map { String(format: "%02x", $0) }.joined()
    }

    /// Header names the relay writes or relies on itself. The extension's rule leaves framing to
    /// the browser; here the header goes into the raw request, so these would corrupt it.
    private static let reservedNames: Set<String> = [
        "host", "content-length", "transfer-encoding", "connection", "upgrade", "keep-alive", "te", "trailer",
    ]

    /// A header name and value the extension would accept (settings.ts parseNodeAuthHeader), less
    /// the names that control request framing and any control character in the value.
    static func validated(name: String, value: String) -> Header? {
        let name = name.trimmingCharacters(in: .whitespaces)
        let value = value.trimmingCharacters(in: .whitespaces)
        let lower = name.lowercased()
        guard !name.isEmpty, !value.isEmpty,
              name.range(of: "^[A-Za-z0-9!#$%&'*+.^_`|~-]+$", options: .regularExpression) != nil,
              !reservedNames.contains(lower), !lower.hasPrefix("sec-websocket-"),
              !value.unicodeScalars.contains(where: { $0.value < 0x20 && $0 != "\t" || $0.value == 0x7F }) else { return nil }
        return Header(name: name, value: value)
    }

    // MARK: Connections (all on `queue`)

    private final class HeadWait { var done = false }

    private func accept(_ client: NWConnection) {
        client.start(queue: queue)
        let wait = HeadWait()
        // A client that never finishes its head is dropped rather than held open.
        queue.asyncAfter(deadline: .now() + Self.headTimeout) { if !wait.done { client.cancel() } }
        readHead(client, buffer: Data(), wait: wait)
    }

    private func readHead(_ client: NWConnection, buffer: Data, wait: HeadWait) {
        client.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, complete, error in
            guard let self else { return client.cancel() }
            var buffer = buffer
            if let data { buffer.append(data) }
            if let end = buffer.range(of: Data("\r\n\r\n".utf8)) {
                wait.done = true
                forward(client, head: buffer[..<end.lowerBound], rest: buffer[end.upperBound...])
            } else if error != nil || complete || buffer.count > Self.maxHead {
                wait.done = true
                client.cancel()
            } else {
                readHead(client, buffer: buffer, wait: wait)
            }
        }
    }

    /// The upstream path and query for a request target's remainder after the token
    /// (`""`, `"/rest"`, `"?q"` or `"/rest?q"`), keeping the upstream URL's own encoding and query.
    static func upstreamTarget(_ upstream: URL, remainder: String) -> String {
        let components = URLComponents(url: upstream, resolvingAgainstBaseURL: false)
        let base = components?.percentEncodedPath ?? ""
        let split = remainder.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
        let restPath = split.first.map(String.init) ?? ""
        let restQuery = split.count > 1 ? String(split[1]) : nil
        var path: String
        if restPath.isEmpty {
            path = base.isEmpty ? "/" : base
        } else {
            path = (base.hasSuffix("/") ? String(base.dropLast()) : base) + restPath
        }
        if !path.hasPrefix("/") { path = "/" + path }
        let query = [components?.percentEncodedQuery, restQuery].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "&")
        return query.isEmpty ? path : "\(path)?\(query)"
    }

    private func forward(_ client: NWConnection, head: Data.SubSequence, rest: Data.SubSequence) {
        guard let text = String(data: Data(head), encoding: .utf8) else { return refuse(client, "400 Bad Request") }
        var lines = text.components(separatedBy: "\r\n")
        let parts = lines.removeFirst().split(separator: " ", maxSplits: 2).map(String.init)
        guard parts.count == 3 else { return refuse(client, "400 Bad Request") }

        // "/<token>/rest?query" → the route, and the target to ask the node for.
        let target = parts[1]
        let afterSlash = target.dropFirst()
        let tokenEnd = afterSlash.firstIndex { $0 == "/" || $0 == "?" } ?? afterSlash.endIndex
        let token = String(afterSlash[..<tokenEnd])
        guard target.hasPrefix("/"), let route = routes[token] else { return refuse(client, "404 Not Found") }
        let upstreamTarget = Self.upstreamTarget(route.upstream, remainder: String(afterSlash[tokenEnd...]))

        let upgrade = lines.contains { $0.lowercased().hasPrefix("upgrade:") && $0.lowercased().contains("websocket") }
        let secure = ["https", "wss"].contains(route.upstream.scheme!.lowercased())
        let host = route.upstream.host!
        guard let port = UInt16(exactly: route.upstream.port ?? (secure ? 443 : 80)), let nwPort = NWEndpoint.Port(rawValue: port), port > 0 else {
            return refuse(client, "502 Bad Gateway")
        }
        // An IPv6 literal needs its brackets back in the Host header.
        let hostName = host.contains(":") ? "[\(host)]" : host
        let hostHeader = route.upstream.port.map { "\(hostName):\($0)" } ?? hostName

        let dropped = ["host", route.header.name.lowercased()] + (upgrade ? [] : ["connection", "keep-alive"])
        var out = ["\(parts[0]) \(upstreamTarget) \(parts[2])", "Host: \(hostHeader)"]
        out += lines.filter { line in
            guard let colon = line.firstIndex(of: ":") else { return false }
            return !dropped.contains(line[..<colon].trimmingCharacters(in: .whitespaces).lowercased())
        }
        out.append("\(route.header.name): \(route.header.value)")
        // One request per connection, so every request carries the header; a WebSocket is
        // a single request that then stays open.
        if !upgrade { out.append("Connection: close") }
        var payload = Data((out.joined(separator: "\r\n") + "\r\n\r\n").utf8)
        payload.append(contentsOf: rest)

        let upstream = NWConnection(host: NWEndpoint.Host(host), port: nwPort, using: secure ? .tls : .tcp)
        let pair = Pair(client: client, upstream: upstream)
        upstream.stateUpdateHandler = { state in
            switch state {
            case .failed, .cancelled: pair.close()
            default: break
            }
        }
        client.stateUpdateHandler = { state in
            switch state {
            case .failed, .cancelled: pair.close()
            default: break
            }
        }
        upstream.start(queue: queue)
        upstream.send(content: payload, completion: .contentProcessed { error in
            if error != nil { pair.close() }
        })
        pipe(from: client, to: upstream, pair: pair)
        pipe(from: upstream, to: client, pair: pair)
    }

    /// One client and its upstream connection. Both are cancelled together once both directions
    /// have finished or either fails, and the handlers are cleared so neither keeps the other.
    private final class Pair {
        let client: NWConnection
        let upstream: NWConnection
        private var finished = 0
        private var closed = false

        init(client: NWConnection, upstream: NWConnection) {
            self.client = client
            self.upstream = upstream
        }

        /// One direction reached end of stream.
        func finish() {
            finished += 1
            if finished == 2 { close() }
        }

        func close() {
            guard !closed else { return }
            closed = true
            client.stateUpdateHandler = nil
            upstream.stateUpdateHandler = nil
            client.cancel()
            upstream.cancel()
        }
    }

    /// Copies `source` to `destination`, asking for more only once the last chunk is sent.
    private func pipe(from source: NWConnection, to destination: NWConnection, pair: Pair) {
        source.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, complete, error in
            if error != nil { return pair.close() }
            let next = {
                if complete {
                    // Half-close: the other direction may still be answering.
                    destination.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .idempotent)
                    pair.finish()
                } else {
                    self?.pipe(from: source, to: destination, pair: pair)
                }
            }
            if let data, !data.isEmpty {
                destination.send(content: data, completion: .contentProcessed { sendError in
                    if sendError != nil { pair.close() } else { next() }
                })
            } else {
                next()
            }
        }
    }

    private func refuse(_ client: NWConnection, _ status: String) {
        let response = Data("HTTP/1.1 \(status)\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".utf8)
        client.send(content: response, completion: .contentProcessed { _ in client.cancel() })
    }
}
