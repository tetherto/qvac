package io.tether.qvac.sdk

import io.tether.qvac.sdk.generated.schema.*
import kotlinx.serialization.json.*
import kotlinx.serialization.SerializationException
import kotlin.test.*

class SchemaTypesTest {
    private val json = Json { ignoreUnknownKeys = true; explicitNulls = false }

    @Test
    @Suppress("DEPRECATION")
    fun aStrictJsonDecodesAResponseThatCarriesThePreviousNames() {
        val strict = Json { explicitNulls = false }
        val metadata = strict.decodeFromString<AudioGenStreamResponseStatsMetadata>(
            """{"caption":"c","lyrics":"","bpm":90,"keyScale":"C minor","keyscale":"C minor","beatsPerBar":4,"vocalLanguage":"en","seed":7,"codeFrames":5}"""
        )
        assertEquals("C minor", metadata.keyScale)
        assertEquals("C minor", metadata.keyscale)
    }

    @Test
    fun releasedTypeNamesStillBuildValues() {
        val tile = VideoStreamRequestVae_tile_size.Variant1(512.0)
        assertEquals(JsonPrimitive(512.0), json.encodeToJsonElement<VideoStreamRequestVae_tile_size>(tile))
        assertEquals(
            JsonPrimitive("on"),
            json.encodeToJsonElement(LoadModelSrcRequestLlamacppCompletionModelConfigFlashAttn.ON)
        )
    }

    @Test
    fun orderedHistoryPartsRoundTripWithoutUnionWrapperFields() {
        val input = Json.parseToJsonElement("""{"role":"user","content":[{"type":"text","text":"First:"},{"type":"media","path":"/a.jpg"},{"type":"text","text":"Second:"},{"type":"media","path":"/b.jpg"}]}""")
        val stream = json.decodeFromJsonElement<CompletionStreamRequestHistoryItem>(input)
        assertIs<CompletionStreamRequestHistoryItemContent.Variant2>(stream.content)
        assertEquals(input, json.encodeToJsonElement<CompletionStreamRequestHistoryItem>(stream))
        val batch = json.decodeFromJsonElement<BatchCompletionStreamRequestPromptsItemHistoryItem>(input)
        assertIs<BatchCompletionStreamRequestPromptsItemHistoryItemContent.Variant2>(batch.content)
        assertEquals(input, json.encodeToJsonElement<BatchCompletionStreamRequestPromptsItemHistoryItem>(batch))
    }

    @Test
    fun legacyHistoryTextRoundTripsAndMalformedPartsReject() {
        val input = Json.parseToJsonElement("""{"role":"user","content":"Hello"}""")
        val stream = json.decodeFromJsonElement<CompletionStreamRequestHistoryItem>(input)
        assertIs<CompletionStreamRequestHistoryItemContent.Variant1>(stream.content)
        assertEquals(input, json.encodeToJsonElement<CompletionStreamRequestHistoryItem>(stream))
        val batch = json.decodeFromJsonElement<BatchCompletionStreamRequestPromptsItemHistoryItem>(input)
        assertEquals(input, json.encodeToJsonElement<BatchCompletionStreamRequestPromptsItemHistoryItem>(batch))
        for (content in listOf("""[{"type":"media"}]""", """[{"type":"image","path":"/a.jpg"}]""")) {
            val malformed = Json.parseToJsonElement("""{"role":"user","content":$content}""")
            assertFailsWith<SerializationException> { json.decodeFromJsonElement<CompletionStreamRequestHistoryItem>(malformed) }
            assertFailsWith<SerializationException> { json.decodeFromJsonElement<BatchCompletionStreamRequestPromptsItemHistoryItem>(malformed) }
        }
    }

    @Test
    fun numericConstantArmsRoundTripAcrossIntegerAndDecimalJsonSpelling() {
        val value = json.decodeFromString<LoadModelSrcRequestLlamacppCompletionModelConfigPredict>("-1")
        val encoded = json.encodeToString(LoadModelSrcRequestLlamacppCompletionModelConfigPredict.serializer(), value)
        assertEquals(value, json.decodeFromString<LoadModelSrcRequestLlamacppCompletionModelConfigPredict>(encoded))
    }

