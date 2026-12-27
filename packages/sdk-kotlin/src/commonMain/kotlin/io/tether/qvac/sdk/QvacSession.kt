package io.tether.qvac.sdk

import io.tether.qvac.sdk.generated.QvacKnownException
import io.tether.qvac.sdk.generated.QvacMethods
import io.tether.qvac.sdk.generated.schema.CloseSessionRequest
import io.tether.qvac.sdk.generated.schema.GetReadinessResponseReadinessCapabilitiesItemReason
import io.tether.qvac.sdk.generated.schema.GetReadinessResponseReadinessCapabilitiesItemState
import io.tether.qvac.sdk.generated.schema.GetReadinessResponseReadinessModelsItemReason
import io.tether.qvac.sdk.generated.schema.GetReadinessResponseReadinessModelsItemState
import io.tether.qvac.sdk.generated.schema.GetReadinessResponseReadinessRuntime
import io.tether.qvac.sdk.generated.schema.GetReadinessResponseReadinessRuntimeReason
import io.tether.qvac.sdk.generated.schema.GetReadinessResponseReadinessRuntimeState
import io.tether.qvac.sdk.generated.schema.OpenSessionRequest
import io.tether.qvac.sdk.generated.schema.OpenSessionRequestLimits
import io.tether.qvac.sdk.generated.schema.WatchReadinessRequest
import io.tether.qvac.sdk.generated.schema.WatchReadinessResponseReadiness
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlin.concurrent.Volatile
import kotlin.time.Clock

/**
 * A caller session on a shared runtime. Every request it sends carries the
 * session id, so `cancel` reaches only this session's requests, `loadModel`
 * takes a lease the session's `unloadModel` releases, and [close] ends the
 * session without shutting the runtime down.
 *
 * Only the owner [QvacClient]'s `close()` stops the runtime, and it ends every
 * session with it. The operations that change the runtime for every session
 * (`suspend`, `resume`, `deleteCache`, `startRpcServer`, `stopRpcServer`) and
 * session management (`openSession`, `closeSession`) extend [QvacClient]
 * alone, so a session does not offer them.
 *
 * [QvacClient.openSession] opens a session on the runtime this process owns;
 * [connectSession] opens one on a runtime another process owns.
 */
class QvacSession internal constructor(
    val sessionId: String,
    val name: String?,
    /** The permissions the session was opened with; `null` when it is unrestricted. */
    val grant: List<String>?,
    private val transport: SessionTransport,
    json: Json,
    // Stops tracking the handle where it was opened. Runs before the close reaches the runtime.
    private val untrack: () -> Unit,
    // Closes the session on the runtime: a `closeSession` from the owner client,
    // or the end of the connection of a session from [connectSession].
    private val closeOnRuntime: suspend () -> Unit,
    /**
     * The runtime a session from [connectSession] is connected to; `null` for a
     * session on this process's own worker. A caller compares it with the
     * runtime of its next descriptor to tell a replacement from a reconnect.
     */
    val runtimeId: String? = null,
) : QvacCaller(transport, json) {
    /** Completes once the worker registered the session. Calls wait for it on their own. */
    val opened: Deferred<Unit> get() = transport.opened

    /**
     * Whether this session loaded `modelId` and has not unloaded it. Stays true
     * after the session ends: a call naming such a model then fails with
     * [QvacModelHandleInvalidatedException] instead of [QvacSessionClosedException].
     */
    fun isModelHeld(modelId: String): Boolean = transport.isModelHeld(modelId)

    /**
     * Emits the readiness state of the session's runtime at once and again after
     * each change, as `watchReadiness(WatchReadinessRequest())` does.
     *
     * On a session from [connectSession] whose connection ends, the watch emits
     * one last state with `runtime.state` `STOPPED`, the reason
     * `RUNTIMEDISCONNECTED` and `recoverable` false, with every model and
     * capability not ready, then completes. The runtime may still be running or
     * its owner may have replaced it; reaching it takes a new descriptor from the
     * owner. A watch on a session from [QvacClient.openSession] ends without that
     * state when the session closes, because the runtime is still running.
     */
    fun watchReadiness(): Flow<WatchReadinessResponseReadiness> {
        val connectedTo = runtimeId ?: return watchReadiness(WatchReadinessRequest()).map { it.readiness }
        // A connection that ends before the first state still ends the watch with
        // a stopped state for the runtime the session connected to.
        return flow {
            var last = WatchReadinessResponseReadiness(
                runtime = GetReadinessResponseReadinessRuntime(connectedTo, GetReadinessResponseReadinessRuntimeState.ACTIVE),
                capabilities = emptyList(),
                models = emptyList(),
            )
            val states = watchReadiness(WatchReadinessRequest())
                .map { it.readiness }
                .onEach { last = it }
                .catch { error ->
                    if (!isDisconnection(error)) throw error
                    emit(disconnectedReadiness(last, (error as? QvacException)?.code?.toLong()))
                }
            emitAll(states)
        }
    }

    /**
     * Cancels this session's requests, disposes the vector indexes it opened,
     * releases its model leases and ends the handle. Throws [QvacSessionClosedException] when the session already
     * ended, by its own close, the owner's close, the loss of the worker or the
     * end of the connection of a session from [connectSession].
     *
     * Cancelling the caller does not stop the close half way: the handle is
     * already ended, so no retry could send the `closeSession` it skipped.
     */
    override suspend fun close() {
        transport.ended?.let { throw QvacSessionClosedException(sessionId, it) }
        transport.markEnded("closed")
        untrack()
        try {
            withContext(NonCancellable) {
                opened.await()
                closeOnRuntime()
            }
        } finally {
            scope.cancel()
        }
    }
}

