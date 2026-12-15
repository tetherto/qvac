import Foundation
import Testing
@testable import QvacSDK

@Suite struct StreamSessionTests {
    private func events<Stats>(_ session: QvacStreamSession<QvacTranscriptionEvent, Stats>) async throws
        -> [QvacTranscriptionEvent]
    {
        var events: [QvacTranscriptionEvent] = []
        for try await event in session { events.append(event) }
        return events
    }

    @Test func sendsWrittenAudioAndYieldsTheText() async throws {
        let transport = FakeTransport(replies: [
            [
                #"{"type":"transcribeStream","text":"Hello"}"#,
                #"{"type":"transcribeStream","text":"  "}"#,
                #"{"type":"transcribeStream","text":"ignored","done":true,"stats":{"audioDuration":2}}"#,
            ]
        ], repliesAfterInput: true)
        let session = QvacClient(transport: transport).speech.transcribeSession(
            modelId: "w1", emitVadEvents: true, requestId: "r1")

        try session.write(Data([1, 2]))
        session.end()

        #expect(try await events(session) == [.text("Hello")])
        #expect(session.stats?.audioDuration == 2)
        #expect(session.requestId == "r1")
        #expect(await transport.duplexInputs() == [[Data([1, 2])]])
        #expect(
            transport.sent == [
                ["type": "transcribeStream", "modelId": "w1", "emitVadEvents": true, "requestId": "r1"]
            ])
    }

    @Test func yieldsVoiceActivityTurnsAndSegments() async throws {
        let transport = FakeTransport(replies: [
            [
                #"{"type":"transcribeStream","vad":{"speaking":true,"probability":0.9}}"#,
                #"{"type":"transcribeStream","endOfTurn":{"source":"whisper","silenceDurationMs":600}}"#,
                #"{"type":"transcribeStream","text":"Hi","segment":{"text":"Hi","startMs":0,"endMs":300,"append":false,"id":0}}"#,
            ]
        ])
        let session = QvacClient(transport: transport).speech.transcribeSession(
            modelId: "w1", metadata: true, emitVadEvents: true)
        session.end()

        let events = try await events(session)

        #expect(events.count == 3)
        guard case .vad(let vad) = events[0] else { Issue.record("expected VAD first"); return }
        #expect(vad.speaking)
        guard case .endOfTurn(.whisper(let turn)) = events[1] else { Issue.record("expected a turn"); return }
        #expect(turn.silenceDurationMs == 600)
        #expect(events[2] == .segment(QvacTranscriptionSegment(text: "Hi", startMs: 0, endMs: 300, append: false, id: 0)))
    }

    @Test func throwsTheErrorAFrameCarries() async throws {
        let transport = FakeTransport(replies: [[#"{"type":"transcribeStream","error":"bad audio"}"#]])
        let session = QvacClient(transport: transport).speech.transcribeSession(modelId: "w1")
        session.end()

        await #expect {
            _ = try await events(session)
        } throws: { ($0 as? QvacFeatureError)?.message == "Streaming transcription failed: bad audio" }
    }

    @Test func refusesAWriteAfterTheInputEnded() async throws {
        let transport = FakeTransport(replies: [[#"{"type":"transcribeStream","done":true}"#]])
        let session = QvacClient(transport: transport).speech.transcribeSession(modelId: "w1")

        session.end()

        #expect(throws: QvacFeatureError.self) { try session.write(Data([1])) }
    }

    @Test func iteratesOnlyOnce() async throws {
        let transport = FakeTransport(replies: [[#"{"type":"transcribeStream","done":true}"#]])
        let session = QvacClient(transport: transport).speech.transcribeSession(modelId: "w1")
        session.end()

        _ = try await events(session)

        await #expect(throws: QvacFeatureError.self) { _ = try await events(session) }
    }

    @Test func transcribesNeuralSignalsWithTheirOptions() async throws {
        let transport = FakeTransport(replies: [
            [#"{"type":"bciTranscribeStream","text":"move left"}"#, #"{"type":"bciTranscribeStream","done":true}"#]
        ])
        let session = try QvacClient(transport: transport).bci.transcribeSession(
            modelId: "b1", options: QvacBciStreamOptions(windowTimesteps: 8, hopTimesteps: 4), requestId: "r1")
        session.end()

        #expect(try await events(session) == [.text("move left")])
        #expect(
            transport.sent == [
                [
                    "type": "bciTranscribeStream", "modelId": "b1", "requestId": "r1",
                    "streamOpts": ["windowTimesteps": 8, "hopTimesteps": 4],
                ]
            ])
    }

    @Test func yieldsBciSegmentsWithTheirDecodeWindow() async throws {
        let transport = FakeTransport(replies: [
            [
                #"{"type":"bciTranscribeStream","segment":{"text":"move left","startMs":40,"endMs":300,"append":false,"id":0,"windowStartTimestep":150}}"#,
                #"{"type":"bciTranscribeStream","done":true}"#,
            ]
        ])
        let session = try QvacClient(transport: transport).bci.transcribeSession(modelId: "b1", metadata: true)
        session.end()

        #expect(
            try await events(session) == [
                .segment(
                    QvacTranscriptionSegment(
                        text: "move left", startMs: 40, endMs: 300, append: false, id: 0, windowStartTimestep: 150))
            ])
    }

    @Test func synthesizesWrittenTextIntoFrames() async throws {
        let transport = FakeTransport(replies: [
            [
                #"{"type":"textToSpeechStream","buffer":[1,2],"done":false,"sampleRate":24000}"#,
                #"{"type":"textToSpeechStream","buffer":[],"done":true,"stats":{"audioDuration":10}}"#,
            ]
        ], repliesAfterInput: true)
        let session = QvacClient(transport: transport).speech.synthesizeSession(modelId: "t1", requestId: "r1")

        try session.write("Hello ")
        session.end()
        var frames: [TextToSpeechStreamResponse] = []
        for try await frame in session { frames.append(frame) }

        #expect(frames.map(\.buffer) == [[1, 2], []])
        #expect(frames.last?.done == true)
        #expect(session.stats?.audioDuration == 10)
        #expect(await transport.duplexInputs() == [[Data("Hello ".utf8)]])
    }

    @Test func refusesAWriteAfterTheWorkerFinished() async throws {
        let transport = FakeTransport(replies: [[#"{"type":"transcribeStream","text":"Hi","done":true}"#]])
        let session = QvacClient(transport: transport).speech.transcribeSession(modelId: "w1")

        _ = try await events(session)

        #expect(throws: QvacFeatureError.self) { try session.write(Data([1])) }
    }

    @Test func refusesAWriteAfterTheWorkerFailed() async throws {
        let transport = FakeTransport(replies: [[#"{"type":"transcribeStream","error":"bad audio"}"#]])
        let session = QvacClient(transport: transport).speech.transcribeSession(modelId: "w1")

        await #expect(throws: QvacFeatureError.self) { _ = try await events(session) }

        #expect(throws: QvacFeatureError.self) { try session.write(Data([1])) }
    }

    @Test(.timeLimit(.minutes(1))) func endsTheInputOfADroppedSession() async throws {
        let transport = OpenReplyTransport(frames: [])
        do {
            let session = QvacClient(transport: transport).speech.transcribeSession(modelId: "w1")
            try session.write(Data([1]))
        }

        #expect(await transport.input.value == [Data([1])])
    }

    @Test(.timeLimit(.minutes(1))) func streamsASessionOnlyALoopRefersTo() async throws {
        let transport = OpenReplyTransport(frames: [
            #"{"type":"transcribeStream","text":"one"}"#,
            #"{"type":"transcribeStream","text":"two"}"#,
            #"{"type":"transcribeStream","done":true}"#,
        ])

        var texts: [QvacTranscriptionEvent] = []
        for try await event in QvacClient(transport: transport).speech.transcribeSession(modelId: "w1") {
            texts.append(event)
        }

        #expect(texts == [.text("one"), .text("two")])
    }

    @Test(.timeLimit(.minutes(1))) func closesTheSessionWhenTheLoopIsLeft() async throws {
        let transport = OpenReplyTransport(frames: [#"{"type":"transcribeStream","text":"one"}"#])
        let session = QvacClient(transport: transport).speech.transcribeSession(modelId: "w1")
        try session.write(Data([1]))

        for try await _ in session { break }

        try #require(throws: QvacFeatureError.self) { try session.write(Data([2])) }
        #expect(await transport.input.value == [Data([1])])
    }

    @Test(.timeLimit(.minutes(1))) func throwsWhenTheLoopsTaskIsCancelled() async throws {
        let transport = OpenReplyTransport(frames: [#"{"type":"transcribeStream","text":"one"}"#])
        let session = QvacClient(transport: transport).speech.transcribeSession(modelId: "w1")
        let (received, signal) = AsyncStream<Void>.makeStream()
        let loop = Task {
            for try await _ in session { signal.yield() }
        }

        for await _ in received { break }
        loop.cancel()

        await #expect(throws: CancellationError.self) { try await loop.value }
    }
}

/// Answers a two-way call with `frames` and keeps its reply stream open, as a
/// worker does while it waits for more input. `input` completes with the
/// chunks sent once the input ends.
private final class OpenReplyTransport: QvacTransport, @unchecked Sendable {
    private let frames: [String]
    private let reader = Locked<Task<[Data], Never>?>(nil)
    private let replies = Locked<[AsyncThrowingStream<Data, Error>.Continuation]>([])

    init(frames: [String]) {
        self.frames = frames
    }

    var input: Task<[Data], Never> { reader.withLock { $0! } }

    func call(_ payload: Data) async throws -> Data { throw QvacFeatureError(message: "unused") }

    func stream(_ payload: Data) -> AsyncThrowingStream<Data, Error> {
        AsyncThrowingStream { $0.finish(throwing: QvacFeatureError(message: "unused")) }
    }

    func duplex(_ payload: Data, input: AsyncStream<Data>) -> AsyncThrowingStream<Data, Error> {
        reader.withLock {
            $0 = Task {
                var chunks: [Data] = []
                for await chunk in input { chunks.append(chunk) }
                return chunks
            }
        }
        let (stream, continuation) = AsyncThrowingStream<Data, Error>.makeStream()
        for frame in frames { continuation.yield(Data(frame.utf8)) }
        replies.withLock { $0.append(continuation) }
        return stream
    }

    func close() async {}
}
