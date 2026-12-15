import AVFoundation
import Foundation
import Testing
@testable import QvacSDK

@Suite struct FeatureTests {
    @Test func embedsOneTextAndSeveral() async throws {
        let transport = FakeTransport(replies: [
            [#"{"type":"embed","success":true,"embedding":[0.5,0.25]}"#],
            [#"{"type":"embed","success":true,"embedding":[[1,0],[0,1]]}"#],
        ])
        let client = QvacClient(transport: transport)

        let one = try await client.embeddings.embed(modelId: "e1", text: "cat", requestId: "r1")
        let many = try await client.embeddings.embed(modelId: "e1", texts: ["cat", "dog"])

        #expect(one == [0.5, 0.25])
        #expect(many == [[1, 0], [0, 1]])
        #expect(
            transport.sent.first
                == ["type": .string("embed"), "modelId": .string("e1"), "text": .string("cat"), "requestId": .string("r1")])
    }

    @Test func transcribesIntoTextSegmentsAndStats() async throws {
        let frames = [
            #"{"type":"transcribe","text":"Hello ","segment":{"text":"Hello","startMs":0,"endMs":500,"append":false,"id":0}}"#,
            #"{"type":"transcribe","text":"world","done":true,"stats":{"audioDuration":1.5,"totalSegments":1}}"#,
        ]
        let transport = FakeTransport(replies: [frames])
        let client = QvacClient(transport: transport)

        let result = try await client.speech.transcribe(modelId: "w1", audio: .filePath("/a.wav"))

        #expect(result.text == "Hello world")
        #expect(result.segments == [QvacTranscriptionSegment(text: "Hello", startMs: 0, endMs: 500, append: false, id: 0)])
        #expect(result.stats?.audioDuration == 1.5)
        #expect(result.stats?.totalSegments == 1)
        #expect(transport.sent.first?["audioChunk"] == .object(["type": .string("filePath"), "value": .string("/a.wav")]))
    }

    @Test func sendsAFileAsItsPathAndDataAsBase64() async throws {
        let done = [#"{"type":"transcribe","text":"","done":true}"#]
        let transport = FakeTransport(replies: [done, done])
        let client = QvacClient(transport: transport)

        _ = try await client.speech.transcribe(modelId: "w1", audio: .file(URL(fileURLWithPath: "/a.wav")))
        _ = try await client.speech.transcribe(modelId: "w1", audio: .data(Data([0x01, 0x02])))

        #expect(
            transport.sent.map { $0["audioChunk"] } == [
                .object(["type": .string("filePath"), "value": .string("/a.wav")]),
                .object(["type": .string("base64"), "value": .string("AQI=")]),
            ])
    }

    @Test func readsAFileImageForACallThatTakesOnlyBase64() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).jpg")
        try Data([0x01, 0x02]).write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        let transport = FakeTransport(replies: [
            [#"{"type":"classify","results":[{"label":"cat","confidence":0.9}],"done":true}"#]
        ])
        let client = QvacClient(transport: transport)

        let results = try await client.vision.classify(modelId: "c1", image: .file(url))

        #expect(results == [QvacClassification(label: "cat", confidence: 0.9)])
        #expect(transport.sent.first?["image"] == .string("AQI="))
    }

    @Test func synthesizesSamplesFromPcmAndBuffer() async throws {
        let pcm = Data([0x01, 0x00, 0xFF, 0xFF]).base64EncodedString()
        let frames = [
            #"{"type":"textToSpeech","buffer":[],"pcm":"\#(pcm)","sampleRate":24000,"done":false,"sentenceChunk":"Hi."}"#,
            #"{"type":"textToSpeech","buffer":[7],"pcm":"","done":true}"#,
        ]
        let transport = FakeTransport(replies: [frames])
        let client = QvacClient(transport: transport)

        let result = try await client.speech.synthesize(
            modelId: "t1", text: "Hi.", voice: QvacVoiceOptions(emotion: .happy, pace: .slow))

        #expect(result.samples == [1, -1, 7])
        #expect(result.sampleRate == 24000)
        #expect(result.sentenceChunks == ["Hi."])
        #expect(transport.sent.first?["emotion"] == .string("happy"))
        #expect(transport.sent.first?["pace"] == .string("slow"))
    }

