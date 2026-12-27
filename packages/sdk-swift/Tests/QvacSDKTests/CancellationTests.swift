import Foundation
import Testing
@testable import QvacSDK

/// Sends `frames` on each stream and then keeps it open, as a worker still
/// working does. `opened` yields once a stream is open; `sent` records payloads.
final class OpenStreamTransport: QvacTransport, @unchecked Sendable {
    private let frames: [String]
    private let lock = NSLock()
    private var payloads: [Data] = []
    private let openedSink: AsyncStream<Void>.Continuation
    let opened: AsyncStream<Void>

    init(frames: [String]) {
        self.frames = frames
        (opened, openedSink) = AsyncStream<Void>.makeStream()
    }

    var sentTypes: [String] {
        lock.withLock { payloads }.compactMap { payload in
            guard case .object(let object) = try? JSONDecoder().decode(JSONValue.self, from: payload) else { return nil }
            return object["type"]?.stringValue
        }
    }

    func waitUntilOpened() async {
        var iterator = opened.makeAsyncIterator()
        _ = await iterator.next()
    }

    func call(_ payload: Data) async throws -> Data {
        lock.withLock { payloads.append(payload) }
        return Data(#"{"type":"cancel","success":true,"cancelled":1}"#.utf8)
    }

    func stream(_ payload: Data) -> AsyncThrowingStream<Data, Error> {
        lock.withLock { payloads.append(payload) }
        let frames = frames
        let openedSink = openedSink
        return AsyncThrowingStream { continuation in
            for frame in frames { continuation.yield(Data(frame.utf8)) }
            openedSink.yield()
        }
    }

    func duplex(_ payload: Data, input: AsyncStream<Data>) -> AsyncThrowingStream<Data, Error> {
        stream(payload)
    }

    func close() async {}
}

@Suite struct CancellationTests {
    @Test func aCancelledTranscriptionThrowsInsteadOfReturningPartText() async {
        let transport = OpenStreamTransport(frames: [#"{"type":"transcribe","text":"Hello "}"#])
        let client = QvacClient(transport: transport)

        let call = Task { try await client.speech.transcribe(modelId: "w1", audio: .filePath("/a.wav")) }
        await transport.waitUntilOpened()
        call.cancel()

        await #expect(throws: CancellationError.self) { try await call.value }
    }

    @Test func aCancelledLoadThrowsCancellationError() async {
        let transport = OpenStreamTransport(frames: [
            #"{"type":"modelProgress","downloaded":5,"total":10,"percentage":50,"downloadKey":"k"}"#
        ])
        let client = QvacClient(transport: transport)

        let call = Task {
            try await client.models.load(source: "pear://k/m.gguf", modelType: "llm", onProgress: { _ in })
        }
        await transport.waitUntilOpened()
        call.cancel()

        await #expect(throws: CancellationError.self) { try await call.value }
    }

    @Test func aCancelledWaitOnARunStopsWaitingAndLeavesTheRunGoing() async throws {
        let transport = OpenStreamTransport(frames: [
            #"{"type":"completionStream","events":[{"type":"contentDelta","seq":0,"text":"a"}]}"#
        ])
        let client = QvacClient(transport: transport)
        let run = try client.completion.run(modelId: "m1", prompt: "Hi")

        let wait = Task { try await run.text() }
        await transport.waitUntilOpened()
        wait.cancel()

        await #expect(throws: CancellationError.self) { try await wait.value }
        #expect(transport.sentTypes == ["completionStream"])
        _ = try await run.cancel()
        #expect(transport.sentTypes == ["completionStream", "cancel"])
    }
}
