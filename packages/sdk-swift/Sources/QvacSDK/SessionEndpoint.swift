import BareRPC
import CryptoKit
import Foundation

// The caller side of the runtime endpoint's connection contract, as
// `@qvac/inference` defines it in src/endpoint/protocol.ts. A caller
// connection carries bare-rpc requests with JSON bodies. The first request is
// `__endpointHello`, the second `__endpointProve`; every later request is a
// request of the wire contract, which the runtime runs as the connection's
// session.

let endpointProtocol = "qvac-runtime-endpoint"
let endpointProtocolVersion = 1
let endpointHello = "__endpointHello"
let endpointProve = "__endpointProve"
let endpointNonceBytes = 32
private let sessionTokenBytes = 32
private let descriptorPrefix = "qvac-session-"

/// How long `close()` of a session from `QvacSession.connect` waits for the
/// runtime to end its side of the connection before it closes the socket itself.
let endpointCloseTimeout: TimeInterval = 2

func sleep(seconds: TimeInterval) async throws {
    try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
}

/// What a runtime owner hands to a caller: where the runtime listens and the token of one session.
struct SessionDescriptor: Decodable, Equatable {
    let address: String
    /// Hex of the token's bytes.
    let token: String
    let runtimeId: String
}

private struct HelloRequest: Encodable {
    let type = endpointHello
    let `protocol` = endpointProtocol
    let version = endpointProtocolVersion
    /// Label of the connecting program in the runtime's logs.
    let client: String?
    let tokenId: String
    let nonce: String
}

private struct HelloResponse: Decodable {
    let runtimeId: String
    let nonce: String
    let proof: String
}

private struct ProveRequest: Encodable {
    let type = endpointProve
    let proof: String
}

struct ProveResponse: Decodable {
    let sessionId: String
    let grant: [String]
}

struct TokenKeys {
    /// Names the token in `__endpointHello`.
    let tokenId: Data
    /// The HMAC key of both proofs.
    let key: Data
}

func hmacSha256(key: Data, data: Data) -> Data {
    Data(HMAC<SHA256>.authenticationCode(for: data, using: SymmetricKey(data: key)))
}

func deriveTokenKeys(_ token: Data) -> TokenKeys {
    TokenKeys(
        tokenId: hmacSha256(key: token, data: Data("\(endpointProtocol) token id".utf8)),
        key: hmacSha256(key: token, data: Data("\(endpointProtocol) proof key".utf8)))
}

/// Hex of HMAC-SHA256 with the token's key over the UTF-8 bytes of
/// `<protocol> proof\n<role>\n<address>\n<caller nonce hex>\n<runtime nonce hex>`.
/// The address is part of the input, so a process that listens on the
/// descriptor's address and passes the messages on to a runtime at another
/// address gets proofs that do not match.
func computeProof(key: Data, role: String, address: String, callerNonce: String, runtimeNonce: String) -> String {
    toHex(hmacSha256(key: key, data: Data("\(endpointProtocol) proof\n\(role)\n\(address)\n\(callerNonce)\n\(runtimeNonce)".utf8)))
}

/// Compares in time that does not depend on where the texts differ.
func equalText(_ a: String, _ b: String) -> Bool {
    let left = Array(a.utf8)
    let right = Array(b.utf8)
    guard left.count == right.count else { return false }
    var difference: UInt8 = 0
    for index in left.indices { difference |= left[index] ^ right[index] }
    return difference == 0
}

func toHex(_ bytes: Data) -> String {
    let digits = Array("0123456789abcdef".utf8)
    var text: [UInt8] = []
    text.reserveCapacity(bytes.count * 2)
    for byte in bytes {
        text.append(digits[Int(byte >> 4)])
        text.append(digits[Int(byte & 0x0f)])
    }
    return String(decoding: text, as: UTF8.self)
}

