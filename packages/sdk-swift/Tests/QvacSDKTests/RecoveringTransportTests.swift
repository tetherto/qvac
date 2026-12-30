import Foundation
import Testing

@testable import QvacSDK

@Suite(.timeLimit(.minutes(1)))
struct RecoveringTransportTests {
    @Test func replacesALostWorkerWithItsSessionsAndModels() async throws {
        let (workers, client) = await recovering()
        try await client.load("a")
        let session = try await client.openSession(name: "kept", grant: ["runtime/loadModel"])
        try await session.client.load("b")
        let first = await workers.current

        await #expect(throws: WorkerGone.self) { try await client.run("a", "die") }

        #expect(try await client.run("a") == 2)
        #expect(try await session.client.run("b") == 2)
        let reopened = await workers.current.requests.first { $0["type"] == "openSession" }
        #expect(reopened?["sessionId"] == .string(session.id))
        #expect(await first.requests.first { $0["type"] == "openSession" } == reopened)
        #expect(await workers.current.requests.contains { $0["handler"] == "die" } == false)
        await client.close()
    }

    @Test func setsAsideAModelThatKeepsCrashingTheWorker() async throws {
        let (workers, client) = await recovering()
        try await client.load("bad")
        try await client.load("good")
        await workers.setCrashOnLoad(["bad"])

        await #expect(throws: WorkerGone.self) { try await client.run("bad", "die") }

        // `bad` loads last and takes the worker down again, with any call that runs then.
        while (try? await client.run("good")) == nil { await Task.yield() }
        await #expect(throws: QvacFeatureError.self) { try await client.run("bad") }
        await workers.setCrashOnLoad([])
        try await client.load("bad")
        #expect(try await client.run("bad") > 1)
        await client.close()
    }

    @Test func stopsAfterThreeLossesWithNoCompletedRequest() async throws {
        let (workers, client) = await recovering()
        for model in ["a", "b", "c"] { try await client.load(model) }

        for model in ["a", "b", "c"] {
            await #expect(throws: WorkerGone.self) { try await client.run(model, "die") }
        }

        await #expect(throws: (any Error).self) { try await client.run("a") }
        #expect(await workers.started == 3)
        await client.close()
    }

    @Test func aCompletedRequestEndsARowOfLosses() async throws {
        let (workers, client) = await recovering()
        try await client.load("a")
        for _ in 0..<4 {
            await #expect(throws: WorkerGone.self) { try await client.run("a", "die") }
            _ = try await client.run("a")
        }
        #expect(await workers.started == 5)
        await client.close()
    }

    @Test func aModelUnloadedDuringRecoveryDoesNotComeBack() async throws {
        let (workers, client) = await recovering()
        try await client.load("kept")
        try await client.load("dropped")
        await workers.hold()
        await #expect(throws: WorkerGone.self) { try await client.run("kept", "die") }

        async let unloaded = client.transport.call(
            try encodeForWorker(["type": "unloadModel", "modelId": "dropped"] as [String: JSONValue]))
        await workers.release()
        _ = try await unloaded

        _ = try await client.run("kept")
        #expect(await workers.current.loaded == ["kept"])
        await client.close()
    }

