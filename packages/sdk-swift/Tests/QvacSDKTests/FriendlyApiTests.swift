import Foundation
import Testing
import os
@testable import QvacSDK

@Suite struct FriendlyApiTests {
    @Test func loadsAModelConstantThroughTheCustomPluginShape() async throws {
        let transport = FakeTransport(replies: [[#"{"type":"loadModel","success":true,"modelId":"m1"}"#]])
        let client = QvacClient(transport: transport)

        let modelId = try await client.models.load(Models.QWEN3_600M_INST_Q4)

        #expect(modelId == "m1")
        #expect(
            transport.sent == [[
                "type": .string("loadModel"),
                "modelSrc": .string(Models.QWEN3_600M_INST_Q4.src),
                "modelName": .string("QWEN3_600M_INST_Q4"),
                "sha256Checksum": .string(Models.QWEN3_600M_INST_Q4.sha256Checksum),
                "modelType": .string("llamacpp-completion"),
            ]])
    }

    @Test func reportsLoadProgressAndReturnsTheModelId() async throws {
        let transport = FakeTransport(replies: [[
            #"{"type":"modelProgress","downloaded":5,"total":10,"percentage":50,"downloadKey":"k"}"#,
            #"{"type":"loadModel","success":true,"modelId":"m1"}"#,
        ]])
        let client = QvacClient(transport: transport)
        let seen = OSAllocatedUnfairLock(initialState: [Double]())

        let modelId = try await client.models.load(Models.QWEN3_600M_INST_Q4) { progress in
            seen.withLock { $0.append(progress.percentage) }
        }

        #expect(modelId == "m1")
        #expect(seen.withLock { $0 } == [50])
        #expect(transport.sent.first?["withProgress"] == .bool(true))
    }

    @Test func reportsWhetherAnUnloadedModelLeftMemory() async throws {
        let transport = FakeTransport(replies: [
            [#"{"type":"unloadModel","success":true,"released":true,"unloaded":false}"#],
            [#"{"type":"unloadModel","success":false,"error":"unknown model"}"#],
        ])
        let client = QvacClient(transport: transport)

        let result = try await client.models.unload("m1")
        await #expect(throws: QvacFeatureError.self) { try await client.models.unload("m2") }

        #expect(result == QvacUnloadResult(released: true, unloaded: false))
    }

    @Test func throwsTheWorkersReasonForAFailedLoad() async {
        let transport = FakeTransport(replies: [[#"{"type":"loadModel","success":false,"error":"no space"}"#]])
        let client = QvacClient(transport: transport)

        await #expect(throws: QvacFeatureError.self) {
            try await client.models.load(Models.QWEN3_600M_INST_Q4)
        }
    }

    @Test func splitsAGlimmerTurnIntoAnswerAndReasoning() {
        let think = " to=self<|message|>Recall.<|eom|>"
        let answer = "<|start|>assistant to=user<|message|>"
        let call = "<|start|>assistant to=f<|message|><atem:function_calls></atem:function_calls>"
        let cases: [(String, String, String)] = [
            (think + answer + "Paris", "Paris", "Recall."),
            ("to=user<|message|>A\nB", "A\nB", ""),
            (think + answer + "Paris<|eom|><|start|>assistant to=us", "Paris", "Recall."),
            (think + call, "", "Recall."),
            ("Send it to=user today", "Send it to=user today", ""),
        ]
        for (raw, content, reasoning) in cases {
            #expect(cacheableContent(raw) == content)
            #expect(assistantReasoning(raw) == reasoning)
        }
    }

    @Test func reducesAnInklingTurnToItsAnswerForTheCache() {
        let think = "<|message_model|><|content_thinking|>Recall.<|end_message|>"
        func answer(_ text: String) -> String { "<|message_model|><|content_text|>\(text)<|end_message|>" }
        let cases: [(String, String)] = [
            (think + answer("Paris"), "Paris"),
            (think + answer("A") + "\n" + answer("B"), "A\nB"),
            ("<|message_model|><|content_thinking|>Use <|content_text|>secret plan<|end_message|>" + answer("Paris"), "Paris"),
            ("<|message_model|><|content_thinking|>Greet them." + answer("Hello!"), "Hello!"),
            ("<|message_model|><|content_text|>A" + answer("B"), "AB"),
            (#"<|message_model|>web_search<|content_invoke_tool_json|>{"name":"web_search"}"# + answer("Done"), ""),
            ("The header is <|message_model|>.", "The header is <|message_model|>."),
        ]
        for (raw, expected) in cases { #expect(cacheableContent(raw) == expected) }
    }

    @Test func readsReasoningFromRawText() {
        #expect(assistantReasoning("<think>\nplan\n</think>\n\nParis.") == "plan")
        #expect(assistantReasoning("<think>a</think>\n<THINK> b </THINK>y") == "a\n\nb")
        #expect(assistantReasoning("<think>a</think>Wrap it in <think>b</think>.") == "a")
        #expect(assistantReasoning("<think>cut off") == "cut off")
        #expect(assistantReasoning("<think>cut off", closedOnly: true) == "")
        #expect(assistantReasoning("Paris.") == "")
        #expect(assistantReasoning(
            "<|message_model|><|content_thinking|>Recall.<|end_message|><|message_model|><|content_text|>Paris<|end_message|>")
            == "Recall.")
        #expect(QvacMessage.assistant("Paris.", reasoning: "plan").wire.reasoning == "plan")
        #expect(QvacMessage.assistant("Paris.").wire.reasoning == nil)
    }

    @Test func sendsAPromptAsTheOnlyUserTurn() async throws {
        let frames = [
            #"{"type":"completionStream","done":true,"events":[{"type":"contentDelta","seq":0,"text":"Hi"},{"type":"completionDone","seq":1,"stopReason":"eos"}]}"#
        ]
        let transport = FakeTransport(replies: [frames])
        let client = QvacClient(transport: transport)

        let text = try await client.completion.run(modelId: "m1", prompt: "Hello").text()

        #expect(text == "Hi")
        #expect(transport.sent.first?["history"] == [["role": "user", "content": "Hello"]])
    }

    @Test func iteratesARunAsItsTokens() async throws {
        let frames = [
            #"{"type":"completionStream","events":[{"type":"contentDelta","seq":0,"text":"a"}]}"#,
            #"{"type":"completionStream","done":true,"events":[{"type":"contentDelta","seq":1,"text":"b"},{"type":"completionDone","seq":2,"stopReason":"eos"}]}"#,
        ]
        let client = QvacClient(transport: FakeTransport(replies: [frames]))

        var tokens: [String] = []
        for try await token in try client.completion.run(modelId: "m1", prompt: "Hello") { tokens.append(token) }

        #expect(tokens == ["a", "b"])
    }

    @Test func writesJsonFromLiterals() {
        let value: JSONValue = ["tools": true, "ctx": 4096, "temp": 0.5, "stop": ["\n"], "name": "q"]

        #expect(
            value
                == .object([
                    "tools": .bool(true), "ctx": .number(4096), "temp": .number(0.5),
                    "stop": .array([.string("\n")]), "name": .string("q"),
                ]))
    }

    @Test func runsACompletionIntoEventsTokensAndAFinalResult() async throws {
        let frames = [
            #"{"type":"completionStream","events":[{"type":"contentDelta","seq":0,"text":"Hel"},{"type":"thinkingDelta","seq":1,"text":"hmm"}]}"#,
            #"{"type":"completionStream","events":[{"type":"contentDelta","seq":2,"text":"lo"},{"type":"futureEvent","seq":3,"x":1}]}"#,
            #"{"type":"completionStream","done":true,"events":[{"type":"completionStats","seq":4,"stats":{"tokensPerSecond":12.5,"backendDevice":"gpu","extra":7}},{"type":"completionDone","seq":5,"stopReason":"eos","raw":{"fullText":"<think>hmm</think>Hello"}}]}"#,
        ]
        let transport = FakeTransport(replies: [frames])
        let client = QvacClient(transport: transport)

        let run = try client.completion.run(
            modelId: "m1", history: [.system("Be brief."), .user("Hi")],
            options: QvacCompletionOptions(requestId: "r1"))

        var tokens: [String] = []
        for try await token in run.tokens { tokens.append(token) }
        var unknown: [String] = []
        for try await event in run.events {
            if case .unknown(_, let payload) = event { unknown.append(payload["type"]?.stringValue ?? "") }
        }
        let final = try await run.final

        #expect(tokens == ["Hel", "lo"])
        #expect(unknown == ["futureEvent"])
        #expect(final.text == "Hello")
        #expect(final.thinking == "hmm")
        #expect(final.stopReason == "eos")
        #expect(final.stats?.tokensPerSecond == 12.5)
        #expect(final.stats?.backendDevice == "gpu")
        #expect(final.stats?.raw["extra"] == .number(7))
        #expect(final.cacheableAssistantContent == "Hello")

        let sent = try #require(transport.sent.first)
        #expect(sent["requestId"] == .string("r1"))
        #expect(sent["stream"] == .bool(true))
        #expect(sent["generationParams"] == .object(["predict": .number(-1)]))
        #expect(
            sent["history"]
                == .array([
                    .object(["role": .string("system"), "content": .string("Be brief.")]),
                    .object(["role": .string("user"), "content": .string("Hi")]),
                ]))
    }

    @Test func sendsOrderedPartsOfAUserTurn() async throws {
        let done = #"{"type":"completionStream","done":true,"events":[{"type":"completionDone","seq":0,"stopReason":"eos"}]}"#
        let transport = FakeTransport(replies: [[done]])
        let client = QvacClient(transport: transport)

        _ = try await client.completion.run(
            modelId: "m1", history: [.user(parts: [.text("What is this?"), .media(URL(fileURLWithPath: "/a.png"))])]
        ).final

        let history = try #require(transport.sent.first?["history"])
        #expect(
            history
                == .array([
                    .object([
                        "role": .string("user"),
                        "content": .array([
                            .object(["type": .string("text"), "text": .string("What is this?")]),
                            .object(["type": .string("media"), "path": .string("/a.png")]),
                        ]),
                    ])
                ]))
    }

    @Test func failsTheFinalResultOfACancelledRunWithWhatItHad() async throws {
        let frames = [
            #"{"type":"completionStream","events":[{"type":"contentDelta","seq":0,"text":"One"}]}"#,
            #"{"type":"completionStream","done":true,"events":[{"type":"completionDone","seq":1,"stopReason":"cancelled"}]}"#,
        ]
        let client = QvacClient(transport: FakeTransport(replies: [frames]))
        let run = try client.completion.run(modelId: "m1", history: [.user("Count")])

        await #expect {
            _ = try await run.final
        } throws: { error in
            guard let error = error as? QvacCompletionCancelledError else { return false }
            return error.partial.text == "One"
        }
    }

    @Test func failsTheFinalResultOfARunThatEndsWithAnError() async throws {
        let frames = [
            #"{"type":"completionStream","done":true,"events":[{"type":"completionDone","seq":0,"stopReason":"error","error":{"message":"context full"}}]}"#
        ]
        let client = QvacClient(transport: FakeTransport(replies: [frames]))
        let run = try client.completion.run(modelId: "m1", history: [.user("Hi")])

        await #expect {
            _ = try await run.final
        } throws: { error in
            (error as? QvacFeatureError)?.message == "context full"
        }
    }

    @Test func streamsTheAnswerTextOfEachFrame() async throws {
        let frames = [
            #"{"type":"completionStream","events":[{"type":"contentDelta","seq":0,"text":"a"},{"type":"rawDelta","seq":1,"text":"x"},{"type":"contentDelta","seq":2,"text":"b"}]}"#,
            #"{"type":"completionStream","done":true,"events":[{"type":"completionDone","seq":3,"stopReason":"eos"}]}"#,
        ]
        let client = QvacClient(transport: FakeTransport(replies: [frames]))
        let request = CompletionStreamRequest(history: [QvacMessage.user("Hi").wire], modelId: "m1", stream: true)

        var texts: [String] = []
        for try await text in client.completion.text(request) { texts.append(text) }

        #expect(texts == ["ab", ""])
    }
}
