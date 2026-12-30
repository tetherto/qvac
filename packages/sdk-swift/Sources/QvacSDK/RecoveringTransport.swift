import Foundation

/// A running worker, and how to tell that it ended.
package struct StartedWorker: Sendable {
    package let transport: any QvacTransport
    /// Returns once the worker ended.
    package let ended: @Sendable () async -> Void

    package init(transport: any QvacTransport, ended: @escaping @Sendable () async -> Void) {
        self.transport = transport
        self.ended = ended
    }
}

/// Whether a worker in this process stopped before its cleanup finished, which
/// leaves addon state behind that a next worker could crash on.
package enum UncleanStop {
    private static let noted = Locked(false)
    static let code = "WORKER_UNCLEAN_STOP"

    package static func note() { noted.withLock { $0 = true } }

    package static func refuseStart() throws {
        guard noted.withLock({ $0 }) else { return }
        throw QvacWorkerError(
            code: code,
            message: "A worker in this app stopped before its cleanup finished; relaunch the app to start a new one")
    }
}

/// Losses in a row, with no request completed between them, after which recovery stops.
private let maxLosses = 3
/// Seconds before each start, by the number of losses in a row.
private let defaultRestartDelays: [Double] = [0, 0, 2]

private typealias Payload = [String: JSONValue]