/**
 * Stamps every payload with the session id and holds calls until the
 * `openSession` round trip is done. Closing it never closes the inner
 * transport: that is the owner's shutdown.
 */
internal class SessionTransport(
    private val inner: QvacTransport,
    private val sessionId: String,
    val opened: Deferred<Unit>,
) : QvacTransport {
    /** Why the session ended, or null while it is usable. The first reason is kept. */
    @Volatile
    var ended: String? = null
        private set

    // Model ids this session loaded and has not unloaded, kept after the session
    // ends so a call naming one gets the model error, not the session error.
    private val heldModels = MutableStateFlow<Set<String>>(emptySet())

    override val runtimeProfile: QvacRuntimeProfile? get() = inner.runtimeProfile

    fun markEnded(reason: String) {
        if (ended == null) ended = reason
    }

    fun isModelHeld(modelId: String): Boolean = modelId in heldModels.value

    // The handle's id replaces any id the payload carries, so a caller cannot send a
    // request as another session. [QvacSession.close] closes the session on the
    // runtime outside this transport.
    private suspend fun stamp(payload: JsonObject): JsonObject {
        ended?.let { throw endedError(payload, it) }
        val type = payload["type"]?.jsonPrimitive?.content
        if (type != null && type in OWNER_ONLY_OPERATIONS) throw QvacOwnerOnlyException(type, sessionId)
        opened.await()
        ended?.let { throw endedError(payload, it) }
        return JsonObject(payload + ("sessionId" to JsonPrimitive(sessionId)))
    }

    private fun endedError(payload: JsonObject, reason: String): QvacFeatureException {
        val modelId = payload["modelId"]?.jsonPrimitive?.contentOrNull
        if (modelId != null && isModelHeld(modelId)) {
            return QvacModelHandleInvalidatedException(modelId, sessionId, reason)
        }
        return QvacSessionClosedException(sessionId, reason)
    }

    private fun trackHeldModel(request: JsonObject, response: JsonObject) {
        val (modelId, held) = heldModelChange(request, response) ?: return
        heldModels.update { if (held) it + modelId else it - modelId }
    }

    override suspend fun call(payload: JsonObject): JsonObject {
        val stamped = stamp(payload)
        return inner.call(stamped).also { trackHeldModel(stamped, it) }
    }

    override fun stream(payload: JsonObject): Flow<JsonObject> = flow {
        val stamped = stamp(payload)
        emitAll(inner.stream(stamped).onEach { trackHeldModel(stamped, it) })
    }

    override fun duplex(payload: JsonObject, input: Flow<ByteArray>): Flow<JsonObject> = flow {
        emitAll(inner.duplex(stamp(payload), input))
    }

    override suspend fun close() = Unit
}

/**
 * The model a reply to [request] made its caller hold (`true`) or release
 * (`false`), or null for any other reply. A `loadModel` reply names the model;
 * an `unloadModel` reply that released the lease drops it. Both arrive on the
 * unary call and, for a load with progress, as the last frame of the stream.
 */
internal fun heldModelChange(request: JsonObject, response: JsonObject): Pair<String, Boolean>? {
    val type = request["type"]?.jsonPrimitive?.content
    if (response["type"]?.jsonPrimitive?.content != type) return null
    if (response["success"]?.jsonPrimitive?.booleanOrNull == false) return null
    return when (type) {
        "loadModel" -> response["modelId"]?.jsonPrimitive?.contentOrNull?.let { it to true }
        "unloadModel" -> {
            if (response["released"]?.jsonPrimitive?.booleanOrNull == false) return null
            request["modelId"]?.jsonPrimitive?.contentOrNull?.let { it to false }
        }
        else -> null
    }
}

private fun isDisconnection(error: Throwable): Boolean =
    error is QvacKnownException.ServerEndpointConnectionLost ||
        (error is QvacSessionClosedException && error.reason == "disconnected")

/**
 * The last state of a runtime whose connection ended: nothing it held is ready
 * to this caller any more, and each model and capability names the reason.
 */
