import Foundation

/// Passes each request to `inner` after `rewrite` changes its JSON object.
/// `close()` runs `onClose`, so a client over it can leave the worker running.
struct RewritingTransport: QvacTransport {
    let inner: any QvacTransport
    let rewrite: @Sendable ([String: JSONValue]) throws -> [String: JSONValue]
    let onClose: @Sendable () async -> Void

    func call(_ payload: Data) async throws -> Data {
        try await inner.call(try rewritten(payload))
    }

    func stream(_ payload: Data) -> AsyncThrowingStream<Data, Error> {
        do {
            return inner.stream(try rewritten(payload))
        } catch {
            return AsyncThrowingStream { $0.finish(throwing: error) }
        }
    }

    func duplex(_ payload: Data, input: AsyncStream<Data>) -> AsyncThrowingStream<Data, Error> {
        do {
            return inner.duplex(try rewritten(payload), input: input)
        } catch {
            return AsyncThrowingStream { $0.finish(throwing: error) }
        }
    }

    func close() async {
        await onClose()
    }

    private func rewritten(_ payload: Data) throws -> Data {
        guard case .object(let request) = try JSONDecoder().decode(JSONValue.self, from: payload) else {
            return payload
        }
        return try encodeForWorker(try rewrite(request))
    }
}