/// Brings the runtime back after its worker is lost: starts a worker and sends
/// it one `restore` request with the owner's settings, the open sessions and the
/// loads of the models that were loaded. Calls wait for what they need. A call
/// in flight when the worker was lost has failed and is not sent again.
///
/// Load requests stay in memory only: they can hold private URLs.
package actor RecoveringTransport: QvacTransport {
    private struct HeldModel {
        /// The load of each holder, by session id; the owner's is under the
        /// empty string. The first one creates the model, the others share it.
        var loads: [(holder: String, request: Payload)] = []
        /// The last configuration change since the load.
        var reload: Payload?
    }

    private struct Progress {
        /// Opens once the worker runs, with its settings and sessions.
        var runtime = Gate()
        var models: [(id: String, gate: Gate)] = []
    }

    private let start: @Sendable () async throws -> StartedWorker
    private let restartDelays: [Double]
    private var worker: StartedWorker
    // Raised with each worker, to tell which one a loss is about.
    private var number = 1
    private var isLost = false
    /// Set when the runtime is not coming back.
    private var isOver = false
    private var isClosed = false
    private var replacing: Task<Void, Error>?
    private var progress: Progress?
    // Raised by each loss and by close, so an earlier attempt stops where it is.
    private var attempt = 0
    private var losses = 0
    private var sessions: [(id: String, request: Payload)] = []
    private var models: [(id: String, model: HeldModel)] = []
    private var setAside: Set<String> = []
    private var servers: [(id: String, request: Payload)] = []
    private var hubToken: String?
    private var isSuspended = false

    package init(
        _ first: StartedWorker, restartDelays: [Double]? = nil,
        start: @escaping @Sendable () async throws -> StartedWorker
    ) {
        worker = first
        self.start = start
        self.restartDelays = restartDelays ?? defaultRestartDelays
        Task { await self.watch(first, 1) }
    }

    package func call(_ payload: Data) async throws -> Data {
        let request = try object(payload)
        let used = try await ready(request)
        if request["type"] == "closeSession", let id = request["sessionId"]?.stringValue { forgetSession(id) }
        do {
            let reply = try await worker.transport.call(payload)
            if let response = try? object(reply) { completed(request, response, on: used) }
            return reply
        } catch {
            await noticeLoss(used)
            throw error
        }
    }

    package nonisolated func stream(_ payload: Data) -> AsyncThrowingStream<Data, Error> {
        relay { continuation in
            guard try object(payload)["type"] == "watchReadiness" else {
                try await self.forward(payload, to: continuation) { $0.stream(payload) }
                return
            }
            try await self.watchReadiness(payload, continuation)
        }
    }

    package nonisolated func duplex(_ payload: Data, input: AsyncStream<Data>) -> AsyncThrowingStream<Data, Error> {
        relay { try await self.forward(payload, to: $0) { $0.duplex(payload, input: input) } }
    }

    package func close() async {
        isClosed = true
        forget(QvacWorkerError(code: "WORKER_CLOSED", message: "The client was closed"))
        replacing?.cancel()
        _ = await replacing?.result
        await worker.transport.close()
    }

    private nonisolated func relay(
        _ body: @escaping @Sendable (AsyncThrowingStream<Data, Error>.Continuation) async throws -> Void
    ) -> AsyncThrowingStream<Data, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    try await body(continuation)
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    private func forward(
        _ payload: Data, to continuation: AsyncThrowingStream<Data, Error>.Continuation,
        open: @Sendable (any QvacTransport) -> AsyncThrowingStream<Data, Error>
    ) async throws {
        let request = try object(payload)
        let used = try await ready(request)
        var last: Data?
        do {
            for try await frame in open(worker.transport) {
                last = frame
                // The reader of a load stops at the frame that ends it.
                if request["type"] == "loadModel", let response = try? object(frame),
                    heldModelChange(request, response) != nil
                {
                    completed(request, response, on: used)
                }
                continuation.yield(frame)
            }
        } catch {
            await noticeLoss(used)
            throw error
        }
        if !Task.isCancelled, let last, let response = try? object(last) { completed(request, response, on: used) }
    }

    /// The watch does not fail with the worker: it yields the runtime as
    /// stopped, then continues on the worker that replaces it.
    private func watchReadiness(
        _ payload: Data, _ continuation: AsyncThrowingStream<Data, Error>.Continuation
    ) async throws {
        var last: Payload?
        while true {
            let used = try await ready(try object(payload))
            do {
                for try await frame in worker.transport.stream(payload) {
                    last = try? object(frame)
                    continuation.yield(frame)
                }
                return
            } catch {
                await noticeLoss(used)
                guard let state = last, isLost || number != used else { throw error }
                continuation.yield(try encodeForWorker(stopped(state, recoverable: !isOver)))
                if isOver { return }
            }
        }
    }

    // MARK: What to restore

    /// A request to worker `used` completed.
    private func completed(_ request: Payload, _ response: Payload, on used: Int) {
        guard let type = request["type"]?.stringValue, response["type"] != "error" else { return }
        record(request, response)
        if response["success"] == .bool(false) || number != used || isLost { return }
        let model = request["modelId"]?.stringValue
        let usesModel = !untrackedRequestTypes.contains(type) && models.contains { $0.id == model }
        if type == "loadModel" || usesModel { losses = 0 }
    }

    private func record(_ request: Payload, _ response: Payload) {
        switch request["type"]?.stringValue {
        case "setHuggingFaceToken":
            hubToken = request["token"]?.stringValue
        case "suspend":
            isSuspended = true
        case "resume":
            isSuspended = false
        case "openSession":
            if response["success"] != .bool(false), let id = request["sessionId"]?.stringValue {
                sessions.append((id, request))
            }
        case "startRpcServer":
            guard let id = response["serverId"]?.stringValue else { break }
            // The same port again: other machines and loaded models use the address.
            var again = request
            if let port = response["url"]?.stringValue?.split(separator: ":").last.flatMap({ Double($0) }) {
                again["port"] = .number(port)
            }
            servers.append((id, again))
        case "stopRpcServer":
            servers.removeAll { $0.id == request["serverId"]?.stringValue }
        default:
            break
        }
        guard let (id, held) = heldModelChange(request, response) else { return }
        let holder = request["sessionId"]?.stringValue ?? ""
        guard held else { return dropLoad(id, holder) }
        setAside.remove(id)
        let index = models.firstIndex { $0.id == id }
        guard request["modelSrc"] != nil else {
            if let index { models[index].model.reload = request }
            return
        }
        guard let index else {
            models.append((id, HeldModel(loads: [(holder, request)])))
            return
        }
        if let load = models[index].model.loads.firstIndex(where: { $0.holder == holder }) {
            models[index].model.loads[load].request = request
        } else {
            models[index].model.loads.append((holder, request))
        }
    }

    private func dropLoad(_ id: String, _ holder: String) {
        setAside.remove(id)
        guard let index = models.firstIndex(where: { $0.id == id }) else { return }
        models[index].model.loads.removeAll { $0.holder == holder }
        guard models[index].model.loads.isEmpty else { return }
        models.remove(at: index)
        settle(id)
    }

    private func forgetSession(_ session: String) {
        sessions.removeAll { $0.id == session }
        for (id, _) in models { dropLoad(id, session) }
    }

    // MARK: Calls made during a recovery

    /// Returns the number of the worker to use once it has what `request` needs.
    private func ready(_ request: Payload) async throws -> Int {
        let model = neededModel(request)
        // A loss during the wait starts another recovery.
        while let current = progress {
            if !current.runtime.isOpen {
                try await current.runtime.wait()
                continue
            }
            guard let gate = current.models.first(where: { $0.id == model })?.gate else { break }
            try await gate.wait()
        }
        if let model, setAside.contains(model) {
            throw QvacFeatureError(
                message: "Model \"\(model)\" was not loaded again after it stopped the worker repeatedly; load it again")
        }
        try await connect()
        return number
    }

    // MARK: Recovery

    private func watch(_ worker: StartedWorker, _ number: Int) async {
        await worker.ended()
        guard !isClosed, number == self.number, !isLost else { return }
        isLost = true
        workerLost(QvacWorkerError(code: "WORKER_CLOSED", message: "The worker stopped several times in a row"))
    }

    /// A loss is handled before a call it failed reaches its caller. The worker
    /// reports its end on its own, at about the time its calls fail.
    private func noticeLoss(_ used: Int) async {
        for _ in 0..<20 where number == used && !isLost && !isClosed && !Task.isCancelled {
            try? await Task.sleep(nanoseconds: 10_000_000)
        }
    }

    private func workerLost(_ error: Error) {
        losses += 1
        if losses >= maxLosses || (error as? QvacWorkerError)?.code == UncleanStop.code {
            isOver = true
            forget(error)
            return
        }

        var state = progress ?? Progress()
        if state.runtime.isOpen { state.runtime = Gate() }
        for (id, _) in models where !state.models.contains(where: { $0.id == id }) { state.models.append((id, Gate())) }
        progress = state
        attempt += 1
        if progress!.models.isEmpty && sessions.isEmpty && servers.isEmpty && hubToken == nil {
            // Nothing to restore: the next call starts a worker.
            progress!.runtime.open()
            progress = nil
            isSuspended = false
            return
        }
        let current = attempt
        let delay = restartDelays[losses]
        Task {
            if delay > 0 { try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000)) }
            guard current == attempt else { return }
            do {
                try await restore(current)
            } catch {
                // A loss during the attempt has started the next one.
                if current == attempt { workerLost(error) }
            }
        }
    }

    /// Ends a recovery and forgets what it would restore. Calls waiting on it fail with `error`.
    private func forget(_ error: Error) {
        attempt += 1
        losses = 0
        let stopped = progress
        progress = nil
        sessions = []
        models = []
        setAside = []
        servers = []
        hubToken = nil
        isSuspended = false
        stopped?.runtime.fail(error)
        stopped?.models.forEach { $0.gate.fail(error) }
    }

    /// Replaces a lost worker, once for all the calls that need it.
    private func connect() async throws {
        guard isLost, !isOver, !isClosed else { return }
        let task = replacing ?? Task { try await self.replace() }
        replacing = task
        try await task.value
    }

    private func replace() async throws {
        defer { replacing = nil }
        await worker.transport.close()
        let next = try await start()
        if isClosed {
            await next.transport.close()
            throw QvacWorkerError(code: "WORKER_CLOSED", message: "The client was closed")
        }
        worker = next
        number += 1
        isLost = false
        let started = number
        Task { await self.watch(next, started) }
    }

    private func restore(_ current: Int) async throws {
        try await connect()
        guard current == attempt else { return }
        let used = number
        do {
            for try await frame in worker.transport.stream(try encodeForWorker(restoreRequest())) {
                let response = try object(frame)
                if response["type"] == "error" { throw QvacError(payload: response) }
                guard current == attempt else { return }
                restored(response)
            }
        } catch {
            await noticeLoss(used)
            throw error
        }
        guard current == attempt else { return }
        let settled = progress
        progress = nil
        settled?.models.forEach { $0.gate.open() }
    }

    private func restored(_ response: Payload) {
        guard let id = response["modelId"]?.stringValue else {
            progress?.runtime.open()
            return
        }
        if response["error"] == nil { settle(id) } else { putAside(id) }
    }

    private func restoreRequest() -> Payload {
        var request: Payload = [
            "type": "restore",
            "servers": .array(servers.map { .object(["serverId": .string($0.id), "request": .object($0.request)]) }),
            "sessions": .array(sessions.map { .object($0.request) }),
            "models": .array(
                models.map { id, model in
                    var entry: Payload = [
                        "modelId": .string(id), "loads": .array(model.loads.map { .object($0.request) }),
                    ]
                    if let reload = model.reload { entry["reload"] = .object(reload) }
                    return .object(entry)
                }),
            "suspended": .bool(isSuspended),
        ]
        if let hubToken { request["huggingFaceToken"] = .string(hubToken) }
        return request
    }

    /// The model is not loaded again until the app loads it.
    private func putAside(_ id: String) {
        models.removeAll { $0.id == id }
        setAside.insert(id)
        settle(id)
    }

    private func settle(_ id: String) {
        guard let index = progress?.models.firstIndex(where: { $0.id == id }) else { return }
        progress?.models.remove(at: index).gate.open()
    }
}