/// The bytes of lowercase hex, or nil for anything else.
func fromHex(_ hex: String) -> Data? {
    let characters = Array(hex.utf8)
    guard characters.count % 2 == 0 else { return nil }
    func nibble(_ character: UInt8) -> UInt8? {
        switch character {
        case UInt8(ascii: "0")...UInt8(ascii: "9"): character - UInt8(ascii: "0")
        case UInt8(ascii: "a")...UInt8(ascii: "f"): character - UInt8(ascii: "a") + 10
        default: nil
        }
    }
    var bytes = Data(capacity: characters.count / 2)
    var index = 0
    while index < characters.count {
        guard let high = nibble(characters[index]), let low = nibble(characters[index + 1]) else { return nil }
        bytes.append(high << 4 | low)
        index += 2
    }
    return bytes
}

/// The text of strictly valid UTF-8: no overlong forms, surrogates or code
/// points past U+10FFFF.
private func strictUtf8(_ bytes: Data) -> String? {
    var iterator = bytes.makeIterator()
    var decoder = UTF8()
    var scalars = String.UnicodeScalarView()
    while true {
        switch decoder.decode(&iterator) {
        case .scalarValue(let scalar): scalars.append(scalar)
        case .emptyInput: return String(scalars)
        case .error: return nil
        }
    }
}

/// Reads `qvac-session-<protocol version>:<hex of the UTF-8 JSON of the descriptor>`.
///
/// Throws a `QvacError` of kind `.serverEndpointProtocolIncompatible` when the
/// text is not a session descriptor or names a protocol version this SDK does
/// not speak. The text holds a token, so neither it nor a parse error that
/// quotes it goes into the error.
func parseSessionDescriptor(_ text: String) throws -> SessionDescriptor {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard trimmed.hasPrefix(descriptorPrefix), let colon = trimmed.firstIndex(of: ":") else {
        throw protocolIncompatible("unknown")
    }
    let version = String(trimmed[trimmed.index(trimmed.startIndex, offsetBy: descriptorPrefix.count)..<colon])
    // Only a short number is reported: malformed text can hold token bytes where the version belongs.
    let shortVersion = (1...4).contains(version.count) && version.utf8.allSatisfy { (48...57).contains($0) }
    guard shortVersion, Int(version) == endpointProtocolVersion else {
        throw protocolIncompatible(shortVersion ? version : "unknown")
    }
    guard let body = fromHex(String(trimmed[trimmed.index(after: colon)...])),
        let json = strictUtf8(body),
        let descriptor = try? JSONDecoder().decode(SessionDescriptor.self, from: Data(json.utf8)),
        !descriptor.address.isEmpty,
        descriptor.token.utf8.count == sessionTokenBytes * 2,
        fromHex(descriptor.token) != nil
    else {
        throw protocolIncompatible("unreadable")
    }
    return descriptor
}

// Errors raised in this process carry the payload the runtime's error response
// would, so a caller matches the same `QvacErrorKind` either way.
private func endpointError(_ kind: QvacErrorKind, _ message: String, _ fields: [String: JSONValue]) -> QvacError {
    QvacError(payload: [
        "type": .string("error"),
        "name": .string(kind.name),
        "code": .number(Double(kind.code)),
        "message": .string(message),
        "typedFields": .object(fields),
    ])
}

func protocolIncompatible(_ offered: String) -> QvacError {
    endpointError(
        .serverEndpointProtocolIncompatible,
        "Runtime endpoint protocol \(offered) is not supported; this side supports \(endpointProtocolVersion)",
        ["offered": .string(offered), "recoverable": .bool(false)])
}

/// `reason` is `timeout`, `capacity`, `unreachable` or `wrong-runtime`; only
/// `timeout` and `capacity` are recoverable, as the token is still unused.
func connectFailed(_ reason: String, _ details: String) -> QvacError {
    endpointError(
        .serverEndpointConnectFailed, "Could not connect to the runtime (\(reason)): \(details)",
        ["reason": .string(reason), "recoverable": .bool(reason == "timeout" || reason == "capacity")])
}

