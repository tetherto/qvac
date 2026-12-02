package io.tether.qvac.sdk

import io.tether.qvac.sdk.generated.QvacMethods
import io.tether.qvac.sdk.generated.schema.CloseSessionRequest
import io.tether.qvac.sdk.generated.schema.OpenSessionRequest
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.emitAll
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
 * [QvacClient.openSession] opens a session on the runtime this process owns.
 * [connectSession] returns one on a runtime another process owns, over a
 * connection of its own.
 */
class QvacSession internal constructor(
    val sessionId: String,
    val name: String?,
    /** The permissions the session was opened with; `null` when it is unrestricted. */
    val grant: List<String>?,
    private val transport: SessionTransport,
    json: Json,
    // Stops tracking the handle where it was opened. Runs before `closeSession` is sent.
    private val untrack: () -> Unit,
    // Sends this session's `closeSession`, which its own transport refuses as
    // owner-only, and ends the session's connection when it has one.
    private val closeOnRuntime: suspend () -> Unit,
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
     * Cancels this session's requests, disposes the vector indexes it opened,
     * releases its model leases and ends the handle. Throws [QvacSessionClosedException] when the session already
     * ended, by its own close, the owner's close or the loss of the worker.
     * A session from [connectSession] also closes its connection, and throws
     * the error of a lost connection when the connection ended first.
     *
     * Cancelling the caller does not stop the close half way: the handle is
     * already ended, so no retry could send the `closeSession` it skipped.
     */
    override suspend fun close() {
        transport.endedError()?.let { throw it }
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
 * transport: that is the owner's shutdown, or the handle's close for a session
 * with a connection of its own.
 */
internal class SessionTransport(
    private val inner: QvacTransport,
    private val sessionId: String,
    val opened: Deferred<Unit>,
) : QvacTransport {
    private class End(val reason: String, val failure: Throwable?)

    @Volatile
    private var end: End? = null

    /** Why the session ended, or null while it is usable. The first reason is kept. */
    val ended: String? get() = end?.reason

    // Model ids this session loaded and has not unloaded, kept after the session
    // ends so a call naming one gets the model error, not the session error.
    private val heldModels = MutableStateFlow<Set<String>>(emptySet())

    override val runtimeProfile: QvacRuntimeProfile? get() = inner.runtimeProfile

    /**
     * Ends the session. With [failure], the error of a lost connection, every
     * later call throws it instead of the session error.
     */
    fun markEnded(reason: String, failure: Throwable? = null) {
        if (end == null) end = End(reason, failure)
    }

    fun isModelHeld(modelId: String): Boolean = modelId in heldModels.value

    // The handle's id replaces any id the payload carries, so a caller cannot send a
    // request as another session. [QvacSession.close] sends its `closeSession`
    // outside this transport.
    private suspend fun stamp(payload: JsonObject): JsonObject {
        endedError(payload)?.let { throw it }
        val type = payload["type"]?.jsonPrimitive?.content
        if (type != null && type in OWNER_ONLY_OPERATIONS) throw QvacOwnerOnlyException(type, sessionId)
        opened.await()
        endedError(payload)?.let { throw it }
        return JsonObject(payload + ("sessionId" to JsonPrimitive(sessionId)))
    }

    /** The error a call fails with once the session ended, or null while it is usable. */
    fun endedError(payload: JsonObject? = null): Throwable? {
        val end = end ?: return null
        end.failure?.let { return it }
        val modelId = payload?.get("modelId")?.jsonPrimitive?.contentOrNull
        if (modelId != null && isModelHeld(modelId)) {
            return QvacModelHandleInvalidatedException(modelId, sessionId, end.reason)
        }
        return QvacSessionClosedException(sessionId, end.reason)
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

/**
 * A call on a session handle after the session ended. Raised locally, before any
 * wire traffic. [reason] is `closed` after the handle's own close, `shutdown`
 * after the owner's close and `crashed` after the worker was lost.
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
 */
fun QvacClient.openSession(name: String? = null, grant: List<String>? = null): QvacSession {
    val sessionId = qvacRequestId()
    val granted = grant?.toList()
    // The handle is registered before the open starts, so a worker loss or an
    // owner close during the open ends it too.
    val opened = scope.async(start = CoroutineStart.LAZY) {
        openSession(OpenSessionRequest(sessionId = sessionId, name = name, grant = granted))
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
