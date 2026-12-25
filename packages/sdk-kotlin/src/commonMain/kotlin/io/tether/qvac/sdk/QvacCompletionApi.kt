package io.tether.qvac.sdk

import io.tether.qvac.sdk.generated.schema.CancelRequest
import io.tether.qvac.sdk.generated.schema.CancelRequestRequest
import io.tether.qvac.sdk.generated.schema.CompletionOrchestrateRequest
import io.tether.qvac.sdk.generated.schema.CompletionOrchestrateResponseToolCallback
import io.tether.qvac.sdk.generated.schema.CompletionStreamRequest
import io.tether.qvac.sdk.generated.schema.CompletionStreamRequestGenerationParams
import io.tether.qvac.sdk.generated.schema.CompletionStreamRequestGenerationParamsReasoningEffort
import io.tether.qvac.sdk.generated.schema.CompletionStreamRequestHistoryItem
import io.tether.qvac.sdk.generated.schema.CompletionStreamRequestHistoryItemContent
import io.tether.qvac.sdk.generated.schema.CompletionStreamRequestHistoryItemContentItemMedia
import io.tether.qvac.sdk.generated.schema.CompletionStreamRequestHistoryItemContentItemText
import io.tether.qvac.sdk.generated.schema.CompletionStreamRequestHistoryItemContentVariant2Item
import io.tether.qvac.sdk.generated.schema.CompletionStreamRequestHistoryItemToolCallsItem
import io.tether.qvac.sdk.generated.schema.CompletionStreamRequestKvCache
import io.tether.qvac.sdk.generated.schema.CompletionStreamRequestResponseFormat
import io.tether.qvac.sdk.generated.schema.CompletionStreamRequestResponseFormatJsonObject
import io.tether.qvac.sdk.generated.schema.CompletionStreamRequestResponseFormatJsonSchema
import io.tether.qvac.sdk.generated.schema.CompletionStreamRequestResponseFormatJsonSchemaJsonSchema
import io.tether.qvac.sdk.generated.schema.CompletionStreamRequestResponseFormatText
import io.tether.qvac.sdk.generated.schema.CompletionStreamRequestToolDialect
import io.tether.qvac.sdk.generated.schema.CompletionStreamRequestToolSearch
import io.tether.qvac.sdk.generated.schema.CompletionStreamRequestToolsItem
import io.tether.qvac.sdk.generated.schema.CompletionStreamResponseEventsItem
import io.tether.qvac.sdk.generated.schema.CompletionStreamResponseEventsItemCompletionStatsStats
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import kotlin.random.Random

/**
 * One ordered piece of a user turn. A [Media] part keeps its place next to the
 * text that refers to it.
 */
sealed class QvacContentPart {
    data class Text(val text: String) : QvacContentPart()
    data class Media(val path: String) : QvacContentPart()
}

/**
 * A history entry. An assistant turn can carry the [toolCalls] it made, and a tool
 * turn the [toolCallId] / [toolName] it answers; the model's chat template renders
 * them in its own tool-call format. A user turn may send ordered text and media
 * [parts] in place of [content]. An assistant turn may carry the [reasoning] that
 * preceded its answer ([QvacCompletionFinal.reasoning]); templates that keep past
 * reasoning render it, and it is not part of the auto-cache key.
 */
data class QvacMessage(
    val role: String,
    val content: String,
    val toolCalls: List<QvacToolCall> = emptyList(),
    val toolCallId: String? = null,
    val toolName: String? = null,
    val parts: List<QvacContentPart> = emptyList(),
    val reasoning: String? = null,
) {
    init {
        require(parts.isEmpty() || role == "user") { "parts are only valid on a user message" }
        require(parts.isEmpty() || content.isEmpty()) { "pass either parts or content, not both" }
        require(toolCalls.isEmpty() || role == "assistant") {
            "toolCalls is only valid on an assistant message"
        }
        require(reasoning == null || role == "assistant") {
            "reasoning is only valid on an assistant message"
        }
        require((toolCallId == null && toolName == null) || role == "tool") {
            "toolCallId and toolName are only valid on a tool message"
        }
    }

    companion object {
        fun system(content: String) = QvacMessage("system", content)
        fun user(content: String) = QvacMessage("user", content)
        fun user(parts: List<QvacContentPart>) = QvacMessage("user", "", parts = parts)
        fun assistant(
            content: String,
            toolCalls: List<QvacToolCall> = emptyList(),
            reasoning: String? = null,
        ) = QvacMessage("assistant", content, toolCalls = toolCalls, reasoning = reasoning)
        fun tool(content: String, toolCallId: String? = null, toolName: String? = null) =
            QvacMessage("tool", content, toolCallId = toolCallId, toolName = toolName)
    }
}