func connectionLost(_ sessionId: String) -> QvacError {
    endpointError(
        .serverEndpointConnectionLost,
        "The connection of session \"\(sessionId)\" to the runtime ended; the session is gone",
        ["sessionId": .string(sessionId), "recoverable": .bool(false)])
}

extension QvacSession {
    /// Connects to a runtime another process owns, as the session of a
    /// descriptor that process handed over.
    ///
    /// The owner creates the descriptor with `mintSessionToken` and passes it
    /// on, such as on standard input. Requests through the session's `client`
    /// run as that session with its grant, and the runtime refuses the
    /// operations only the owner may call. The token never crosses the
    /// connection: the runtime proves that it holds it, and this side sends its
    /// own proof only after checking the runtime's. A descriptor works once.
    ///
    /// The session ends with `close()`, which ends the connection, or when the
    /// runtime goes away. A call in flight when the connection ends throws a
    /// `QvacError` of kind `.serverEndpointConnectionLost`; a later call throws
    /// `QvacSessionClosedError` with the reason `disconnected`.
    ///
    /// The runtime listens on a Unix domain socket. An iOS app owns the only
    /// runtime it can reach, so it uses `QvacClient.openSession` instead.
    ///
    /// - Parameters:
    ///   - descriptor: The `qvac-session-1:...` text from the owner.
    ///   - client: Label of this program in the runtime's logs, at most 128 characters.
    ///   - timeout: Seconds that connecting and the handshake may take together.
    ///   - maxFrameBytes: The longest reply frame accepted, as for `QvacClient.connect`.
    /// - Throws: A `QvacError` of kind
    ///   - `.serverEndpointProtocolIncompatible` when the text is not a
    ///     descriptor this SDK understands, before any socket is opened, or the
    ///     runtime does not speak this protocol version;
    ///   - `.serverSessionTokenRejected` when the token is unknown, expired or
    ///     already used;
    ///   - `.serverEndpointConnectFailed` when nothing accepts connections at the
    ///     address or the connection closes during the handshake (`unreachable`),
    ///     the handshake takes longer than `timeout` (`timeout`), the runtime
    ///     holds its maximum number of caller connections (`capacity`), or the
    ///     process at the address does not prove that it holds the token
    ///     (`wrong-runtime`). `timeout` and `capacity` are recoverable: the
    ///     token is still unused;
    ///   - `.clientSessionConnectUnavailable` on iOS.
    public static func connect(
        _ descriptor: String, client: String? = nil, timeout: TimeInterval = 5,
        maxFrameBytes: Int = QvacClient.defaultMaxFrameBytes
    ) async throws -> QvacSession {
        #if os(macOS)
            try QvacClient.checkFrameBytes(maxFrameBytes)
            let parsed = try parseSessionDescriptor(descriptor)
            let (connection, admitted) = try await EndpointConnection.connect(
                parsed, client: client, timeout: timeout, maxFrameBytes: maxFrameBytes)
            let state = SessionState()
            // After the session's own close this keeps the reason `closed`: the first reason is kept.
            connection.onEnd {
                _ = state.end(reason: "disconnected")
                Task { await connection.abort() }
            }
            // The runtime closes the session when its connection ends.
            return QvacSession(
                id: admitted.sessionId, name: nil, grant: admitted.grant, over: connection, state: state,
                runtimeId: connection.runtimeId, closeOnRuntime: { await connection.close() })
        #else
            throw endpointError(
                .clientSessionConnectUnavailable,
                "An iOS app reaches only the runtime it owns; open a session with QvacClient.openSession",
                ["recoverable": .bool(false)])
        #endif
    }
}

/// One caller connection to a runtime. After its handshake every request on it
/// runs as the session the runtime opened for the token.
final class EndpointConnection: QvacTransport, @unchecked Sendable {
    private let socket: EndpointSocket
    private let rpc: WorkerConnection
    private let session = Locked("")
    private let runtime = Locked("")

