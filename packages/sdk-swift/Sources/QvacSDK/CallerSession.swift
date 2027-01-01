import Foundation

/// A call through a session after it closed. Raised before any wire traffic.
public struct QvacSessionClosedError: Error, Sendable, CustomStringConvertible {
    public let sessionId: String
    /// `closed` after the session's `close()`, `disconnected` after the
    /// connection of a session from `QvacSession.connect` ended.
    public let reason: String

    public var description: String { "Session \"\(sessionId)\" is \(reason); open a new session" }
}

/// A call naming a model the session loaded, after the session closed. The
/// model left with the session: load it again.
public struct QvacModelHandleInvalidatedError: Error, Sendable, CustomStringConvertible {
    public let modelId: String
    public let sessionId: String

    public var description: String {
        "Model \"\(modelId)\" is no longer loaded: session \"\(sessionId)\" that held it is closed; load it again"
    }
}

/// An operation only the owner client may call, sent through a session.
public struct QvacOwnerOnlyError: Error, Sendable, CustomStringConvertible {
    public let operation: String
    public let sessionId: String

    public var description: String {
        "Operation \"\(operation)\" is reserved for the runtime owner; session \"\(sessionId)\" cannot call it"
    }
}

/// A caller session on a shared runtime. Every request its `client` sends
/// carries the session id, so `cancel` reaches only this session's requests,
/// a load takes a lease the session's unload releases, and `close()` ends the
/// session without shutting the runtime down.
///
/// Only the owner client's `close()` stops the runtime; a session's calls then
/// fail with `QvacWorkerError`. Through a session, the operations that change
/// the runtime for every session (pause, resume, deleting caches, the RPC
/// server) and opening or closing sessions throw `QvacOwnerOnlyError`.
public final class QvacSession: Sendable {
    public let id: String
    public let name: String?
    /// The permissions the session was opened with; nil when it is unrestricted.
    public let grant: [String]?
    /// The runtime a session from `QvacSession.connect` is connected to; nil
    /// for a session on this process's own worker. A caller compares it with
    /// the runtime of its next descriptor to tell a replacement from a reconnect.
    public let runtimeId: String?
    /// Sends requests as this session, with every group of the owner client.
    /// Its `close()` does nothing: `close()` on the session ends it.
    public let client: QvacClient

    private let state: SessionState
    private let closeOnRuntime: @Sendable () async throws -> Void

    init(
        id: String, name: String?, grant: [String]?, over transport: any QvacTransport,
        state: SessionState = SessionState(), runtimeId: String? = nil,
        closeOnRuntime: @escaping @Sendable () async throws -> Void
    ) {
        self.id = id
        self.name = name
        self.grant = grant
        self.runtimeId = runtimeId
        self.state = state
        self.closeOnRuntime = closeOnRuntime
        self.client = QvacClient(transport: SessionTransport(inner: transport, sessionId: id, state: state))
    }

    /// Whether this session loaded `modelId` and has not unloaded it. Stays
    /// true after the session closes: a call naming such a model then throws
    /// `QvacModelHandleInvalidatedError` instead of `QvacSessionClosedError`.
    public func isModelHeld(_ modelId: String) -> Bool {
        state.isHeld(modelId)
    }

    /// Cancels this session's requests, releases its model leases and ends it.
    /// Throws `QvacSessionClosedError` when the session already closed.
    public func close() async throws {
        guard state.end(reason: "closed") else {
            throw QvacSessionClosedError(sessionId: id, reason: state.reason ?? "closed")
        }
        try await closeOnRuntime()
    }
}

