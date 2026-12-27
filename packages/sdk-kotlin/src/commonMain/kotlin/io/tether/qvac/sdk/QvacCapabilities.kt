package io.tether.qvac.sdk

import io.tether.qvac.sdk.generated.ModelConstant
import io.tether.qvac.sdk.generated.schema.AssessModelFitRequest
import io.tether.qvac.sdk.generated.schema.AssessModelFitResponse
import io.tether.qvac.sdk.generated.schema.BatchCompletionStreamRequest
import io.tether.qvac.sdk.generated.schema.BatchCompletionStreamResponse
import io.tether.qvac.sdk.generated.schema.CapabilityId
import io.tether.qvac.sdk.generated.schema.CompletionStreamRequest
import io.tether.qvac.sdk.generated.schema.CompletionStreamResponse
import io.tether.qvac.sdk.generated.schema.CompletionStreamResponseEventsItem
import io.tether.qvac.sdk.generated.schema.DownloadAssetRequest
import io.tether.qvac.sdk.generated.schema.DownloadAssetResponse
import io.tether.qvac.sdk.generated.schema.GetLoadedModelInfoRequest
import io.tether.qvac.sdk.generated.schema.GetLoadedModelInfoResponse
import io.tether.qvac.sdk.generated.schema.GetModelInfoRequest
import io.tether.qvac.sdk.generated.schema.GetModelInfoResponse
import io.tether.qvac.sdk.generated.schema.GetRuntimeCapabilitiesRequest
import io.tether.qvac.sdk.generated.schema.GetRuntimeCapabilitiesResponse
import io.tether.qvac.sdk.generated.schema.GetSystemResourcesRequest
import io.tether.qvac.sdk.generated.schema.GetSystemResourcesResponse
import io.tether.qvac.sdk.generated.schema.LoadModelCustomPluginRequest
import io.tether.qvac.sdk.generated.schema.LoadModelRequest
import io.tether.qvac.sdk.generated.schema.LoadModelResponse
import io.tether.qvac.sdk.generated.schema.LoadModelSrcRequest
import io.tether.qvac.sdk.generated.schema.ModelProgressResponse
import io.tether.qvac.sdk.generated.schema.ResumeRequest
import io.tether.qvac.sdk.generated.schema.ResumeResponse
import io.tether.qvac.sdk.generated.schema.StateRequest
import io.tether.qvac.sdk.generated.schema.StateResponse
import io.tether.qvac.sdk.generated.schema.SuspendRequest
import io.tether.qvac.sdk.generated.schema.SuspendResponse
import io.tether.qvac.sdk.generated.schema.UnloadModelRequest
import io.tether.qvac.sdk.generated.schema.UnloadModelResponse
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.serialization.json.JsonObject

/**
 * Capability-oriented entry points over the generated wire API.
 *
 * The generated request/response types remain available for every operation.
 * These wrappers provide the common model, completion, system, and raw paths
 * without hiding the complete contract.
 */
val QvacCaller.models: QvacModels
    get() = QvacModels(this)

val QvacCaller.completion: QvacCompletion
    get() = QvacCompletion(this)

/** Pausing and resuming change the runtime for every session, so only the owner has them. */
val QvacClient.system: QvacSystem
    get() = QvacSystem(this)

val QvacCaller.raw: QvacRaw
    get() = QvacRaw(this)

