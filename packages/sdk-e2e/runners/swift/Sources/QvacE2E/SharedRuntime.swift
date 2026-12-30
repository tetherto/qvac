import Foundation
import QvacSDK

private let completionPermission = "completion/completionStream"
private let eventTimeoutSeconds = 45.0
private let closeLine = "CLOSE"

extension Runner {
    /// The owner loads one model. Two other callers connect with a token each: one may run
    /// completions and does so on the owner's model; the other has an empty grant and is refused.
    /// The claims are those of `twoCallers` in runners/js/shared/executors/shared-runtime-executor.ts.
    func sharedRuntimeTwoCallers(_ params: Value) async throws -> StepResult {
        #if os(macOS)
            try await sharedRuntimeTwoCallerProcesses(params)
        #else
            .incomplete("an iOS runtime refuses session tokens: only the app that owns it can reach it")
        #endif
    }

    /// A caller is connected when the owner's runtime ends. Its watch and its next call report the
    /// loss. The owner then starts a replacement, which refuses a descriptor of the first runtime
    /// and accepts one minted on itself, from the same caller process. The claims are those of
    /// `runtimeReplaced` in runners/js/shared/executors/shared-runtime-executor.ts.
    func sharedRuntimeReplaced(_ params: Value) async throws -> StepResult {
        #if os(macOS)
            try await sharedRuntimeReplacedProcess()
        #else
            .incomplete("an iOS runtime refuses session tokens: only the app that owns it can reach it")
        #endif
    }
}

/// What a caller reports for one step: a value, or the error the SDK threw.
struct CallerReply: CustomStringConvertible, Sendable {
    /// `kind` is the contract name of a `QvacError`, such as `CAPABILITY_NOT_GRANTED`, or the
    /// Swift type of any other error; `required` is the permission that error names and `reason`
    /// why a session ended.
    struct Failure: Sendable {
        let kind: String
        let message: String
        let required: String?
        var reason: String?
    }

    var value: String?
    var error: Failure?
    /// The runtime a `connected`, `watching` or `stopped` event names.
    var runtimeId: String?
    /// Why the runtime of a `stopped` event stopped, and whether another start can succeed.
    var reason: String?
    var recoverable: Bool?

    init(value: String, runtimeId: String? = nil) {
        self.value = value
        self.runtimeId = runtimeId
    }

    init(_ error: Error) {
        if let closed = error as? QvacSessionClosedError {
            self.error = Failure(
                kind: String(describing: QvacSessionClosedError.self), message: closed.description, required: nil,
                reason: closed.reason)
            return
        }
        guard let error = error as? QvacError else {
            self.error = Failure(kind: String(describing: type(of: error)), message: "\(error)", required: nil)
            return
        }
        var required: String?
        if case .object(let fields)? = error.payload["typedFields"] { required = fields["required"]?.stringValue }
        self.error = Failure(kind: error.name, message: error.message, required: required)
    }

    init(event: Value) {
        value = event["value"].string
        runtimeId = event["runtimeId"].string
        reason = event["reason"].string
        recoverable = event["recoverable"].bool
        let error = event["error"]
        if let kind = error["kind"].string {
            self.error = Failure(
                kind: kind, message: jsString(error["message"]), required: error["required"].string,
                reason: error["reason"].string)
        }
    }

    func event(_ name: String) -> Value {
        var fields: [String: Value] = ["event": .string(name)]
        if let value { fields["value"] = .string(value) }
        if let runtimeId { fields["runtimeId"] = .string(runtimeId) }
        if let reason { fields["reason"] = .string(reason) }
        if let recoverable { fields["recoverable"] = .bool(recoverable) }
        if let error {
            var failure: [String: Value] = ["kind": .string(error.kind), "message": .string(error.message)]
            if let required = error.required { failure["required"] = .string(required) }
            if let reason = error.reason { failure["reason"] = .string(reason) }
            fields["error"] = .object(failure)
        }
        return .object(fields)
    }

    var description: String { error.map { "\($0.kind): \($0.message)" } ?? value ?? "nothing" }
}

