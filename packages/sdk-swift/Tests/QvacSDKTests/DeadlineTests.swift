import Foundation
import Testing
@testable import QvacSDK

@Suite struct DeadlineTests {
    @Test func takesTheRequestsWithoutADeadlineFromTheContract() {
        #expect(untrackedRequestTypes.isSuperset(of: ["cancel", "heartbeat", "loggingStream", "unloadModel"]))
        #expect(untrackedRequestTypes.isDisjoint(with: ["completionStream", "loadModel", "embed", "transcribeStream"]))
    }

    @Test func addsTheDeadlineToRequestsThatRegisterWork() async throws {
        let transport = FakeTransport(replies: [
            [#"{"type":"embed","success":true,"embedding":[1]}"#],
            [#"{"type":"heartbeat","number":1}"#],
        ])
        let bounded = try QvacClient(transport: transport).withDeadline(queueMs: 100, runMs: 2000)

        _ = try await bounded.embeddings.embed(modelId: "e1", text: "cat", requestId: "r1")
        _ = try? await bounded.heartbeat()

        #expect(transport.sent[0]["deadline"] == ["queueMs": 100, "runMs": 2000])
        #expect(transport.sent[1]["deadline"] == nil)
    }

    @Test func keepsTheDeadlineARequestCarries() async throws {
        let transport = FakeTransport(replies: [[#"{"type":"modelRegistryList","success":true,"models":[]}"#]])
        let bounded = try QvacClient(transport: transport).withDeadline(idleMs: 50)

        let _: [String: JSONValue] = try await bounded.raw.call([
            "type": "modelRegistryList", "deadline": ["runMs": 9],
        ])

        #expect(transport.sent[0]["deadline"] == ["runMs": 9])
    }

    @Test func refusesADeadlineThatIsNotPositive() throws {
        let client = QvacClient(transport: FakeTransport(replies: []))

        #expect(throws: QvacConfigurationError.self) { try client.withDeadline(queueMs: 0) }
        #expect(throws: QvacConfigurationError.self) { try client.withDeadline() }
    }

    @Test func leavesTheWorkerRunningWhenClosed() async throws {
        let transport = FakeTransport(replies: [])
        let client = QvacClient(transport: transport)

        await (try client.withDeadline(runMs: 1)).close()

        #expect(transport.closed == 0)
    }
}
