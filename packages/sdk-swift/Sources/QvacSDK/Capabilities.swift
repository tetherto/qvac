import Foundation

extension QvacClient {
    public var models: QvacModels { QvacModels(client: self) }
    public var completion: QvacCompletion { QvacCompletion(client: self) }
    public var system: QvacSystem { QvacSystem(client: self) }
    public var raw: QvacRaw { QvacRaw(client: self) }
}

public struct QvacUnloadResult: Sendable, Hashable {
    /// This caller's hold on the model was released.
    public let released: Bool
    /// The model left memory. False while another session still holds it.
    public let unloaded: Bool
}

public struct QvacModels: Sendable {
    let client: QvacClient

    /// Loads with the fully typed request, including engine-specific
    /// configuration, and returns the model id. Throws `QvacFeatureError` with
    /// the worker's reason when it loads no model.
    public func load(_ request: LoadModelRequest) async throws -> String {
        try loadedModelId(try await client.loadModel(request))
    }

    /// Loads `source` with an untyped `modelConfig` and returns the model id.
    /// `onProgress` gets each download update. Use the `LoadModelRequest`
    /// overload for typed engine configuration.
    public func load(
        source: String,
        modelType: String,
        modelName: String? = nil,
        requestId: String? = nil,
        modelConfig: [String: JSONValue]? = nil,
        onProgress: (@Sendable (ModelProgressResponse) -> Void)? = nil
    ) async throws -> String {
        guard let onProgress else {
            return try await load(sourceLoadRequest(source, modelType, modelName, requestId, modelConfig, withProgress: nil))
        }
        let events = loadWithProgress(
            source: source, modelType: modelType, modelName: modelName, requestId: requestId, modelConfig: modelConfig)
        for try await event in events {
            switch event {
            case .progress(let progress): onProgress(progress)
            case .result(let response): return try loadedModelId(response)
            }
        }
        try Task.checkCancellation()
        throw QvacFeatureError(message: "Loading \(source) ended without a result")
    }

    /// Streams each download update of a load, then the worker's reply.
    public func loadWithProgress(
        source: String,
        modelType: String,
        modelName: String? = nil,
        requestId: String? = nil,
        modelConfig: [String: JSONValue]? = nil
    ) -> AsyncThrowingStream<QvacProgressEvent<ModelProgressResponse, LoadModelResponse>, Error> {
        client.loadModelWithProgress(
            sourceLoadRequest(source, modelType, modelName, requestId, modelConfig, withProgress: true))
    }

    /// Loads a model constant with its engine and returns the model id.
    public func load(
        _ model: ModelConstant,
        requestId: String? = nil,
        modelConfig: [String: JSONValue]? = nil,
        onProgress: (@Sendable (ModelProgressResponse) -> Void)? = nil
    ) async throws -> String {
        try await load(
            source: model.src, modelType: model.engine, modelName: model.name, requestId: requestId,
            modelConfig: modelConfig, onProgress: onProgress)
    }

    /// Streams each download update of loading a model constant, then the
    /// worker's reply.
    public func loadWithProgress(
        _ model: ModelConstant,
        requestId: String? = nil,
        modelConfig: [String: JSONValue]? = nil
    ) -> AsyncThrowingStream<QvacProgressEvent<ModelProgressResponse, LoadModelResponse>, Error> {
        loadWithProgress(
            source: model.src, modelType: model.engine, modelName: model.name, requestId: requestId,
            modelConfig: modelConfig)
    }

    /// Releases this caller's hold on the model. The model leaves memory once no
    /// session holds it. Throws `QvacFeatureError` with the worker's reason when
    /// the unload fails.
    @discardableResult
    public func unload(_ modelId: String, clearStorage: Bool? = nil) async throws -> QvacUnloadResult {
        let response = try await client.unloadModel(UnloadModelRequest(modelId: modelId, clearStorage: clearStorage))
        guard response.success else {
            throw QvacFeatureError(message: response.error ?? "Unloading \(modelId) failed")
        }
        return QvacUnloadResult(released: response.released ?? true, unloaded: response.unloaded ?? true)
    }

    public func info(name: String) async throws -> GetModelInfoResponse {
        try await client.getModelInfo(GetModelInfoRequest(name: name))
    }

    public func loadedInfo(modelId: String) async throws -> GetLoadedModelInfoResponse {
        try await client.getLoadedModelInfo(GetLoadedModelInfoRequest(modelId: modelId))
    }

    public func assessFit(_ request: AssessModelFitRequest) async throws -> AssessModelFitResponse {
        try await client.assessModelFit(request)
    }

    public func download(source: String, requestId: String? = nil, seed: Bool? = nil) async throws
        -> DownloadAssetResponse
    {
        try await client.downloadAsset(DownloadAssetRequest(assetSrc: source, seed: seed, requestId: requestId))
    }

    public func downloadWithProgress(source: String, requestId: String? = nil, seed: Bool? = nil)
        -> AsyncThrowingStream<QvacProgressEvent<ModelProgressResponse, DownloadAssetResponse>, Error>
    {
        client.downloadAssetWithProgress(
            DownloadAssetRequest(assetSrc: source, withProgress: true, seed: seed, requestId: requestId))
    }
}

private func loadedModelId(_ response: LoadModelResponse) throws -> String {
    guard response.success, let modelId = response.modelId else {
        throw QvacFeatureError(message: response.error ?? "The worker loaded no model")
    }
    return modelId
}

// The custom-plugin variant takes any modelType with an untyped modelConfig. A
// built-in engine gets the same JSON through it as through its own variant.
private func sourceLoadRequest(
    _ source: String,
    _ modelType: String,
    _ modelName: String?,
    _ requestId: String?,
    _ modelConfig: [String: JSONValue]?,
    withProgress: Bool?
) -> LoadModelRequest {
    .loadModelSrcRequest(
        .loadModelCustomPluginRequest(
            LoadModelCustomPluginRequest(
                modelSrc: source,
                modelName: modelName,
                withProgress: withProgress,
                requestId: requestId,
                modelType: modelType,
                modelConfig: modelConfig)))
}

/// Pausing and resuming change the runtime for every caller.
public struct QvacSystem: Sendable {
    let client: QvacClient

    public func pause() async throws -> SuspendResponse {
        try await client.suspend(SuspendRequest())
    }

    public func resume() async throws -> ResumeResponse {
        try await client.resume(ResumeRequest())
    }

    public func state() async throws -> StateResponse {
        try await client.state(StateRequest())
    }

    public func resources(includeUsageSnapshot: Bool = false) async throws -> GetSystemResourcesResponse {
        try await client.getSystemResources(GetSystemResourcesRequest(sample: includeUsageSnapshot))
    }
}

/// Untyped JSON calls, for requests outside the generated types.
public struct QvacRaw: Sendable {
    let client: QvacClient

    public func call(_ payload: [String: JSONValue]) async throws -> [String: JSONValue] {
        try await client.callTyped(payload)
    }

    public func stream(_ payload: [String: JSONValue]) -> AsyncThrowingStream<[String: JSONValue], Error> {
        client.streamTyped(payload, map: { $0 })
    }

    public func duplex(_ payload: [String: JSONValue], input: AsyncStream<Data>)
        -> AsyncThrowingStream<[String: JSONValue], Error>
    {
        client.duplexTyped(payload, input: input, map: { $0 })
    }
}