#if os(macOS)
extension Runner {
    fileprivate func sharedRuntimeTwoCallerProcesses(_ params: Value) async throws -> StepResult {
        // Each caller is a process of its own, as the JS body starts Node processes.
        guard let callerCommand else {
            return .incomplete("this host cannot start a caller process")
        }
        let prompt = jsString(params["prompt"])
        let expected = jsString(params["expectedAnswerContains"])
        let client = worker.client
        let modelId = try await resources.ensureLoaded("llm")
        let leasesBefore = try await leaseCount(client, modelId)

        var callers: [CallerProcess] = []
        defer { for caller in callers { caller.end() } }
        func start(_ descriptor: String) throws -> CallerProcess {
            let caller = try CallerProcess(command: callerCommand, modelId: modelId, descriptor: descriptor)
            callers.append(caller)
            return caller
        }

        let allowedAccess = try await client.mintSessionToken(
            MintSessionTokenRequest(name: "e2e-allowed", grant: [completionPermission]))
        let refusedAccess = try await client.mintSessionToken(MintSessionTokenRequest(name: "e2e-refused", grant: []))
        if allowedAccess.runtimeId != refusedAccess.runtimeId {
            return .fail("the two tokens name different runtimes")
        }

        let allowed = try start(allowedAccess.descriptor)
        let refused = try start(refusedAccess.descriptor)
        let allowedConnected = try await allowed.next("connected")
        let refusedConnected = try await refused.next("connected")
        if allowedConnected.value != allowedAccess.sessionId || refusedConnected.value != refusedAccess.sessionId {
            return .fail("a caller did not get the session of its token: \(allowedConnected) / \(refusedConnected)")
        }

        // Both callers are connected at the same time when the calls are made.
        async let answerReply = allowed.complete(prompt)
        async let refusalReply = refused.complete(prompt)
        let (answer, refusal) = try await (answerReply, refusalReply)
        if answer.value?.localizedCaseInsensitiveContains(expected) != true {
            return .fail("the granted caller did not get an answer from the owner's model: \(answer)")
        }
        if refusal.error?.kind != "CAPABILITY_NOT_GRANTED" || refusal.error?.required != completionPermission {
            return .fail("the caller with an empty grant was not refused: \(refusal)")
        }

        for closed in [try await allowed.close(), try await refused.close()] where closed.error != nil {
            return .fail("a caller did not close its session: \(closed)")
        }

        // A used token opens nothing: the runtime answers a second connection with a refusal.
        let reused = try await start(allowedAccess.descriptor).next("connected")
        if reused.error?.kind != "SESSION_TOKEN_REJECTED" {
            return .fail("a used token was not refused: \(reused)")
        }

        let leasesAfter = try await leaseCount(client, modelId)
        if leasesAfter != leasesBefore {
            return .fail("the callers changed the model's leases: \(leasesBefore) -> \(leasesAfter)")
        }

        return .ok(
            "two processes connected to runtime \(allowedAccess.runtimeId); the granted one completed on the "
                + "owner's model, the other was refused with CAPABILITY_NOT_GRANTED")
    }

    fileprivate func sharedRuntimeReplacedProcess() async throws -> StepResult {
        guard let callerCommand else {
            return .incomplete("this host cannot start a caller process")
        }
        guard let endRuntime else {
            return .incomplete("this host cannot end its own runtime")
        }
        let first = try await worker.client.mintSessionToken(MintSessionTokenRequest(name: "e2e-first-runtime", grant: []))
        let unused = try await worker.client.mintSessionToken(
            MintSessionTokenRequest(name: "e2e-first-runtime-unused", grant: []))

        let caller = try CallerProcess(command: callerCommand, modelId: "none", descriptor: first.descriptor)
        defer { caller.end() }
        let connected = try await caller.next("connected")
        if connected.runtimeId != first.runtimeId {
            return .fail(
                "the caller's session names runtime \(connected.runtimeId ?? "none"), the owner's token \(first.runtimeId)")
        }
        caller.send(command: ["watch": true])
        _ = try await caller.next("watching")

        endRuntime()
        // Every model the owner had loaded went with the runtime.
        resources.forgetLoaded()

        let lossFailure: StepResult?
        do {
            lossFailure = try await lossReported(by: caller, runtimeId: first.runtimeId)
        } catch {
            lossFailure = .fail(Wire.message(of: error))
        }
        // The owner starts the replacement, after a failed check too, so later tests get a live worker.
        try await worker.replaceEnded()
        if let lossFailure { return lossFailure }
        let second = try await worker.client.mintSessionToken(
            MintSessionTokenRequest(name: "e2e-second-runtime", grant: []))
        if second.runtimeId == first.runtimeId {
            return .fail("the replacement kept runtime id \(first.runtimeId)")
        }

        caller.send(command: ["connect": .string(unused.descriptor)])
        let stale = try await caller.next("connectFailed")
        let staleKind = stale.error?.kind ?? "nothing"
        if staleKind != "ENDPOINT_CONNECT_FAILED" && staleKind != "SESSION_TOKEN_REJECTED" {
            return .fail("an unused descriptor of the first runtime was not refused: \(stale)")
        }

        caller.send(command: ["connect": .string(second.descriptor)])
        let reconnected = try await caller.next("connected")
        if reconnected.runtimeId != second.runtimeId || reconnected.value != second.sessionId {
            return .fail("the caller did not get the session of the replacement's token: \(describe(reconnected.event("connected")))")
        }
        caller.send(command: ["heartbeat": true])
        let answered = try await caller.next("heartbeat")
        if answered.error != nil {
            return .fail("a call on the replacement failed: \(answered)")
        }

        let closed = try await caller.close()
        if closed.error != nil {
            return .fail("the caller did not close its session on the replacement: \(closed)")
        }

        return .ok(
            "the caller lost runtime \(first.runtimeId) with reason runtime-disconnected, was refused with "
                + "\(staleKind) for a descriptor of that runtime, and connected to its replacement "
                + "\(second.runtimeId) with a new one")
    }