data class QvacGenerationOptions(
    val temperature: Double? = null,
    val topP: Double? = null,
    val topK: Double? = null,
    /** -1 runs until the model stop token; -2 runs until the context is full. */
    val predict: Long? = null,
    val seed: Long? = null,
    val frequencyPenalty: Double? = null,
    val presencePenalty: Double? = null,
    val repeatPenalty: Double? = null,
    val reasoningBudget: Long? = null,
    /**
     * Reasoning effort level for this request: "minimal", "low", "medium", "high", "xhigh" or "max".
     * Each model supports only some levels.
     */
    val reasoningEffort: String? = null,
)

sealed interface QvacResponseFormat {
    data object Text : QvacResponseFormat

    data object JsonValue : QvacResponseFormat

    data class JsonSchema(
        val name: String,
        val schema: JsonObject,
        val description: String? = null,
        val strict: Boolean? = null,
    ) : QvacResponseFormat
}

/** Per-request KV cache selection: on/off, or a named cache. */
sealed interface QvacKvCache {
    data class Enabled(val enabled: Boolean) : QvacKvCache

    data class Key(val key: String) : QvacKvCache {
        init {
            require(key.isNotEmpty()) { "KV cache key cannot be empty" }
        }
    }
}

enum class QvacToolParameterType {
    STRING, NUMBER, INTEGER, BOOLEAN, OBJECT, ARRAY;

    internal val wireName: String get() = name.lowercase()
}

data class QvacToolParameter(
    val type: QvacToolParameterType,
    val description: String? = null,
    val enumValues: List<JsonElement>? = null,
)

typealias QvacToolHandler = suspend (JsonObject) -> JsonElement

/**
 * A tool the model may call. Describe flat parameters with [parameters] and
 * [required], or pass a full JSON Schema object as [parametersSchema] for nested
 * `properties`, `items`, `anyOf` or `$defs`; it is sent as written.
 *
 * With [deferLoading] only the name and description reach the prompt, listed
 * under [group] in the catalog of the built-in `tool_search`; the schema is
 * declared once the model has searched for it. Use deferred tools with
 * [orchestrate], where the worker runs the search: [run] has no `tool_search`
 * handler, so a search there ends the run as an unanswerable tool call.
 */
data class QvacTool(
    val name: String,
    val description: String,
    val parameters: Map<String, QvacToolParameter> = emptyMap(),
    val required: Set<String> = emptySet(),
    val parametersSchema: JsonObject? = null,
    val deferLoading: Boolean = false,
    val group: String? = null,
    val handler: QvacToolHandler? = null,
) {
    init {
        require(parametersSchema == null || (parameters.isEmpty() && required.isEmpty())) {
            "QvacTool \"$name\": set either parametersSchema or parameters/required, not both"
        }
    }

    /** The positional form from before [deferLoading] and [group] existed. */
    constructor(
        name: String,
        description: String,
        parameters: Map<String, QvacToolParameter>,
        required: Set<String>,
        parametersSchema: JsonObject?,
        handler: QvacToolHandler?,
    ) : this(name, description, parameters, required, parametersSchema, false, null, handler)
}

/**
 * How many tool definitions one `tool_search` call loads. The model can ask for
 * a number with the call's `limit` argument. [defaultLimit] is used when it does
 * not (3, or [maxLimit] when lower); [maxLimit] is the most one call can load,
 * and a larger request is lowered to it (8). The model is told these at the
 * front of the prompt, so keep them the same for a whole conversation.
 */
data class QvacToolSearchLimits(
    val defaultLimit: Int? = null,
    val maxLimit: Int? = null,
) {
    init {
        require(defaultLimit == null || defaultLimit >= 1) { "toolSearch.defaultLimit must be at least 1" }
        require(maxLimit == null || maxLimit >= 1) { "toolSearch.maxLimit must be at least 1" }
        val max = maxLimit ?: 8
        require(defaultLimit == null || defaultLimit <= max) {
            "toolSearch.defaultLimit ($defaultLimit) cannot exceed maxLimit ($max)"
        }
    }
}

