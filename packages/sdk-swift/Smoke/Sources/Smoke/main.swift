import Foundation
import QvacSDK
import QvacWorker

func check(_ label: String, _ passed: Bool, _ detail: String) {
    print("\(passed ? "ok" : "FAIL") \(label): \(detail)")
    if !passed { exit(1) }
}

let worker = try await QvacWorker.start(timeout: 60)
let client = try await QvacClient.connect(ipc: worker.ipc, worklet: worker.worklet)

let heartbeat = try await client.heartbeat()
check("heartbeat", heartbeat.type == "heartbeat", heartbeat.type)

let resources = try await client.getSystemResources(GetSystemResourcesRequest())
check("system resources", resources.type == "getSystemResources", resources.type)

let unload = try await client.unloadModel(UnloadModelRequest(modelId: "missing"))
check("unload a missing model", !unload.success, unload.error ?? "-")

do {
    let (input, feed) = AsyncStream<Data>.makeStream()
    feed.finish()
    for try await _ in client.transcribeStream(TranscribeStreamRequest(modelId: "missing"), input: input) {}
    check("two-way stream on a missing model", false, "ended without an error")
} catch let error as QvacError {
    check("two-way stream on a missing model", error.kind != nil, "\(error.name)")
}

do {
    let session = client.speech.transcribeSession(modelId: "missing")
    session.end()
    for try await _ in session {}
    check("streaming session on a missing model", false, "ended without an error")
} catch let error as QvacError {
    check("streaming session on a missing model", error.kind != nil, "\(error.name)")
}

let capabilities = try await client.system.runtimeCapabilities()
check("runtime capabilities", !capabilities.capabilities.isEmpty, "\(capabilities.capabilities.count) contracts")

let cancelled = try await client.cancel(requestId: "missing")
check("cancel an unknown request", !cancelled, "nothing stopped")

do {
    _ = try await client.withDeadline(queueMs: 10_000).embeddings.embed(modelId: "missing", text: "cat")
    check("call with a deadline", false, "embedded with no model")
} catch let error as QvacError {
    check("call with a deadline", error.kind != nil, "\(error.name)")
}

let session = try await client.openSession(name: "smoke")
let sessionResources = try await session.client.system.resources()
check("call through a session", sessionResources.type == "getSystemResources", session.id)
do {
    _ = try await session.client.system.pause()
    check("owner-only call through a session", false, "paused")
} catch let error as QvacOwnerOnlyError {
    check("owner-only call through a session", error.operation == "suspend", error.operation)
}
try await session.close()
print("ok closed a session")

await client.close()
print("ok closed")
