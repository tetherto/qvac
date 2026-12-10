import Foundation
import QvacSDK

/// Answers each request with canned JSON lines and records what was sent.
final class FakeTransport: QvacTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var replies: [[String]]
    private var sentPayloads: [Data] = []
    private var inputReaders: [Task<[Data], Never>] = []
    private var closeCount = 0
    private let repliesAfterInput: Bool

    /// With `repliesAfterInput`, a two-way call sends its replies only once
    /// its input ended, as a worker finishes a stream after its last chunk.
    init(replies: [[String]], repliesAfterInput: Bool = false) {
        self.replies = replies
        self.repliesAfterInput = repliesAfterInput
    }

    var sentBytes: [Data] { lock.withLock { sentPayloads } }

    var closed: Int { lock.withLock { closeCount } }

    var sent: [[String: JSONValue]] {
        lock.withLock { sentPayloads }.map { payload in
            guard case .object(let object) = try! JSONDecoder().decode(JSONValue.self, from: payload) else {
                fatalError("payload is not a JSON object")
            }
            return object
        }
    }

    private func next(_ payload: Data) -> [Data] {
        lock.withLock {
            sentPayloads.append(payload)
            return replies.removeFirst().map { Data($0.utf8) }
        }
    }

    func call(_ payload: Data) async throws -> Data {
        next(payload)[0]
    }

    func stream(_ payload: Data) -> AsyncThrowingStream<Data, Error> {
        let frames = next(payload)
        return AsyncThrowingStream { continuation in
            for frame in frames { continuation.yield(frame) }
            continuation.finish()
        }
    }

    /// The chunks each two-way call sent after its payload, once its input ended.
    func duplexInputs() async -> [[Data]] {
        var inputs: [[Data]] = []
        for reader in lock.withLock({ inputReaders }) { inputs.append(await reader.value) }
        return inputs
    }

    func duplex(_ payload: Data, input: AsyncStream<Data>) -> AsyncThrowingStream<Data, Error> {
        let reader = Task {
            var chunks: [Data] = []
            for await chunk in input { chunks.append(chunk) }
            return chunks
        }
        lock.withLock { inputReaders.append(reader) }
        guard repliesAfterInput else { return stream(payload) }
        let frames = next(payload)
        return AsyncThrowingStream { continuation in
            let replying = Task {
                _ = await reader.value
                for frame in frames { continuation.yield(frame) }
                continuation.finish()
            }
            continuation.onTermination = { _ in replying.cancel() }
        }
    }

    func close() async {
        lock.withLock { closeCount += 1 }
    }
}