data class QvacCompletionOptions(
    val generation: QvacGenerationOptions = QvacGenerationOptions(predict = -1),
    val stream: Boolean = true,
    val kvCache: QvacKvCache? = null,
    val captureThinking: Boolean? = null,
    val emitRawDeltas: Boolean? = null,
    /** Worker tool-call dialect name, e.g. "hermes" or "qwen35". */
    val toolDialect: String? = null,
    val responseFormat: QvacResponseFormat? = null,
    val requestId: String = qvacRequestId(),
    /** Evaluate the prompt without generating an answer; requires an enabled KV cache. */
    val prefill: Boolean? = null,
    /** Name of another caller-managed cache to start this chat from; the model reuses the prefix it shares with the prompt. */
    val seedFrom: String? = null,
    /** Limits for the built-in `tool_search`; only used when a tool sets [QvacTool.deferLoading]. */
    val toolSearch: QvacToolSearchLimits? = null,
)

sealed interface QvacCompletionEvent {
    val sequence: Long

    data class ContentDelta(override val sequence: Long, val text: String) : QvacCompletionEvent
    data class RawDelta(override val sequence: Long, val text: String) : QvacCompletionEvent
    data class ThinkingDelta(override val sequence: Long, val text: String) : QvacCompletionEvent
    data class ToolCallEvent(override val sequence: Long, val call: QvacToolCall) : QvacCompletionEvent
    data class ToolError(
        override val sequence: Long,
        val code: String,
        val message: String,
        val raw: String? = null,
    ) : QvacCompletionEvent
    data class Stats(override val sequence: Long, val value: QvacCompletionStats) : QvacCompletionEvent
    data class Done(
        override val sequence: Long,
        val stopReason: String? = null,
        val error: String? = null,
        val rawFullText: String? = null,
    ) : QvacCompletionEvent
    /** An event this client version does not know; [payload] is the event as received. */
    data class Unknown(override val sequence: Long, val payload: JsonObject) : QvacCompletionEvent
}

data class QvacCompletionStats(
    val timeToFirstToken: Double? = null,
    val tokensPerSecond: Double? = null,
    val cacheTokens: Double? = null,
    val promptTokens: Double? = null,
    val generatedTokens: Double? = null,
    val emittedTokens: Double? = null,
    val averageConcurrentSequences: Double? = null,
    val backendDevice: String? = null,
    val raw: JsonObject,
)

data class QvacToolCall(
    val id: String,
    val name: String,
    val arguments: JsonObject,
    val raw: String? = null,
    private val handler: QvacToolHandler? = null,
) {
    val canInvoke: Boolean get() = handler != null

    suspend fun invoke(): JsonElement {
        return handler?.invoke(arguments)
            ?: throw QvacCompletionException("No handler registered for tool '$name'")
    }
}

data class QvacCompletionFinal(
    val text: String,
    val thinking: String? = null,
    val toolCalls: List<QvacToolCall> = emptyList(),
    val stats: QvacCompletionStats? = null,
    val rawFullText: String = text,
    val cacheableAssistantContent: String? = null,
    val stopReason: String? = null,
    /** This turn's reasoning, to send back as the next history turn's [QvacMessage.reasoning]. */
    val reasoning: String? = null,
)

open class QvacCompletionException(message: String, cause: Throwable? = null) :
    Exception(message, cause)

class QvacCompletionCancelledException(
    val requestId: String,
    val partial: QvacCompletionFinal,
) : QvacCompletionException("Completion '$requestId' was cancelled")

class QvacCompletionRun internal constructor(
    val requestId: String,
    private val client: QvacCaller,
    internal val eventChannel: Channel<QvacCompletionEvent>,
    internal val tokenChannel: Channel<String>,
    internal val toolCallChannel: Channel<QvacToolCall>,
    internal val result: CompletableDeferred<QvacCompletionFinal>,
) {
    val events: Flow<QvacCompletionEvent> = eventChannel.receiveAsFlow()
    val tokens: Flow<String> = tokenChannel.receiveAsFlow()
    val toolCallEvents: Flow<QvacToolCall> = toolCallChannel.receiveAsFlow()
    val final: Deferred<QvacCompletionFinal> = result

    suspend fun text(): String = final.await().text
    suspend fun stats(): QvacCompletionStats? = final.await().stats
    suspend fun toolCalls(): List<QvacToolCall> = final.await().toolCalls

    suspend fun cancel(clearCache: Boolean = false): Boolean {
        val response = client.cancel(
            CancelRequest.Request(CancelRequestRequest(clearCache = clearCache, requestId = requestId)),
        )
        return response.success && (response.cancelled ?: 0) > 0
    }
}

