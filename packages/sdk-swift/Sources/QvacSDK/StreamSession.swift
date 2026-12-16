import Foundation

/// What one reply frame of a streaming session gives: the events to yield,
/// the stats it carried, and whether it ends the session.
struct QvacStreamStep<Event: Sendable, Stats: Sendable>: Sendable {
    var events: [Event] = []
    var stats: Stats?
    var done = false
}

/// One two-way stream: `write` input as it arrives, `end()` when there is no
/// more, and iterate the session for its events until the worker finishes.
/// `close()` stops both directions early, as does leaving the loop that
/// iterates it or releasing the session while nothing iterates it. A loop whose
/// task is cancelled throws `CancellationError`. A session can be iterated once.
public final class QvacStreamSession<Event: Sendable, Stats: Sendable>: AsyncSequence, Sendable {
    public typealias Element = Event

    /// The request's id, for `client.cancel(requestId:)`.
    public let requestId: String

    private let input: AsyncStream<Data>.Continuation
    private let events: AsyncThrowingStream<Event, Error>
    private let pump: Task<Void, Never>
    private let state: Locked<StreamSessionState<Stats>>

    init<Response: Sendable>(
        requestId: String,
        open: (AsyncStream<Data>) -> AsyncThrowingStream<Response, Error>,
        process: @escaping @Sendable (Response) throws -> QvacStreamStep<Event, Stats>
    ) {
        let (upstream, input) = AsyncStream<Data>.makeStream()
        let source = open(upstream)
        let (events, sink) = AsyncThrowingStream<Event, Error>.makeStream()
        let state = Locked(StreamSessionState<Stats>())
        let pump = Task {
            var failure: Error?
            do {
                for try await response in source {
                    let step = try process(response)
                    if let stats = step.stats { state.withLock { $0.stats = stats } }
                    for event in step.events { sink.yield(event) }
                    if step.done { break }
                }
            } catch {
                failure = error
            }
            // The input closes before the events end, so a write after the last event throws.
            state.withLock { $0.writable = false }
            input.finish()
            sink.finish(throwing: failure)
        }
        sink.onTermination = { _ in pump.cancel() }
        self.requestId = requestId
        self.input = input
        self.events = events
        self.pump = pump
        self.state = state
    }

    /// The stats of the last frame that carried them, once the worker sent them.
    public var stats: Stats? { state.withLock { $0.stats } }

    deinit {
        input.finish()
        pump.cancel()
    }

    /// Sends one chunk of input. Throws `QvacFeatureError` once the input
    /// ended: after `end()` or `close()`, or when the worker finished or
    /// failed the stream.
    public func write(_ chunk: Data) throws {
        let ended = QvacFeatureError(message: "write() called after the session's input ended")
        guard state.withLock({ $0.writable }) else { throw ended }
        if case .terminated = input.yield(chunk) { throw ended }
    }

    /// Ends the input. The events keep coming until the worker finishes.
    public func end() {
        state.withLock { $0.writable = false }
        input.finish()
    }

    /// Ends the input and stops reading the events.
    public func close() {
        end()
        pump.cancel()
    }

    public func makeAsyncIterator() -> Iterator {
        let first = state.withLock { state in
            defer { state.iterated = true }
            return !state.iterated
        }
        guard first else {
            let refused = AsyncThrowingStream<Event, Error> {
                $0.finish(throwing: QvacFeatureError(message: "A stream session can be iterated only once"))
            }
            return Iterator(events: refused.makeAsyncIterator(), reader: nil)
        }
        return Iterator(events: events.makeAsyncIterator(), reader: Reader(session: self))
    }

    /// Holds the session while it is iterated, so a session only a `for` loop
    /// refers to keeps streaming until the loop ends, and closes it once the
    /// loop is left.
    public struct Iterator: AsyncIteratorProtocol {
        var events: AsyncThrowingStream<Event, Error>.Iterator
        let reader: Reader?

        public mutating func next() async throws -> Event? {
            guard let event = try await events.next() else {
                try Task.checkCancellation()
                return nil
            }
            return event
        }
    }

    /// Closes the session when the last copy of its iterator is released.
    final class Reader: Sendable {
        let session: QvacStreamSession

        init(session: QvacStreamSession) {
            self.session = session
        }

        deinit {
            session.close()
        }
    }
}

extension QvacStreamSession where Event == TextToSpeechStreamResponse {
    /// Sends text, such as the token deltas of a completion, as UTF-8.
    public func write(_ text: String) throws {
        try write(Data(text.utf8))
    }
}

struct StreamSessionState<Stats> {
    var writable = true
    var iterated = false
    var stats: Stats?
}

/// One event of a streaming transcription.
public enum QvacTranscriptionEvent: Sendable, Hashable {
    /// Transcribed text, when the request did not ask for `metadata`.
    case text(String)
    /// A transcript segment, when the request asked for `metadata`.
    case segment(QvacTranscriptionSegment)
    /// Voice activity, when the request asked for VAD events or a Parakeet streaming config.
    case vad(TranscribeResponseVad)
    /// The end of a speaker's turn, in the same modes as `vad`.
    case endOfTurn(TranscribeResponseEndOfTurn)
}