    /// Nil when the caller's watch and its next call both report the loss of `runtimeId`.
    private func lossReported(by caller: CallerProcess, runtimeId: String) async throws -> StepResult? {
        let stopped = try await caller.next("stopped")
        if stopped.reason != "runtime-disconnected" || stopped.recoverable != false || stopped.runtimeId != runtimeId {
            return .fail(
                "the caller's readiness watch ended with \(describe(stopped.event("stopped"))), expected a runtime "
                    + "\(runtimeId) that stopped with reason runtime-disconnected and is not recoverable")
        }
        caller.send(command: ["heartbeat": true])
        let lost = try await caller.next("heartbeat")
        if lost.error?.kind != String(describing: QvacSessionClosedError.self) || lost.error?.reason != "disconnected" {
            return .fail("a call on the lost session was not refused as disconnected: \(lost)")
        }
        return nil
    }

    private func leaseCount(_ client: QvacClient, _ modelId: String) async throws -> Double {
        let reply = try await client.raw.call(["type": "getLoadedModelInfo", "modelId": .string(modelId)])
        guard case .object(let info)? = reply["info"], let count = info["leaseCount"]?.numberValue else {
            throw StepError("getLoadedModelInfo gave no lease count for \(modelId)")
        }
        return count
    }
}

/// A caller in a process of its own, running `SharedRuntimeCaller.run`, and the events it prints.
private final class CallerProcess: @unchecked Sendable {
    private let process = Process()
    private let input = Pipe()
    private let events = Mailbox()

    init(command: [String], modelId: String, descriptor: String) throws {
        let output = Pipe()
        process.executableURL = URL(fileURLWithPath: command[0])
        process.arguments = Array(command.dropFirst()) + [modelId]
        process.standardInput = input
        process.standardOutput = output
        try process.run()
        // A thread of its own reads each chunk as it arrives. `FileHandle.bytes` held back a
        // caller's last line until every process holding the pipe's write end had exited, and a
        // caller started later holds it too.
        let reader = Thread { [events] in
            let handle = output.fileHandleForReading
            var pending = Data()
            while true {
                let chunk = handle.availableData
                if chunk.isEmpty { break }
                pending.append(chunk)
                while let end = pending.firstIndex(of: UInt8(ascii: "\n")) {
                    let line = pending[pending.startIndex..<end]
                    pending = Data(pending[pending.index(after: end)...])
                    // Anything else is not one of the caller's own lines.
                    if let event = try? Value.parse(Data(line)), event["event"].string != nil { events.put(event) }
                }
            }
            events.finish()
        }
        reader.name = "qvac.e2e.caller-output"
        reader.start()
        // The descriptor travels on stdin, where no other process can read it.
        send(descriptor)
    }

    private func send(_ line: String) {
        input.fileHandleForWriting.write(Data((line + "\n").utf8))
    }

    /// Sends one of the JSON commands `SharedRuntimeCaller.run` reads.
    func send(command: [String: Value]) {
        if let line = try? Value.object(command).encoded() { send(String(decoding: line, as: UTF8.self)) }
    }

    /// The next event the caller prints. A caller that could not connect prints `failed` in
    /// place of `connected`.
    func next(_ expected: String) async throws -> CallerReply {
        let event = try await withTimeout(eventTimeoutSeconds) { [events] in await events.take() } ?? nil
        guard let event else { throw StepError("the caller process printed no \"\(expected)\" event") }
        let name = event["event"].string
        guard name == expected || name == "failed" else {
            throw StepError("the caller process printed \(jsString(event["event"])) instead of \"\(expected)\"")
        }
        return CallerReply(event: event)
    }

    func complete(_ prompt: String) async throws -> CallerReply {
        send(command: ["prompt": .string(prompt)])
        return try await next("completion")
    }

    func close() async throws -> CallerReply {
        send(closeLine)
        return try await next("closed")
    }

