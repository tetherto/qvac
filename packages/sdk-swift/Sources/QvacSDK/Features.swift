import Foundation

extension QvacClient {
    public var speech: QvacSpeech { QvacSpeech(client: self) }
    public var bci: QvacBci { QvacBci(client: self) }
    public var vision: QvacVision { QvacVision(client: self) }
    public var translation: QvacTranslation { QvacTranslation(client: self) }
    public var embeddings: QvacEmbeddings { QvacEmbeddings(client: self) }
    public var media: QvacMedia { QvacMedia(client: self) }
}

/// A failure the friendly API reports: options it rejects, or a run or load the
/// worker ended without a result.
public struct QvacFeatureError: Error, Sendable, CustomStringConvertible {
    public let message: String

    public var description: String { message }
}

/// Audio, image or neural data for a call. The worker reads a file from disk
/// itself; data travels in the request.
public enum QvacDataInput: Sendable, Hashable {
    case file(URL)
    case data(Data)
    case filePath(String)
    case base64(String)
}

public struct QvacTranscriptionSegment: Sendable, Hashable {
    public let text: String
    public let startMs: Double
    public let endMs: Double
    public let append: Bool
    public let id: Double
    /// The 20 ms timestep at which the BCI decode window of this segment began.
    /// Set by BCI streaming with `emit: .delta`, whose `startMs` and `endMs` count
    /// from the window: add `windowStartTimestep * 20` ms to place them on the stream.
    public let windowStartTimestep: Int?

    public init(
        text: String, startMs: Double, endMs: Double, append: Bool, id: Double, windowStartTimestep: Int? = nil
    ) {
        self.text = text
        self.startMs = startMs
        self.endMs = endMs
        self.append = append
        self.id = id
        self.windowStartTimestep = windowStartTimestep
    }
}

public struct QvacTranscriptionResult: Sendable {
    /// Empty when the request asked for `metadata`: the worker then sends the transcript as `segments` only.
    public let text: String
    public let segments: [QvacTranscriptionSegment]
    public let stats: TranscribeResponseStats?
}

public struct QvacVoiceOptions: Sendable, Hashable {
    public var voice: String?
    public var description: String?
    public var emotion: TextToSpeechRequestEmotion?
    public var pitch: String?
    public var pace: TextToSpeechRequestPace?
    public var expressivity: String?
    public var noise: String?
    public var reverb: String?
    public var quality: String?

    public init(
        voice: String? = nil,
        description: String? = nil,
        emotion: TextToSpeechRequestEmotion? = nil,
        pitch: String? = nil,
        pace: TextToSpeechRequestPace? = nil,
        expressivity: String? = nil,
        noise: String? = nil,
        reverb: String? = nil,
        quality: String? = nil
    ) {
        self.voice = voice
        self.description = description
        self.emotion = emotion
        self.pitch = pitch
        self.pace = pace
        self.expressivity = expressivity
        self.noise = noise
        self.reverb = reverb
        self.quality = quality
    }
}

public struct QvacSpeechResult: Sendable {
    /// Mono samples as signed 16-bit values. `pcmBuffer()` gives them as an `AVAudioPCMBuffer`.
    public let samples: [Double]
    /// The rate `samples` play at, from the worker's first audio frame. Models differ, and
    /// `outputSampleRate` or LavaSR change it, so read it instead of assuming one.
    public let sampleRate: Int?
    public let sentenceChunks: [String]
    /// The model's text reply, from models that answer in text as well as audio, such as MOSS-Speech. A reply can
    /// be text only, with `samples` empty.
    public let text: String?
    /// `.cancelled` when the synthesis was cancelled, and `samples` then holds what it made before that.
    public let stopReason: TextToSpeechResponseStopReason?
    /// The speech tokens of models that report them, such as CosyVoice3, in
    /// the order the frames carried them. Nil when the model reports none.
    public let speechTokenIds: [Int]?
    public let stats: TextToSpeechResponseStats?
}

public struct QvacSpeech: Sendable {
    let client: QvacClient