/**
 * Runs one completion turn. Deferred tools need [orchestrate] instead: a
 * `tool_search` call returned here has no handler.
 */
fun QvacCompletion.run(
    modelId: String,
    history: List<QvacMessage>,
    tools: List<QvacTool> = emptyList(),
    options: QvacCompletionOptions = QvacCompletionOptions(),
): QvacCompletionRun {
    require(tools.isEmpty() || options.responseFormat == null) {
        "Tools and structured responseFormat cannot be used together"
    }
    val handlers = tools.mapNotNull { tool -> tool.handler?.let { tool.name to it } }.toMap()
    val request = CompletionStreamRequest(
        captureThinking = options.captureThinking,
        emitRawDeltas = options.emitRawDeltas,
        generationParams = options.generation.toStreamParams(),
        history = history.map { it.toStreamItem() },
        kvCache = options.kvCache?.toWire(),
        prefill = options.prefill,
        seedFrom = options.seedFrom,
        modelId = modelId,
        requestId = options.requestId,
        responseFormat = options.responseFormat?.toStreamFormat(),
        stream = options.stream,
        toolDialect = options.toolDialect?.let { wireEnum<CompletionStreamRequestToolDialect>("toolDialect", it) },
        tools = tools.takeIf { it.isNotEmpty() }?.map { it.toStreamTool() },
        toolSearch = options.toolSearch?.toWire(),
    )
    return startRun(options.requestId, handlers) { emit ->
        val events = mutableListOf<QvacCompletionEvent>()
        var terminal: QvacCompletionFinal? = null
        client.streamEncoded(request).collect { frame ->
            frame.events().map { client.parseCompletionEvent(it) }.forEach { event ->
                events += event
                emit(event)
            }
            if (frame["done"]?.jsonPrimitive?.booleanOrNull == true) {
                terminal = finishCompletion(options.requestId, events, handlers)
            }
        }
        terminal ?: finishCompletion(options.requestId, events, handlers)
    }
}

/**
 * Runs the worker-owned multi-turn tool loop. Each tool must have a local handler;
 * callback results are sent through the duplex request stream and generation resumes.
 */
fun QvacCompletion.orchestrate(
    modelId: String,
    history: List<QvacMessage>,
    tools: List<QvacTool>,
    maxToolTurns: Int = 8,
    options: QvacCompletionOptions = QvacCompletionOptions(),
): QvacCompletionRun {
    require(tools.isNotEmpty()) { "At least one tool is required for orchestration" }
    require(maxToolTurns in 1..32) { "maxToolTurns must be between 1 and 32" }
    val handlers = tools.associate { tool ->
        tool.name to (tool.handler
            ?: throw IllegalArgumentException("Tool '${tool.name}' requires a handler"))
    }
    val request = CompletionOrchestrateRequest(
        captureThinking = options.captureThinking,
        emitRawDeltas = options.emitRawDeltas,
        generationParams = options.generation.toStreamParams(),
        history = history.map { it.toStreamItem() },
        kvCache = options.kvCache?.toWire(),
        maxToolTurns = maxToolTurns.toLong(),
        prefill = options.prefill,
        seedFrom = options.seedFrom,
        modelId = modelId,
        requestId = options.requestId,
        responseFormat = options.responseFormat?.toStreamFormat(),
        stream = options.stream,
        toolDialect = options.toolDialect?.let { wireEnum<CompletionStreamRequestToolDialect>("toolDialect", it) },
        tools = tools.map { it.toStreamTool() },
        toolSearch = options.toolSearch?.toWire(),
    )
    val upstream = Channel<ByteArray>(Channel.UNLIMITED)
    return startRun(options.requestId, handlers) { emit ->
        var currentTurn: Long? = null
        var turnEvents = mutableListOf<QvacCompletionEvent>()
        var terminalStopReason: String? = null
        try {
            client.duplexEncoded(request, upstream.receiveAsFlow()).collect { frame ->
                frame["turn"]?.jsonPrimitive?.longOrNull?.let { turn ->
                    if (currentTurn != turn) {
                        currentTurn = turn
                        turnEvents = mutableListOf()
                    }
                }
                frame.events().map { client.parseCompletionEvent(it) }.forEach { event ->
                    turnEvents += event
                    emit(event)
                }
                frame["toolCallback"]?.let { element ->
                    val callback = try {
                        client.json.decodeFromJsonElement<CompletionOrchestrateResponseToolCallback>(element)
                    } catch (error: SerializationException) {
                        throw QvacCompletionException("Worker sent a malformed tool callback", error)
                    }
                    val reply = try {
                        buildJsonObject {
                            put("callId", callback.callId)
                            put("result", handlers.getValue(callback.name)(JsonObject(callback.arguments)))
                        }
                    } catch (error: Throwable) {
                        buildJsonObject {
                            put("callId", callback.callId)
                            put("error", error.message ?: error::class.simpleName ?: "Tool failed")
                        }
                    }
                    upstream.send((reply.toString() + "\n").encodeToByteArray())
                }
                if (frame["done"]?.jsonPrimitive?.booleanOrNull == true) {
                    terminalStopReason = frame["stopReason"]?.jsonPrimitive?.content
                }
            }
        } finally {
            upstream.close()
        }
        finishCompletion(options.requestId, turnEvents, handlers, terminalStopReason)
    }
}

