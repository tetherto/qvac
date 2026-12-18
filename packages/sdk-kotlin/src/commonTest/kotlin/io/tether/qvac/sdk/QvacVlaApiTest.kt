package io.tether.qvac.sdk

import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

class QvacVlaApiTest {
    @Test
    fun runUsesTheSameTypedArrayWireFormatAsJavaScript() = runTest {
        val transport = VlaRecordingTransport(
            buildJsonObject {
                put("type", "pluginInvoke")
                put("result", buildJsonObject {
                    put("actions", "AADAPwAAAMA=")
                    put("actionDim", 1)
                    put("chunkSize", 2)
                })
            },
        )
        val result = QvacClient(transport).vla.run(
            modelId = "robot",
            images = listOf(floatArrayOf(1f)),
            imgWidth = 1,
            imgHeight = 1,
            state = floatArrayOf(2f),
            tokens = intArrayOf(3),
            mask = byteArrayOf(1, 0), // Wire API does not require mask length == token count.
        )

        assertContentEquals(floatArrayOf(1.5f, -2f), result.actions)
        assertNull(result.depthBins)
        assertNull(result.depthCache)
        assertEquals("vlaRun", transport.request?.get("handler")?.jsonPrimitive?.content)
        val params = transport.request?.get("params")?.jsonObject
        assertEquals("AACAPw==", params?.get("images")?.jsonArray?.single()?.jsonPrimitive?.content)
        assertEquals("AAAAQA==", params?.get("state")?.jsonPrimitive?.content)
        assertEquals("AwAAAA==", params?.get("tokens")?.jsonPrimitive?.content)
        assertEquals("AQA=", params?.get("mask")?.jsonPrimitive?.content)
    }

    @Test
    fun runSendsEmptyTokensAndMaskForModelsWithoutAnInstruction() = runTest {
        val transport = VlaRecordingTransport(
            buildJsonObject {
                put("type", "pluginInvoke")
                put("result", buildJsonObject {
                    put("actions", "AADAPwAAAMA=")
                    put("actionDim", 1)
                    put("chunkSize", 2)
                })
            },
        )
        QvacClient(transport).vla.run(
            modelId = "robot",
            images = listOf(floatArrayOf(1f)),
            imgWidth = 1,
            imgHeight = 1,
            state = floatArrayOf(2f),
            tokens = intArrayOf(),
            mask = byteArrayOf(),
            noise = floatArrayOf(0f, 0f),
        )

        val params = transport.request?.get("params")?.jsonObject
        assertEquals("", params?.get("tokens")?.jsonPrimitive?.content)
        assertEquals("", params?.get("mask")?.jsonPrimitive?.content)
    }

    @Test
    fun hparamsAndEmbodimentAreTyped() = runTest {
        val transport = VlaRecordingTransport(
            buildJsonObject {
                put("type", "pluginInvoke")
                put("result", buildJsonObject {
                    put("backendName", "Vulkan")
                    put("hparams", hparams())
                })
            },
        )
        val result = QvacClient(transport).vla.hparams("robot")

        assertEquals("Vulkan", result.backendName)
        assertEquals(2, result.hparams.numCameras)
        assertEquals(true, result.hparams.depthReasoning)
        assertEquals(100, result.hparams.depthCodes)
        assertEquals(512, result.hparams.visionImageSize)
        assertEquals("vlaHparams", transport.request?.get("handler")?.jsonPrimitive?.content)
        assertFailsWith<IllegalArgumentException> { QvacVlaEmbodiment.CategoryId(32).toJson() }
    }

    @Test
    fun preprocessingAndPaddingMatchTheJavaScriptHelpers() {
        val image = qvacVlaPreprocessImage(
            pixels = floatArrayOf(0f, 127.5f, 255f),
            width = 1,
            height = 1,
            size = 1,
        )
        assertContentEquals(floatArrayOf(-1f, 0f, 1f), image)
        assertContentEquals(floatArrayOf(1f, 2f, 0f, 0f), qvacVlaPadState(floatArrayOf(1f, 2f), 4))
    }

