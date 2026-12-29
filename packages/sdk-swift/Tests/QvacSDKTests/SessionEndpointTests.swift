import BareRPC
import Foundation
import Testing
@testable import QvacSDK

// The fixed values of inference's test/endpoint-protocol.test.ts, which the
// Python and Kotlin clients test against too.
private let token = Data((0..<32).map { UInt8($0) })
private let vectorAddress = "/tmp/qe/4321.éabc"
private let callerNonce = String(repeating: "aa", count: 32)
private let runtimeNonce = String(repeating: "bb", count: 32)
private let vectorDescriptor =
    "qvac-session-1:7b2261646472657373223a222f746d702f71652f343332312ec3a9616263222c22746f6b656e223a2230303031303230333034303530363037303830393061306230633064306530663130313131323133313431353136313731383139316131623163316431653166222c2272756e74696d654964223a2230313233343536373839616263646566227d"

@Suite struct SessionEndpointProtocolTests {
    @Test func derivesTheFixedTokenIdKeyAndProofs() {
        let keys = deriveTokenKeys(token)
        #expect(toHex(keys.tokenId) == "a1b566e63486fb2ac0c20758c3b1d9ea117cc6327d2a84994caabe09e0b31b83")
        #expect(toHex(keys.key) == "d97a61d94b28d969211cde5dfe3b7989837b507f8fbad00f3541220a0e758a1f")
        #expect(
            computeProof(
                key: keys.key, role: "runtime", address: vectorAddress, callerNonce: callerNonce,
                runtimeNonce: runtimeNonce)
                == "b0fc1b3a7db2fc0bf4159db1cd51420cf85e4ffe024120e4d776841230ab19a9")
        #expect(
            computeProof(
                key: keys.key, role: "caller", address: vectorAddress, callerNonce: callerNonce,
                runtimeNonce: runtimeNonce)
                == "3efe10348ee3b9e68e56ac6627ea2e6e7e651341ee6f4c55da2ac8768481aa4c")
    }

    @Test func readsTheFixedDescriptor() throws {
        #expect(
            try parseSessionDescriptor(vectorDescriptor)
                == SessionDescriptor(address: vectorAddress, token: toHex(token), runtimeId: "0123456789abcdef"))
    }

    @Test func refusesOtherVersionsAndBrokenBodiesWithoutQuotingThem() {
        let secret = toHex(token)
        let body = String(vectorDescriptor[vectorDescriptor.index(after: vectorDescriptor.firstIndex(of: ":")!)...])
        let addressStart = toHex(Data(#"{"address":""#.utf8))
        for text in [
            vectorDescriptor.replacingOccurrences(of: "qvac-session-1:", with: "qvac-session-2:"),
            "qvac-session-+1:\(body)",
            "qvac-session-1.0:\(body)",
            "qvac-session-1:\(secret)",
            "not a descriptor",
            "qvac-session-1:ffffffff",
            "qvac-session-1:f4908080",
            "qvac-session-1:\(addressStart)e282",
            "qvac-session-1:eda080",
            "qvac-session-1:c0af",
        ] {
            #expect {
                _ = try parseSessionDescriptor(text)
            } throws: { error in
                guard let error = error as? QvacError, error.kind == .serverEndpointProtocolIncompatible,
                    case .object(let fields)? = error.payload["typedFields"],
                    case .string(let offered)? = fields["offered"]
                else { return false }
                return ["unknown", "unreadable", "2"].contains(offered) && !error.message.contains(secret)
            }
        }
    }
}

/// How the fake runtime answers a caller's handshake.
private enum Admission {
    case admit
    case proveWrongly
    case rejectToken
    case stayQuiet
}

/// A runtime endpoint that runs the runtime's side of the handshake on a Unix
/// domain socket and answers each later request with
/// `{"type": <its type>, "sessionId": <the session's id>}`. A request of type
/// `drop` ends the connection without an answer.
private final class FakeRuntime: @unchecked Sendable {
    let address = "/tmp/qvac-swift-\(UUID().uuidString.prefix(8)).sock"
    let sessionId = "s-1"
    let grant = ["completion/completionStream"]
    private let listener: Int32
    private let connections = Locked<[(EndpointSocket, RPC)]>([])
    private let ended = Locked(0)
    private let stopped = Locked(false)
    private let acceptLoopEnded = DispatchSemaphore(value: 0)