    /// The runtime that proved it holds the token.
    var runtimeId: String { runtime.withLock { $0 } }

    private init(socket: EndpointSocket, maxFrameBytes: Int) {
        self.socket = socket
        rpc = WorkerConnection(socket, maxFrameBytes: maxFrameBytes)
    }

    /// Whether the connection ended, either side.
    var isEnded: Bool { socket.isEnded }

    /// Runs `action` once the connection ends, at once when it already has.
    func onEnd(_ action: @escaping @Sendable () -> Void) { socket.onEnd(action) }

    private func lostError() -> QvacError? { isEnded ? connectionLost(session.withLock { $0 }) : nil }

    private func handshakeCall<Reply: Decodable>(_ request: some Encodable, _ expectedType: String) async throws -> Reply {
        let reply: Data
        do {
            reply = try await rpc.call(try JSONEncoder().encode(request))
        } catch {
            throw connectFailed("unreachable", "the connection ended before the runtime answered \(expectedType)")
        }
        guard case .object(let response)? = try? JSONDecoder().decode(JSONValue.self, from: reply) else {
            throw QvacWorkerProtocolError("the runtime's answer to \(expectedType) is not a JSON object")
        }
        let type = response["type"]?.stringValue
        // The runtime answers a refusal with an error response, then ends the
        // connection; SESSION_TOKEN_REJECTED, ENDPOINT_PROTOCOL_INCOMPATIBLE and
        // ENDPOINT_CONNECT_FAILED (reason `capacity`) arrive as their kinds.
        if type == "error" { throw QvacError(payload: response) }
        guard type == expectedType else {
            throw QvacWorkerProtocolError("the runtime answered \(expectedType) with \"\(type ?? "nothing")\"")
        }
        do {
            return try JSONDecoder().decode(Reply.self, from: reply)
        } catch {
            throw QvacWorkerProtocolError("the runtime's answer to \(expectedType) could not be read")
        }
    }

    /// Checks that the process at the other end holds the descriptor's token,
    /// proves the same to it, and returns the session the runtime opened.
    private func admit(_ descriptor: SessionDescriptor, client: String?) async throws -> ProveResponse {
        let keys = deriveTokenKeys(fromHex(descriptor.token)!)
        let callerNonce = toHex(Data((0..<endpointNonceBytes).map { _ in UInt8.random(in: .min ... .max) }))
        let answer: HelloResponse = try await handshakeCall(
            HelloRequest(client: client, tokenId: toHex(keys.tokenId), nonce: callerNonce), endpointHello)
        let runtimeProof = computeProof(
            key: keys.key, role: "runtime", address: descriptor.address, callerNonce: callerNonce,
            runtimeNonce: answer.nonce)
        // A process that does not hold the token gets no proof from this side.
        guard equalText(answer.proof, runtimeProof) else {
            throw connectFailed("wrong-runtime", "the process at the address did not prove that it holds the token")
        }
        runtime.withLock { $0 = answer.runtimeId }
        let proof = computeProof(
            key: keys.key, role: "caller", address: descriptor.address, callerNonce: callerNonce,
            runtimeNonce: answer.nonce)
        let admitted: ProveResponse = try await handshakeCall(ProveRequest(proof: proof), endpointProve)
        session.withLock { $0 = admitted.sessionId }
        return admitted
    }

    func call(_ payload: Data) async throws -> Data {
        if let lost = lostError() { throw lost }
        do {
            return try await rpc.call(payload)
        } catch {
            throw lostError() ?? error
        }
    }

    func stream(_ payload: Data) -> AsyncThrowingStream<Data, Error> {
        untilLost { $0.rpc.stream(payload) }
    }

    func duplex(_ payload: Data, input: AsyncStream<Data>) -> AsyncThrowingStream<Data, Error> {
        untilLost { $0.rpc.duplex(payload, input: input) }
    }