    @Test func keepsATextOnlyReply() async throws {
        let frames = [#"{"type":"textToSpeech","buffer":[],"text":"Four.","done":true,"stopReason":"completed"}"#]
        let client = QvacClient(transport: FakeTransport(replies: [frames]))

        let result = try await client.speech.synthesize(modelId: "m1", text: "What is 2+2?")

        #expect(result.samples.isEmpty)
        #expect(result.text == "Four.")
        #expect(result.stopReason == .completed)
    }

    @Test func joinsTheSpeechTokensOfEveryFrame() async throws {
        let frames = [
            #"{"type":"textToSpeech","buffer":[1],"done":false,"speechTokenIds":[4,5]}"#,
            #"{"type":"textToSpeech","buffer":[2],"done":false}"#,
            #"{"type":"textToSpeech","buffer":[],"done":true,"speechTokenIds":[6]}"#,
        ]
        let silent = [#"{"type":"textToSpeech","buffer":[3],"done":true}"#]
        let client = QvacClient(transport: FakeTransport(replies: [frames, silent]))

        let spoken = try await client.speech.synthesize(modelId: "t1", text: "Hello.")
        let plain = try await client.speech.synthesize(modelId: "t1", text: "Hello.")

        #expect(spoken.speechTokenIds == [4, 5, 6])
        #expect(plain.speechTokenIds == nil)
    }

    @Test func reportsACancelledSynthesisWithWhatItMade() async throws {
        let frames = [
            #"{"type":"textToSpeech","buffer":[5],"done":false}"#,
            #"{"type":"textToSpeech","buffer":[],"done":true,"stopReason":"cancelled"}"#,
        ]
        let client = QvacClient(transport: FakeTransport(replies: [frames]))

        let result = try await client.speech.synthesize(modelId: "t1", text: "Hello there.")

        #expect(result.samples == [5])
        #expect(result.stopReason == .cancelled)
    }

    @Test func givesSpeechAsAMonoFloatBuffer() throws {
        let result = QvacSpeechResult(
            samples: [16384, -32768], sampleRate: 24000, sentenceChunks: [], text: nil, stopReason: nil,
            speechTokenIds: nil, stats: nil)

        let buffer = try #require(result.pcmBuffer())

        #expect(buffer.format.sampleRate == 24000)
        #expect(buffer.format.channelCount == 1)
        #expect(buffer.frameLength == 2)
        #expect(buffer.floatChannelData?[0][0] == 0.5)
        #expect(buffer.floatChannelData?[0][1] == -1)
    }

    @Test func translatesWithAnLlmToItsTargetLanguage() async throws {
        let frames = [
            #"{"type":"translate","token":"Bon"}"#,
            #"{"type":"translate","token":"jour","done":true}"#,
        ]
        let transport = FakeTransport(replies: [frames])
        let client = QvacClient(transport: transport)

        let run = client.translation.run(modelId: "m1", text: "Hello", engine: .llm(to: "fr"))
        var tokens: [String] = []
        for try await token in run.tokens { tokens.append(token) }

        #expect(tokens == ["Bon", "jour"])
        #expect(try await run.text() == "Bonjour")
        #expect(transport.sent.first?["modelType"] == .string("llm"))
        #expect(transport.sent.first?["to"] == .string("fr"))
    }

    @Test func translatesWithAnNmtModelInItsLoadedDirection() async throws {
        let transport = FakeTransport(replies: [[#"{"type":"translate","token":"Bonjour","done":true}"#]])
        let client = QvacClient(transport: transport)

        let text = try await client.translation.run(modelId: "m1", text: "Hello", engine: .nmt).text()

        #expect(text == "Bonjour")
        #expect(transport.sent.first?["modelType"] == .string("nmt"))
        #expect(transport.sent.first?["to"] == nil)
    }

    @Test func collectsMediaFramesAndGivesARunItsRequestId() async throws {
        let frames = [
            #"{"type":"diffusionStream","step":1,"totalSteps":2}"#,
            #"{"type":"diffusionStream","data":"aW1n","done":true,"stats":{"totalWallMs":10}}"#,
        ]
        let transport = FakeTransport(replies: [frames])
        let client = QvacClient(transport: transport)

        let run = client.media.diffusion(DiffusionStreamRequest(modelId: "d1", prompt: "a cat"))
        let final = try await run.final

        #expect(final.data == [Data("img".utf8)])
        #expect(final.audioFormat == nil)
        #expect(final.stats?.totalWallMs == 10)
        #expect(transport.sent.first?["requestId"] == .string(run.requestId))
    }

    @Test func failsAMediaRunWhoseDataIsNotBase64() async {
        let frames = [#"{"type":"diffusionStream","data":"not base64!","done":true}"#]
        let client = QvacClient(transport: FakeTransport(replies: [frames]))

        await #expect(throws: QvacWorkerProtocolError.self) {
            try await client.media.diffusion(DiffusionStreamRequest(modelId: "d1", prompt: "a cat")).final
        }
    }

    @Test func keepsTheAudioFormatOfGeneratedAudio() async throws {
        let frames = [
            #"{"type":"audioGenStream","data":"AAA=","sampleRate":32000,"channels":1,"bitsPerSample":16,"done":false}"#,
            #"{"type":"audioGenStream","data":"AQE=","sampleRate":32000,"channels":1,"bitsPerSample":16,"done":true}"#,
        ]
        let client = QvacClient(transport: FakeTransport(replies: [frames]))

        let final = try await client.media.audio(modelId: "a1", caption: "rain").final

        #expect(final.data == [Data([0, 0]), Data([1, 1])])
        #expect(final.audioFormat == QvacAudioFormat(sampleRate: 32000, channels: 1, bitsPerSample: 16))
    }

    @Test func keepsTheEncodedFileOfGeneratedAudio() async throws {
        let frames = [
            #"{"type":"audioGenStream","data":"AAA=","sampleRate":32000,"channels":1,"bitsPerSample":16,"done":false}"#,
            #"{"type":"audioGenStream","encoded":{"data":"UklGRg==","format":"wav","mimeType":"audio/wav","extension":"wav"},"done":true}"#,
        ]
        let client = QvacClient(transport: FakeTransport(replies: [frames]))

        let final = try await client.media.audio(
            AudioGenStreamRequest(modelId: "a1", caption: "rain", outputFormat: .wav)
        ).final

        #expect(final.data == [Data([0, 0])])
        #expect(final.encoded?.data == Data("RIFF".utf8))
        #expect(final.encoded?.format == .wav)
        #expect(final.encodeError == nil)
    }

    @Test func keepsWhyEncodingGeneratedAudioFailed() async throws {
        let frames = [
            #"{"type":"audioGenStream","data":"AAA=","sampleRate":32000,"channels":1,"bitsPerSample":16,"done":false}"#,
            #"{"type":"audioGenStream","encodeError":{"format":"flac","details":"encoder unavailable"},"done":true}"#,
        ]
        let client = QvacClient(transport: FakeTransport(replies: [frames]))

        let final = try await client.media.audio(
            AudioGenStreamRequest(modelId: "a1", caption: "rain", outputFormat: .flac)
        ).final

        #expect(final.data == [Data([0, 0])])
        #expect(final.encoded == nil)
        #expect(final.encodeError?.format == .flac)
        #expect(final.encodeError?.details == "encoder unavailable")
    }

    @Test func rejectsBciWindowsThatCannotSlide() async {
        let client = QvacClient(transport: FakeTransport(replies: []))
        let (input, feed) = AsyncStream<Data>.makeStream()
        feed.finish()

        await #expect(throws: QvacFeatureError.self) {
            try await client.bci.transcribeStream(
                modelId: "b1", neuralChunks: input,
                options: QvacBciStreamOptions(windowTimesteps: 4, hopTimesteps: 4))
        }
    }

    @Test func appendsDeltaUpdatesAndKeepsTheLatestFullOne() async throws {
        let delta = [
            #"{"type":"bciTranscribeStream","text":"Hello"}"#,
            #"{"type":"bciTranscribeStream","text":" world","done":true}"#,
        ]
        let full = [
            #"{"type":"bciTranscribeStream","text":"Hello"}"#,
            #"{"type":"bciTranscribeStream","text":"Hello world","done":true}"#,
        ]
        let client = QvacClient(transport: FakeTransport(replies: [delta, full]))
        let (input, feed) = AsyncStream<Data>.makeStream()
        feed.finish()

        let appended = try await client.bci.transcribeStream(modelId: "b1", neuralChunks: input)
        let replaced = try await client.bci.transcribeStream(
            modelId: "b1", neuralChunks: input, options: QvacBciStreamOptions(emit: .full))

        #expect(appended.text == "Hello world")
        #expect(replaced.text == "Hello world")
    }

    @Test func keepsTheDecodeWindowOfABciSegment() async throws {
        let frames = [
            #"{"type":"bciTranscribeStream","segment":{"text":"Hello","startMs":40,"endMs":300,"append":false,"id":0,"windowStartTimestep":150}}"#,
            #"{"type":"bciTranscribeStream","done":true}"#,
        ]
        let client = QvacClient(transport: FakeTransport(replies: [frames]))
        let (input, feed) = AsyncStream<Data>.makeStream()
        feed.finish()

        let result = try await client.bci.transcribeStream(modelId: "b1", neuralChunks: input, metadata: true)

        #expect(
            result.segments == [
                QvacTranscriptionSegment(
                    text: "Hello", startMs: 40, endMs: 300, append: false, id: 0, windowStartTimestep: 150)
            ])
    }
}