    init(_ admission: Admission) throws {
        listener = socket(AF_UNIX, SOCK_STREAM, 0)
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let path = Array(self.address.utf8)
        withUnsafeMutableBytes(of: &address.sun_path) { raw in
            raw.copyBytes(from: path)
            raw[path.count] = 0
        }
        address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
        let bound = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(listener, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        guard bound == 0, listen(listener, 4) == 0 else { throw POSIXError(.EADDRINUSE) }
        // The loop closes the listener itself once it is done with it, so a
        // runtime of a parallel test cannot get the same descriptor while this
        // loop still accepts on it.
        let thread = Thread { [self] in
            while true {
                let fd = accept(listener, nil, nil)
                if stopped.withLock({ $0 }) {
                    if fd >= 0 { Darwin.close(fd) }
                    break
                }
                if fd < 0 {
                    if errno == EINTR || errno == ECONNABORTED { continue }
                    break
                }
                serve(EndpointSocket(fd: fd), admission)
            }
            Darwin.close(listener)
            acceptLoopEnded.signal()
        }
        thread.start()
    }

    var descriptor: String {
        let json = #"{"address":"\#(address)","token":"\#(toHex(token))","runtimeId":"r-1"}"#
        return "qvac-session-1:" + toHex(Data(json.utf8))
    }

    /// How many connections have ended on the runtime's side.
    var endedConnections: Int { ended.withLock { $0 } }

    private func serve(_ socket: EndpointSocket, _ admission: Admission) {
        let keys = deriveTokenKeys(token)
        let hello = Locked<String?>(nil)
        socket.onEnd { [ended] in ended.withLock { $0 += 1 } }
        let rpc = RPC(socket) { [self] request in
            let body = try JSONDecoder().decode([String: JSONValue].self, from: request.data ?? Data())
            switch body["type"]?.stringValue {
            case endpointHello:
                switch admission {
                case .stayQuiet:
                    return
                case .rejectToken:
                    try await request.reply(
                        Data(#"{"type":"error","name":"SESSION_TOKEN_REJECTED","code":53628,"message":"no"}"#.utf8))
                    return
                case .admit, .proveWrongly:
                    let nonce = body["nonce"]?.stringValue ?? ""
                    hello.withLock { $0 = nonce }
                    let proof =
                        admission == .admit
                        ? computeProof(
                            key: keys.key, role: "runtime", address: address, callerNonce: nonce,
                            runtimeNonce: runtimeNonce)
                        : String(repeating: "0", count: 64)
                    try await request.reply(
                        Data(
                            #"{"type":"__endpointHello","version":1,"runtimeId":"r-1","nonce":"\#(runtimeNonce)","proof":"\#(proof)"}"#
                                .utf8))
                }
            case endpointProve:
                let expected = computeProof(
                    key: keys.key, role: "caller", address: address, callerNonce: hello.withLock { $0 } ?? "",
                    runtimeNonce: runtimeNonce)
                guard body["proof"]?.stringValue == expected else {
                    try await request.reply(
                        Data(#"{"type":"error","name":"SESSION_TOKEN_REJECTED","code":53628,"message":"no"}"#.utf8))
                    return
                }
                try await request.reply(
                    Data(#"{"type":"__endpointProve","sessionId":"\#(sessionId)","grant":["\#(grant[0])"]}"#.utf8))
            case "drop":
                await socket.close()
            case let type:
                let sent = body["sessionId"]?.stringValue ?? "none"
                try await request.reply(Data(#"{"type":"\#(type ?? "")","sessionId":"\#(sent)"}"#.utf8))
            }
        }
        connections.withLock { $0.append((socket, rpc)) }
    }

    func stop() async {
        stopped.withLock { $0 = true }
        // Wakes the loop if it waits in accept.
        if let wake = try? EndpointSocket.connect(path: address) { await wake.close() }
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            DispatchQueue.global().async { [acceptLoopEnded] in
                acceptLoopEnded.wait()
                done.resume()
            }
        }
        unlink(address)
        for (socket, rpc) in connections.withLock({ $0 }) {
            await socket.close()
            await rpc.close()
        }
    }
}

private func endpointKind(_ error: Error) -> (QvacErrorKind?, [String: JSONValue]) {
    guard let error = error as? QvacError else { return (nil, [:]) }
    guard case .object(let fields)? = error.payload["typedFields"] else { return (error.kind, [:]) }
    return (error.kind, fields)
}

@Suite struct SessionEndpointConnectionTests {
    @Test func connectsAsTheTokensSession() async throws {
        let runtime = try FakeRuntime(.admit)
        let session = try await QvacSession.connect(runtime.descriptor, client: "tests")

        #expect(session.id == runtime.sessionId)
        #expect(session.grant == runtime.grant)
        #expect(session.runtimeId == "r-1")
        let reply: [String: JSONValue] = try await session.client.raw.call(["type": "embed", "modelId": "m1"])
        #expect(reply["sessionId"] == .string(runtime.sessionId))

        try await session.close()
        await #expect(throws: QvacSessionClosedError.self) {
            let _: [String: JSONValue] = try await session.client.raw.call(["type": "embed"])
        }
        #expect(runtime.endedConnections == 1)
        await runtime.stop()
    }

    @Test func refusesARuntimeThatDoesNotProveTheToken() async throws {
        let runtime = try FakeRuntime(.proveWrongly)
        await #expect {
            _ = try await QvacSession.connect(runtime.descriptor)
        } throws: { error in
            let (kind, fields) = endpointKind(error)
            return kind == .serverEndpointConnectFailed && fields["reason"] == .string("wrong-runtime")
                && fields["recoverable"] == .bool(false)
        }
        await runtime.stop()
    }

    @Test func reportsARejectedToken() async throws {
        let runtime = try FakeRuntime(.rejectToken)
        await #expect {
            _ = try await QvacSession.connect(runtime.descriptor)
        } throws: { endpointKind($0).0 == .serverSessionTokenRejected }
        await runtime.stop()
    }

    @Test func timesOutARuntimeThatDoesNotAnswer() async throws {
        let runtime = try FakeRuntime(.stayQuiet)
        await #expect {
            _ = try await QvacSession.connect(runtime.descriptor, timeout: 0.3)
        } throws: { error in
            let (kind, fields) = endpointKind(error)
            return kind == .serverEndpointConnectFailed && fields["reason"] == .string("timeout")
                && fields["recoverable"] == .bool(true)
        }
        await runtime.stop()
    }

    @Test func reportsAnAddressNothingListensOn() async throws {
        let runtime = try FakeRuntime(.admit)
        let descriptor = runtime.descriptor
        await runtime.stop()
        await #expect {
            _ = try await QvacSession.connect(descriptor)
        } throws: { error in
            let (kind, fields) = endpointKind(error)
            return kind == .serverEndpointConnectFailed && fields["reason"] == .string("unreachable")
        }
    }

    @Test func endsTheSessionWhenTheConnectionIsLost() async throws {
        let runtime = try FakeRuntime(.admit)
        let session = try await QvacSession.connect(runtime.descriptor)

        await #expect {
            let _: [String: JSONValue] = try await session.client.raw.call(["type": "drop"])
        } throws: { endpointKind($0).0 == .serverEndpointConnectionLost }
        await #expect {
            let _: [String: JSONValue] = try await session.client.raw.call(["type": "embed"])
        } throws: { ($0 as? QvacSessionClosedError)?.reason == "disconnected" }
        await runtime.stop()
    }

    @Test func endsAReadinessWatchWithTheLostRuntime() async throws {
        let runtime = try FakeRuntime(.admit)
        let session = try await QvacSession.connect(runtime.descriptor)
        await #expect(throws: (any Error).self) {
            let _: [String: JSONValue] = try await session.client.raw.call(["type": "drop"])
        }

        var states: [WatchReadinessResponseReadiness] = []
        for try await state in session.watchReadiness() { states.append(state) }

        #expect(states.count == 1)
        #expect(states.first?.runtime.runtimeId == "r-1")
        #expect(states.first?.runtime.state == .stopped)
        #expect(states.first?.runtime.reason == .runtimeDisconnected)
        #expect(states.first?.runtime.recoverable == false)
        await runtime.stop()
    }
}
