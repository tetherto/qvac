import Foundation
import Testing
@testable import QvacSDK

@Suite struct SystemTests {
    @Test func cancelsOneRequestByItsId() async throws {
        let transport = FakeTransport(replies: [
            [#"{"type":"cancel","success":true,"cancelled":1}"#],
            [#"{"type":"cancel","success":true,"cancelled":0}"#],
        ])
        let client = QvacClient(transport: transport)

        let stopped = try await client.cancel(requestId: "r1", clearCache: true)
        let missed = try await client.cancel(requestId: "r2")

        #expect(stopped)
        #expect(!missed)
        #expect(
            transport.sent == [
                ["type": "cancel", "operation": "request", "requestId": "r1", "clearCache": true],
                ["type": "cancel", "operation": "request", "requestId": "r2"],
            ])
    }

    @Test func cancelsTheRequestsOfAModel() async throws {
        let transport = FakeTransport(replies: [[#"{"type":"cancel","success":true,"cancelled":3}"#]])
        let client = QvacClient(transport: transport)

        let stopped = try await client.cancel(modelId: "m1", kind: .completion)

        #expect(stopped == 3)
        #expect(transport.sent == [["type": "cancel", "operation": "broad", "modelId": "m1", "kind": "completion"]])
    }

    @Test func throwsTheWorkersReasonForARefusedCancel() async throws {
        let transport = FakeTransport(replies: [[#"{"type":"cancel","success":false,"error":"not allowed"}"#]])
        let client = QvacClient(transport: transport)

        await #expect {
            _ = try await client.cancel(requestId: "r1")
        } throws: { ($0 as? QvacFeatureError)?.message == "not allowed" }
    }

    @Test func deletesEachKindOfCache() async throws {
        let done = [#"{"type":"deleteCache","success":true}"#]
        let transport = FakeTransport(replies: [done, done, done, done])
        let client = QvacClient(transport: transport)

        try await client.system.deleteCache(.all)
        try await client.system.deleteCache(.auto)
        try await client.system.deleteCache(.kvEntry(key: "chat", modelId: "m1"))
        try await client.system.deleteCache(.model(source: "registry://a/b"))

        #expect(
            transport.sent == [
                ["type": "deleteCache", "all": true],
                ["type": "deleteCache", "auto": true],
                ["type": "deleteCache", "kvCacheKey": "chat", "modelId": "m1"],
                ["type": "deleteCache", "modelSrc": "registry://a/b"],
            ])
    }

    @Test func throwsTheWorkersReasonForAFailedCacheDeletion() async throws {
        let transport = FakeTransport(replies: [[#"{"type":"deleteCache","success":false,"error":"busy"}"#]])
        let client = QvacClient(transport: transport)

        await #expect {
            try await client.system.deleteCache(.all)
        } throws: { ($0 as? QvacFeatureError)?.message == "busy" }
    }

    @Test func readsWhichContractsThePluginsDeclare() async throws {
        let transport = FakeTransport(replies: [
            [
                #"{"type":"getRuntimeCapabilities","capabilities":[{"id":"completion","version":1,"operations":["completion"],"partialOperations":[]}]}"#
            ]
        ])
        let client = QvacClient(transport: transport)

        let capabilities = try await client.system.runtimeCapabilities()

        #expect(capabilities.declares(.completion, version: 1))
        #expect(!capabilities.declares(.completion, version: 2))
        #expect(!capabilities.declares(.translation, version: 1))
    }
}