private fun QvacCompletion.startRun(
    requestId: String,
    handlers: Map<String, QvacToolHandler>,
    pump: suspend (suspend (QvacCompletionEvent) -> Unit) -> QvacCompletionFinal,
): QvacCompletionRun {
    val eventChannel = Channel<QvacCompletionEvent>(Channel.UNLIMITED)
    val tokenChannel = Channel<String>(Channel.UNLIMITED)
    val toolChannel = Channel<QvacToolCall>(Channel.UNLIMITED)
    val result = CompletableDeferred<QvacCompletionFinal>()
    val run = QvacCompletionRun(requestId, client, eventChannel, tokenChannel, toolChannel, result)
    client.scope.launch {
        try {
            val final = pump { event ->
                eventChannel.send(event)
                when (event) {
                    is QvacCompletionEvent.ContentDelta -> tokenChannel.send(event.text)
                    is QvacCompletionEvent.ToolCallEvent -> toolChannel.send(
                        event.call.withHandler(handlers[event.call.name]),
                    )
                    else -> Unit
                }
            }
            if (final.stopReason == "cancelled") {
                result.completeExceptionally(QvacCompletionCancelledException(requestId, final))
            } else {
                result.complete(final)
            }
        } catch (error: Throwable) {
            result.completeExceptionally(error)
            eventChannel.close(error)
            tokenChannel.close(error)
            toolChannel.close(error)
            return@launch
        }
        eventChannel.close()
        tokenChannel.close()
        toolChannel.close()
    }
    return run
}

private fun QvacToolCall.withHandler(handler: QvacToolHandler?) =
    QvacToolCall(id, name, arguments, raw, handler)

private fun finishCompletion(
    requestId: String,
    events: List<QvacCompletionEvent>,
    handlers: Map<String, QvacToolHandler>,
    terminalStopReason: String? = null,
): QvacCompletionFinal {
    val text = events.filterIsInstance<QvacCompletionEvent.ContentDelta>().joinToString("") { it.text }
    val thinking = events.filterIsInstance<QvacCompletionEvent.ThinkingDelta>()
        .joinToString("") { it.text }.ifEmpty { null }
    val calls = events.filterIsInstance<QvacCompletionEvent.ToolCallEvent>()
        .map { it.call.withHandler(handlers[it.call.name]) }
    val stats = events.filterIsInstance<QvacCompletionEvent.Stats>().lastOrNull()?.value
    val done = events.filterIsInstance<QvacCompletionEvent.Done>().lastOrNull()
    if (done?.error != null) throw QvacCompletionException(done.error)
    val raw = done?.rawFullText ?: text
    val stopReason = terminalStopReason ?: done?.stopReason
    val cacheable = raw.normalizeAssistantCacheContent().takeIf { calls.isEmpty() }
    // The captured thinking is the parser's own split: every reasoning block,
    // made calls left out. A turn that ends inside an open think block has its
    // calls or its promoted answer in that block, and the captured thinking
    // holds them too, so only closed raw blocks count then. Without
    // captureThinking the raw blocks are read; the content keeps their tags.
    val promotedAnswer = cacheable == "" && text.isNotBlank() && !leadingThinkOpen.containsMatchIn(text)
    val closedOnly = calls.isNotEmpty() || promotedAnswer
    // Gemma 4 and Harmony frame reasoning in channels: a <think> there is text.
    val channelFramed = !leadingThinkOpen.containsMatchIn(raw) &&
        channelThinkingOpeners.any { raw.contains(it) }
    val openTail = !channelFramed &&
        raw.replace(Regex("<think>[\\s\\S]*?</think>", RegexOption.IGNORE_CASE), "")
            .contains("<think>", ignoreCase = true)
    val reasoning = thinking?.trim()?.ifEmpty { null }?.takeUnless { closedOnly && openTail }
        ?: raw.extractAssistantReasoning(closedOnly).ifEmpty { null }
    val final = QvacCompletionFinal(
        text = text,
        thinking = thinking,
        toolCalls = calls,
        stats = stats,
        rawFullText = raw,
        cacheableAssistantContent = cacheable,
        stopReason = stopReason,
        reasoning = reasoning,
    )
    if (stopReason == "cancelled") return final
    if (events.isEmpty()) {
        throw QvacCompletionException("Completion '$requestId' ended without events")
    }
    return final
}

