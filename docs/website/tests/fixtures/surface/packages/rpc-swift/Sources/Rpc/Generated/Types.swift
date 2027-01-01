import Foundation

public indirect enum OpenRequest: Codable {
    case `byEngine`(OpenEngine)
    case `byId`(OpenById)
}

public indirect enum OpenEngine: Codable {
    case `text`(OpenText)
    case `other`(OpenOther)
}

public struct OpenText: Codable {
    public var `type`: String
    public var engine: String
    public var config: OpenTextConfig
    public var parent: Node?
}

public struct OpenTextConfig: Codable {
    public var maxSize: Int?
}

public struct OpenOther: Codable {
    public var `type`: String
    public var engine: String
    public var config: [String: JSONValue]?
}

public struct OpenById: Codable {
    public var `type`: String
    public var id: String
}

public indirect enum OpenResponse: Codable {
    case `a`(OpenResponseA)
    case `b`(OpenResponseB)
}

public struct OpenResponseA: Codable {
    public var kind: String
}

public struct OpenResponseB: Codable {
    public var kind: String
}

public struct ReadStreamRequest: Codable {
    public var data: String
    public var page: Int?
}

public struct ReadStreamResponse: Codable {
    public var value: [JSONValue]
}

public struct DescribeRequest: Codable {
    public var name: String
}

public struct DescribeResponse: Codable {
    public var a: String
    public var b: DescribeResponseB?
}

public enum DescribeResponseB: Int, Codable {
    case one = 1
    case two = 2
}

public struct Node: Codable {
    public var next: [Node]?
}

extension RpcClient {
    public func `open`(_ request: OpenRequest) async throws -> OpenResponse {
        try await callTyped(request)
    }

    public func `readStream`(_ request: ReadStreamRequest) -> AsyncThrowingStream<ReadStreamResponse, Error> {
        streamTyped(request)
    }

    public func `describe`(_ request: DescribeRequest) async throws -> DescribeResponse {
        try await callTyped(request)
    }

    public func `missing`(_ request: MissingRequest) async throws -> MissingResponse {
        try await callTyped(request)
    }
}