extension QvacSession {
    /// Yields the readiness state of the session's runtime at once and again
    /// after each change, as `client.watchReadiness` does.
    ///
    /// On a session from `QvacSession.connect` whose connection ends, the watch
    /// yields one last state with `runtime.state` `.stopped`, the reason
    /// `.runtimeDisconnected` and `recoverable` false, with every model and
    /// capability not ready, then ends. The runtime may still be running or its
    /// owner may have replaced it; reaching it takes a new descriptor from the
    /// owner. A watch on a session from `QvacClient.openSession` ends without
    /// that state when the session closes, because the runtime is still running.
    public func watchReadiness() -> AsyncThrowingStream<WatchReadinessResponseReadiness, Error> {
        let states = client.watchReadiness(WatchReadinessRequest())
        // A connection that ends before the first state still ends the watch with
        // a stopped state for the runtime the session connected to.
        let initial = runtimeId.map {
            WatchReadinessResponseReadiness(
                runtime: GetReadinessResponseReadinessRuntime(runtimeId: $0, state: .active), capabilities: [],
                models: [])
        }
        return AsyncThrowingStream { continuation in
            let task = Task {
                var last = initial
                do {
                    for try await response in states {
                        last = response.readiness
                        continuation.yield(response.readiness)
                    }
                    continuation.finish()
                } catch {
                    guard let last, isDisconnection(error) else {
                        continuation.finish(throwing: error)
                        return
                    }
                    continuation.yield(disconnectedReadiness(last, errorCode: (error as? QvacError)?.code))
                    continuation.finish()
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}

/// A connection loss reports itself to the call in flight as
/// `.serverEndpointConnectionLost`, and to a later call as a closed session.
private func isDisconnection(_ error: Error) -> Bool {
    if let error = error as? QvacError { return error.kind == .serverEndpointConnectionLost }
    return (error as? QvacSessionClosedError)?.reason == "disconnected"
}

/// The last state of a runtime whose connection ended: nothing it held is
/// ready to this caller any more, and each model and capability names the reason.
private func disconnectedReadiness(_ last: WatchReadinessResponseReadiness, errorCode: Int?)
    -> WatchReadinessResponseReadiness
{
    let changedAt = Date().timeIntervalSince1970 * 1000
    return WatchReadinessResponseReadiness(
        runtime: GetReadinessResponseReadinessRuntime(
            runtimeId: last.runtime.runtimeId, state: .stopped, reason: .runtimeDisconnected, errorCode: errorCode,
            recoverable: false),
        capabilities: last.capabilities.map { capability in
            var stopped = capability
            stopped.state = .registered
            stopped.modelIds = []
            stopped.reason = .runtimeDisconnected
            stopped.errorCode = errorCode
            return stopped
        },
        models: last.models.map { model in
            guard model.state == .ready || model.state == .loading || model.state == .unloading else { return model }
            var stopped = model
            stopped.state = .unloaded
            stopped.reason = .runtimeDisconnected
            stopped.errorCode = errorCode
            stopped.changedAt = changedAt
            return stopped
        })
}

extension QvacClient {
    /// Opens a caller session on this client's worker.
    ///
    /// `grant` limits the session to the listed permissions, one per
    /// operation: `<capability ID>/<operation>`, such as
    /// `transcription/transcribe`, or `runtime/<operation>` for an operation
    /// the runtime serves itself, such as `runtime/loadModel`. Nil leaves the
    /// session unrestricted; an empty list allows only the operations that
    /// need no permission. The worker fails the open with
    /// `SESSION_GRANT_INVALID` for a permission it does not know, and a call
    /// outside the grant with `CAPABILITY_NOT_GRANTED`.
    public func openSession(name: String? = nil, grant: [String]? = nil) async throws -> QvacSession {
        let id = qvacRequestId()
        let reply = try await openSession(OpenSessionRequest(sessionId: id, name: name, grant: grant))
        guard reply.success else {
            throw QvacFeatureError(message: reply.error ?? "Opening a session failed")
        }
        return QvacSession(id: id, name: name, grant: grant, over: transport) { [self] in
            let reply = try await closeSession(CloseSessionRequest(sessionId: id))
            guard reply.success else {
                throw QvacFeatureError(message: reply.error ?? "Closing session \(id) failed")
            }
        }
    }
}

final class SessionState: Sendable {
    private let endReason = Locked<String?>(nil)
    private let heldModels = Locked<Set<String>>([])

    var isEnded: Bool { reason != nil }

    /// Why the session ended, nil while it is open.
    var reason: String? { endReason.withLock { $0 } }

    /// Ends the session, and returns false when it had already ended. The
    /// first reason is kept.
    func end(reason: String) -> Bool {
        endReason.withLock { current in
            guard current == nil else { return false }
            current = reason
            return true
        }
    }

    func isHeld(_ modelId: String) -> Bool { heldModels.withLock { $0.contains(modelId) } }

    func record(_ modelId: String, held: Bool) {
        heldModels.withLock { models in
            if held { models.insert(modelId) } else { models.remove(modelId) }
        }
    }
}

/// Stamps every request with the session id. The session's id replaces any
/// the request carries, so a caller cannot send a request as another session.
struct SessionTransport: QvacTransport {
    let inner: any QvacTransport
    let sessionId: String
    let state: SessionState

    func call(_ payload: Data) async throws -> Data {
        let (stamped, request) = try stamp(payload)
        let reply = try await inner.call(stamped)
        track(request, reply)
        return reply
    }

    func stream(_ payload: Data) -> AsyncThrowingStream<Data, Error> {
        let stamped: Data
        let request: [String: JSONValue]
        do {
            (stamped, request) = try stamp(payload)
        } catch {
            return AsyncThrowingStream { $0.finish(throwing: error) }
        }
        let frames = inner.stream(stamped)
        return AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    for try await frame in frames {
                        track(request, frame)
                        continuation.yield(frame)
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    func duplex(_ payload: Data, input: AsyncStream<Data>) -> AsyncThrowingStream<Data, Error> {
        do {
            return inner.duplex(try stamp(payload).0, input: input)
        } catch {
            return AsyncThrowingStream { $0.finish(throwing: error) }
        }
    }

    func close() async {}

    private func stamp(_ payload: Data) throws -> (Data, [String: JSONValue]) {
        guard case .object(var request) = try JSONDecoder().decode(JSONValue.self, from: payload) else {
            throw QvacFeatureError(message: "A session request must be a JSON object")
        }
        if state.isEnded {
            if let modelId = request["modelId"]?.stringValue, state.isHeld(modelId) {
                throw QvacModelHandleInvalidatedError(modelId: modelId, sessionId: sessionId)
            }
            throw QvacSessionClosedError(sessionId: sessionId, reason: state.reason ?? "closed")
        }
        if let type = request["type"]?.stringValue, ownerOnlyRequestTypes.contains(type) {
            throw QvacOwnerOnlyError(operation: type, sessionId: sessionId)
        }
        request["sessionId"] = .string(sessionId)
        return (try encodeForWorker(request), request)
    }

    /// A `loadModel` reply makes the session hold the model it names; an
    /// `unloadModel` reply that released the lease drops it. A load with
    /// progress sends that reply as its last frame.
    private func track(_ request: [String: JSONValue], _ reply: Data) {
        guard case .object(let response)? = try? JSONDecoder().decode(JSONValue.self, from: reply),
            let (modelId, held) = heldModelChange(request, response)
        else { return }
        state.record(modelId, held: held)
    }
}

/// The model a reply to `request` made its caller hold (true) or release
/// (false), or nil for any other reply.
func heldModelChange(_ request: [String: JSONValue], _ response: [String: JSONValue]) -> (String, Bool)? {
    guard let type = request["type"]?.stringValue, response["type"]?.stringValue == type,
        response["success"] != .bool(false)
    else { return nil }
    switch type {
    case "loadModel":
        return response["modelId"]?.stringValue.map { ($0, true) }
    case "unloadModel" where response["released"] != .bool(false):
        return request["modelId"]?.stringValue.map { ($0, false) }
    default:
        return nil
    }
}
