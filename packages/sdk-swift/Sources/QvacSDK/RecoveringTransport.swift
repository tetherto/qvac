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
/// Losses in a row a model was loading or busy in, after which it is not loaded again.
private let maxModelLosses = 2
/// Seconds before each start, by the number of losses in a row.
private let defaultRestartDelays: [Double] = [0, 0, 2]

private typealias Payload = [String: JSONValue]

/// Brings the runtime back after its worker is lost: starts a worker, repeats
/// the owner's runtime settings, opens the sessions again under their ids and
/// loads the models that were loaded, one at a time. Calls wait for what they
/// need. A call in flight when the worker was lost has failed and is not sent
/// again.
///
/// Load requests stay in memory only: they can hold private URLs.
package actor RecoveringTransport: QvacTransport {
    private struct HeldModel {
        /// The load of each holder, by session id; the owner's is under the
        /// empty string. The first one creates the model, the others share it.
        var loads: [(holder: String, request: Payload)] = []
        /// The last configuration change since the load.
        var reload: Payload?
        var running: Set<UUID> = []
        /// Losses in a row the model may have caused.
        var losses = 0
    }

    private struct Progress {
        /// Opens once the worker runs, with its settings and sessions.
        var runtime = Gate()
        var models: [(id: String, gate: Gate)] = []
        var loading: String?
    }

    private struct Server {
        let id: String
        let request: Payload
        var currentId: String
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
    private var servers: [Server] = []
    private var hubToken: Payload?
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
        if let reply = unloadWithoutWorker(request) { return try encodeForWorker(reply) }
        let used = try await ready(request)
        if request["type"] == "closeSession", let id = request["sessionId"]?.stringValue { forgetSession(id) }
        let entry = begin(request)
        defer { end(request, entry) }
        do {
            let reply = try await worker.transport.call(try encodeForWorker(withCurrentIds(request)))
            if let response = try? object(reply) { completed(request, entry, response) }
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
        let entry = begin(request)
        defer { end(request, entry) }
        var last: Data?
        do {
            for try await frame in open(worker.transport) {
                last = frame
                // The reader of a load stops at the frame that ends it.
                if request["type"] == "loadModel", let response = try? object(frame),
                    heldModelChange(request, response) != nil
                {
                    completed(request, entry, response)
                }
                continuation.yield(frame)
            }
        } catch {
            await noticeLoss(used)
            throw error
        }
        if !Task.isCancelled, let last, let response = try? object(last) { completed(request, entry, response) }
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

    private func begin(_ request: Payload) -> UUID {
        let entry = UUID()
        if let index = trackedModel(request) { models[index].model.running.insert(entry) }
        return entry
    }

    private func end(_ request: Payload, _ entry: UUID) {
        if let index = trackedModel(request) { models[index].model.running.remove(entry) }
    }

    private func trackedModel(_ request: Payload) -> Int? {
        guard let type = request["type"]?.stringValue, type != "loadModel", !untrackedRequestTypes.contains(type),
            let id = neededModel(request)
        else { return nil }
        return models.firstIndex { $0.id == id }
    }

    private func completed(_ request: Payload, _ entry: UUID, _ response: Payload) {
        guard let type = request["type"]?.stringValue, response["type"] != "error" else { return }
        record(request, response)
        if untrackedRequestTypes.contains(type) || response["success"] == .bool(false) { return }
        if let index = trackedModel(request) {
            // Not a reply of the lost worker, which cleared the entry.
            guard models[index].model.running.contains(entry) else { return }
            models[index].model.losses = 0
            losses = 0
        } else if type == "loadModel" {
            losses = 0
        }
    }

    private func record(_ request: Payload, _ response: Payload) {
        switch request["type"]?.stringValue {
        case "setHuggingFaceToken":
            hubToken = request["token"]?.stringValue == nil ? nil : request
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
            servers.append(Server(id: id, request: again, currentId: id))
        case "stopRpcServer":
            let stopped = request["serverId"]?.stringValue
            servers.removeAll { $0.id == stopped || $0.currentId == stopped }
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
        if models[index].model.loads.isEmpty { models.remove(at: index) }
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

    /// The request as the running worker knows it: a server started again has a new id there.
    private func withCurrentIds(_ request: Payload) -> Payload {
        guard request["type"] == "stopRpcServer",
            let server = servers.first(where: { $0.id == request["serverId"]?.stringValue })
        else { return request }
        return request.merging(["serverId": .string(server.currentId)]) { $1 }
    }

    /// The reply to an unload of a model that is not in the worker's memory:
    /// one waiting to be loaded again, or set aside. No request is sent.
    private func unloadWithoutWorker(_ request: Payload) -> Payload? {
        guard request["type"] == "unloadModel", request["clearStorage"] != .bool(true),
            let id = request["modelId"]?.stringValue
        else { return nil }
        let waiting = progress.map { $0.loading != id && $0.models.contains { $0.id == id } } ?? false
        guard waiting || setAside.contains(id) else { return nil }
        dropLoad(id, request["sessionId"]?.stringValue ?? "")
        let unloaded = !models.contains { $0.id == id }
        if unloaded { settle(id) }
        return [
            "type": "unloadModel", "success": .bool(true), "released": .bool(true), "unloaded": .bool(unloaded),
            "hasActiveModels": .bool(!models.isEmpty),
        ]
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
        for index in models.indices {
            if !models[index].model.running.isEmpty || progress?.loading == models[index].id {
                models[index].model.losses += 1
            }
            models[index].model.running.removeAll()
        }
        if losses >= maxLosses || (error as? QvacWorkerError)?.code == UncleanStop.code {
            isOver = true
            forget(error)
            return
        }

        var state = progress ?? Progress()
        if state.runtime.isOpen { state.runtime = Gate() }
        state.loading = nil
        for (id, _) in models where !state.models.contains(where: { $0.id == id }) { state.models.append((id, Gate())) }
        progress = state
        for (id, model) in models where model.losses >= maxModelLosses { putAside(id) }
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
        if let hubToken { _ = try await send(hubToken) }
        for server in servers {
            // A server that cannot start again keeps its id; stopping it fails on the worker.
            let reply = try? await send(renewed(server.request))
            guard current == attempt else { return }
            if let id = reply?["serverId"]?.stringValue, let index = servers.firstIndex(where: { $0.id == server.id }) {
                servers[index].currentId = id
            }
        }
        for (id, request) in sessions {
            let reply = try? await send(request)
            guard current == attempt else { return }
            // Calls on it then fail on the worker, which does not know the session.
            if reply == nil { forgetSession(id) }
        }
        guard current == attempt else { return }
        progress?.runtime.open()

        // Models that did not run anything first, so one that crashes again delays no other.
        let waiting = (progress?.models ?? []).map(\.id)
        let isSuspect = { (id: String) in (self.models.first { $0.id == id }?.model.losses ?? 0) > 0 }
        for id in waiting.filter({ !isSuspect($0) }) + waiting.filter(isSuspect) {
            // Unloaded, or loaded by the app, while it waited.
            guard progress?.models.contains(where: { $0.id == id }) == true else { continue }
            progress?.loading = id
            var isLoaded = true
            do {
                try await loadAgain(id)
            } catch {
                isLoaded = false
            }
            guard current == attempt else { return }
            progress?.loading = nil
            if !isLoaded && models.contains(where: { $0.id == id }) { putAside(id) } else { settle(id) }
        }

        if isSuspended { _ = try? await send(["type": "suspend"]) }
        if current == attempt { progress = nil }
    }

    private func loadAgain(_ id: String) async throws {
        guard let model = models.first(where: { $0.id == id })?.model else { return }
        for (holder, request) in model.loads where holder.isEmpty || sessions.contains(where: { $0.id == holder }) {
            let reply = try await send(renewed(request).merging(["withProgress": .bool(false)]) { $1 })
            guard reply["modelId"]?.stringValue == id else {
                throw QvacFeatureError(message: "Model \(id) did not load again")
            }
        }
        if let reload = model.reload { _ = try await send(renewed(reload)) }
    }

    /// Sends a request without waiting for the recovery, and throws on an error reply.
    private func send(_ request: Payload) async throws -> Payload {
        let used = number
        let reply: Payload
        do {
            reply = try object(try await worker.transport.call(try encodeForWorker(request)))
        } catch {
            await noticeLoss(used)
            throw error
        }
        if reply["type"] == "error" { throw QvacError(payload: reply) }
        if reply["success"] == .bool(false) {
            throw QvacFeatureError(message: reply["error"]?.stringValue ?? "The worker refused the request")
        }
        return reply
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
    return request["modelId"]?.stringValue
}

private func renewed(_ request: Payload) -> Payload {
    request.merging(["requestId": .string(qvacRequestId())]) { $1 }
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