    /// Audio bytes follow the worker's format. Finishing `audio` ends the input.
    public func transcribeStream(_ request: TranscribeStreamRequest, audio: AsyncStream<Data>)
        -> AsyncThrowingStream<TranscribeStreamResponse, Error>
    {
        client.transcribeStream(request, input: audio)
    }

    /// Text chunks are UTF-8 bytes. Frames carry their samples in `buffer`.
    public func synthesizeStream(_ request: TextToSpeechStreamRequest, text: AsyncStream<Data>)
        -> AsyncThrowingStream<TextToSpeechStreamResponse, Error>
    {
        client.textToSpeechStream(request, input: text)
    }

    public func transcribe(
        modelId: String,
        audio: QvacDataInput,
        prompt: String? = nil,
        metadata: Bool = false,
        requestId: String = qvacRequestId()
    ) async throws -> QvacTranscriptionResult {
        let request = TranscribeRequest(
            modelId: modelId, prompt: prompt, metadata: metadata, audioChunk: audio.audioChunk, requestId: requestId)
        var transcript = Transcript()
        let responses: AsyncThrowingStream<TranscribeResponse, Error> = client.streamTyped(request, map: { $0 })
        for try await response in responses {
            if let error = response.error { throw QvacFeatureError(message: "Transcription failed: \(error)") }
            transcript.add(response.text, response.segment, response.stats)
        }
        try Task.checkCancellation()
        return transcript.result
    }

    public func synthesize(modelId: String, text: String, voice: QvacVoiceOptions = QvacVoiceOptions()) async throws
        -> QvacSpeechResult
    {
        let request = TextToSpeechRequest(
            modelId: modelId,
            text: text,
            stream: true,
            description: voice.description,
            voice: voice.voice,
            emotion: voice.emotion,
            pitch: voice.pitch,
            pace: voice.pace,
            expressivity: voice.expressivity,
            noise: voice.noise,
            reverb: voice.reverb,
            quality: voice.quality)
        var samples: [Double] = []
        var sampleRate: Int?
        var sentences: [String] = []
        var text: String?
        var stopReason: TextToSpeechResponseStopReason?
        var speechTokenIds: [Int]?
        var stats: TextToSpeechResponseStats?
        let responses: AsyncThrowingStream<TextToSpeechResponse, Error> = client.streamTyped(request, map: { $0 })
        for try await response in responses {
            samples += response.withDecodedPcm().buffer
            if sampleRate == nil { sampleRate = response.sampleRate }
            if let sentence = response.sentenceChunk { sentences.append(sentence) }
            if let frameText = response.text { text = frameText }
            if let frameStopReason = response.stopReason { stopReason = frameStopReason }
            if let frameTokens = response.speechTokenIds { speechTokenIds = (speechTokenIds ?? []) + frameTokens }
            if let frameStats = response.stats { stats = frameStats }
        }
        try Task.checkCancellation()
        return QvacSpeechResult(
            samples: samples, sampleRate: sampleRate, sentenceChunks: sentences, text: text, stopReason: stopReason,
            speechTokenIds: speechTokenIds, stats: stats)
    }
}

public struct QvacBciStreamOptions: Sendable, Hashable {
    public var windowTimesteps: Int?
    public var hopTimesteps: Int?
    public var emit: BciTranscribeStreamRequestStreamOptsEmit?

    public init(
        windowTimesteps: Int? = nil,
        hopTimesteps: Int? = nil,
        emit: BciTranscribeStreamRequestStreamOptsEmit? = nil
    ) {
        self.windowTimesteps = windowTimesteps
        self.hopTimesteps = hopTimesteps
        self.emit = emit
    }

    func wire() throws -> BciTranscribeStreamRequestStreamOpts? {
        if let windowTimesteps, windowTimesteps <= 0 {
            throw QvacFeatureError(message: "windowTimesteps must be positive")
        }
        if let hopTimesteps, hopTimesteps <= 0 { throw QvacFeatureError(message: "hopTimesteps must be positive") }
        if let windowTimesteps, let hopTimesteps, hopTimesteps >= windowTimesteps {
            throw QvacFeatureError(message: "hopTimesteps must be less than windowTimesteps")
        }
        if windowTimesteps == nil, hopTimesteps == nil, emit == nil { return nil }
        return BciTranscribeStreamRequestStreamOpts(
            windowTimesteps: windowTimesteps, hopTimesteps: hopTimesteps, emit: emit)
    }
}

