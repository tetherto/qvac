import Foundation

extension QvacClient {
    /// Returns a client on the same worker whose requests carry these
    /// deadlines, each in milliseconds. The worker fails a call with a
    /// `QvacError` of kind `.serverDeadlineExceeded` when one passes. A deadline can
    /// shorten the one the runtime configuration sets and never lengthens it.
    ///
    /// - `queueMs`: longest wait for an admission slot on the model.
    /// - `idleMs`: longest gap between two progress events of a streaming call.
    /// - `runMs`: longest run, from admission to the end of the request.
    /// - `loadMs`: longest model load, from the end of the download.
    ///
    /// A request that already carries a `deadline` keeps its own. Closing the
    /// returned client leaves the worker running; closing this one shuts it down.
    public func withDeadline(
        queueMs: Int? = nil,
        idleMs: Int? = nil,
        runMs: Int? = nil,
        loadMs: Int? = nil
    ) throws -> QvacClient {
        let fields = ["queueMs": queueMs, "idleMs": idleMs, "runMs": runMs, "loadMs": loadMs]
        var deadline: [String: JSONValue] = [:]
        for (key, value) in fields {
            guard let value else { continue }
            guard value > 0 else {
                throw QvacConfigurationError("\(key) must be a positive number of milliseconds, got \(value)")
            }
            deadline[key] = .number(Double(value))
        }
        guard !deadline.isEmpty else {
            throw QvacConfigurationError("withDeadline needs at least one deadline")
        }
        let stamped = JSONValue.object(deadline)
        return QvacClient(
            transport: RewritingTransport(
                inner: transport,
                rewrite: { request in
                    guard case .string(let type) = request["type"], !untrackedRequestTypes.contains(type),
                        request["deadline"] == nil
                    else { return request }
                    var request = request
                    request["deadline"] = stamped
                    return request
                },
                onClose: {}))
    }
}
