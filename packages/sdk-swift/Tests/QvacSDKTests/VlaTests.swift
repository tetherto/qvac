import Foundation
import Testing
@testable import QvacSDK

@Suite struct VlaTests {
    private let hparams = #"{"chunkSize":1,"actionDim":2,"maxActionDim":32,"maxStateDim":32,"tokenizerMaxLength":48,"visionImageSize":512,"selectedEmbodimentCatId":3}"#

    @Test func readsTheHyperparameters() async throws {
        let transport = FakeTransport(replies: [
            [#"{"type":"pluginInvoke","result":{"hparams":\#(hparams),"backendName":"cpu"}}"#]
        ])
        let client = QvacClient(transport: transport)

        let result = try await client.vla.hparams(modelId: "v1")

        #expect(result.backendName == "cpu")
        #expect(result.hparams.actionDim == 2)
        #expect(result.hparams.selectedEmbodimentCatId == 3)
        #expect(result.hparams.numCameras == nil)
        #expect(transport.sent.first?["handler"] == "vlaHparams")
        #expect(transport.sent.first?["params"] == ["type": "vlaHparams", "modelId": "v1"])
    }

    @Test func sendsTheInputsAsLittleEndianBase64AndReadsTheActions() async throws {
        let transport = FakeTransport(replies: [
            [#"{"type":"pluginInvoke","result":{"actions":"AAAAPwAAgL8=","actionDim":2,"chunkSize":1,"stats":{"ms":4}}}"#]
        ])
        let client = QvacClient(transport: transport)

        let result = try await client.vla.run(
            modelId: "v1", images: [[1]], imgWidth: 1, imgHeight: 1, state: [], tokens: [1], mask: Data([1]))

        #expect(result.actions == [0.5, -1])
        #expect(result.stats == ["ms": 4])
        #expect(
            transport.sent.first?["params"] == [
                "type": "vlaRun", "modelId": "v1", "images": ["AACAPw=="], "imgWidth": 1, "imgHeight": 1,
                "state": "", "tokens": "AQAAAA==", "mask": "AQ==",
            ])
    }

    @Test func sendsEmptyTokensAndMaskForModelsWithoutAnInstruction() async throws {
        let transport = FakeTransport(replies: [
            [#"{"type":"pluginInvoke","result":{"actions":"AAAAPwAAgL8=","actionDim":2,"chunkSize":1}}"#]
        ])
        let client = QvacClient(transport: transport)

        _ = try await client.vla.run(
            modelId: "v1", images: [[1]], imgWidth: 1, imgHeight: 1, state: [], tokens: [], mask: Data(),
            noise: [0, 0])

        #expect(transport.sent.first?["params"]?.objectValue?["tokens"] == "")
        #expect(transport.sent.first?["params"]?.objectValue?["mask"] == "")
    }

    @Test func refusesActionsThatDoNotFillTheChunk() async throws {
        let transport = FakeTransport(replies: [
            [#"{"type":"pluginInvoke","result":{"actions":"AAAAPw==","actionDim":2,"chunkSize":1}}"#]
        ])
        let client = QvacClient(transport: transport)

        await #expect(throws: QvacFeatureError.self) {
            _ = try await client.vla.run(
                modelId: "v1", images: [[1]], imgWidth: 1, imgHeight: 1, state: [], tokens: [1], mask: Data())
        }
    }

    @Test func setsTheEmbodimentByTagOrCategory() async throws {
        let reply = #"{"type":"pluginInvoke","result":{"hparams":\#(hparams)}}"#
        let transport = FakeTransport(replies: [[reply], [reply]])
        let client = QvacClient(transport: transport)

        _ = try await client.vla.setEmbodiment(modelId: "v1", .tag("arm"))
        _ = try await client.vla.setEmbodiment(modelId: "v1", .categoryId(3, numCameras: 2))

        #expect(transport.sent.map { $0["params"]?.objectValue?["embodiment"] } == ["arm", ["catId": 3, "numCameras": 2]])
        await #expect(throws: QvacFeatureError.self) {
            _ = try await client.vla.setEmbodiment(modelId: "v1", .categoryId(32))
        }
    }

    @Test func padsTheState() throws {
        #expect(try QvacVla.padState([1, 2], to: 4) == [1, 2, 0, 0])
        #expect(throws: QvacFeatureError.self) { try QvacVla.padState([1, 2], to: 1) }
    }

    @Test func fitsAnImageIntoTheSquareInChannelPlanes() throws {
        let white = [Float](repeating: 1, count: 2 * 1 * 3)

        let output = try QvacVla.preprocessImage(white, width: 2, height: 1, size: 2)

        #expect(output == [-1, -1, 1, 1, -1, -1, 1, 1, -1, -1, 1, 1])
    }
}

extension JSONValue {
    fileprivate var objectValue: [String: JSONValue]? {
        guard case .object(let object) = self else { return nil }
        return object
    }
}
