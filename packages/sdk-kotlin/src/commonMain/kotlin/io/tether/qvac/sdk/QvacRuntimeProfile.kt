package io.tether.qvac.sdk

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive

@Serializable
enum class QvacCapability {
    LLM,
    EMBEDDINGS,
    IMAGE_EMBEDDINGS,
    DECISION,
    RERANK,
    TRANSCRIPTION,
    TRANSLATION,
    TTS,
    OCR,
    CLASSIFICATION,
    STEREO_DEPTH,
    OBJECT_POSE,
    INSTANCE_SEGMENTATION,
    GROUNDING_3D,
    AUDIO_GENERATION,
    IMAGE_GENERATION,
    VIDEO_GENERATION,
    UPSCALING,
    VLA,
    WORLD,
}

@Serializable
data class QvacRuntimeProfile(
    val name: String,
    val sdkVersion: String,
    val capabilities: Set<QvacCapability>,
    val plugins: List<String> = emptyList(),
) {
    fun supports(capability: QvacCapability) = capability in capabilities
}

class UnsupportedCapabilityException(
    val capability: QvacCapability,
    val profile: QvacRuntimeProfile,
) : QvacFeatureException(
    "QVAC runtime profile '${profile.name}' does not include ${capability.name}. " +
        "Choose an Android artifact containing that capability or use io.tether:qvac-sdk-android.",
)

internal fun QvacRuntimeProfile.requirePayload(payload: JsonObject) {
    val operation = payload["type"]?.jsonPrimitive?.contentOrNull ?: return
    val capability = when (operation) {
        "completionStream", "completionOrchestrate", "batchCompletionStream" -> QvacCapability.LLM
        "embed", "embedBatch" -> embeddingCapability(payload)
        "decide" -> QvacCapability.DECISION
        "rerank" -> QvacCapability.RERANK
        "transcribe", "transcribeStream", "bciTranscribe", "bciTranscribeStream" ->
            QvacCapability.TRANSCRIPTION
        "translate" -> QvacCapability.TRANSLATION
        "textToSpeech", "textToSpeechStream" -> QvacCapability.TTS
        "ocrStream" -> QvacCapability.OCR
        "classify" -> QvacCapability.CLASSIFICATION
        "estimateDisparity" -> QvacCapability.STEREO_DEPTH
        "estimateObjectPose" -> QvacCapability.OBJECT_POSE
        "segmentImage" -> QvacCapability.INSTANCE_SEGMENTATION
        "ground3D" -> QvacCapability.GROUNDING_3D
        "audioGenStream" -> QvacCapability.AUDIO_GENERATION
        "diffusionStream" -> QvacCapability.IMAGE_GENERATION
        "videoStream" -> QvacCapability.VIDEO_GENERATION
        "upscaleStream" -> QvacCapability.UPSCALING
        "worldSceneStream", "worldStepStream" -> QvacCapability.WORLD
        "pluginInvoke", "pluginInvokeStream" -> when (
            payload["handler"]?.jsonPrimitive?.contentOrNull
        ) {
            "vlaRun", "vlaHparams", "vlaSetEmbodiment" -> QvacCapability.VLA
            else -> null
        }
        "loadModel" -> payload["modelType"]?.jsonPrimitive?.contentOrNull
            ?.toCapability(payload["modelConfig"] as? JsonObject)
        else -> null
    }
    if (capability != null && !supports(capability)) {
        throw UnsupportedCapabilityException(capability, this)
    }
}

// MegaLoc takes image objects, text models take text, and either can take media parts.
private fun QvacRuntimeProfile.embeddingCapability(payload: JsonObject): QvacCapability? {
    val inputs = buildList<JsonElement> {
        payload["input"]?.let { add(it) }
        (payload["inputs"] as? JsonArray)?.let { addAll(it) }
    }
    val hasImage = inputs.any { it is JsonObject && "image" in it }
    val hasMedia = inputs.any { input -> input is JsonArray && input.any { it is JsonObject } }
    return when {
        hasImage -> QvacCapability.IMAGE_EMBEDDINGS
        hasMedia && supports(QvacCapability.IMAGE_EMBEDDINGS) -> null
        else -> QvacCapability.EMBEDDINGS
    }
}

private fun String.toCapability(config: JsonObject?): QvacCapability? = when (this) {
    "llm", "llamacpp-completion" -> QvacCapability.LLM
    "embeddings", "llamacpp-embedding" -> QvacCapability.EMBEDDINGS
    "ggml-image-embedding" -> QvacCapability.IMAGE_EMBEDDINGS
    "ggml-stereo-depth" -> QvacCapability.STEREO_DEPTH
    "ggml-object-pose" -> if ((config?.get("mode") as? JsonPrimitive)?.content == "grounding") {
        QvacCapability.GROUNDING_3D
    } else {
        QvacCapability.OBJECT_POSE
    }
    "ggml-instance-segmentation" -> QvacCapability.INSTANCE_SEGMENTATION
    "llamacpp-decision" -> QvacCapability.DECISION
    "llamacpp-rerank" -> QvacCapability.RERANK
    "whisper", "whispercpp-transcription", "parakeet", "parakeet-transcription",
    "bci", "bci-whispercpp-transcription" -> QvacCapability.TRANSCRIPTION
    "nmt", "nmtcpp-translation" -> QvacCapability.TRANSLATION
    "tts", "onnx-tts", "tts-ggml" -> QvacCapability.TTS
    "ocr", "ggml-ocr" -> QvacCapability.OCR
    "classification", "ggml-classification" -> QvacCapability.CLASSIFICATION
    "audiogen", "audiogen-ggml" -> QvacCapability.AUDIO_GENERATION
    "sdcpp-generation", "diffusion" -> QvacCapability.IMAGE_GENERATION
    "vla", "ggml-vla" -> QvacCapability.VLA
    else -> null
}
