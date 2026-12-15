import Foundation

extension QvacClient {
    public var logs: QvacLogs { QvacLogs(client: self) }
}

/// The worker's logs, as they happen. Each stream stays open until the task
/// reading it ends or is cancelled. Through a session, the worker ends the
/// stream when the session closes.
public struct QvacLogs: Sendable {
    /// The stream id of the SDK server's own logs.
    public static let sdkLogId = QvacLogIds.sdkLogId
    /// The stream id every log is routed into.
    public static let allLogId = QvacLogIds.sdkAllLogId

    let client: QvacClient

    /// The logs of one loaded model.
    public func model(_ modelId: String) -> AsyncThrowingStream<LoggingStreamResponse, Error> {
        stream(id: modelId)
    }

    /// The SDK server's own logs.
    public func sdk() -> AsyncThrowingStream<LoggingStreamResponse, Error> {
        stream(id: Self.sdkLogId)
    }

    /// Every log: the SDK server's and those of every loaded model. Each keeps
    /// its source in `id`.
    public func all() -> AsyncThrowingStream<LoggingStreamResponse, Error> {
        stream(id: Self.allLogId)
    }

    /// The logs of a stream id: a model id, `sdkLogId` or `allLogId`.
    public func stream(id: String) -> AsyncThrowingStream<LoggingStreamResponse, Error> {
        client.loggingStream(LoggingStreamRequest(id: id))
    }
}