private fun disconnectedReadiness(last: WatchReadinessResponseReadiness, errorCode: Long?): WatchReadinessResponseReadiness {
    val changedAt = Clock.System.now().toEpochMilliseconds().toDouble()
    return WatchReadinessResponseReadiness(
        runtime = last.runtime.copy(
            state = GetReadinessResponseReadinessRuntimeState.STOPPED,
            reason = GetReadinessResponseReadinessRuntimeReason.RUNTIMEDISCONNECTED,
            errorCode = errorCode,
            recoverable = false,
        ),
        capabilities = last.capabilities.map {
            it.copy(
                state = GetReadinessResponseReadinessCapabilitiesItemState.REGISTERED,
                modelIds = emptyList(),
                reason = GetReadinessResponseReadinessCapabilitiesItemReason.RUNTIMEDISCONNECTED,
                errorCode = errorCode,
            )
        },
        models = last.models.map {
            if (it.state !in STILL_HELD_MODEL_STATES) return@map it
            it.copy(
                state = GetReadinessResponseReadinessModelsItemState.UNLOADED,
                reason = GetReadinessResponseReadinessModelsItemReason.RUNTIMEDISCONNECTED,
                errorCode = errorCode,
                changedAt = changedAt,
            )
        },
    )
}

private val STILL_HELD_MODEL_STATES = setOf(
    GetReadinessResponseReadinessModelsItemState.READY,
    GetReadinessResponseReadinessModelsItemState.LOADING,
    GetReadinessResponseReadinessModelsItemState.UNLOADING,
)

/**
 * A call on a session handle after the session ended. Raised locally, before any
 * wire traffic. [reason] is `closed` after the handle's own close, `shutdown`
 * after the owner's close, `crashed` after the worker was lost and
 * `disconnected` after the connection of a session from [connectSession] ended.
 */
class QvacSessionClosedException(val sessionId: String, val reason: String = "closed") :
    QvacFeatureException("Session \"$sessionId\" is no longer usable ($reason); open a new session")

/**
 * A call naming a model this session loaded, after the session ended, or a
 * model the owner loaded on a runtime that has since stopped ([sessionId] is
 * [OWNER_HANDLE_ID]). The model is gone with the session or the runtime: load
 * it again.
 */
class QvacModelHandleInvalidatedException(val modelId: String, val sessionId: String, val reason: String) :
    QvacFeatureException(
        if (sessionId == OWNER_HANDLE_ID) {
            "Model \"$modelId\" is no longer loaded: the runtime that held it stopped ($reason); load it again"
        } else {
            "Model \"$modelId\" is no longer loaded: session \"$sessionId\" that held it is no longer usable ($reason); load it again"
        },
    )

/** The owner's id in [QvacModelHandleInvalidatedException]. It never goes on the wire. */
const val OWNER_HANDLE_ID = "owner"

/**
 * The methods the contract reserves for the owner client. A session handle
 * has no typed call for them; its transport refuses them on the untyped
 * [QvacCaller.call], [QvacCaller.stream] and [QvacCaller.duplex] paths too,
 * before any wire traffic.
 */
internal val OWNER_ONLY_OPERATIONS: Set<String> =
    QvacMethods.all.filter { it.ownerOnly }.mapTo(HashSet()) { it.name }

/** An owner-only operation sent through a session's untyped call; only the owner client may call it. */
class QvacOwnerOnlyException(val operation: String, val sessionId: String) :
    QvacFeatureException("Operation \"$operation\" is reserved for the runtime owner; session \"$sessionId\" cannot call it")

/**
 * Opens a caller session and returns its handle at once. The `openSession`
 * round trip runs in the background; calls on the handle wait for it.
 *
 * [grant] limits the session to the listed permissions, one per operation:
 * `<capability ID>/<operation>`, such as `transcription/transcribe`, or
 * `runtime/<operation>` for an operation the runtime serves itself, such as
 * `runtime/loadModel` (the sessions docs page lists them). `null` leaves the session
 * unrestricted; an empty list allows only operations that need no
 * permission. The worker fails the open with `SESSION_GRANT_INVALID` for a
 * permission it does not have, and a call outside the grant with
 * `CAPABILITY_NOT_GRANTED`.
 *
 * [limits] caps how many of the session's requests may be active and waiting
 * at once; `null` leaves them unlimited. The worker fails a request beyond
 * them with `SESSION_LIMIT_EXCEEDED`.
 */
fun QvacClient.openSession(
    name: String? = null,
    grant: List<String>? = null,
    limits: OpenSessionRequestLimits? = null,
): QvacSession {
    val sessionId = qvacRequestId()
    val granted = grant?.toList()
    // The handle is registered before the open starts, so a worker loss or an
    // owner close during the open ends it too.
    val opened = scope.async(start = CoroutineStart.LAZY) {
        openSession(OpenSessionRequest(sessionId = sessionId, name = name, grant = granted, limits = limits))
        Unit
    }
    val transport = SessionTransport(transportForSessions, sessionId, opened)
    registerSession(transport)
    // A session the worker refused never opened: the handle keeps the failure
    // for its later calls, and the client lets it go.
    opened.invokeOnCompletion { cause -> if (cause != null) unregisterSession(transport) }
    opened.start()
    return QvacSession(
        sessionId = sessionId,
        name = name,
        grant = granted,
        transport = transport,
        json = json,
        untrack = { unregisterSession(transport) },
        closeOnRuntime = { closeSession(CloseSessionRequest(sessionId = sessionId)) },
    )
}
