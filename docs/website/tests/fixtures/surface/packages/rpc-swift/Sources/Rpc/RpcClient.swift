import Foundation

/// Starts here.
public final class RpcClient: Sendable {
  let link: any RpcLink

  public init(link: any RpcLink, name: String = "main") {
    self.link = link
  }

  public func run<Result>(isolation: isolated (any Actor)? = #isolation, _ body: (RpcClient) async throws -> Result) async throws -> Result {
    try await body(self)
  }

  func secret() {}
}

public protocol RpcLink: Sendable {
  /// Sends a message.
  func send(_ payload: [String: JSONValue]) async throws -> [String: JSONValue]
}

extension RpcClient {
  public var engines: RpcEngines { RpcEngines(client: self) }
}

public struct RpcEngines: Sendable {
  let client: RpcClient

  /// The last one.
  public var last: String {
    get async throws { "" }
  }

  public func each(_ body: @escaping @Sendable (Int, String) async throws -> Void) {}

  /// Opens an engine, see ``OpenRequest``.
  ///
  /// - Parameters:
  ///   - config: options of the engine,
  ///     one by one.
  /// - Returns: the id.
  /// - Throws: when it does not open.
  public func open(_ engine: String, with config: [String: JSONValue]? = nil) async throws -> String {
    try await send(engine, config)
  }

  public func open(_ request: OpenRequest) async throws -> String { try await client.open(request) }

  private func send(_ engine: String, _ config: [String: JSONValue]?) async throws -> String {
    try await client.open(OpenRequest(engine: engine, config: config))
  }

  @available(*, deprecated, message: "Use `open` instead")
  public func start(onEnd: (@Sendable (Int) -> Void)? = nil) -> AsyncStream<[String: [Int]]> { fatalError() }
}

public enum RpcEvent: Sendable {
  case text(String)
  case part(index: Int, last: Bool), end
}

public struct RpcMessage: Sendable {
  public let role: String
  public static let empty = RpcMessage(role: "user")
}

public indirect enum JSONValue: Sendable {
  case null
  case array([JSONValue])
}
