package io.tether.qvac.sdk

import io.tether.qvac.sdk.generated.schema.PluginInvokeRequest
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.round
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

const val QVAC_VLA_DEFAULT_IMAGE_SIZE = 512
const val QVAC_VLA_MOLMOACT2_IMAGE_SIZE = 378
const val QVAC_VLA_MOLMOACT2_PATCH_SIZE = 14

val QvacCaller.vla: QvacVla get() = QvacVla(this)

data class QvacVlaHparams(
    val chunkSize: Int,
    val actionDim: Int,
    val maxActionDim: Int,
    val maxStateDim: Int,
    val tokenizerMaxLength: Int,
    val visionImageSize: Int,
    val numCameras: Int? = null,
    val stateInputMode: String? = null,
    val imageInputMode: String? = null,
    val imagePatchElems: Int? = null,
    val selectedEmbodimentTag: String? = null,
    val selectedEmbodimentCatId: Int? = null,
    val architecture: String? = null,
    val depthReasoning: Boolean? = null,
    val depthCodes: Int? = null,
)

data class QvacVlaHparamsResult(
    val hparams: QvacVlaHparams,
    val backendName: String?,
)

/** Row-major RGB bytes of the first camera frame, before preprocessing. */
data class QvacVlaRgbImage(val pixels: ByteArray, val width: Int, val height: Int) {
    init {
        require(width > 0 && height > 0 && pixels.size.toLong() == width.toLong() * height * 3) {
            "VLA expected three RGB bytes per pixel and positive dimensions"
        }
    }

    internal fun toJson() = buildJsonObject {
        put("pixels", Base64.Default.encode(pixels))
        put("width", width)
        put("height", height)
    }
}

data class QvacVlaDepthCache(val image: QvacVlaRgbImage, val depthBins: IntArray)

data class QvacVlaRunResult(
    val actions: FloatArray,
    val actionDim: Int,
    val chunkSize: Int,
    val stats: JsonObject? = null,
    val depthBins: IntArray? = null,
    val depthCache: QvacVlaDepthCache? = null,
)

sealed interface QvacVlaEmbodiment {
    fun toJson(): JsonElement

    data class Tag(val value: String, val numCameras: Int? = null) : QvacVlaEmbodiment {
        override fun toJson(): JsonElement {
            require(value.isNotBlank() && value.length <= 256) { "VLA embodiment tag must contain 1..256 characters" }
            validateCameraCount(numCameras)
            return if (numCameras == null) JsonPrimitive(value) else buildJsonObject {
                put("tag", value)
                put("numCameras", numCameras)
            }
        }
    }

    data class CategoryId(val value: Int, val numCameras: Int? = null) : QvacVlaEmbodiment {
        override fun toJson(): JsonElement {
            require(value in 0..31) { "VLA embodiment category id must be in 0..31" }
            validateCameraCount(numCameras)
            return if (numCameras == null) JsonPrimitive(value) else buildJsonObject {
                put("catId", value)
                put("numCameras", numCameras)
            }
        }
    }
}

class QvacVla internal constructor(private val client: QvacCaller) {
    suspend fun hparams(modelId: String): QvacVlaHparamsResult {
        val result = invoke(
            modelId = modelId,
            handler = "vlaHparams",
            params = buildJsonObject {
                put("type", "vlaHparams")
                put("modelId", modelId)
            },
        ).jsonObject
        return QvacVlaHparamsResult(
            hparams = result.requiredObject("hparams").toVlaHparams(),
            backendName = result["backendName"]?.takeUnless { it is JsonNull }?.jsonPrimitive?.contentOrNull,
        )
    }