    @Test
    fun molmoPatchesMatchJavaScript() {
        // FloatArray.contentHashCode over all JS float32 bits, in patch order.
        for ((width, height, expected) in listOf(
            Triple(37, 23, 899715591),
            Triple(640, 480, -1659202277),
            Triple(378, 378, -1171004057),
        )) {
            val pixels = ByteArray(width * height * 3) { (it * 37 + 11).toByte() }
            val patches = qvacVlaPreprocessMolmoAct2Image(pixels, width, height)
            assertEquals(729 * 588, patches.size)
            assertEquals(expected, patches.contentHashCode(), "${width}x$height")
        }
        assertFailsWith<IllegalArgumentException> { qvacVlaPreprocessMolmoAct2Image(ByteArray(2), 1, 1) }
    }

    @Test
    fun molmoDepthCacheKeepsTheOriginalFrameAndCodes() = runTest {
        val transport = VlaRecordingTransport(buildJsonObject {
            put("type", "pluginInvoke")
            put("result", buildJsonObject {
                put("actions", "AACAPw==")
                put("actionDim", 1)
                put("chunkSize", 1)
                put("depthBins", "AQAAAAIBAAA=")
                put("depthCacheReady", true)
                put("stats", buildJsonObject { put("depthMs", 3) })
            })
        })
        val api = QvacClient(transport).vla
        val frame = QvacVlaRgbImage(byteArrayOf(1, 2, 3), 1, 1)
        suspend fun runFrame(cache: QvacVlaDepthCache? = null, adaptive: Boolean? = null) =
            api.run(
                "robot", listOf(floatArrayOf(1f)), 378, 378, floatArrayOf(), intArrayOf(1),
                byteArrayOf(1), floatArrayOf(0f), adaptive, frame, cache,
            )

        val first = runFrame()
        assertEquals("3", first.stats?.get("depthMs")?.jsonPrimitive?.content)
        val bins = assertNotNull(first.depthBins)
        assertContentEquals(intArrayOf(1, 258), bins)
        val cache = assertNotNull(first.depthCache)
        frame.pixels.fill(0)
        bins.fill(0)
        runFrame(cache)
        val params = transport.request!!.getValue("params").jsonObject
        val previous = params.getValue("depthCache").jsonObject
        assertEquals("AQAAAAIBAAA=", previous.getValue("depthBins").jsonPrimitive.content)
        assertEquals("AQID", previous.getValue("image").jsonObject.getValue("pixels").jsonPrimitive.content)
        assertEquals("AAAA", params.getValue("depthImage").jsonObject.getValue("pixels").jsonPrimitive.content)
        runFrame(cache, adaptive = false)
        val disabled = transport.request!!.getValue("params").jsonObject
        assertEquals("false", disabled.getValue("adaptiveDepth").jsonPrimitive.content)
        assertNull(disabled["depthCache"])
    }

    private fun hparams() = buildJsonObject {
        put("chunkSize", 4)
        put("actionDim", 7)
        put("maxActionDim", 32)
        put("maxStateDim", 32)
        put("tokenizerMaxLength", 48)
        put("visionImageSize", 512)
        put("numCameras", 2)
        put("depthReasoning", true)
        put("depthCodes", 100)
    }
}

private class VlaRecordingTransport(private val response: JsonObject) : QvacTransport {
    var request: JsonObject? = null

    override suspend fun call(payload: JsonObject): JsonObject {
        request = payload
        return response
    }

    override fun stream(payload: JsonObject): Flow<JsonObject> = emptyFlow()

    override fun duplex(payload: JsonObject, input: Flow<ByteArray>): Flow<JsonObject> = emptyFlow()

    override suspend fun close() = Unit
}
