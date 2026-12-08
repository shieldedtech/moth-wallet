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
    static let port: UInt16 = 6301

    struct Header: Codable, Equatable {
        let name: String
        let value: String
    }

    private struct Route {
        let upstream: URL
        let header: Header
    }

    private let queue = DispatchQueue(label: "moth.node-auth-relay")
    private var listener: NWListener?
    /// Routes by token; read and written on `queue`.
    private var routes: [String: Route] = [:]
    /// One stable token per network for this launch, so re-registering keeps the engine's URL.
    private var tokens: [String: String] = [:]

    /// The longest request head accepted; a node request's head is a few hundred bytes.
    private static let maxHead = 32 * 1024

    func start() throws {
        guard listener == nil else { return }
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: Self.port)!)
        parameters.allowLocalEndpointReuse = true
        let listener = try NWListener(using: parameters)
        listener.newConnectionHandler = { [weak self] connection in self?.accept(connection) }
        // Wait for the port: a route handed out for a listener that never bound would send the
        // engine to a dead (or someone else's) port.
        let settled = DispatchSemaphore(value: 0)
        var failure: Error?
        listener.stateUpdateHandler = { [weak self] state in
            switch state {
            case .ready:
                settled.signal()
            case .failed(let error):
                DebugLog.write("node relay failed: \(error.localizedDescription)")
                failure = error
                self?.listener = nil
                listener.cancel()
                settled.signal()
            default:
                break
            }
        }
        self.listener = listener
        listener.start(queue: queue)
        if settled.wait(timeout: .now() + 3) == .timedOut {
            failure = failure ?? NWError.posix(.ETIMEDOUT)
        }
        if let failure {
            listener.cancel()
            queue.sync { self.listener = nil }
            throw failure
        }
    }

    /// Routes `network`'s node traffic through the relay with `header`, and returns the URL the
    /// engine should dial; nil (and no route) when the upstream URL is unusable.
    func register(network: String, upstream: String, header: Header) -> String? {
        guard queue.sync(execute: { listener != nil }), let url = URL(string: upstream), let scheme = url.scheme?.lowercased(),
              ["http", "https", "ws", "wss"].contains(scheme), url.host != nil else { return nil }
        return queue.sync {
            let token = tokens[network] ?? Self.randomToken()
            tokens[network] = token
            routes[token] = Route(upstream: url, header: header)
            return "http://127.0.0.1:\(Self.port)/\(token)"
        }
    }

    func unregister(network: String) {
        queue.sync {
            if let token = tokens[network] { routes[token] = nil }
        }
    }

    private static func randomToken() -> String {
        var bytes = [UInt8](repeating: 0, count: 16)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return bytes.map { String(format: "%02x", $0) }.joined()
    }

    /// A header name and value the extension would accept (settings.ts parseNodeAuthHeader).
    static func validated(name: String, value: String) -> Header? {
        let name = name.trimmingCharacters(in: .whitespaces)
        let value = value.trimmingCharacters(in: .whitespaces)
        guard !name.isEmpty, !value.isEmpty,
              name.range(of: "^[A-Za-z0-9!#$%&'*+.^_`|~-]+$", options: .regularExpression) != nil,
              !value.contains("\r"), !value.contains("\n") else { return nil }
        return Header(name: name, value: value)
    }

    // MARK: Connections (all on `queue`)

    private func accept(_ client: NWConnection) {
        client.start(queue: queue)
        readHead(client, buffer: Data())
    }

    private func readHead(_ client: NWConnection, buffer: Data) {
        client.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, complete, error in
            guard let self else { return client.cancel() }
            var buffer = buffer
            if let data { buffer.append(data) }
            if let end = buffer.range(of: Data("\r\n\r\n".utf8)) {
                forward(client, head: buffer[..<end.lowerBound], rest: buffer[end.upperBound...])
            } else if error != nil || complete || buffer.count > Self.maxHead {
                client.cancel()
            } else {
                readHead(client, buffer: buffer)
            }
        }
    }

    private func forward(_ client: NWConnection, head: Data.SubSequence, rest: Data.SubSequence) {
        guard let text = String(data: Data(head), encoding: .utf8) else { return refuse(client, "400 Bad Request") }
        var lines = text.components(separatedBy: "\r\n")
        let parts = lines.removeFirst().split(separator: " ", maxSplits: 2).map(String.init)
        guard parts.count == 3 else { return refuse(client, "400 Bad Request") }

        // "/<token>/rest?query" → the route, and the path to ask the node for.
        let target = parts[1]
        let afterSlash = target.dropFirst()
        let tokenEnd = afterSlash.firstIndex { $0 == "/" || $0 == "?" } ?? afterSlash.endIndex
        let token = String(afterSlash[..<tokenEnd])
        guard target.hasPrefix("/"), let route = routes[token] else { return refuse(client, "404 Not Found") }
        var path = String(afterSlash[tokenEnd...])
        if !path.hasPrefix("/") { path = "/" + path }
        let base = route.upstream.path.hasSuffix("/") ? String(route.upstream.path.dropLast()) : route.upstream.path
        path = base + path

        let upgrade = lines.contains { $0.lowercased().hasPrefix("upgrade:") && $0.lowercased().contains("websocket") }
        let secure = ["https", "wss"].contains(route.upstream.scheme!.lowercased())
        let host = route.upstream.host!
        let port = route.upstream.port ?? (secure ? 443 : 80)
        let hostHeader = route.upstream.port.map { "\(host):\($0)" } ?? host

        let dropped = ["host", route.header.name.lowercased()] + (upgrade ? [] : ["connection", "keep-alive"])
        var out = ["\(parts[0]) \(path) \(parts[2])", "Host: \(hostHeader)"]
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

        let upstream = NWConnection(host: NWEndpoint.Host(host), port: NWEndpoint.Port(rawValue: UInt16(port))!,
                                    using: secure ? .tls : .tcp)
        upstream.stateUpdateHandler = { state in
            switch state {
            case .failed, .cancelled: client.cancel()
            default: break
            }
        }
        client.stateUpdateHandler = { state in
            switch state {
            case .failed, .cancelled: upstream.cancel()
            default: break
            }
        }
        upstream.start(queue: queue)
        upstream.send(content: payload, completion: .contentProcessed { error in
            if error != nil { return upstream.cancel() }
        })
        pipe(from: client, to: upstream)
        pipe(from: upstream, to: client)
    }

    private func pipe(from source: NWConnection, to destination: NWConnection) {
        source.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, complete, error in
            if let data, !data.isEmpty {
                destination.send(content: data, completion: .contentProcessed { sendError in
                    if sendError != nil { source.cancel(); destination.cancel() }
                })
            }
            if error != nil {
                source.cancel()
                destination.cancel()
            } else if complete {
                // Half-close: the other direction may still be answering.
                destination.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .idempotent)
            } else {
                self?.pipe(from: source, to: destination)
            }
        }
    }

    private func refuse(_ client: NWConnection, _ status: String) {
        let response = Data("HTTP/1.1 \(status)\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".utf8)
        client.send(content: response, completion: .contentProcessed { _ in client.cancel() })
    }
}