/// Calls wait on it until it opens or fails.
private final class Gate: Sendable {
    private struct State {
        var result: Result<Void, Error>?
        var waiters: [UUID: CheckedContinuation<Void, Error>] = [:]
    }

    private let state = Locked(State())

    var isOpen: Bool { state.withLock { $0.result != nil } }

    func open() { settle(.success(())) }

    func fail(_ error: Error) { settle(.failure(error)) }

    func wait() async throws {
        let id = UUID()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (waiter: CheckedContinuation<Void, Error>) in
                let result: Result<Void, Error>? = state.withLock { state in
                    if state.result == nil && Task.isCancelled { return .failure(CancellationError()) }
                    if state.result == nil { state.waiters[id] = waiter }
                    return state.result
                }
                if let result { waiter.resume(with: result) }
            }
        } onCancel: {
            state.withLock { $0.waiters.removeValue(forKey: id) }?.resume(throwing: CancellationError())
        }
    }

    private func settle(_ result: Result<Void, Error>) {
        let waiters: [CheckedContinuation<Void, Error>] = state.withLock { state in
            guard state.result == nil else { return [] }
            state.result = result
            defer { state.waiters = [:] }
            return Array(state.waiters.values)
        }
        for waiter in waiters { waiter.resume(with: result) }
    }
}