private fun JsonObject.events(): List<JsonElement> = (get("events") as? JsonArray).orEmpty()

private val knownCompletionEventTypes = setOf(
    "contentDelta",
    "rawDelta",
    "thinkingDelta",
    "toolCall",
    "toolError",
    "completionStats",
    "completionDone",
)

private fun QvacCaller.parseCompletionEvent(element: JsonElement): QvacCompletionEvent {
    val payload = element.jsonObject
    val type = (payload["type"] as? JsonPrimitive)?.takeIf { it.isString }?.content
    if (type !in knownCompletionEventTypes) {
        return QvacCompletionEvent.Unknown(payload["seq"]?.jsonPrimitive?.longOrNull ?: 0L, payload)
    }
    val event = try {
        json.decodeFromJsonElement<CompletionStreamResponseEventsItem>(payload)
    } catch (error: SerializationException) {
        throw QvacCompletionException("Worker sent a malformed '$type' event", error)
    }
    return when (event) {
        is CompletionStreamResponseEventsItem.ContentDelta ->
            QvacCompletionEvent.ContentDelta(event.value.seq, event.value.text)
        is CompletionStreamResponseEventsItem.RawDelta ->
            QvacCompletionEvent.RawDelta(event.value.seq, event.value.text)
        is CompletionStreamResponseEventsItem.ThinkingDelta ->
            QvacCompletionEvent.ThinkingDelta(event.value.seq, event.value.text)
        is CompletionStreamResponseEventsItem.ToolCall -> QvacCompletionEvent.ToolCallEvent(
            event.value.seq,
            QvacToolCall(
                id = event.value.call.id,
                name = event.value.call.name,
                arguments = JsonObject(event.value.call.arguments),
                raw = event.value.call.raw,
            ),
        )
        is CompletionStreamResponseEventsItem.ToolError -> QvacCompletionEvent.ToolError(
            sequence = event.value.seq,
            code = json.wireName(event.value.error.code),
            message = event.value.error.message,
            raw = event.value.error.raw,
        )
        is CompletionStreamResponseEventsItem.CompletionStats -> QvacCompletionEvent.Stats(
            event.value.seq,
            event.value.stats.toCompletionStats(json, payload.getValue("stats").jsonObject),
        )
        is CompletionStreamResponseEventsItem.CompletionDoneError -> QvacCompletionEvent.Done(
            sequence = event.value.seq,
            stopReason = event.value.stopReason,
            error = event.value.error.message,
            rawFullText = event.value.raw?.fullText,
        )
        is CompletionStreamResponseEventsItem.CompletionDone -> QvacCompletionEvent.Done(
            sequence = event.value.seq,
            stopReason = event.value.stopReason?.let { json.wireName(it) },
            rawFullText = event.value.raw?.fullText,
        )
    }
}

private fun CompletionStreamResponseEventsItemCompletionStatsStats.toCompletionStats(json: Json, raw: JsonObject) =
    QvacCompletionStats(
        timeToFirstToken = timeToFirstToken,
        tokensPerSecond = tokensPerSecond,
        cacheTokens = cacheTokens,
        promptTokens = promptTokens,
        generatedTokens = generatedTokens,
        emittedTokens = emittedTokens,
        averageConcurrentSequences = avgConcurrentSeq,
        backendDevice = backendDevice?.let { json.wireName(it) },
        raw = raw,
    )