class QvacModels internal constructor(
    private val client: QvacCaller,
) {
    /** Fully typed load configuration, including engine-specific union arms. */
    suspend fun load(request: LoadModelRequest): LoadModelResponse = client.loadModel(request)

    suspend fun info(name: String): GetModelInfoResponse =
        client.getModelInfo(GetModelInfoRequest(name = name))

    suspend fun loadedInfo(modelId: String): GetLoadedModelInfoResponse =
        client.getLoadedModelInfo(GetLoadedModelInfoRequest(modelId = modelId))

    suspend fun assessFit(request: AssessModelFitRequest): AssessModelFitResponse =
        client.assessModelFit(request)

    suspend fun download(
        source: String,
        requestId: String? = null,
        seed: Boolean? = null,
    ): DownloadAssetResponse {
        return client.downloadAsset(
            DownloadAssetRequest(
                assetSrc = source,
                requestId = requestId,
                seed = seed,
            ),
        )
    }

    fun downloadWithProgress(
        source: String,
        requestId: String? = null,
        seed: Boolean? = null,
    ): Flow<QvacProgressEvent<ModelProgressResponse, DownloadAssetResponse>> {
        return client.downloadAssetWithProgress(
            DownloadAssetRequest(
                assetSrc = source,
                requestId = requestId,
                seed = seed,
                withProgress = true,
            ),
        )
    }

    /**
     * Loads [source] with an untyped [modelConfig]. Use the [LoadModelRequest] overload
     * for engine-specific typed configuration.
     */
    suspend fun load(
        source: String,
        modelType: String,
        modelName: String? = null,
        requestId: String? = null,
        modelConfig: JsonObject? = null,
    ): LoadModelResponse {
        return client.loadModel(sourceLoadRequest(source, modelType, modelName, requestId, modelConfig, null))
    }

    fun loadWithProgress(
        source: String,
        modelType: String,
        modelName: String? = null,
        requestId: String? = null,
        modelConfig: JsonObject? = null,
    ): Flow<QvacProgressEvent<ModelProgressResponse, LoadModelResponse>> {
        return client.loadModelWithProgress(
            sourceLoadRequest(source, modelType, modelName, requestId, modelConfig, withProgress = true),
        )
    }

    suspend fun load(
        model: ModelConstant,
        requestId: String? = null,
    ): LoadModelResponse {
        return client.loadModel(
            sourceLoadRequest(
                model.src,
                model.engine,
                model.name,
                requestId,
                modelConfig = null,
                withProgress = null,
                sha256Checksum = model.sha256Checksum.ifEmpty { null },
            ),
        )
    }

    suspend fun unload(
        modelId: String,
        clearStorage: Boolean? = null,
    ): UnloadModelResponse {
        return client.unloadModel(
            UnloadModelRequest(
                clearStorage = clearStorage,
                modelId = modelId,
            ),
        )
    }
}

// The custom-plugin arm takes any modelType string with an untyped modelConfig. Built-in engines
// produce the same wire JSON through it; typed per-engine configs go through the LoadModelRequest overload.
private fun sourceLoadRequest(
    source: String,
    modelType: String,
    modelName: String?,
    requestId: String?,
    modelConfig: JsonObject?,
    withProgress: Boolean?,
    sha256Checksum: String? = null,
): LoadModelRequest = LoadModelRequest.LoadModelSrcRequest(
    LoadModelSrcRequest.LoadModelCustomPluginRequest(
        LoadModelCustomPluginRequest(
            modelSrc = source,
            modelName = modelName,
            withProgress = withProgress,
            sha256Checksum = sha256Checksum,
            requestId = requestId,
            modelType = modelType,
            modelConfig = modelConfig,
        ),
    ),
)

class QvacCompletion internal constructor(
    internal val client: QvacCaller,
) {
    fun batch(request: BatchCompletionStreamRequest): Flow<BatchCompletionStreamResponse> =
        client.batchCompletionStream(request)

    fun stream(request: CompletionStreamRequest): Flow<CompletionStreamResponse> {
        return client.completionStream(request)
    }

    fun text(request: CompletionStreamRequest): Flow<String> {
        return stream(request).map { response ->
            // rawDelta and thinkingDelta events also carry text; only the
            // answer tokens live on contentDelta.
            response.events.filterIsInstance<CompletionStreamResponseEventsItem.ContentDelta>()
                .joinToString(separator = "") { it.value.text }
        }
    }
}

class QvacSystem internal constructor(
    private val client: QvacClient,
) {
    suspend fun pause(): SuspendResponse = client.`suspend`(SuspendRequest())

    suspend fun resume(): ResumeResponse = client.resume(ResumeRequest())

    suspend fun state(): StateResponse = client.state(StateRequest())

    suspend fun resources(includeUsageSnapshot: Boolean = false): GetSystemResourcesResponse {
        return client.getSystemResources(GetSystemResourcesRequest(sample = includeUsageSnapshot))
    }

    /** The capability contracts the runtime's registered plugins declare, with the major version of each. */
    suspend fun runtimeCapabilities(): GetRuntimeCapabilitiesResponse =
        client.getRuntimeCapabilities(GetRuntimeCapabilitiesRequest())
}

/** The contract ID as the runtime reports it, such as `fine-tuning`: the entry's serial name. */
val CapabilityId.wireId: String
    get() = CapabilityId.serializer().descriptor.getElementName(ordinal)

/** Whether a registered plugin declares the QVAC contract [id] at major [version]. */
fun GetRuntimeCapabilitiesResponse.declares(id: CapabilityId, version: Long): Boolean =
    capabilities.any { it.id == id.wireId && it.version == version }

class QvacRaw internal constructor(
    private val client: QvacCaller,
) {
    suspend fun call(payload: JsonObject): JsonObject = client.call(payload)

    fun stream(payload: JsonObject): Flow<JsonObject> = client.stream(payload)

    fun duplex(payload: JsonObject, input: Flow<ByteArray>): Flow<JsonObject> {
        return client.duplex(payload, input)
    }
}
