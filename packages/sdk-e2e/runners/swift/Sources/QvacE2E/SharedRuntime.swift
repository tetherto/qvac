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
}

/// What a caller reports for one step: a value, or the error the SDK threw.
struct CallerReply: CustomStringConvertible, Sendable {
    /// `kind` is the contract name of a `QvacError`, such as `CAPABILITY_NOT_GRANTED`, or the
    /// Swift type of any other error; `required` is the permission that error names.
    struct Failure: Sendable {
        let kind: String
        let message: String
        let required: String?
    }

    var value: String?
    var error: Failure?

    init(value: String) { self.value = value }

    init(_ error: Error) {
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
        let error = event["error"]
        if let kind = error["kind"].string {
            self.error = Failure(kind: kind, message: jsString(error["message"]), required: error["required"].string)
        }
    }

    func event(_ name: String) -> Value {
        var fields: [String: Value] = ["event": .string(name)]
        if let value { fields["value"] = .string(value) }
        if let error {
            var failure: [String: Value] = ["kind": .string(error.kind), "message": .string(error.message)]
            if let required = error.required { failure["required"] = .string(required) }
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
        Task { [events] in
            do {
                for try await line in output.fileHandleForReading.bytes.lines {
                    // Anything else is not one of the caller's own lines.
                    if let event = try? Value.parse(Data(line.utf8)), event["event"].string != nil { events.put(event) }
                }
            } catch {}
            events.finish()
        }
        // The descriptor travels on stdin, where no other process can read it.
        send(descriptor)
    }

    private func send(_ line: String) {
        input.fileHandleForWriting.write(Data((line + "\n").utf8))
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
        if let line = try? Value.object(["prompt": .string(prompt)]).encoded() { send(String(decoding: line, as: UTF8.self)) }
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

/// The caller process of `shared-runtime-two-callers`. It connects to the runtime of the process
/// that started it and starts none itself.
///
/// arguments: the model id.
/// stdin, first line: the session descriptor.
/// stdin, later lines: a JSON object `{ "prompt": string }` to run a completion with, or `CLOSE`.
/// stdout: one JSON object per line, `{ event: "connected" | "completion" | "closed" | "failed" }`
/// with the step's `value` or `error`.
public enum SharedRuntimeCaller {
    public static func run(modelId: String) async -> Int32 {
        var lines = FileHandle.standardInput.bytes.lines.makeAsyncIterator()
        guard let descriptor = try? await lines.next() else { return 2 }
        let session: QvacSession
        do {
            session = try await QvacSession.connect(descriptor, client: "e2e-caller-process")
        } catch {
            print(CallerReply(error).event("failed"))
            return 2
        }
        print(CallerReply(value: session.id).event("connected"))
        while let line = try? await lines.next() {
            if line == closeLine {
                print(await reply { try await session.close(); return "" }.event("closed"))
                return 0
            }
            let prompt = (try? Value.parse(Data(line.utf8)))?["prompt"].string ?? ""
            print(
                await reply {
                    try await session.client.completion.run(
                        modelId: modelId,
                        history: [.system("You are a helpful assistant. Answer briefly."), .user(prompt)],
                        options: QvacCompletionOptions(generation: QvacGenerationOptions(predict: 24))
                    ).text()
                }.event("completion"))
        }
        try? await session.close()
        return 0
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