    suspend fun run(
        modelId: String,
        images: List<FloatArray>,
        imgWidth: Int,
        imgHeight: Int,
        state: FloatArray,
        tokens: IntArray,
        mask: ByteArray,
        noise: FloatArray? = null,
        adaptiveDepth: Boolean? = null,
        depthImage: QvacVlaRgbImage? = null,
        depthCache: QvacVlaDepthCache? = null,
    ): QvacVlaRunResult {
        // The camera may reuse its buffer before the depth codes arrive.
        val frame = depthImage?.copy(pixels = depthImage.pixels.copyOf())
        require(images.isNotEmpty()) { "VLA requires at least one camera image" }
        require(imgWidth > 0 && imgHeight > 0) { "VLA image width and height must be positive" }
        val result = invoke(
            modelId = modelId,
            handler = "vlaRun",
            params = buildJsonObject {
                put("type", "vlaRun")
                put("modelId", modelId)
                put("images", JsonArray(images.map { JsonPrimitive(it.toBase64()) }))
                put("imgWidth", imgWidth)
                put("imgHeight", imgHeight)
                put("state", state.toBase64())
                put("tokens", tokens.toBase64())
                put("mask", Base64.Default.encode(mask))
                noise?.let { put("noise", it.toBase64()) }
                adaptiveDepth?.let { put("adaptiveDepth", it) }
                frame?.let { put("depthImage", it.toJson()) }
                if (depthCache != null && adaptiveDepth != false) {
                    put("depthCache", buildJsonObject {
                        put("image", depthCache.image.toJson())
                        put("depthBins", depthCache.depthBins.toBase64())
                    })
                }
            },
        ).jsonObject
        val actionDim = result.requiredInt("actionDim")
        val chunkSize = result.requiredInt("chunkSize")
        if (actionDim <= 0 || chunkSize <= 0) {
            throw QvacFeatureException("VLA returned non-positive action dimensions")
        }
        val actions = result.requiredString("actions").base64ToFloatArray()
        require(actions.size == actionDim * chunkSize) {
            "VLA returned ${actions.size} actions, expected ${actionDim * chunkSize}"
        }
        val bins = result["depthBins"]?.jsonPrimitive?.contentOrNull?.base64ToIntArray()
        val cacheReady = result["depthCacheReady"]?.jsonPrimitive?.booleanOrNull == true
        return QvacVlaRunResult(
            actions = actions,
            actionDim = actionDim,
            chunkSize = chunkSize,
            stats = result["stats"] as? JsonObject,
            depthBins = bins,
            depthCache = if (cacheReady && frame != null && bins != null) {
                QvacVlaDepthCache(frame, bins.copyOf())
            } else null,
        )
    }

    suspend fun setEmbodiment(modelId: String, embodiment: QvacVlaEmbodiment): QvacVlaHparams {
        val result = invoke(
            modelId = modelId,
            handler = "vlaSetEmbodiment",
            params = buildJsonObject {
                put("type", "vlaSetEmbodiment")
                put("modelId", modelId)
                put("embodiment", embodiment.toJson())
            },
        ).jsonObject
        return result.requiredObject("hparams").toVlaHparams()
    }

    private suspend fun invoke(modelId: String, handler: String, params: JsonObject): JsonElement =
        client.pluginInvoke(
            PluginInvokeRequest(
                handler = handler,
                modelId = modelId,
                params = params,
            ),
        ).result
}

enum class QvacVlaImageLayout { HWC, CHW }

fun qvacVlaPadState(state: FloatArray, targetDim: Int = 32): FloatArray {
    require(targetDim > 0) { "VLA target state dimension must be positive" }
    require(state.size <= targetDim) { "VLA state length ${state.size} exceeds target dimension $targetDim" }
    return FloatArray(targetDim).also { state.copyInto(it) }
}