public struct QvacBci: Sendable {
    let client: QvacClient

    public func transcribe(
        modelId: String,
        neuralData: QvacDataInput,
        metadata: Bool = false,
        requestId: String = qvacRequestId()
    ) async throws -> QvacTranscriptionResult {
        let request = BciTranscribeRequest(
            modelId: modelId, metadata: metadata, neuralData: neuralData.neuralData, requestId: requestId)
        var transcript = Transcript()
        let responses: AsyncThrowingStream<BciTranscribeResponse, Error> = client.streamTyped(request, map: { $0 })
        for try await response in responses {
            if let error = response.error { throw QvacFeatureError(message: "BCI transcription failed: \(error)") }
            transcript.add(response.text, response.segment, response.stats)
        }
        try Task.checkCancellation()
        return transcript.result
    }

    public func transcribeStream(
        modelId: String,
        neuralChunks: AsyncStream<Data>,
        metadata: Bool = false,
        options: QvacBciStreamOptions = QvacBciStreamOptions(),
        requestId: String = qvacRequestId()
    ) async throws -> QvacTranscriptionResult {
        let request = BciTranscribeStreamRequest(
            modelId: modelId, metadata: metadata, streamOpts: try options.wire(), requestId: requestId)
        var transcript = Transcript(replacesText: options.emit == .full)
        let responses: AsyncThrowingStream<BciTranscribeStreamResponse, Error> =
            client.duplexTyped(request, input: neuralChunks, map: { $0 })
        for try await response in responses {
            if let error = response.error {
                throw QvacFeatureError(message: "BCI streaming transcription failed: \(error)")
            }
            transcript.add(response.text, response.segment, response.stats)
        }
        try Task.checkCancellation()
        return transcript.result
    }
}

protocol TranscriptSegment {
    var text: String { get }
    var startMs: Double { get }
    var endMs: Double { get }
    var append: Bool { get }
    var id: Double { get }
    var windowStartTimestep: Int? { get }
}

extension TranscribeResponseSegment: TranscriptSegment {
    var windowStartTimestep: Int? { nil }
}

extension BciTranscribeStreamResponseSegment: TranscriptSegment {}

private struct Transcript {
    var replacesText = false
    var text = ""
    var segments: [QvacTranscriptionSegment] = []
    var stats: TranscribeResponseStats?

    mutating func add(_ piece: String?, _ segment: (any TranscriptSegment)?, _ frameStats: TranscribeResponseStats?) {
        if let piece { text = replacesText ? piece : text + piece }
        if let segment { segments.append(QvacTranscriptionSegment(segment)) }
        if let frameStats { stats = frameStats }
    }

    var result: QvacTranscriptionResult {
        QvacTranscriptionResult(text: text, segments: segments, stats: stats)
    }
}

public struct QvacOcrBlock: Sendable, Hashable {
    public let text: String
    public let boundingBox: [Double]
    public let confidence: Double?
}

public struct QvacOcrResult: Sendable {
    public let blocks: [QvacOcrBlock]
    public let stats: OcrStreamResponseStats?

    public var text: String { blocks.map(\.text).joined(separator: "\n") }
}

public struct QvacClassification: Sendable, Hashable {
    public let label: String
    public let confidence: Double
}

public struct QvacVision: Sendable {
    let client: QvacClient

    public func ocr(
        modelId: String,
        image: QvacDataInput,
        paragraph: Bool = true,
        requestId: String = qvacRequestId()
    ) async throws -> QvacOcrResult {
        let request = OcrStreamRequest(
            modelId: modelId, image: image.ocrImage, options: OcrStreamRequestOptions(paragraph: paragraph),
            requestId: requestId)
        var blocks: [QvacOcrBlock] = []
        var stats: OcrStreamResponseStats?
        let responses: AsyncThrowingStream<OcrStreamResponse, Error> = client.streamTyped(request, map: { $0 })
        for try await response in responses {
            if let error = response.error { throw QvacFeatureError(message: "OCR failed: \(error)") }
            for block in response.blocks ?? [] {
                blocks.append(
                    QvacOcrBlock(
                        text: block.text, boundingBox: (block.bbox ?? []).compactMap(\.numberValue),
                        confidence: block.confidence))
            }
            if let frameStats = response.stats { stats = frameStats }
        }
        try Task.checkCancellation()
        return QvacOcrResult(blocks: blocks, stats: stats)
    }