private fun QvacMessage.toStreamItem() = CompletionStreamRequestHistoryItem(
    role = role,
    content = if (parts.isEmpty()) {
        CompletionStreamRequestHistoryItemContent.Variant1(content)
    } else {
        CompletionStreamRequestHistoryItemContent.Variant2(parts.map { it.toWire() })
    },
    toolCalls = toolCalls.takeIf { it.isNotEmpty() }?.map { call ->
        CompletionStreamRequestHistoryItemToolCallsItem(id = call.id, name = call.name, arguments = call.arguments)
    },
    toolCallId = toolCallId,
    toolName = toolName,
    reasoning = reasoning,
)

private fun QvacContentPart.toWire(): CompletionStreamRequestHistoryItemContentVariant2Item = when (this) {
    is QvacContentPart.Text -> CompletionStreamRequestHistoryItemContentVariant2Item.CompletionStreamRequestHistoryItemContentItemText(
        CompletionStreamRequestHistoryItemContentItemText(text = text),
    )
    is QvacContentPart.Media -> CompletionStreamRequestHistoryItemContentVariant2Item.CompletionStreamRequestHistoryItemContentItemMedia(
        CompletionStreamRequestHistoryItemContentItemMedia(path = path),
    )
}

private fun QvacGenerationOptions.toStreamParams() = CompletionStreamRequestGenerationParams(
    temperature = temperature,
    topP = topP,
    topK = topK,
    predict = predict?.toDouble(),
    seed = seed?.toDouble(),
    frequencyPenalty = frequencyPenalty,
    presencePenalty = presencePenalty,
    repeatPenalty = repeatPenalty,
    reasoningBudget = reasoningBudget,
    reasoningEffort = reasoningEffort?.let {
        wireEnum<CompletionStreamRequestGenerationParamsReasoningEffort>("reasoningEffort", it)
    },
)

private fun QvacKvCache.toWire(): CompletionStreamRequestKvCache = when (this) {
    is QvacKvCache.Enabled -> CompletionStreamRequestKvCache.Variant1(enabled)
    is QvacKvCache.Key -> CompletionStreamRequestKvCache.Variant2(key)
}

private fun QvacResponseFormat.toStreamFormat(): CompletionStreamRequestResponseFormat = when (this) {
    QvacResponseFormat.Text -> CompletionStreamRequestResponseFormat.Text(CompletionStreamRequestResponseFormatText())
    QvacResponseFormat.JsonValue ->
        CompletionStreamRequestResponseFormat.JsonObject(CompletionStreamRequestResponseFormatJsonObject())
    is QvacResponseFormat.JsonSchema -> CompletionStreamRequestResponseFormat.JsonSchema(
        CompletionStreamRequestResponseFormatJsonSchema(
            jsonSchema = CompletionStreamRequestResponseFormatJsonSchemaJsonSchema(
                name = name,
                description = description,
                schema = schema,
                strict = strict,
            ),
        ),
    )
}

private fun QvacToolSearchLimits.toWire() = CompletionStreamRequestToolSearch(
    defaultLimit = defaultLimit?.toLong(),
    maxLimit = maxLimit?.toLong(),
)

private fun QvacTool.toStreamTool() = CompletionStreamRequestToolsItem(
    name = name,
    description = description,
    deferLoading = deferLoading.takeIf { it },
    group = group,
    parameters = parametersSchema ?: buildJsonObject {
        put("type", "object")
        putJsonObject("properties") {
            parameters.forEach { (parameterName, parameter) ->
                putJsonObject(parameterName) {
                    put("type", parameter.type.wireName)
                    parameter.description?.let { put("description", it) }
                    parameter.enumValues?.let { put("enum", JsonArray(it)) }
                }
            }
        }
        if (required.isNotEmpty()) {
            putJsonArray("required") { required.forEach { add(JsonPrimitive(it)) } }
        }
    },
)

/** Maps a wire string onto a generated enum, rejecting values the contract does not list. */
internal inline fun <reified T> wireEnum(field: String, value: String): T = try {
    Json.decodeFromJsonElement<T>(JsonPrimitive(value))
} catch (error: SerializationException) {
    throw IllegalArgumentException("Unknown $field '$value'", error)
}