fun qvacVlaPreprocessImage(
    pixels: FloatArray,
    width: Int,
    height: Int,
    size: Int = QVAC_VLA_DEFAULT_IMAGE_SIZE,
    layout: QvacVlaImageLayout = QvacVlaImageLayout.HWC,
    scale: Float? = null,
): FloatArray {
    require(width > 0 && height > 0 && size > 0) { "VLA image dimensions must be positive" }
    require(pixels.size == width * height * 3) {
        "VLA expected ${width * height * 3} pixel values, got ${pixels.size}"
    }
    val normalization = scale?.takeIf { it == 1f || it == 1f / 255f } ?: run {
        var maximum = 0f
        for (index in 0 until min(pixels.size, 256)) maximum = max(maximum, pixels[index])
        if (maximum > 1.001f) 1f / 255f else 1f
    }
    val ratio = max(width.toFloat() / size, height.toFloat() / size)
    val newWidth = max(1, floor(width / ratio).toInt())
    val newHeight = max(1, floor(height / ratio).toInt())
    val padLeft = size - newWidth
    val padTop = size - newHeight
    val xScale = width.toFloat() / newWidth
    val yScale = height.toFloat() / newHeight
    val output = FloatArray(3 * size * size) { -1f }
    val outputPlane = size * size
    val inputPlane = width * height

    for (yy in 0 until newHeight) {
        val yInput = (yy + 0.5f) * yScale - 0.5f
        val y0 = max(0, floor(yInput).toInt())
        val y1 = min(height - 1, y0 + 1)
        val dy = min(1f, max(0f, yInput - y0))
        for (xx in 0 until newWidth) {
            val xInput = (xx + 0.5f) * xScale - 0.5f
            val x0 = max(0, floor(xInput).toInt())
            val x1 = min(width - 1, x0 + 1)
            val dx = min(1f, max(0f, xInput - x0))
            val w00 = (1 - dx) * (1 - dy)
            val w10 = dx * (1 - dy)
            val w01 = (1 - dx) * dy
            val w11 = dx * dy
            val outputIndex = (yy + padTop) * size + xx + padLeft
            for (channel in 0..2) {
                val sample = if (layout == QvacVlaImageLayout.HWC) {
                    val i00 = (y0 * width + x0) * 3 + channel
                    val i10 = (y0 * width + x1) * 3 + channel
                    val i01 = (y1 * width + x0) * 3 + channel
                    val i11 = (y1 * width + x1) * 3 + channel
                    pixels[i00] * w00 + pixels[i10] * w10 + pixels[i01] * w01 + pixels[i11] * w11
                } else {
                    val plane = channel * inputPlane
                    pixels[plane + y0 * width + x0] * w00 +
                        pixels[plane + y0 * width + x1] * w10 +
                        pixels[plane + y1 * width + x0] * w01 +
                        pixels[plane + y1 * width + x1] * w11
                }
                output[channel * outputPlane + outputIndex] = sample * normalization * 2f - 1f
            }
        }
    }
    return output
}

private data class Sample(val lo: Int, val hi: Int, val weight: Float)

private fun molmoAxis(length: Int): Array<Sample> {
    val size = QVAC_VLA_MOLMOACT2_IMAGE_SIZE
    val scale = length.toFloat() / size
    return Array(size) { i ->
        val src = (scale * (i + 0.5) - 0.5).toFloat().coerceIn(0f, (length - 1).toFloat())
        val lo = src.toInt()
        Sample(lo, min(lo + 1, length - 1), src - lo)
    }
}

// Match the SDK's fused multiply-add with a single rounding after the sum.
private fun Sample.blend(a: Float, b: Float): Float =
    ((1f - weight).toDouble() * a + weight * b).toFloat()

/** Stretch one RGB frame to 378 square and flatten its 14 by 14 patches in row order. */
fun qvacVlaPreprocessMolmoAct2Image(pixels: ByteArray, width: Int, height: Int): FloatArray {
    val image = QvacVlaRgbImage(pixels, width, height)
    val size = QVAC_VLA_MOLMOACT2_IMAGE_SIZE
    val patch = QVAC_VLA_MOLMOACT2_PATCH_SIZE
    val rows = molmoAxis(height)
    val cols = molmoAxis(width)
    val output = FloatArray(size * size * 3)
    fun channel(row: Int, col: Int, c: Int) =
        (image.pixels[(row * width + col) * 3 + c].toInt() and 0xff).toFloat()

    for ((y, row) in rows.withIndex()) {
        for ((x, col) in cols.withIndex()) {
            val tile = (y / patch) * (size / patch) + x / patch
            val offset = (tile * patch * patch + (y % patch) * patch + x % patch) * 3
            for (c in 0..2) {
                val upper = col.blend(channel(row.lo, col.lo, c), channel(row.lo, col.hi, c))
                val lower = col.blend(channel(row.hi, col.lo, c), channel(row.hi, col.hi, c))
                val level = round(row.blend(upper, lower)).coerceAtMost(255f)
                output[offset + c] = level / 255f * 2f - 1f
            }
        }
    }
    return output
}

private fun validateCameraCount(count: Int?) {
    require(count == null || count in 1..64) { "VLA camera count must be in 1..64" }
}

