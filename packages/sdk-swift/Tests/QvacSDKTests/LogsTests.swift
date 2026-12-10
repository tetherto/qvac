import Foundation
import Testing
@testable import QvacSDK

@Suite struct LogsTests {
    @Test func streamsTheLogsOfEachSource() async throws {
        let log = #"{"type":"loggingStream","id":"m1","level":"warn","namespace":"llm","message":"slow","timestamp":1}"#
        let transport = FakeTransport(replies: [[log], [], []])
        let client = QvacClient(transport: transport)

        var logs: [LoggingStreamResponse] = []
        for try await entry in client.logs.model("m1") { logs.append(entry) }
        for try await _ in client.logs.sdk() {}
        for try await _ in client.logs.all() {}

        #expect(logs.map(\.message) == ["slow"])
        #expect(logs.first?.level == .warn)
        #expect(
            transport.sent == [
                ["type": "loggingStream", "id": "m1"],
                ["type": "loggingStream", "id": "__engine__"],
                ["type": "loggingStream", "id": "__all__"],
            ])
    }
}