    @Test func callsMadeTogetherWithNothingToRestoreShareOneNewWorker() async throws {
        let (workers, client) = await recovering()
        await workers.current.die()
        // Until the client notices the loss, calls go to the dead worker and fail.
        while (try? await client.heartbeatWorker()) == nil { await Task.yield() }

        try await withThrowingTaskGroup(of: Int.self) { group in
            for _ in 0..<4 { group.addTask { try await client.heartbeatWorker() } }
            for try await worker in group { #expect(worker == 2) }
        }
        #expect(await workers.started == 2)
        await client.close()
    }

    @Test func aReadinessWatchContinuesOnTheReplacement() async throws {
        let (workers, client) = await recovering()
        try await client.load("a")
        var runtimes: [[String: JSONValue]] = []
        for try await frame in client.transport.stream(try encodeForWorker(["type": "watchReadiness"])) {
            guard case .object(let state) = try JSONDecoder().decode(JSONValue.self, from: frame),
                case .object(let readiness)? = state["readiness"], case .object(let runtime)? = readiness["runtime"]
            else { continue }
            runtimes.append(runtime)
            if runtimes.count == 1 { await workers.current.die() }
            if runtimes.count == 3 { break }
        }

        #expect(runtimes[1]["state"] == "stopped")
        #expect(runtimes[1]["reason"] == "runtime-crashed")
        #expect(runtimes[1]["runtimeId"] == "runtime-1")
        #expect(runtimes[2]["runtimeId"] == "runtime-2")
        await client.close()
    }

    @Test func closeDuringRecoveryEndsIt() async throws {
        let (workers, client) = await recovering()
        try await client.load("a")
        await workers.hold()
        await #expect(throws: WorkerGone.self) { try await client.run("a", "die") }
        let waiting = Task { try await client.run("a") }
        while await !workers.isStarting { await Task.yield() }

        let closing = Task { await client.close() }
        await #expect(throws: (any Error).self) { try await waiting.value }
        await workers.release()
        await closing.value

        #expect(await workers.current.isDead)
    }
}

private func recovering() async -> (Workers, QvacClient) {
    let workers = Workers()
    let first = await workers.start()
    return (workers, QvacClient(transport: RecoveringTransport(first, restartDelays: [0, 0, 0]) { await workers.start() }))
}

private struct WorkerGone: Error {}

/// Workers in memory: models live and die with the worker that loaded them.
private actor Workers {
    var crashOnLoad: Set<String> = []
    /// Workers each model took down in a row, as the engine reads them from its run record.
    private(set) var crashes: [String: Int] = [:]
    var started = 0
    var isStarting = false
    private var held = false
    private var latest: Worker?

    var current: Worker { latest! }

    func setCrashOnLoad(_ models: Set<String>) { crashOnLoad = models }
    func setCrashes(_ model: String, _ count: Int) { crashes[model] = count }
    func hold() { held = true }
    func release() { held = false }

    func start() async -> StartedWorker {
        isStarting = true
        while held { await Task.yield() }
        isStarting = false
        started += 1
        let worker = Worker(self, started)
        latest = worker
        return StartedWorker(transport: worker, ended: { await worker.ended() })
    }
}

private actor Worker: QvacTransport {
    private let workers: Workers
    private let number: Int
    var requests: [[String: JSONValue]] = []
    var loaded: Set<String> = []
    var isDead = false

    init(_ workers: Workers, _ number: Int) {
        self.workers = workers
        self.number = number
    }

    func die() { isDead = true }

    func ended() async {
        while !isDead { try? await Task.sleep(nanoseconds: 1_000_000) }
    }

    func call(_ payload: Data) async throws -> Data {
        guard !isDead, case .object(let request) = try JSONDecoder().decode(JSONValue.self, from: payload) else {
            throw WorkerGone()
        }
        requests.append(request)
        let model = (request["modelSrc"] ?? request["modelId"])?.stringValue ?? ""
        let crashes = await workers.crashOnLoad.contains(model)
        if request["handler"] == "die" || (request["type"] == "loadModel" && crashes) {
            try await crash(model)
        }
        switch request["type"] {
        case "loadModel": loaded.insert(model)
        case "unloadModel": loaded.remove(model)
        case "pluginInvoke":
            if !loaded.contains(model) { throw QvacFeatureError(message: "\(model) is not loaded") }
            await workers.setCrashes(model, 0)
        default: break
        }
        var reply: [String: JSONValue] = [
            "type": request["type"]!, "success": true, "worker": .number(Double(number)), "modelId": .string(model),
        ]
        reply["sessionId"] = request["sessionId"]
        return try encodeForWorker(reply)
    }

    private func crash(_ model: String) async throws {
        await workers.setCrashes(model, (workers.crashes[model] ?? 0) + 1)
        die()
        throw WorkerGone()
    }

    /// Answers `restore` as the engine does.
    private func restore(
        _ request: [String: JSONValue], _ continuation: AsyncThrowingStream<Data, Error>.Continuation
    ) async throws {
        guard case .array(let sessions)? = request["sessions"], case .array(let models)? = request["models"] else {
            throw WorkerGone()
        }
        for case .object(let session) in sessions { requests.append(session) }
        continuation.yield(try encodeForWorker(["type": "restore"] as [String: JSONValue]))
        let crashes = await workers.crashes
        let ids = models.compactMap { model -> String? in
            guard case .object(let entry) = model else { return nil }
            return entry["modelId"]?.stringValue
        }
        for id in ids.sorted(by: { crashes[$0] ?? 0 < crashes[$1] ?? 0 }) {
            var response: [String: JSONValue] = ["type": "restore", "modelId": .string(id)]
            if crashes[id] ?? 0 >= 2 {
                response["error"] = "it crashed the worker twice"
            } else if await workers.crashOnLoad.contains(id) {
                try await crash(id)
            } else {
                loaded.insert(id)
            }
            continuation.yield(try encodeForWorker(response))
        }
        continuation.finish()
    }

    nonisolated func stream(_ payload: Data) -> AsyncThrowingStream<Data, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                if case .object(let request) = try JSONDecoder().decode(JSONValue.self, from: payload),
                    request["type"] == "restore"
                {
                    do {
                        try await restore(request, continuation)
                    } catch {
                        continuation.finish(throwing: error)
                    }
                    return
                }
                let state: [String: JSONValue] = [
                    "type": "watchReadiness",
                    "readiness": [
                        "runtime": ["runtimeId": .string("runtime-\(number)"), "state": "active"], "capabilities": [],
                        "models": [],
                    ],
                ]
                continuation.yield(try encodeForWorker(state))
                await ended()
                continuation.finish(throwing: WorkerGone())
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    nonisolated func duplex(_ payload: Data, input: AsyncStream<Data>) -> AsyncThrowingStream<Data, Error> {
        AsyncThrowingStream { $0.finish() }
    }

    func close() async { die() }
}

extension QvacClient {
    fileprivate func load(_ model: String) async throws {
        _ = try await transport.call(
            try encodeForWorker(
                ["type": "loadModel", "modelSrc": .string(model), "modelType": "fake"] as [String: JSONValue]))
    }

    /// Returns the number of the worker that answered.
    @discardableResult
    fileprivate func run(_ model: String, _ handler: String = "run") async throws -> Int {
        try await worker(["type": "pluginInvoke", "modelId": .string(model), "handler": .string(handler)])
    }

    fileprivate func heartbeatWorker() async throws -> Int { try await worker(["type": "heartbeat"]) }

    private func worker(_ request: [String: JSONValue]) async throws -> Int {
        let reply = try await transport.call(try encodeForWorker(request))
        guard case .object(let object) = try JSONDecoder().decode(JSONValue.self, from: reply) else { return 0 }
        return Int(object["worker"]?.numberValue ?? 0)
    }
}
