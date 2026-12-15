import Foundation

/// Waits for the result of a run. A cancelled caller stops waiting with
/// `CancellationError`, and the run goes on until its own `cancel()`.
func runResult<Value: Sendable>(_ run: Task<Value, Error>) async throws -> Value {
    let waiter = RunWaiter<Value>()
    Task { waiter.finish(await run.result) }
    return try await withTaskCancellationHandler {
        try await withCheckedThrowingContinuation { waiter.wait($0) }
    } onCancel: {
        waiter.finish(.failure(CancellationError()))
    }
}

/// Resumes its one waiter with the first outcome it is given.
private final class RunWaiter<Value: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<Value, Error>?
    private var outcome: Result<Value, Error>?

    func wait(_ continuation: CheckedContinuation<Value, Error>) {
        lock.lock()
        guard let outcome else {
            self.continuation = continuation
            lock.unlock()
            return
        }
        lock.unlock()
        continuation.resume(with: outcome)
    }

    func finish(_ result: Result<Value, Error>) {
        lock.lock()
        guard outcome == nil else {
            lock.unlock()
            return
        }
        outcome = result
        let waiting = continuation
        continuation = nil
        lock.unlock()
        waiting?.resume(with: result)
    }
}
