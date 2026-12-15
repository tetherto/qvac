import Foundation
import Testing
@testable import QvacSDK

@Suite struct TrainingTests {
    @Test func reportsProgressAndReturnsTheResult() async throws {
        let progress = """
            {"type":"finetune:progress","modelId":"m1","isTrain":true,"loss":null,"lossUncertainty":null,\
            "accuracy":null,"accuracyUncertainty":null,"globalSteps":3,"currentEpoch":0,"currentBatch":3,\
            "totalBatches":10,"elapsedMs":30,"etaMs":70,"is_train":true,"loss_uncertainty":null,\
            "accuracy_uncertainty":null,"global_steps":3,"current_epoch":0,"current_batch":3,\
            "total_batches":10,"elapsed_ms":30,"eta_ms":70}
            """
        let transport = FakeTransport(replies: [[progress, #"{"type":"finetune","status":"COMPLETED"}"#]])
        let client = QvacClient(transport: transport)
        let steps = Locked<[Int]>([])

        let result = try await client.training.run(
            modelId: "m1",
            options: FinetuneRunRequestOptions(
                trainDatasetDir: "/data", validation: .none(FinetuneRunRequestOptionsValidationNone()),
                outputParametersDir: "/out"),
            requestId: "r1"
        ) { update in steps.withLock { $0.append(update.globalSteps) } }

        #expect(result.status == .completed)
        #expect(steps.withLock { $0 } == [3])
        #expect(transport.sent.first?["operation"] == "start")
        #expect(transport.sent.first?["withProgress"] == true)
        #expect(transport.sent.first?["options"] == ["trainDatasetDir": "/data", "validation": ["type": "none"], "outputParametersDir": "/out"])
    }

    @Test func pausesAndCancelsARun() async throws {
        let transport = FakeTransport(replies: [
            [#"{"type":"finetune","status":"PAUSED"}"#],
            [#"{"type":"finetune","status":"CANCELLED"}"#],
        ])
        let client = QvacClient(transport: transport)

        let paused = try await client.training.stop(modelId: "m1")
        let cancelled = try await client.training.stop(modelId: "m1", operation: .cancel)

        #expect(paused.status == .paused)
        #expect(cancelled.status == .cancelled)
        #expect(
            transport.sent == [
                ["type": "finetune", "modelId": "m1", "operation": "pause"],
                ["type": "finetune", "modelId": "m1", "operation": "cancel"],
            ])
    }
}