private func object(_ data: Data) throws -> Payload {
    guard case .object(let object) = try JSONDecoder().decode(JSONValue.self, from: data) else {
        throw QvacWorkerProtocolError("expected a JSON object")
    }
    return object
}

/// `deleteCache` finds files on disk by the id, and a `cancel` has nothing left to cancel.
private func neededModel(_ request: Payload) -> String? {
    if request["type"] == "deleteCache" || request["type"] == "cancel" { return nil }
    // The worker answers an unload of a model that is not loaded yet, or was set aside.
    if request["type"] == "unloadModel" && request["clearStorage"] != .bool(true) { return nil }
    return request["modelId"]?.stringValue
}

/// The last state of a runtime that crashed: nothing it held is ready any more.
private func stopped(_ last: Payload, recoverable: Bool) -> Payload {
    guard case .object(var readiness)? = last["readiness"] else { return last }
    let reason = JSONValue.string("runtime-crashed")
    func entries(_ name: String, _ change: (inout Payload) -> Void) {
        guard case .array(let values)? = readiness[name] else { return }
        readiness[name] = .array(
            values.map { value in
                guard case .object(var entry) = value else { return value }
                change(&entry)
                return .object(entry)
            })
    }
    if case .object(let runtime)? = readiness["runtime"] {
        readiness["runtime"] = .object([
            "runtimeId": runtime["runtimeId"] ?? .null, "state": "stopped", "reason": reason,
            "recoverable": .bool(recoverable),
        ])
    }
    entries("capabilities") { entry in
        entry = entry.filter { $0.key == "id" || $0.key == "version" }
        entry.merge(["state": "registered", "modelIds": .array([]), "reason": reason]) { $1 }
    }
    entries("models") { entry in
        guard ["ready", "loading", "unloading"].contains(entry["state"]?.stringValue) else { return }
        let changedAt = (Date().timeIntervalSince1970 * 1000).rounded()
        entry.merge(["state": "unloaded", "reason": reason, "changedAt": .number(changedAt)]) { $1 }
    }
    return last.merging(["readiness": .object(readiness)]) { $1 }
}