    @Test
    fun constructingTypedNestedConfigurationEmitsDiscriminatorsWithDefaultJsonSettings() {
        val request = LoadModelRequest.LoadModelSrcRequest(LoadModelSrcRequest.LlamacppCompletion(
            LoadModelSrcRequestLlamacppCompletion(modelSrc = "registry:model",
                modelConfig = LoadModelSrcRequestLlamacppCompletionModelConfig(ctxSize = 2048.0, gpuLayers = 0.0))))
        val encoded = Json.encodeToJsonElement<LoadModelRequest>(request).jsonObject
        assertEquals("loadModel", encoded.getValue("type").jsonPrimitive.content)
        assertEquals("llamacpp-completion", encoded.getValue("modelType").jsonPrimitive.content)
        assertFalse("value" in encoded)
    }

    @Test
    fun discriminatedCancelUnionRoundTripsWithoutWrapperFields() {
        val input = Json.parseToJsonElement("""{"type":"cancel","operation":"request","requestId":"test"}""")
        val value = json.decodeFromJsonElement<CancelRequest>(input)
        assertIs<CancelRequest.Request>(value)
        val encoded = json.encodeToJsonElement<CancelRequest>(value).jsonObject
        assertEquals("request", encoded["operation"]?.jsonPrimitive?.content)
        assertEquals("cancel", encoded["type"]?.jsonPrimitive?.content)
        assertFalse("value" in encoded)
    }

    @Test
    fun nestedModelConfigurationIsTypedAndPreservesWireNames() {
        val input = Json.parseToJsonElement("""{"type":"loadModel","modelSrc":"registry:model","modelType":"llamacpp-completion","modelConfig":{"ctxSize":2048,"gpuLayers":99}}""")
        val value = json.decodeFromJsonElement<LoadModelRequest>(input)
        val encoded = json.encodeToJsonElement<LoadModelRequest>(value).jsonObject
        assertEquals(2048.0, encoded.getValue("modelConfig").jsonObject.getValue("ctxSize").jsonPrimitive.double)
        assertEquals("llamacpp-completion", encoded.getValue("modelType").jsonPrimitive.content)
    }

    @Test
    @Suppress("DEPRECATION")
    fun deprecatedLegacyPropertiesSerializeUnderTheirLegacyKeys() {
        val legacy = json.encodeToJsonElement(LoadModelSrcRequestLlamacppCompletionModelConfig(ctx_size = 2048.0, cachetypek = "f16")).jsonObject
        assertEquals(setOf("ctx_size", "cache-type-k"), legacy.keys)
        assertEquals(2048.0, legacy.getValue("ctx_size").jsonPrimitive.double)
        val current = json.encodeToJsonElement(LoadModelSrcRequestLlamacppCompletionModelConfig(ctxSize = 2048.0)).jsonObject
        assertEquals(setOf("ctxSize"), current.keys)

        val params = json.encodeToJsonElement(CompletionStreamRequestGenerationParams(temperature = 0.5, top_p = 0.9)).jsonObject
        assertEquals(setOf("temperature", "top_p"), params.keys)
        assertEquals(0.9, params.getValue("top_p").jsonPrimitive.double)
    }

    @Test
    fun unknownDiscriminatorFails() {
        assertFailsWith<SerializationException> {
            json.decodeFromString<CancelRequest>("""{"type":"cancel","operation":"not-a-real-operation"}""")
        }
    }

    @Test
    fun optionalConstFieldDecodesAsAbsentWhenOmitted() {
        val done = json.decodeFromString<CompletionOrchestrateResponse>("""{"type":"completionOrchestrate","done":true}""")
        assertNull(done.stopReason)
        val limited = json.decodeFromString<CompletionOrchestrateResponse>(
            """{"type":"completionOrchestrate","done":true,"stopReason":"maxToolTurns"}""",
        )
        assertEquals("maxToolTurns", limited.stopReason)
    }

    @Test
    fun fieldPresenceUnionRoundTrips() {
        val value = json.decodeFromString<DeleteCacheRequest>("""{"type":"deleteCache","all":true}""")
        assertEquals(true, json.encodeToJsonElement<DeleteCacheRequest>(value).jsonObject.getValue("all").jsonPrimitive.boolean)
    }
}
