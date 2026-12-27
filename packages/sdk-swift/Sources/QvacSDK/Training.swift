import Foundation

extension QvacClient {
    public var training: QvacTraining { QvacTraining(client: self) }
}

/// Fine-tunes a loaded model.
public struct QvacTraining: Sendable {
    let client: QvacClient

    /// Starts a fine-tune, or resumes a paused one, and returns its result.
    /// `onProgress` gets each progress update.
    public func run(
        modelId: String,
        options: FinetuneRunRequestOptions,
        operation: FinetuneRunRequestOperation = .start,
        requestId: String = qvacRequestId(),
        onProgress: (@Sendable (FinetuneProgressResponse) -> Void)? = nil
    ) async throws -> FinetuneResponse {
        let request = runRequest(modelId, options, operation, requestId)
        guard let onProgress else { return try await client.finetune(request) }
        for try await event in client.finetuneWithProgress(request) {
            switch event {
            case .progress(let progress): onProgress(progress)
            case .result(let response): return response
            }
        }
        try Task.checkCancellation()
        throw QvacFeatureError(message: "Fine-tuning \(modelId) ended without a result")
    }

    /// Streams each progress update of a fine-tune, then its result.
    public func runWithProgress(
        modelId: String,
        options: FinetuneRunRequestOptions,
        operation: FinetuneRunRequestOperation = .start,
        requestId: String = qvacRequestId()
    ) -> AsyncThrowingStream<QvacProgressEvent<FinetuneProgressResponse, FinetuneResponse>, Error> {
        client.finetuneWithProgress(runRequest(modelId, options, operation, requestId))
    }

    /// The status of the fine-tune these options describe, such as `.paused`.
    public func state(modelId: String, options: FinetuneGetStateRequestOptions) async throws -> FinetuneResponse {
        try await client.finetune(.finetuneGetStateRequest(FinetuneGetStateRequest(modelId: modelId, options: options)))
    }

    /// Pauses the model's running fine-tune, to resume later, or cancels it.
    public func stop(modelId: String, operation: FinetuneStopRequestOperation = .pause) async throws
        -> FinetuneResponse
    {
        try await client.finetune(.finetuneStopRequest(FinetuneStopRequest(modelId: modelId, operation: operation)))
    }

    private func runRequest(
        _ modelId: String,
        _ options: FinetuneRunRequestOptions,
        _ operation: FinetuneRunRequestOperation,
        _ requestId: String
    ) -> FinetuneRequest {
        .finetuneRunRequest(
            FinetuneRunRequest(modelId: modelId, options: options, operation: operation, requestId: requestId))
    }
}