internal inline fun <reified T> Json.wireName(value: T): String = encodeToJsonElement(value).jsonPrimitive.content

// Same rules as the TypeScript and Python clients' cache-content normalizer.
private val inklingMarkup = Regex(
    "<\\|content_(thinking|text|invoke_tool_text|tool_error)\\|>([\\s\\S]*?)(?:<\\|end_message\\|>|(?=<\\|message_model\\|>)|\\z)" +
        "|<\\|content_invoke_tool_json\\|>[\\s\\S]*?(?:<\\|end_message\\|>|\\z)" +
        "|<\\|message_model\\|>(?:[^<]*(?=<\\|content_invoke_tool_json\\|>))?" +
        "|<\\|end_message\\|>|<\\|content_model_end_sampling\\|>",
)

private fun String.inklingAnswer(): String = inklingMarkup.replace(this) { match ->
    when (match.groups[1]?.value) {
        null, "thinking" -> ""
        else -> match.groups[2]?.value.orEmpty()
    }
}

private val glimmerTurn = Regex("^\\s*(?:<\\|start\\|>assistant )?to=[^<\\n]{1,256}<\\|message\\|>")
private val glimmerMessage = Regex(
    "(?:^\\s*|<\\|start\\|>assistant )to=([^<\\n]{1,256})<\\|message\\|>([\\s\\S]*?)" +
        "(?:<\\|eom\\|>(?:<\\|start\\|>[^<\\n]*\\z)?|(?=<\\|start\\|>assistant to=)|\\z)",
)

private fun String.glimmerAnswer(): String = glimmerMessage.replace(this) { match ->
    val body = match.groups[2]?.value.orEmpty()
    if (match.groups[1]?.value == "self" || body.startsWith("<atem:function_calls>")) "" else body
}

private val leadingThinkOpen = Regex("^\\s*<think>", RegexOption.IGNORE_CASE)
private val channelThinkingOpeners = listOf("<|channel>thought", "<|channel|>analysis<|message|>")

// Same rules as the TypeScript and Python clients' reasoning extractor.
// `closedOnly` leaves out an unclosed trailing block.
private val leadingThink = Regex("^(?:\\s*<think>[\\s\\S]*?(?:</think>|\\z))+", RegexOption.IGNORE_CASE)

internal fun String.extractAssistantReasoning(closedOnly: Boolean = false): String {
    val bodies = if (trimStart().startsWith("<|message_model|>")) {
        inklingMarkup.findAll(this).filter { it.groups[1]?.value == "thinking" }
            .map { it.groups[2]?.value.orEmpty() }
    } else if (glimmerTurn.containsMatchIn(this)) {
        glimmerMessage.findAll(this).filter { it.groups[1]?.value == "self" }
            .map { it.groups[2]?.value.orEmpty() }
    } else {
        // Only the run of blocks the turn opens with; a later <think> is answer text.
        val head = leadingThink.find(this)?.value.orEmpty()
        val end = if (closedOnly) "</think>" else "(?:</think>|\\z)"
        Regex("<think>([\\s\\S]*?)$end", RegexOption.IGNORE_CASE).findAll(head)
            .map { it.groups[1]?.value.orEmpty() }
    }
    return bodies.map { it.trim() }.filter { it.isNotEmpty() }.joinToString("\n\n")
}

internal fun String.normalizeAssistantCacheContent(): String {
    val content = when {
        trimStart().startsWith("<|message_model|>") -> inklingAnswer()
        glimmerTurn.containsMatchIn(this) -> glimmerAnswer()
        else -> this
    }
    return content.replace(Regex("<think>[\\s\\S]*?</think>", RegexOption.IGNORE_CASE), "")
        .replace(Regex("<think>[\\s\\S]*$", RegexOption.IGNORE_CASE), "")
        .trim()
}

fun qvacRequestId(): String {
    val bytes = Random.Default.nextBytes(16)
    bytes[6] = ((bytes[6].toInt() and 0x0f) or 0x40).toByte()
    bytes[8] = ((bytes[8].toInt() and 0x3f) or 0x80).toByte()
    val hex = bytes.joinToString("") { (it.toInt() and 0xff).toString(16).padStart(2, '0') }
    return "${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-" +
        "${hex.substring(16, 20)}-${hex.substring(20)}"
}