private fun JsonObject.toVlaHparams(): QvacVlaHparams {
    val value = QvacVlaHparams(
        chunkSize = requiredInt("chunkSize"),
        actionDim = requiredInt("actionDim"),
        maxActionDim = requiredInt("maxActionDim"),
        maxStateDim = requiredInt("maxStateDim"),
        tokenizerMaxLength = requiredInt("tokenizerMaxLength"),
        visionImageSize = requiredInt("visionImageSize"),
        numCameras = get("numCameras")?.jsonPrimitive?.intOrNull,
        stateInputMode = get("stateInputMode")?.jsonPrimitive?.contentOrNull,
        imageInputMode = get("imageInputMode")?.jsonPrimitive?.contentOrNull,
        imagePatchElems = get("imagePatchElems")?.jsonPrimitive?.intOrNull,
        selectedEmbodimentTag = get("selectedEmbodimentTag")?.jsonPrimitive?.contentOrNull,
        selectedEmbodimentCatId = get("selectedEmbodimentCatId")?.jsonPrimitive?.intOrNull,
        architecture = get("architecture")?.jsonPrimitive?.contentOrNull,
        depthReasoning = get("depthReasoning")?.jsonPrimitive?.booleanOrNull,
        depthCodes = get("depthCodes")?.jsonPrimitive?.intOrNull,
    )
    if (
        value.chunkSize < 0 || value.actionDim < 0 || value.maxActionDim < 0 ||
        value.maxStateDim < 0 || value.tokenizerMaxLength < 0 || value.visionImageSize < 0 ||
        (value.imagePatchElems != null && value.imagePatchElems < 0)
    ) {
        throw QvacFeatureException("VLA returned negative hyperparameters")
    }
    if (value.depthCodes != null && value.depthCodes <= 0) {
        throw QvacFeatureException("VLA returned a non-positive depth code count")
    }
    if (value.numCameras != null && value.numCameras <= 0) {
        throw QvacFeatureException("VLA returned a non-positive camera count")
    }
    if (value.selectedEmbodimentCatId != null && value.selectedEmbodimentCatId !in 0..31) {
        throw QvacFeatureException("VLA returned an invalid embodiment category id")
    }
    return value
}

private fun JsonObject.requiredInt(name: String) =
    get(name)?.jsonPrimitive?.intOrNull ?: throw QvacFeatureException("VLA response is missing integer '$name'")

private fun JsonObject.requiredString(name: String) =
    get(name)?.jsonPrimitive?.contentOrNull ?: throw QvacFeatureException("VLA response is missing string '$name'")

private fun JsonObject.requiredObject(name: String) =
    get(name) as? JsonObject ?: throw QvacFeatureException("VLA response is missing object '$name'")

@OptIn(ExperimentalEncodingApi::class)
private fun FloatArray.toBase64() = Base64.Default.encode(toLittleEndianBytes { this[it].toRawBits() })

@OptIn(ExperimentalEncodingApi::class)
private fun IntArray.toBase64() = Base64.Default.encode(toLittleEndianBytes { this[it] })

private inline fun <T> T.toLittleEndianBytes(size: T.() -> Int, value: T.(Int) -> Int): ByteArray =
    ByteArray(size() * 4) { byteIndex ->
        val bits = value(byteIndex / 4)
        (bits ushr ((byteIndex % 4) * 8)).toByte()
    }

private fun FloatArray.toLittleEndianBytes(value: FloatArray.(Int) -> Int) =
    toLittleEndianBytes(FloatArray::size, value)

private fun IntArray.toLittleEndianBytes(value: IntArray.(Int) -> Int) =
    toLittleEndianBytes(IntArray::size, value)

private fun ByteArray.intAt(index: Int): Int {
    val offset = index * 4
    return (this[offset].toInt() and 0xff) or
        ((this[offset + 1].toInt() and 0xff) shl 8) or
        ((this[offset + 2].toInt() and 0xff) shl 16) or
        ((this[offset + 3].toInt() and 0xff) shl 24)
}

private fun String.base64ToFloatArray(): FloatArray {
    val bytes = Base64.Default.decode(this)
    if (bytes.size % 4 != 0) throw QvacFeatureException("VLA returned an invalid Float32 buffer")
    return FloatArray(bytes.size / 4) { Float.fromBits(bytes.intAt(it)) }
}

private fun String.base64ToIntArray(): IntArray {
    val bytes = Base64.Default.decode(this)
    if (bytes.size % 4 != 0) throw QvacFeatureException("VLA returned an invalid Int32 buffer")
    return IntArray(bytes.size / 4) { bytes.intAt(it) }
}