    private func untilLost(_ open: @escaping @Sendable (EndpointConnection) -> AsyncThrowingStream<Data, Error>)
        -> AsyncThrowingStream<Data, Error>
    {
        if let lost = lostError() { return AsyncThrowingStream { $0.finish(throwing: lost) } }
        let replies = open(self)
        return AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    for try await reply in replies { continuation.yield(reply) }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: self.lostError() ?? error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    /// Ends the connection and returns once the runtime has ended its side too.
    /// The runtime closes the session and frees the connection's slot as it
    /// ends the connection, so a connect made right after finds the slot free.
    func close() async {
        if !isEnded && socket.endOutput() {
            // A runtime that never ends its side would hold close() forever.
            await socket.waitForEnd(timeout: endpointCloseTimeout)
        }
        await abort()
    }

    /// Ends the connection without waiting for the runtime.
    func abort() async {
        await socket.close()
        await rpc.close()
    }

    /// Opens the socket, completes the handshake and returns the connection
    /// with the session the runtime opened. On any failure the socket is closed.
    static func connect(
        _ descriptor: SessionDescriptor, client: String?, timeout: TimeInterval, maxFrameBytes: Int
    ) async throws -> (EndpointConnection, ProveResponse) {
        let socket: EndpointSocket
        do {
            socket = try EndpointSocket.connect(path: descriptor.address)
        } catch {
            throw connectFailed("unreachable", "nothing accepts connections at \(descriptor.address)")
        }
        let connection = EndpointConnection(socket: socket, maxFrameBytes: maxFrameBytes)
        do {
            let admitted = try await withThrowingTaskGroup(of: ProveResponse?.self) { group in
                group.addTask { try await connection.admit(descriptor, client: client) }
                group.addTask {
                    try await sleep(seconds: timeout)
                    return nil
                }
                defer { group.cancelAll() }
                guard let first = try await group.next(), let admitted = first else {
                    // The group waits for the handshake task, which the abort ends.
                    await connection.abort()
                    throw connectFailed("timeout", "no session within \(timeout) s")
                }
                return admitted
            }
            return (connection, admitted)
        } catch {
            await connection.abort()
            throw error
        }
    }
}

/// A connected Unix domain socket, as the bare-rpc transport of a caller
/// connection. A thread of its own reads it, so a read waits on no task.
///
/// The descriptor is released once, after both the reader has seen the
/// connection end and `close()` has run, and on the write queue, so no
/// `send` or `shutdown` reaches a number the system has given to another file.
final class EndpointSocket: BareRPC.Transport, @unchecked Sendable {
    typealias Element = Data
    typealias AsyncIterator = AsyncThrowingStream<Data, Error>.Iterator

    private let fd: Int32
    private let incoming: AsyncThrowingStream<Data, Error>
    private let writes = DispatchQueue(label: "qvac.endpoint.write")
    private let state = Locked(EndState())

    private struct EndState {
        var ended = false
        var actions: [@Sendable () -> Void] = []
        var closed = false
        var released = false

        mutating func takeRelease() -> Bool {
            guard ended && closed && !released else { return false }
            released = true
            return true
        }
    }

