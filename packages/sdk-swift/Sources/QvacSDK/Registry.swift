import Foundation

extension QvacClient {
    public var registry: QvacRegistry { QvacRegistry(client: self) }
}

/// The model registry the worker reads models from. Each call throws
/// `QvacFeatureError` with the worker's reason when the registry refuses it.
public struct QvacRegistry: Sendable {
    let client: QvacClient

    /// Every model in the registry.
    public func list() async throws -> [ModelRegistryListResponseModelsItem] {
        let reply = try await client.modelRegistryList(ModelRegistryListRequest())
        guard reply.success else { throw QvacFeatureError(message: reply.error ?? "Listing the registry failed") }
        return reply.models ?? []
    }

    /// The models matching every filter given. `filter` is free text matched
    /// against the model's metadata.
    public func search(
        filter: String? = nil,
        engine: String? = nil,
        quantization: String? = nil,
        addon: ModelRegistrySearchRequestAddon? = nil
    ) async throws -> [ModelRegistryListResponseModelsItem] {
        let reply = try await client.modelRegistrySearch(
            ModelRegistrySearchRequest(filter: filter, engine: engine, quantization: quantization, addon: addon))
        guard reply.success else { throw QvacFeatureError(message: reply.error ?? "Searching the registry failed") }
        return reply.models ?? []
    }

    /// One model, by the registry source and path the list and search give.
    public func get(source: String, path: String) async throws -> ModelRegistryGetModelResponseModel {
        let reply = try await client.modelRegistryGetModel(
            ModelRegistryGetModelRequest(registryPath: path, registrySource: source))
        guard reply.success, let model = reply.model else {
            throw QvacFeatureError(message: reply.error ?? "The registry has no model at \(source) \(path)")
        }
        return model
    }
}
