import Foundation

extension QvacClient {
    public var vla: QvacVla { QvacVla(client: self) }
}

public struct QvacVlaHparams: Sendable, Hashable {
    public let architecture: String?
    public let chunkSize: Int
    public let actionDim: Int
    public let maxActionDim: Int
    public let maxStateDim: Int
    public let tokenizerMaxLength: Int
    public let visionImageSize: Int
    public let numCameras: Int?
    public let stateInputMode: String?
    public let imageInputMode: String?
    public let imagePatchElems: Int?
    public let selectedEmbodimentTag: String?
    public let selectedEmbodimentCatId: Int?
}

public struct QvacVlaHparamsResult: Sendable, Hashable {
    public let hparams: QvacVlaHparams
    public let backendName: String?
}

public struct QvacVlaRunResult: Sendable, Hashable {
    /// `chunkSize` rows of `actionDim` actions, row after row.
    public let actions: [Float]
    public let actionDim: Int
    public let chunkSize: Int
    public let stats: [String: JSONValue]?
}

/// The robot a VLA model acts for, by its tag or its category id.
public enum QvacVlaEmbodiment: Sendable, Hashable {
    /// A tag of 1 to 256 characters, with an optional camera count of 1 to 64.
    case tag(String, numCameras: Int? = nil)
    /// A category id from 0 to 31, with an optional camera count of 1 to 64.
    case categoryId(Int, numCameras: Int? = nil)

    func json() throws -> JSONValue {
        switch self {
        case .tag(let value, let numCameras):
            guard !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, value.count <= 256 else {
                throw QvacFeatureError(message: "VLA embodiment tag must contain 1..256 characters")
            }
            try validateCameraCount(numCameras)
            guard let numCameras else { return .string(value) }
            return ["tag": .string(value), "numCameras": .number(Double(numCameras))]
        case .categoryId(let value, let numCameras):
            guard (0...31).contains(value) else {
                throw QvacFeatureError(message: "VLA embodiment category id must be in 0..31")
            }
            try validateCameraCount(numCameras)
            guard let numCameras else { return .number(Double(value)) }
            return ["catId": .number(Double(value)), "numCameras": .number(Double(numCameras))]
        }
    }
}

/// How the channels of an RGB image are laid out: interleaved per pixel
/// (height, width, channel) or as three planes (channel, height, width).
public enum QvacVlaImageLayout: Sendable, Hashable {
    case hwc
    case chw
}

/// Runs vision-language-action models through the VLA plugin's handlers.
public struct QvacVla: Sendable {
    public static let defaultImageSize = 512

    let client: QvacClient

    public func hparams(modelId: String) async throws -> QvacVlaHparamsResult {
        let result = try await invoke(modelId, "vlaHparams", ["type": "vlaHparams", "modelId": .string(modelId)])
        return QvacVlaHparamsResult(
            hparams: try vlaHparams(try requiredObject(result, "hparams")),
            backendName: result["backendName"]?.stringValue)
    }

    /// Predicts a chunk of actions. Each image is a preprocessed camera
    /// frame, `state` the robot's state, and `tokens` with `mask` the
    /// tokenized instruction. Diffusion Policy takes no instruction, so pass
    /// empty `tokens` and `mask`.
    public func run(
        modelId: String,
        images: [[Float]],
        imgWidth: Int,
        imgHeight: Int,
        state: [Float],
        tokens: [Int32],
        mask: Data,
        noise: [Float]? = nil
    ) async throws -> QvacVlaRunResult {
        guard !images.isEmpty else { throw QvacFeatureError(message: "VLA requires at least one camera image") }
        guard imgWidth > 0, imgHeight > 0 else {
            throw QvacFeatureError(message: "VLA image width and height must be positive")
        }
        var params: [String: JSONValue] = [
            "type": "vlaRun",
            "modelId": .string(modelId),
            "images": .array(images.map { .string(littleEndianBase64($0.map(\.bitPattern))) }),
            "imgWidth": .number(Double(imgWidth)),
            "imgHeight": .number(Double(imgHeight)),
            "state": .string(littleEndianBase64(state.map(\.bitPattern))),
            "tokens": .string(littleEndianBase64(tokens)),
            "mask": .string(mask.base64EncodedString()),
        ]
        if let noise { params["noise"] = .string(littleEndianBase64(noise.map(\.bitPattern))) }
        let result = try await invoke(modelId, "vlaRun", params)
        let actionDim = try requiredInt(result, "actionDim")
        let chunkSize = try requiredInt(result, "chunkSize")
        guard actionDim > 0, chunkSize > 0 else {
            throw QvacFeatureError(message: "VLA returned non-positive action dimensions")
        }
        let actions = try floats(fromBase64: try requiredString(result, "actions"))
        guard actions.count == actionDim * chunkSize else {
            throw QvacFeatureError(message: "VLA returned \(actions.count) actions, expected \(actionDim * chunkSize)")
        }
        var stats: [String: JSONValue]?
        if case .object(let object)? = result["stats"] { stats = object }
        return QvacVlaRunResult(actions: actions, actionDim: actionDim, chunkSize: chunkSize, stats: stats)
    }

