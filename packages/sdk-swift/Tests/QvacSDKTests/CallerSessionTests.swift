import Foundation
import Testing
@testable import QvacSDK

@Suite struct CallerSessionTests {
    private func openedSession(_ replies: [[String]]) async throws -> (QvacSession, FakeTransport) {
        let transport = FakeTransport(
            replies: [[#"{"type":"openSession","success":true,"sessionId":"ignored"}"#]] + replies)
        let session = try await QvacClient(transport: transport).openSession(name: "harness", grant: ["runtime/loadModel"])
        return (session, transport)
    }

    @Test func takesTheOwnerOnlyOperationsFromTheContract() {
        #expect(ownerOnlyRequestTypes.isSuperset(of: ["suspend", "resume", "deleteCache", "openSession", "closeSession"]))
        #expect(ownerOnlyRequestTypes.isDisjoint(with: ["loadModel", "completionStream", "cancel", "loggingStream"]))
    }

    @Test func opensASessionWithItsNameAndGrant() async throws {
        let (session, transport) = try await openedSession([])

        #expect(
            transport.sent == [
                ["type": "openSession", "sessionId": .string(session.id), "name": "harness", "grant": ["runtime/loadModel"]]
            ])
        #expect(session.name == "harness")
        #expect(session.grant == ["runtime/loadModel"])
    }

    @Test func sendsEveryRequestAsTheSession() async throws {
        let (session, transport) = try await openedSession([
            [#"{"type":"embed","success":true,"embedding":[1]}"#]
        ])

        let _: [String: JSONValue] = try await session.client.raw.call([
            "type": "embed", "modelId": "e1", "text": "cat", "sessionId": "another",
        ])

        #expect(transport.sent[1]["sessionId"] == .string(session.id))
    }

    @Test func tracksTheModelsTheSessionHolds() async throws {
        let (session, _) = try await openedSession([
            [#"{"type":"loadModel","success":true,"modelId":"m1"}"#],
            [#"{"type":"unloadModel","success":true,"released":true}"#],
        ])

        _ = try await session.client.models.load(source: "https://example.com/m.gguf", modelType: "llm")
        #expect(session.isModelHeld("m1"))

        _ = try await session.client.models.unload("m1")
        #expect(!session.isModelHeld("m1"))
    }

    @Test func refusesOwnerOnlyOperationsBeforeSending() async throws {
        let (session, transport) = try await openedSession([])

        await #expect {
            _ = try await session.client.system.pause()
        } throws: { ($0 as? QvacOwnerOnlyError)?.operation == "suspend" }
        await #expect(throws: QvacOwnerOnlyError.self) { try await session.client.system.deleteCache(.all) }
        #expect(transport.sent.count == 1)
    }

    @Test func closesThroughTheOwnerAndRefusesLaterCalls() async throws {
        let (session, transport) = try await openedSession([
            [#"{"type":"loadModel","success":true,"modelId":"m1"}"#],
            [#"{"type":"closeSession","success":true,"sessionId":"s"}"#],
        ])
        _ = try await session.client.models.load(source: "https://example.com/m.gguf", modelType: "llm")

        try await session.close()

        #expect(transport.sent.last == ["type": "closeSession", "sessionId": .string(session.id)])
        #expect(transport.closed == 0)
        await #expect {
            _ = try await session.client.embeddings.embed(modelId: "m1", text: "cat")
        } throws: { ($0 as? QvacModelHandleInvalidatedError)?.modelId == "m1" }
        await #expect(throws: QvacSessionClosedError.self) {
            _ = try await session.client.embeddings.embed(modelId: "other", text: "cat")
        }
        await #expect(throws: QvacSessionClosedError.self) { try await session.close() }
    }
}
