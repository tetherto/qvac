package io.tether.qvac.sdk

import io.tether.qvac.sdk.generated.QvacMethods
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.onCompletion
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlin.time.Clock
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds

/** Whether a [QvacClient] replaces a worker that is lost. */
enum class QvacRecovery {
    /** Start another worker and restore the sessions and models. */
    AUTO,

    /** The loss ends the client; the app connects a new one. */
    MANUAL,
}

/** The `recovery` that a worker's `config` sets. */
fun recoveryOf(config: JsonObject): QvacRecovery =
    if (config.string("recovery") == "manual") QvacRecovery.MANUAL else QvacRecovery.AUTO

/**
 * Brings the runtime back after its worker is lost: starts a worker with
 * [QvacTransport.replacement], repeats the owner's runtime settings, opens the
 * sessions again under their ids and loads the models that were loaded, one at
 * a time. Calls wait for what they need. A call in flight when the worker was
 * lost has failed and is not sent again.
 *
 * [lost] completes only when the runtime is not coming back.
 *
 * Load requests stay in memory only: they can hold private URLs.
 */
internal class RecoveringTransport(
    first: QvacTransport,
    private val restartDelays: List<Duration> = RESTART_DELAYS,
) : QvacTransport {
    private class HeldModel {
        /** The load of each holder, by session id; null is the owner. The first one creates the model. */
        val loads = LinkedHashMap<String?, JsonObject>()

        /** The last configuration change since the load. */
        var reload: JsonObject? = null
        val running = HashSet<Any>()

        /** Losses in a row the model may have caused. */
        var losses = 0
    }

    private class Server(val request: JsonObject, var currentId: String)

    private class Progress {
        /** Completes once the worker runs, with its settings and sessions. */
        var runtime = CompletableDeferred<Unit>()
        val models = LinkedHashMap<String, CompletableDeferred<Unit>>()
        var loading: String? = null
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val ended = CompletableDeferred<Unit>()

    // Guards everything below.
    private val mutex = Mutex()
    private var connection = first

    // The connection whose loss has been handled; it is `connection` until a worker replaces it.
    private var handledLoss: QvacTransport? = null
    private var replacing: Deferred<QvacTransport>? = null
    private var closed = false
    private var progress: Progress? = null

    // Raised by each loss and by close, so an earlier attempt stops where it is.
    private var attempt = 0
    private var losses = 0
    private val sessions = LinkedHashMap<String, JsonObject>()
    private val models = LinkedHashMap<String, HeldModel>()
    private val setAside = HashSet<String>()
    private val servers = LinkedHashMap<String, Server>()
    private var hubToken: JsonObject? = null
    private var suspended = false

    override val runtimeProfile: QvacRuntimeProfile? = first.runtimeProfile
    override val lost: Deferred<Unit> get() = ended

    init {
        watch(first)
    }

    override suspend fun call(payload: JsonObject): JsonObject {
        unloadWithoutWorker(payload)?.let { return it }
        val connection = ready(payload)
        if (payload.string("type") == "closeSession") {
            payload.string("sessionId")?.let { mutex.withLock { forgetSession(it) } }
        }
        val request = Tracked(payload).also { it.start() }
        try {
            return connection.call(withCurrentIds(payload)).also { request.completed(it) }
        } catch (error: Throwable) {
            noticeLoss(connection, error)
            throw error
        } finally {
            request.end()
        }
    }

    override fun stream(payload: JsonObject): Flow<JsonObject> {
        if (payload.string("type") == "watchReadiness") return readiness(payload)
        return flow { emitAll(tracked(payload) { it.stream(payload) }) }
    }

    override fun duplex(payload: JsonObject, input: Flow<ByteArray>): Flow<JsonObject> =
        flow { emitAll(tracked(payload) { it.duplex(payload, input) }) }

    override suspend fun close(): Unit = withContext(NonCancellable) {
        val starting = mutex.withLock {
            closed = true
            forget(QvacRuntimeClosedException())
            replacing
        }
        starting?.cancelAndJoin()
        try {
            connection.close()
        } finally {
            ended.complete(Unit)
            scope.cancel()
        }
    }

    private suspend fun tracked(payload: JsonObject, open: (QvacTransport) -> Flow<JsonObject>): Flow<JsonObject> {
        val connection = ready(payload)
        val request = Tracked(payload).also { it.start() }
        var last: JsonObject? = null
        return open(connection)
            .onEach {
                last = it
                // The reader of a load stops at the frame that ends it.
                if (heldModelChange(payload, it) != null) request.completed(it)
            }
            .catch { error ->
                noticeLoss(connection, error)
                throw error
            }
            .onCompletion { error ->
                if (error == null) last?.let { request.completed(it) }
                request.end()
            }
    }

    /**
     * The watch does not fail with the worker: it emits the runtime as
     * `stopped`, then continues on the worker that replaces it.
     */
    private fun readiness(payload: JsonObject): Flow<JsonObject> = flow {
        var last: JsonObject? = null
        while (true) {
            val connection = ready(payload)
            var crashed = false
            emitAll(
                connection.stream(payload)
                    .onEach { last = it }
                    .catch { error ->
                        noticeLoss(connection, error)
                        if (last == null || connection.lost?.isCompleted != true) throw error
                        crashed = true
                    },
            )
            if (!crashed) return@flow
            val recoverable = !ended.isCompleted
            emit(stoppedReadiness(last!!, recoverable))
            if (!recoverable) return@flow
        }
    }

    // ---- What to restore ---------------------------------------------------

    /** A request from its send to its end. */
    private inner class Tracked(private val payload: JsonObject) {
        private val type = payload.string("type")
        private var model: HeldModel? = null

        suspend fun start() = mutex.withLock {
            if (type == "loadModel" || type in UNTRACKED_REQUEST_TYPES) return@withLock
            model = neededModel(payload)?.let { models[it] }?.also { it.running += this }
        }

        suspend fun completed(response: JsonObject) = mutex.withLock {
            if (response.string("type") == "error") return@withLock
            record(payload, response)
            if (type in UNTRACKED_REQUEST_TYPES || response["success"]?.jsonPrimitive?.booleanOrNull == false) return@withLock
            model?.losses = 0
            if (model != null || type == "loadModel") losses = 0
        }

        suspend fun end() = withContext(NonCancellable) {
            mutex.withLock { model?.running?.remove(this@Tracked) }
        }
    }

    private fun record(request: JsonObject, response: JsonObject) {
        when (request.string("type")) {
            "setHuggingFaceToken" -> hubToken = request.takeIf { (it["token"] ?: JsonNull) !is JsonNull }
            "suspend" -> suspended = true
            "resume" -> suspended = false
            "openSession" -> request.string("sessionId")?.let { sessions[it] = request }
            "startRpcServer" -> response.string("serverId")?.let { id ->
                // The same port again: other machines and loaded models use the address.
                val port = response.string("url")?.substringAfterLast(':')?.toIntOrNull()
                servers[id] = Server(if (port == null) request else JsonObject(request + ("port" to JsonPrimitive(port))), id)
            }
            "stopRpcServer" -> {
                val stopped = request.string("serverId")
                servers.entries.removeAll { (id, server) -> id == stopped || server.currentId == stopped }
            }
        }
        val (modelId, held) = heldModelChange(request, response) ?: return
        setAside -= modelId
        when {
            !held -> dropLoad(modelId, request.string("sessionId"))
            "modelSrc" !in request -> models[modelId]?.reload = request
            else -> models.getOrPut(modelId) { HeldModel() }.loads[request.string("sessionId")] = request
        }
    }

    private fun dropLoad(modelId: String, holder: String?) {
        setAside -= modelId
        val model = models[modelId] ?: return
        model.loads.remove(holder)
        if (model.loads.isEmpty()) models.remove(modelId)
    }

    private fun forgetSession(sessionId: String) {
        sessions.remove(sessionId)
        models.keys.toList().forEach { dropLoad(it, sessionId) }
    }

    // ---- Calls made during a recovery --------------------------------------

    /** The connection to send [payload] on, once it has what the call needs. */
    private suspend fun ready(payload: JsonObject): QvacTransport {
        val modelId = neededModel(payload)
        // A loss during the wait starts another recovery.
        while (true) {
            val (current, runtime) = mutex.withLock { progress?.let { it to it.runtime } } ?: break
            runtime.await()
            val gate = mutex.withLock { current.models[modelId] } ?: break
            gate.await()
        }
        if (modelId != null && mutex.withLock { modelId in setAside }) {
            throw QvacModelHandleInvalidatedException(modelId, payload.string("sessionId") ?: OWNER_HANDLE_ID, "crashed")
        }
        return connected()
    }

    /** The request as the running worker knows it: a server started again has a new id there. */
    private suspend fun withCurrentIds(payload: JsonObject): JsonObject {
        if (payload.string("type") != "stopRpcServer") return payload
        val server = mutex.withLock { servers[payload.string("serverId")] } ?: return payload
        return JsonObject(payload + ("serverId" to JsonPrimitive(server.currentId)))
    }

    /**
     * The reply to an unload of a model that is not in the worker's memory: one
     * waiting to be loaded again, or set aside. No request is sent.
     */
    private suspend fun unloadWithoutWorker(payload: JsonObject): JsonObject? {
        if (payload.string("type") != "unloadModel" || payload["clearStorage"]?.jsonPrimitive?.booleanOrNull == true) return null
        val modelId = payload.string("modelId") ?: return null
        return mutex.withLock {
            val waiting = progress?.let { modelId in it.models && it.loading != modelId } == true
            if (!waiting && modelId !in setAside) return@withLock null
            dropLoad(modelId, payload.string("sessionId"))
            if (modelId !in models) settle(modelId)
            buildJsonObject {
                put("type", "unloadModel")
                put("success", true)
                put("released", true)
                put("unloaded", modelId !in models)
                put("hasActiveModels", models.isNotEmpty())
            }
        }
    }

    // ---- Recovery ----------------------------------------------------------

    private fun watch(connection: QvacTransport) {
        scope.launch {
            connection.lost?.await() ?: return@launch
            handleLoss(connection)
        }
    }

    /** A loss is handled before a call it failed reaches its caller. */
    private suspend fun noticeLoss(connection: QvacTransport, error: Throwable) {
        if (error is CancellationException) return
        // The transport reports the loss on its own, at about the time it fails its calls.
        withTimeoutOrNull(LOSS_NOTICE) { connection.lost?.await() } ?: return
        handleLoss(connection)
    }

    private suspend fun handleLoss(lostConnection: QvacTransport) = mutex.withLock {
        if (closed || lostConnection !== connection || lostConnection === handledLoss) return@withLock
        handledLoss = lostConnection
        workerLost(QvacModelsNotRestoredException())
    }

    private fun workerLost(error: Throwable) {
        losses++
        for ((modelId, model) in models) {
            if (model.running.isNotEmpty() || progress?.loading == modelId) model.losses++
            model.running.clear()
        }
        if (losses >= MAX_LOSSES || (error is QvacWorkerStartException && !error.recoverable)) {
            forget(error)
            ended.complete(Unit)
            return
        }

        val state = progress ?: Progress().also { progress = it }
        if (state.runtime.isCompleted) state.runtime = CompletableDeferred()
        state.loading = null
        for ((modelId, model) in models.entries.toList()) {
            if (model.losses >= MAX_MODEL_LOSSES) putAside(modelId) else state.models.getOrPut(modelId) { CompletableDeferred() }
        }
        val current = ++attempt
        if (state.models.isEmpty() && sessions.isEmpty() && servers.isEmpty() && hubToken == null) {
            // Nothing to restore: the next call starts a worker.
            state.runtime.complete(Unit)
            progress = null
            suspended = false
            return
        }
        val wait = restartDelays[losses]
        scope.launch {
            delay(wait)
            if (!isCurrent(current)) return@launch
            try {
                restore(current, state)
            } catch (error: Throwable) {
                // A loss during the attempt has started the next one.
                mutex.withLock { if (current == attempt && !closed) workerLost(error) }
            }
        }
    }

    /** Ends a recovery and forgets what it would restore. Calls waiting on it fail with [error]. */
    private fun forget(error: Throwable) {
        attempt++
        losses = 0
        val stopped = progress
        progress = null
        sessions.clear()
        models.clear()
        setAside.clear()
        servers.clear()
        hubToken = null
        suspended = false
        stopped?.runtime?.completeExceptionally(error)
        stopped?.models?.values?.forEach { it.completeExceptionally(error) }
    }

    /** The running worker, or the one that replaces a lost one, started once for all the calls that need it. */
    private suspend fun connected(): QvacTransport {
        val starting = mutex.withLock {
            if (closed || ended.isCompleted || connection !== handledLoss) return connection
            replacing ?: scope.async { replace(connection) }.also { replacing = it }
        }
        return starting.await()
    }

    private suspend fun replace(lostConnection: QvacTransport): QvacTransport {
        try {
            lostConnection.close()
            val next = checkNotNull(lostConnection.replacement).invoke()
            withContext(NonCancellable) {
                if (mutex.withLock { if (!closed) connection = next; closed }) {
                    next.close()
                    throw QvacRuntimeClosedException()
                }
            }
            watch(next)
            return next
        } finally {
            withContext(NonCancellable) { mutex.withLock { replacing = null } }
        }
    }

    private suspend fun isCurrent(started: Int) = mutex.withLock { started == attempt }

    private suspend fun restore(current: Int, state: Progress) {
        val worker = connected()
        val token = mutex.withLock { hubToken }
        if (token != null) worker.send(token)
        for (server in mutex.withLock { servers.values.toList() }) {
            val reply = runCatching { worker.send(server.request.renewed()) }.getOrNull()
            if (!isCurrent(current)) return
            // A server that cannot start again keeps its id; stopping it fails on the worker.
            reply?.string("serverId")?.let { mutex.withLock { server.currentId = it } }
        }
        for ((sessionId, request) in mutex.withLock { sessions.toMap() }) {
            val opened = runCatching { worker.send(request) }
            if (!isCurrent(current)) return
            // Calls on it then fail on the worker, which does not know the session.
            if (opened.isFailure) mutex.withLock { forgetSession(sessionId) }
        }
        val waiting = mutex.withLock {
            if (current != attempt) return
            state.runtime.complete(Unit)
            // Models that did not run anything first, so one that crashes again delays no other.
            state.models.keys.sortedBy { (models[it]?.losses ?: 0) > 0 }
        }

        for (modelId in waiting) {
            val requests = mutex.withLock {
                // Unloaded, or loaded by the app, while it waited.
                if (modelId !in state.models) return@withLock null
                state.loading = modelId
                val model = models[modelId] ?: return@withLock emptyList()
                val loads = model.loads.filterKeys { it == null || it in sessions }.values
                loads.map { JsonObject(it.renewed() + ("withProgress" to JsonPrimitive(false))) } + listOfNotNull(model.reload?.renewed())
            } ?: continue
            val loaded = runCatching {
                for (request in requests) check(worker.send(request).string("modelId") == modelId)
            }
            mutex.withLock {
                if (current != attempt) return
                state.loading = null
                if (loaded.isFailure && modelId in models) putAside(modelId) else settle(modelId)
            }
        }

        if (mutex.withLock { suspended }) runCatching { worker.send(buildJsonObject { put("type", "suspend") }) }
        mutex.withLock { if (current == attempt) progress = null }
    }

    /** Sends a request without waiting for the recovery, and fails on an error reply. */
    private suspend fun QvacTransport.send(payload: JsonObject): JsonObject {
        val response = try {
            call(payload)
        } catch (error: Throwable) {
            noticeLoss(this, error)
            throw error
        }
        if (response.string("type") == "error") throw QvacException.from(response)
        check(response["success"]?.jsonPrimitive?.booleanOrNull != false) { response.string("error") ?: "request refused" }
        return response
    }

    /** The model is not loaded again until the app loads it. */
    private fun putAside(modelId: String) {
        models.remove(modelId)
        setAside += modelId
        settle(modelId)
    }

    private fun settle(modelId: String) {
        progress?.models?.remove(modelId)?.complete(Unit)
    }

    private companion object {
        /** Losses in a row, with no request completed between them, after which recovery stops. */
        const val MAX_LOSSES = 3

        /** Losses in a row a model was loading or busy in, after which it is not loaded again. */
        const val MAX_MODEL_LOSSES = 2

        /** Wait before each start, by the number of losses in a row. */
        val RESTART_DELAYS = listOf(Duration.ZERO, Duration.ZERO, 2.seconds)
        val LOSS_NOTICE = 200.milliseconds
    }
}

/** A call that waited for a lost worker's replacement, on a client that was closed meanwhile. */
class QvacRuntimeClosedException : QvacFeatureException("The QVAC client was closed")

/** A call that waited for a lost worker's replacement, after the worker was lost too often in a row. */
class QvacModelsNotRestoredException :
    QvacFeatureException("The QVAC worker stopped several times in a row; connect a new client")

/** The last state of a runtime that crashed: nothing it held is ready any more. */
private fun stoppedReadiness(last: JsonObject, recoverable: Boolean): JsonObject {
    val readiness = last.getValue("readiness").jsonObject
    val reason = "reason" to JsonPrimitive("runtime-crashed")
    val changedAt = "changedAt" to JsonPrimitive(Clock.System.now().toEpochMilliseconds())
    fun entries(name: String, change: (JsonObject) -> JsonObject) =
        name to JsonArray(readiness[name]?.jsonArray.orEmpty().map { change(it.jsonObject) })
    return JsonObject(
        last + (
            "readiness" to JsonObject(
                mapOf(
                    "runtime" to JsonObject(
                        mapOf(
                            "runtimeId" to readiness.getValue("runtime").jsonObject.getValue("runtimeId"),
                            "state" to JsonPrimitive("stopped"),
                            reason,
                            "recoverable" to JsonPrimitive(recoverable),
                        ),
                    ),
                    entries("capabilities") {
                        JsonObject(
                            it.filterKeys { key -> key == "id" || key == "version" } +
                                mapOf("state" to JsonPrimitive("registered"), "modelIds" to JsonArray(emptyList()), reason),
                        )
                    },
                    entries("models") {
                        if (it.string("state") !in STILL_HELD) it else JsonObject(it + mapOf("state" to JsonPrimitive("unloaded"), reason, changedAt))
                    },
                ),
            )
        ),
    )
}

private val STILL_HELD = setOf("ready", "loading", "unloading")

// `deleteCache` finds files on disk by the id, and a `cancel` has nothing left to cancel.
private val NEED_NO_MODEL = setOf("deleteCache", "cancel")

/** Requests that register no work on the worker: only the others take a deadline. */
private val UNTRACKED_REQUEST_TYPES: Set<String> =
    QvacMethods.all.filterNot { it.takesDeadline }.mapTo(HashSet()) { it.name }

private fun neededModel(payload: JsonObject): String? =
    if (payload.string("type") in NEED_NO_MODEL) null else payload.string("modelId")

private fun JsonObject.string(key: String): String? = (this[key] as? JsonPrimitive)?.contentOrNull

private fun JsonObject.renewed() = JsonObject(this + ("requestId" to JsonPrimitive(qvacRequestId())))