    /// A file `image` is read here, as the worker takes the image only in the request.
    public func classify(
        modelId: String,
        image: QvacDataInput,
        width: Int? = nil,
        height: Int? = nil,
        channels: Int? = nil,
        topK: Int? = nil,
        requestId: String = qvacRequestId()
    ) async throws -> [QvacClassification] {
        let request = ClassifyRequest(
            modelId: modelId, image: try image.base64Contents(), topK: topK, width: width, height: height,
            channels: channels.map(Double.init), requestId: requestId)
        var results: [QvacClassification] = []
        for try await response in client.classify(request) {
            results += response.results.map { QvacClassification(label: $0.label, confidence: $0.confidence) }
        }
        try Task.checkCancellation()
        return results
    }
}

public struct QvacTranslationFinal: Sendable {
    public let text: String
    public let stats: TranslateResponseStats?
}

/// One running translation. Read `tokens` as it translates, or wait for `final`.
public final class QvacTranslationRun: Sendable {
    public let requestId: String
    public let tokens: AsyncThrowingStream<String, Error>
    private let result: Task<QvacTranslationFinal, Error>
    private let client: QvacClient

    init(requestId: String, client: QvacClient, request: TranslateRequest) {
        self.requestId = requestId
        self.client = client
        let (tokens, sink) = AsyncThrowingStream<String, Error>.makeStream()
        self.tokens = tokens
        result = Task {
            var text = ""
            var stats: TranslateResponseStats?
            do {
                let responses: AsyncThrowingStream<TranslateResponse, Error> = client.streamTyped(request, map: { $0 })
                for try await response in responses {
                    if let error = response.error { throw QvacFeatureError(message: "Translation failed: \(error)") }
                    text += response.token
                    if !response.token.isEmpty { sink.yield(response.token) }
                    if let frameStats = response.stats { stats = frameStats }
                }
            } catch {
                sink.finish(throwing: error)
                throw error
            }
            sink.finish()
            return QvacTranslationFinal(text: text, stats: stats)
        }
    }

    public var final: QvacTranslationFinal {
        get async throws { try await runResult(result) }
    }

    public func text() async throws -> String { try await final.text }

    public func cancel() async throws -> Bool {
        let reply = try await client.cancel(.request(CancelRequestRequest(requestId: requestId)))
        return reply.success && (reply.cancelled ?? 0) > 0
    }
}

/// The engine a translation runs on, with the options it takes.
public enum QvacTranslationEngine: Sendable, Hashable {
    /// A translation model, which translates in the direction fixed when it loads.
    case nmt
    /// A language model, told the target language and, optionally, the source
    /// language and some context.
    case llm(to: String, from: String? = nil, context: String? = nil)
}

public struct QvacTranslation: Sendable {
    let client: QvacClient

    public func run(
        modelId: String,
        text: String,
        engine: QvacTranslationEngine,
        stream: Bool = true,
        requestId: String = qvacRequestId()
    ) -> QvacTranslationRun {
        let request: TranslateRequest
        switch engine {
        case .nmt:
            request = .translateNmtRequest(
                TranslateNmtRequest(
                    modelId: modelId, text: .variant1(text), stream: stream, modelType: .nmt, requestId: requestId))
        case .llm(let to, let from, let context):
            request = .translateLlmRequest(
                TranslateLlmRequest(
                    modelId: modelId, text: text, stream: stream, modelType: .llm, from: from, to: to,
                    context: context, requestId: requestId))
        }
        return QvacTranslationRun(requestId: requestId, client: client, request: request)
    }
}

public struct QvacEmbeddings: Sendable {
    let client: QvacClient

    public func embed(modelId: String, text: String, requestId: String = qvacRequestId()) async throws -> [Double] {
        let vectors = try await embed(modelId: modelId, input: .variant1(text), requestId: requestId)
        guard vectors.count == 1 else { throw QvacFeatureError(message: "Expected one embedding, got \(vectors.count)") }
        return vectors[0]
    }

