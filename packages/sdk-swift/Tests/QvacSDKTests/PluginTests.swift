import Foundation
import Testing
@testable import QvacSDK

@Suite struct PluginTests {
    @Test func returnsAHandlersResult() async throws {
        let transport = FakeTransport(replies: [[#"{"type":"pluginInvoke","result":{"answer":42}}"#]])
        let client = QvacClient(transport: transport)

        let result = try await client.plugins.invoke(modelId: "m1", handler: "ask", params: ["q": "life"], requestId: "r1")

        #expect(result == ["answer": 42])
        #expect(
            transport.sent == [
                ["type": "pluginInvoke", "modelId": "m1", "handler": "ask", "params": ["q": "life"], "requestId": "r1"]
            ])
    }

    @Test func streamsEachResultUntilTheHandlerIsDone() async throws {
        let transport = FakeTransport(replies: [
            [
                #"{"type":"pluginInvokeStream","result":1}"#,
                #"{"type":"pluginInvokeStream","result":2}"#,
                #"{"type":"pluginInvokeStream","result":null,"done":true}"#,
            ]
        ])
        let client = QvacClient(transport: transport)

        var results: [JSONValue] = []
        for try await result in client.plugins.stream(modelId: "m1", handler: "count") { results.append(result) }

        #expect(results == [1, 2])
        #expect(transport.sent.first?["params"] == [:])
    }
}