extension QvacTranscriptionSegment {
    init(_ segment: any TranscriptSegment) {
        self.init(
            text: segment.text, startMs: segment.startMs, endMs: segment.endMs, append: segment.append, id: segment.id,
            windowStartTimestep: segment.windowStartTimestep)
    }
}

/// The events of one transcription frame. The final `done` frame carries only stats.
func transcriptionStep(
    text: String?,
    segment: (any TranscriptSegment)?,
    vad: TranscribeResponseVad? = nil,
    endOfTurn: TranscribeResponseEndOfTurn? = nil,
    stats: TranscribeResponseStats?,
    done: Bool,
    metadata: Bool
) -> QvacStreamStep<QvacTranscriptionEvent, TranscribeResponseStats> {
    var step = QvacStreamStep<QvacTranscriptionEvent, TranscribeResponseStats>(stats: stats, done: done)
    if done { return step }
    if let vad { step.events.append(.vad(vad)) }
    if let endOfTurn { step.events.append(.endOfTurn(endOfTurn)) }
    if metadata {
        if let segment { step.events.append(.segment(QvacTranscriptionSegment(segment))) }
    } else if let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        step.events.append(.text(text))
    }
    return step
}

extension QvacSpeech {
    /// Opens a streaming transcription: `write` raw audio as it arrives. It
    /// yields `.text`, or `.segment` with `metadata`, and `.vad` and
    /// `.endOfTurn` when `emitVadEvents` or a `parakeetStreamingConfig` asks
    /// for them.
    public func transcribeSession(
        modelId: String,
        prompt: String? = nil,
        metadata: Bool = false,
        emitVadEvents: Bool = false,
        endOfTurnSilenceMs: Int? = nil,
        vadRunIntervalMs: Int? = nil,
        parakeetStreamingConfig: TranscribeStreamRequestParakeetStreamingConfig? = nil,
        requestId: String = qvacRequestId()
    ) -> QvacStreamSession<QvacTranscriptionEvent, TranscribeResponseStats> {
        let request = TranscribeStreamRequest(
            modelId: modelId, prompt: prompt, metadata: metadata ? true : nil,
            emitVadEvents: emitVadEvents ? true : nil, endOfTurnSilenceMs: endOfTurnSilenceMs,
            vadRunIntervalMs: vadRunIntervalMs, parakeetStreamingConfig: parakeetStreamingConfig,
            requestId: requestId)
        return QvacStreamSession(
            requestId: requestId,
            open: { client.duplexTyped(request, input: $0, map: { (frame: TranscribeStreamResponse) in frame }) }
        ) { frame in
            if let error = frame.error { throw QvacFeatureError(message: "Streaming transcription failed: \(error)") }
            return transcriptionStep(
                text: frame.text, segment: frame.segment, vad: frame.vad, endOfTurn: frame.endOfTurn,
                stats: frame.stats, done: frame.done == true, metadata: metadata)
        }
    }

    /// Opens a streaming synthesis: `write` text as it arrives, such as a
    /// completion's tokens. It yields each audio frame with its samples in
    /// `buffer`, the final `done` frame included.
    public func synthesizeSession(
        modelId: String,
        voice: QvacVoiceOptions = QvacVoiceOptions(),
        accumulateSentences: Bool? = nil,
        sentenceDelimiterPreset: TextToSpeechStreamRequestSentenceDelimiterPreset? = nil,
        requestId: String = qvacRequestId()
    ) -> QvacStreamSession<TextToSpeechStreamResponse, TextToSpeechResponseStats> {
        let request = TextToSpeechStreamRequest(
            modelId: modelId, requestId: requestId, accumulateSentences: accumulateSentences,
            sentenceDelimiterPreset: sentenceDelimiterPreset, description: voice.description, voice: voice.voice,
            emotion: voice.emotion, pitch: voice.pitch, pace: voice.pace, expressivity: voice.expressivity,
            noise: voice.noise, reverb: voice.reverb, quality: voice.quality)
        return QvacStreamSession(
            requestId: requestId,
            open: { client.textToSpeechStream(request, input: $0) }
        ) { frame in
            QvacStreamStep(events: [frame], stats: frame.stats, done: frame.done)
        }
    }
}

extension QvacBci {
    /// Opens a streaming BCI transcription: `write` raw neural signal bytes as
    /// they arrive. It yields `.text`, or `.segment` with `metadata`.
    public func transcribeSession(
        modelId: String,
        metadata: Bool = false,
        options: QvacBciStreamOptions = QvacBciStreamOptions(),
        requestId: String = qvacRequestId()
    ) throws -> QvacStreamSession<QvacTranscriptionEvent, TranscribeResponseStats> {
        let request = BciTranscribeStreamRequest(
            modelId: modelId, metadata: metadata ? true : nil, streamOpts: try options.wire(), requestId: requestId)
        return QvacStreamSession(
            requestId: requestId,
            open: { client.duplexTyped(request, input: $0, map: { (frame: BciTranscribeStreamResponse) in frame }) }
        ) { frame in
            if let error = frame.error {
                throw QvacFeatureError(message: "BCI streaming transcription failed: \(error)")
            }
            return transcriptionStep(
                text: frame.text, segment: frame.segment, stats: frame.stats, done: frame.done == true,
                metadata: metadata)
        }
    }
}