    public func embed(modelId: String, texts: [String], requestId: String = qvacRequestId()) async throws -> [[Double]] {
        try await embed(modelId: modelId, input: .variant2(texts), requestId: requestId)
    }

    private func embed(modelId: String, input: EmbedTextRequestText, requestId: String) async throws -> [[Double]] {
        let response = try await client.embed(
            .embedTextRequest(EmbedTextRequest(modelId: modelId, text: input, requestId: requestId)))
        guard response.success else { throw QvacFeatureError(message: response.error ?? "Embedding failed") }
        switch response.embedding {
        case .variant1(let vector): return [vector]
        case .variant2(let vectors): return vectors
        }
    }
}

/// How generated PCM audio plays, from the worker's audio frames.
public struct QvacAudioFormat: Sendable, Hashable {
    public let sampleRate: Int
    public let channels: Int
    public let bitsPerSample: Int
}

/// The format a frame names, when it carries audio.
private func audioFormat(sampleRate: Int?, channels: Int?, bitsPerSample: Int?) -> QvacAudioFormat? {
    guard let sampleRate, let channels, let bitsPerSample else { return nil }
    return QvacAudioFormat(sampleRate: sampleRate, channels: channels, bitsPerSample: bitsPerSample)
}

/// The audio file an audio run's `outputFormat` asked for.
public struct QvacEncodedAudio: Sendable, Hashable {
    public let data: Data
    public let format: AudioGenStreamResponseEncodedFormat
    public let mimeType: String
    public let fileExtension: String
}

/// A frame of a media run, with the stats type its engine reports.
public protocol QvacMediaEvent: Sendable {
    associatedtype Stats: Sendable
    var stats: Stats? { get }
}

extension AudioGenStreamResponse: QvacMediaEvent {}
extension DiffusionStreamResponse: QvacMediaEvent {}
extension VideoStreamResponse: QvacMediaEvent {}
extension UpscaleStreamResponse: QvacMediaEvent {}
extension WorldSceneStreamResponse: QvacMediaEvent {}
extension WorldStepStreamResponse: QvacMediaEvent {}

public struct QvacMediaResult<Stats: Sendable>: Sendable {
    /// The bytes of each output frame, in order.
    public let data: [Data]
    /// The format of the PCM in `data` for an audio run; nil for images and video.
    public let audioFormat: QvacAudioFormat?
    /// The file an audio run's `outputFormat` asked for.
    public let encoded: QvacEncodedAudio?
    /// Why encoding that file failed. The PCM in `data` is still complete.
    public let encodeError: AudioGenStreamResponseEncodeError?
    /// The run's stats, typed per engine, such as `DiffusionStreamResponseStats` for a diffusion run.
    public let stats: Stats?
    public let stopReason: String?
}

private func decodedMedia(_ base64: String) throws -> Data {
    guard let data = Data(base64Encoded: base64) else {
        throw QvacWorkerProtocolError("The worker sent media data that is not base64")
    }
    return data
}

/// What the collector keeps from one frame of a media run.
struct QvacMediaFrame: Sendable {
    var data: String?
    var stopReason: String?
    var audioFormat: QvacAudioFormat?
    var encoded: AudioGenStreamResponseEncoded?
    var encodeError: AudioGenStreamResponseEncodeError?
}

/// One running media generation. Read `events` as it generates, or wait for
/// `final`.
public final class QvacMediaRun<Event: QvacMediaEvent>: Sendable {
    public let requestId: String
    public let events: AsyncThrowingStream<Event, Error>
    private let result: Task<QvacMediaResult<Event.Stats>, Error>
    private let client: QvacClient

