import Foundation
import Testing
@testable import QvacSDK

@Suite struct RegistryTests {
    @Test func sendsTheFiltersOfASearch() async throws {
        let transport = FakeTransport(replies: [
            [#"{"type":"modelRegistrySearch","success":true,"models":[]}"#],
            [#"{"type":"modelRegistryList","success":true}"#],
        ])
        let client = QvacClient(transport: transport)

        let found = try await client.registry.search(filter: "qwen", quantization: "q4")
        let all = try await client.registry.list()

        #expect(found.isEmpty)
        #expect(all.isEmpty)
        #expect(
            transport.sent == [
                ["type": "modelRegistrySearch", "filter": "qwen", "quantization": "q4"],
                ["type": "modelRegistryList"],
            ])
    }

    @Test func throwsTheWorkersReasonForARefusedQuery() async throws {
        let transport = FakeTransport(replies: [
            [#"{"type":"modelRegistryList","success":false,"error":"offline"}"#],
            [#"{"type":"modelRegistryGetModel","success":true}"#],
        ])
        let client = QvacClient(transport: transport)

        await #expect {
            _ = try await client.registry.list()
        } throws: { ($0 as? QvacFeatureError)?.message == "offline" }
        await #expect(throws: QvacFeatureError.self) { _ = try await client.registry.get(source: "s", path: "p") }
        #expect(transport.sent.last == ["type": "modelRegistryGetModel", "registrySource": "s", "registryPath": "p"])
    }
}