    /// Takes over the connected socket `fd`, and closes it once the connection
    /// ended and `close()` has run.
    init(fd: Int32) {
        self.fd = fd
        let (incoming, continuation) = AsyncThrowingStream<Data, Error>.makeStream()
        self.incoming = incoming
        let thread = Thread { [state, writes] in
            var buffer = [UInt8](repeating: 0, count: 64 * 1024)
            var failure: Error?
            while true {
                let count = buffer.withUnsafeMutableBytes { read(fd, $0.baseAddress, $0.count) }
                if count > 0 {
                    continuation.yield(Data(buffer[0..<count]))
                } else if count < 0 && errno == EINTR {
                    continue
                } else {
                    if count < 0 { failure = POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
                    break
                }
            }
            // The end is recorded before the reader sees it, so the calls the
            // library fails as the stream ends report the lost connection.
            let (actions, release) = state.withLock { state -> ([@Sendable () -> Void], Bool) in
                state.ended = true
                defer { state.actions = [] }
                return (state.actions, state.takeRelease())
            }
            for action in actions { action() }
            continuation.finish(throwing: failure)
            if release { writes.async { Darwin.close(fd) } }
        }
        thread.name = "qvac.endpoint.read"
        thread.start()
    }

    /// Connects to the socket at `path`.
    static func connect(path: String) throws -> EndpointSocket {
        #if os(macOS)
            let fd = socket(AF_UNIX, SOCK_STREAM, 0)
            guard fd >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
            var noSigPipe: Int32 = 1
            setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))
            var address = sockaddr_un()
            address.sun_family = sa_family_t(AF_UNIX)
            let pathBytes = Array(path.utf8)
            let capacity = MemoryLayout.size(ofValue: address.sun_path)
            guard pathBytes.count < capacity else {
                Darwin.close(fd)
                throw POSIXError(.ENAMETOOLONG)
            }
            withUnsafeMutableBytes(of: &address.sun_path) { raw in
                raw.copyBytes(from: pathBytes)
                raw[pathBytes.count] = 0
            }
            address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
            let result = withUnsafePointer(to: &address) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
                }
            }
            guard result == 0 else {
                let code = errno
                Darwin.close(fd)
                throw POSIXError(POSIXErrorCode(rawValue: code) ?? .ECONNREFUSED)
            }
            return EndpointSocket(fd: fd)
        #else
            throw POSIXError(.ENOTSUP)
        #endif
    }

    var isEnded: Bool { state.withLock { $0.ended } }

    func onEnd(_ action: @escaping @Sendable () -> Void) {
        let ended = state.withLock { state -> Bool in
            if !state.ended { state.actions.append(action) }
            return state.ended
        }
        if ended { action() }
    }

    /// Waits until the runtime ends the connection, or `timeout` passes.
    func waitForEnd(timeout: TimeInterval) async {
        let (ended, signal) = AsyncStream<Void>.makeStream()
        onEnd { signal.finish() }
        await withTaskGroup(of: Void.self) { group in
            group.addTask { for await _ in ended {} }
            group.addTask { try? await sleep(seconds: timeout) }
            await group.next()
            group.cancelAll()
        }
        signal.finish()
    }

    func makeAsyncIterator() -> AsyncIterator { incoming.makeAsyncIterator() }

    func write(_ data: Data) async throws {
        try await withCheckedThrowingContinuation { (written: CheckedContinuation<Void, Error>) in
            writes.async { [fd, state] in
                guard !state.withLock({ $0.released }) else {
                    written.resume(throwing: POSIXError(.EPIPE))
                    return
                }
                var offset = 0
                let failure: Error? = data.withUnsafeBytes { raw in
                    while offset < raw.count {
                        let count = send(fd, raw.baseAddress! + offset, raw.count - offset, 0)
                        if count > 0 {
                            offset += count
                        } else if count < 0 && errno == EINTR {
                            continue
                        } else {
                            return POSIXError(POSIXErrorCode(rawValue: errno) ?? .EPIPE)
                        }
                    }
                    return nil
                }
                if let failure { written.resume(throwing: failure) } else { written.resume() }
            }
        }
    }

    /// Ends this side's sending and keeps receiving. Returns false when the
    /// connection has ended.
    func endOutput() -> Bool {
        state.withLock { state in
            !state.closed && !state.ended && shutdown(fd, SHUT_WR) == 0
        }
    }

    /// Ends the connection, and releases the descriptor once the reader has
    /// seen the end.
    func close() async {
        let release = state.withLock { state -> Bool in
            guard !state.closed else { return false }
            state.closed = true
            // Under the lock, so the reader cannot release the descriptor in between.
            if !state.ended { shutdown(fd, SHUT_RDWR) }
            return state.takeRelease()
        }
        if release { writes.async { [fd] in Darwin.close(fd) } }
    }
}