    init(
        requestId: String,
        client: QvacClient,
        source: AsyncThrowingStream<Event, Error>,
        frame: @escaping @Sendable (Event) -> QvacMediaFrame
    ) {
        self.requestId = requestId
        self.client = client
        let (events, sink) = AsyncThrowingStream<Event, Error>.makeStream()
        self.events = events
        result = Task {
            var data: [Data] = []
            var audioFormat: QvacAudioFormat?
            var encoded: QvacEncodedAudio?
            var encodeError: AudioGenStreamResponseEncodeError?
            var stats: Event.Stats?
            var stopReason: String?
            do {
                for try await event in source {
                    sink.yield(event)
                    let value = frame(event)
                    if let piece = value.data { data.append(try decodedMedia(piece)) }
                    if let format = value.audioFormat { audioFormat = format }
                    if let file = value.encoded {
                        encoded = QvacEncodedAudio(
                            data: try decodedMedia(file.data), format: file.format, mimeType: file.mimeType,
                            fileExtension: file.extension)
                    }
                    if let failure = value.encodeError { encodeError = failure }
                    if let frameStats = event.stats { stats = frameStats }
                    if let reason = value.stopReason { stopReason = reason }
                }
            } catch {
                sink.finish(throwing: error)
                throw error
            }
            sink.finish()
            return QvacMediaResult(
                data: data, audioFormat: audioFormat, encoded: encoded, encodeError: encodeError, stats: stats,
                stopReason: stopReason)
        }
    }

    public var final: QvacMediaResult<Event.Stats> {
        get async throws { try await runResult(result) }
    }

    /// Asks the worker to stop this generation. True when it was still running.
    public func cancel() async throws -> Bool {
        let reply = try await client.cancel(.request(CancelRequestRequest(requestId: requestId)))
        return reply.success && (reply.cancelled ?? 0) > 0
    }
}

/// A request without `requestId` gets one here, so every run can be cancelled.
public struct QvacMedia: Sendable {
    let client: QvacClient

    public func audio(
        modelId: String,
        caption: String,
        durationSeconds: Double? = nil,
        seed: Int? = nil,
        requestId: String = qvacRequestId()
    ) -> QvacMediaRun<AudioGenStreamResponse> {
        audio(
            AudioGenStreamRequest(
                modelId: modelId, caption: caption, seed: seed, duration: durationSeconds, requestId: requestId))
    }

    public func audio(_ request: AudioGenStreamRequest) -> QvacMediaRun<AudioGenStreamResponse> {
        var tracked = request
        let requestId = tracked.requestId ?? qvacRequestId()
        tracked.requestId = requestId
        return QvacMediaRun(requestId: requestId, client: client, source: client.streamTyped(tracked, map: { $0 })) {
            QvacMediaFrame(
                data: $0.data, stopReason: $0.stopReason?.rawValue,
                audioFormat: audioFormat(sampleRate: $0.sampleRate, channels: $0.channels, bitsPerSample: $0.bitsPerSample),
                encoded: $0.encoded, encodeError: $0.encodeError)
        }
    }

    public func diffusion(
        modelId: String,
        prompt: String,
        width: Int? = nil,
        height: Int? = nil,
        steps: Int? = nil,
        seed: Int? = nil,
        requestId: String = qvacRequestId()
    ) -> QvacMediaRun<DiffusionStreamResponse> {
        diffusion(
            DiffusionStreamRequest(
                modelId: modelId, prompt: prompt, width: width, height: height, steps: steps, seed: seed,
                requestId: requestId))
    }

    public func diffusion(_ request: DiffusionStreamRequest) -> QvacMediaRun<DiffusionStreamResponse> {
        var tracked = request
        let requestId = tracked.requestId ?? qvacRequestId()
        tracked.requestId = requestId
        return QvacMediaRun(requestId: requestId, client: client, source: client.streamTyped(tracked, map: { $0 })) { QvacMediaFrame(data: $0.data) }
    }

    public func video(
        modelId: String,
        prompt: String,
        mode: VideoStreamRequestMode = .txt2vid,
        width: Int? = nil,
        height: Int? = nil,
        frames: Int? = nil,
        requestId: String = qvacRequestId()
    ) -> QvacMediaRun<VideoStreamResponse> {
        video(
            VideoStreamRequest(
                modelId: modelId, requestId: requestId, prompt: prompt, width: width, height: height,
                videoFrames: frames, mode: mode))
    }