    /// Stops a caller that is still running, however the test went.
    func end() {
        if process.isRunning { process.terminate() }
    }
}

private final class Mailbox: Sendable {
    private struct State {
        var events: [Value] = []
        var waiter: CheckedContinuation<Value?, Never>?
        var finished = false
    }

    private let state = Locked(State())

    func put(_ event: Value) {
        let waiter = state.withLock { state -> CheckedContinuation<Value?, Never>? in
            guard let waiter = state.waiter else {
                state.events.append(event)
                return nil
            }
            state.waiter = nil
            return waiter
        }
        waiter?.resume(returning: event)
    }

    func finish() {
        let waiter = state.withLock { state -> CheckedContinuation<Value?, Never>? in
            state.finished = true
            defer { state.waiter = nil }
            return state.waiter
        }
        waiter?.resume(returning: nil)
    }

    func take() async -> Value? {
        await withCheckedContinuation { continuation in
            let ready = state.withLock { state -> Value?? in
                if !state.events.isEmpty { return .some(state.events.removeFirst()) }
                if state.finished { return .some(nil) }
                state.waiter = continuation
                return .none
            }
            if let ready { continuation.resume(returning: ready) }
        }
    }
}

/// The caller process of the shared-runtime tests. It connects to the runtime of the process that
/// started it and starts none itself.
///
/// arguments: the model id.
/// stdin, first line: the session descriptor.
/// stdin, later lines: `CLOSE`, or a JSON object:
///   `{ "prompt": string }`   runs a completion
///   `{ "watch": true }`      opens a readiness watch on the session
///   `{ "heartbeat": true }`  makes one call on the session
///   `{ "connect": string }`  connects again with that descriptor; later lines use the new session
/// stdout: one JSON object per line, `{ event: "connected" | "completion" | "watching" | "stopped" |
/// "heartbeat" | "connectFailed" | "closed" | "failed" }` with the step's `value` or `error`.
public enum SharedRuntimeCaller {
    public static func run(modelId: String) async -> Int32 {
        var lines = FileHandle.standardInput.bytes.lines.makeAsyncIterator()
        guard let descriptor = try? await lines.next() else { return 2 }
        var session: QvacSession
        do {
            session = try await connect(descriptor)
        } catch {
            print(CallerReply(error).event("failed"))
            return 2
        }
        while let line = try? await lines.next() {
            if line == closeLine {
                print(await reply { [session] in try await session.close(); return "" }.event("closed"))
                return 0
            }
            let command = (try? Value.parse(Data(line.utf8))) ?? .object([:])
            if let next = command["connect"].string {
                do {
                    session = try await connect(next)
                } catch {
                    print(CallerReply(error).event("connectFailed"))
                }
            } else if command["watch"].isTrue {
                Task { [session] in await watch(session) }
            } else if command["heartbeat"].isTrue {
                print(await reply { [session] in _ = try await session.client.heartbeat(); return "" }.event("heartbeat"))
            } else {
                let prompt = command["prompt"].string ?? ""
                print(
                    await reply { [session] in
                        try await session.client.completion.run(
                            modelId: modelId,
                            history: [.system("You are a helpful assistant. Answer briefly."), .user(prompt)],
                            options: QvacCompletionOptions(generation: QvacGenerationOptions(predict: 24))
                        ).text()
                    }.event("completion"))
            }
        }
        try? await session.close()
        return 0
    }

    private static func connect(_ descriptor: String) async throws -> QvacSession {
        let session = try await QvacSession.connect(descriptor, client: "e2e-caller-process")
        print(CallerReply(value: session.id, runtimeId: session.runtimeId).event("connected"))
        return session
    }

    /// Reports the first state, then the one the watch ends with.
    private static func watch(_ session: QvacSession) async {
        var watching = false
        do {
            for try await state in session.watchReadiness() {
                if !watching {
                    watching = true
                    print(CallerReply(value: "", runtimeId: state.runtime.runtimeId).event("watching"))
                } else if state.runtime.state == .stopped {
                    var stopped = CallerReply(value: "", runtimeId: state.runtime.runtimeId)
                    stopped.reason = state.runtime.reason?.rawValue
                    stopped.recoverable = state.runtime.recoverable
                    print(stopped.event("stopped"))
                }
            }
        } catch {
            print(CallerReply(error).event("stopped"))
        }
    }

    private static func reply(_ step: () async throws -> String) async -> CallerReply {
        do {
            return CallerReply(value: try await step())
        } catch {
            return CallerReply(error)
        }
    }

    private static func print(_ event: Value) {
        guard let line = try? event.encoded() else { return }
        FileHandle.standardOutput.write(line + Data("\n".utf8))
    }
}
#endif