    /// Selects the embodiment and returns the hyperparameters it gives.
    public func setEmbodiment(modelId: String, _ embodiment: QvacVlaEmbodiment) async throws -> QvacVlaHparams {
        let result = try await invoke(
            modelId, "vlaSetEmbodiment",
            ["type": "vlaSetEmbodiment", "modelId": .string(modelId), "embodiment": try embodiment.json()])
        return try vlaHparams(try requiredObject(result, "hparams"))
    }

    /// Pads `state` with zeros to `targetDim` values.
    public static func padState(_ state: [Float], to targetDim: Int = 32) throws -> [Float] {
        guard targetDim > 0 else { throw QvacFeatureError(message: "VLA target state dimension must be positive") }
        guard state.count <= targetDim else {
            throw QvacFeatureError(message: "VLA state length \(state.count) exceeds target dimension \(targetDim)")
        }
        return state + Array(repeating: 0, count: targetDim - state.count)
    }

    /// Resizes an RGB image to fit a `size` square, keeping its aspect ratio
    /// and padding the top and left, and scales its values to -1...1, in
    /// channel planes. `scale` maps pixel values to 0...1: 1 or 1/255, and
    /// guessed from the values when nil.
    public static func preprocessImage(
        _ pixels: [Float],
        width: Int,
        height: Int,
        size: Int = defaultImageSize,
        layout: QvacVlaImageLayout = .hwc,
        scale: Float? = nil
    ) throws -> [Float] {
        guard width > 0, height > 0, size > 0 else {
            throw QvacFeatureError(message: "VLA image dimensions must be positive")
        }
        guard pixels.count == width * height * 3 else {
            throw QvacFeatureError(message: "VLA expected \(width * height * 3) pixel values, got \(pixels.count)")
        }
        let normalization: Float
        if let scale, scale == 1 || scale == 1 / 255 {
            normalization = scale
        } else {
            let maximum = pixels.prefix(256).reduce(Float(0), max)
            normalization = maximum > 1.001 ? 1 / 255 : 1
        }
        let ratio = max(Float(width) / Float(size), Float(height) / Float(size))
        let newWidth = max(1, Int((Float(width) / ratio).rounded(.down)))
        let newHeight = max(1, Int((Float(height) / ratio).rounded(.down)))
        let padLeft = size - newWidth
        let padTop = size - newHeight
        let xScale = Float(width) / Float(newWidth)
        let yScale = Float(height) / Float(newHeight)
        var output = [Float](repeating: -1, count: 3 * size * size)
        let outputPlane = size * size
        let inputPlane = width * height

        for yy in 0..<newHeight {
            let yInput = (Float(yy) + 0.5) * yScale - 0.5
            let y0 = max(0, Int(yInput.rounded(.down)))
            let y1 = min(height - 1, y0 + 1)
            let dy = min(1, max(0, yInput - Float(y0)))
            for xx in 0..<newWidth {
                let xInput = (Float(xx) + 0.5) * xScale - 0.5
                let x0 = max(0, Int(xInput.rounded(.down)))
                let x1 = min(width - 1, x0 + 1)
                let dx = min(1, max(0, xInput - Float(x0)))
                let w00 = (1 - dx) * (1 - dy)
                let w10 = dx * (1 - dy)
                let w01 = (1 - dx) * dy
                let w11 = dx * dy
                let outputIndex = (yy + padTop) * size + xx + padLeft
                for channel in 0..<3 {
                    let sample: Float
                    switch layout {
                    case .hwc:
                        let i00 = (y0 * width + x0) * 3 + channel
                        let i10 = (y0 * width + x1) * 3 + channel
                        let i01 = (y1 * width + x0) * 3 + channel
                        let i11 = (y1 * width + x1) * 3 + channel
                        sample = pixels[i00] * w00 + pixels[i10] * w10 + pixels[i01] * w01 + pixels[i11] * w11
                    case .chw:
                        let plane = channel * inputPlane
                        let i00 = plane + y0 * width + x0
                        let i10 = plane + y0 * width + x1
                        let i01 = plane + y1 * width + x0
                        let i11 = plane + y1 * width + x1
                        sample = pixels[i00] * w00 + pixels[i10] * w10 + pixels[i01] * w01 + pixels[i11] * w11
                    }
                    output[channel * outputPlane + outputIndex] = sample * normalization * 2 - 1
                }
            }
        }
        return output
    }

