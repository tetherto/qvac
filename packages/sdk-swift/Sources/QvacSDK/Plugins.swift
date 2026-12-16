import Foundation

extension QvacClient {
    public var plugins: QvacPlugins { QvacPlugins(client: self) }
}

/// Calls a handler a plugin registers on a loaded model. The contract leaves
/// a handler's parameters and results to the plugin, so both are `JSONValue`.
public struct QvacPlugins: Sendable {
    let client: QvacClient

    /// Calls `handler` once and returns its result.
    public func invoke(
        modelId: String,
        handler: String,
        params: JSONValue = .object([:]),
        requestId: String = qvacRequestId()
    ) async throws -> JSONValue {
        try await client.pluginInvoke(
            PluginInvokeRequest(modelId: modelId, handler: handler, params: params, requestId: requestId)
        ).result
    }

    /// Calls a streaming `handler` and yields each result it sends.
    public func stream(
        modelId: String,
        handler: String,
        params: JSONValue = .object([:]),
        requestId: String = qvacRequestId()
    ) -> AsyncThrowingStream<JSONValue, Error> {
        let responses = client.pluginInvokeStream(
            PluginInvokeStreamRequest(modelId: modelId, handler: handler, params: params, requestId: requestId))
        return AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    for try await response in responses where response.done != true {
                        continuation.yield(response.result)
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}