    public func video(_ request: VideoStreamRequest) -> QvacMediaRun<VideoStreamResponse> {
        var tracked = request
        let requestId = tracked.requestId ?? qvacRequestId()
        tracked.requestId = requestId
        return QvacMediaRun(requestId: requestId, client: client, source: client.streamTyped(tracked, map: { $0 })) { QvacMediaFrame(data: $0.data) }
    }

    /// A file `image` is read here, as the worker takes the image only in the request.
    public func upscale(
        modelId: String,
        image: QvacDataInput,
        repeats: Int? = nil,
        requestId: String = qvacRequestId()
    ) throws -> QvacMediaRun<UpscaleStreamResponse> {
        upscale(
            UpscaleStreamRequest(
                modelId: modelId, image: try image.base64Contents(), repeats: repeats, requestId: requestId))
    }

    public func upscale(_ request: UpscaleStreamRequest) -> QvacMediaRun<UpscaleStreamResponse> {
        var tracked = request
        let requestId = tracked.requestId ?? qvacRequestId()
        tracked.requestId = requestId
        return QvacMediaRun(requestId: requestId, client: client, source: client.streamTyped(tracked, map: { $0 })) { QvacMediaFrame(data: $0.data) }
    }

    /// A file `image` is read here, as the worker takes the image only in the request.
    public func worldScene(
        modelId: String,
        image: QvacDataInput,
        prompt: String,
        width: Int? = nil,
        height: Int? = nil,
        returnPack: Bool? = nil,
        requestId: String = qvacRequestId()
    ) throws -> QvacMediaRun<WorldSceneStreamResponse> {
        worldScene(
            WorldSceneStreamRequest(
                modelId: modelId, requestId: requestId, prompt: prompt, image: try image.base64Contents(),
                width: width, height: height, returnPack: returnPack))
    }

    public func worldScene(_ request: WorldSceneStreamRequest) -> QvacMediaRun<WorldSceneStreamResponse> {
        var tracked = request
        let requestId = tracked.requestId ?? qvacRequestId()
        tracked.requestId = requestId
        return QvacMediaRun(requestId: requestId, client: client, source: client.streamTyped(tracked, map: { $0 })) { QvacMediaFrame(data: $0.data) }
    }

    /// `keys` are the held movement keys.
    public func worldStep(
        modelId: String,
        keys: [WorldStepStreamRequestKeysItem]? = nil,
        requestId: String = qvacRequestId()
    ) -> QvacMediaRun<WorldStepStreamResponse> {
        worldStep(WorldStepStreamRequest(modelId: modelId, requestId: requestId, keys: keys))
    }

    public func worldStep(_ request: WorldStepStreamRequest) -> QvacMediaRun<WorldStepStreamResponse> {
        var tracked = request
        let requestId = tracked.requestId ?? qvacRequestId()
        tracked.requestId = requestId
        return QvacMediaRun(requestId: requestId, client: client, source: client.streamTyped(tracked, map: { $0 })) { QvacMediaFrame(data: $0.data) }
    }
}

/// How a `QvacDataInput` travels: a path the worker reads, or base64 in the request.
private enum QvacWireData {
    case path(String)
    case base64(String)
}

extension QvacDataInput {
    private var wire: QvacWireData {
        switch self {
        case .file(let url): .path(url.path)
        case .filePath(let path): .path(path)
        case .data(let data): .base64(data.base64EncodedString())
        case .base64(let value): .base64(value)
        }
    }

    /// The input as base64, read from disk for a file, for calls that take no path.
    func base64Contents() throws -> String {
        switch wire {
        case .base64(let value): value
        case .path(let path): try Data(contentsOf: URL(fileURLWithPath: path)).base64EncodedString()
        }
    }

    var audioChunk: TranscribeRequestAudioChunk {
        switch wire {
        case .path(let path): .filePath(.init(value: path))
        case .base64(let value): .base64(.init(value: value))
        }
    }

    var neuralData: BciTranscribeRequestNeuralData {
        switch wire {
        case .path(let path): .filePath(.init(value: path))
        case .base64(let value): .base64(.init(value: value))
        }
    }

    var ocrImage: OcrStreamRequestImage {
        switch wire {
        case .path(let path): .filePath(.init(value: path))
        case .base64(let value): .base64(.init(value: value))
        }
    }
}