    private func invoke(_ modelId: String, _ handler: String, _ params: [String: JSONValue]) async throws
        -> [String: JSONValue]
    {
        let result = try await client.pluginInvoke(
            PluginInvokeRequest(modelId: modelId, handler: handler, params: .object(params))
        ).result
        guard case .object(let object) = result else {
            throw QvacFeatureError(message: "VLA handler \(handler) returned no object")
        }
        return object
    }
}

private func validateCameraCount(_ count: Int?) throws {
    if let count, !(1...64).contains(count) {
        throw QvacFeatureError(message: "VLA camera count must be in 1..64")
    }
}

private func vlaHparams(_ object: [String: JSONValue]) throws -> QvacVlaHparams {
    let value = QvacVlaHparams(
        architecture: object["architecture"]?.stringValue,
        chunkSize: try requiredInt(object, "chunkSize"),
        actionDim: try requiredInt(object, "actionDim"),
        maxActionDim: try requiredInt(object, "maxActionDim"),
        maxStateDim: try requiredInt(object, "maxStateDim"),
        tokenizerMaxLength: try requiredInt(object, "tokenizerMaxLength"),
        visionImageSize: try requiredInt(object, "visionImageSize"),
        numCameras: optionalInt(object, "numCameras"),
        stateInputMode: object["stateInputMode"]?.stringValue,
        imageInputMode: object["imageInputMode"]?.stringValue,
        imagePatchElems: optionalInt(object, "imagePatchElems"),
        selectedEmbodimentTag: object["selectedEmbodimentTag"]?.stringValue,
        selectedEmbodimentCatId: optionalInt(object, "selectedEmbodimentCatId"))
    let sizes = [
        value.chunkSize, value.actionDim, value.maxActionDim, value.maxStateDim, value.tokenizerMaxLength,
        value.visionImageSize, value.imagePatchElems ?? 0,
    ]
    if sizes.contains(where: { $0 < 0 }) {
        throw QvacFeatureError(message: "VLA returned negative hyperparameters")
    }
    if let cameras = value.numCameras, cameras <= 0 {
        throw QvacFeatureError(message: "VLA returned a non-positive camera count")
    }
    if let categoryId = value.selectedEmbodimentCatId, !(0...31).contains(categoryId) {
        throw QvacFeatureError(message: "VLA returned an invalid embodiment category id")
    }
    return value
}

private func optionalInt(_ object: [String: JSONValue], _ name: String) -> Int? {
    object[name]?.numberValue.flatMap { Int(exactly: $0) }
}

private func requiredInt(_ object: [String: JSONValue], _ name: String) throws -> Int {
    guard let value = optionalInt(object, name) else {
        throw QvacFeatureError(message: "VLA response is missing integer '\(name)'")
    }
    return value
}

private func requiredString(_ object: [String: JSONValue], _ name: String) throws -> String {
    guard let value = object[name]?.stringValue else {
        throw QvacFeatureError(message: "VLA response is missing string '\(name)'")
    }
    return value
}

private func requiredObject(_ object: [String: JSONValue], _ name: String) throws -> [String: JSONValue] {
    guard case .object(let value)? = object[name] else {
        throw QvacFeatureError(message: "VLA response is missing object '\(name)'")
    }
    return value
}

private func littleEndianBase64<Value: FixedWidthInteger>(_ values: [Value]) -> String {
    var data = Data(capacity: values.count * MemoryLayout<Value>.size)
    for value in values {
        withUnsafeBytes(of: value.littleEndian) { data.append(contentsOf: $0) }
    }
    return data.base64EncodedString()
}

private func floats(fromBase64 string: String) throws -> [Float] {
    guard let bytes = Data(base64Encoded: string), bytes.count % 4 == 0 else {
        throw QvacFeatureError(message: "VLA returned an invalid Float32 buffer")
    }
    return stride(from: bytes.startIndex, to: bytes.endIndex, by: 4).map { offset in
        let bits = (0..<4).reduce(UInt32(0)) { bits, byte in bits | UInt32(bytes[offset + byte]) << (8 * byte) }
        return Float(bitPattern: bits)
    }
}
