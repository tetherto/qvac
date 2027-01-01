package io.tether.qvac.sdk

import io.tether.qvac.sdk.generated.schema.UnloadModelRequest
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.take
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue
import kotlin.time.Duration

class RecoveringTransportTest {
    @Test
    fun aLostWorkerIsReplacedWithItsSessionsAndModels() = recovery { workers, client ->
        client.load("a")
        val session = client.openSession(name = "kept", grant = listOf("runtime/loadModel"))
        session.load("b")
        val first = workers.current

        assertFailsWith<WorkerGone> { client.run("a", "die") }

        assertEquals("2", client.run("a").text("worker"))
        assertEquals("2", session.run("b").text("worker"))
        val reopened = workers.current.requests.single { it.text("type") == "openSession" }
        assertEquals(session.sessionId, reopened.text("sessionId"))
        assertEquals(first.requests.single { it.text("type") == "openSession" }, reopened)
        assertEquals(listOf("die"), first.requests.mapNotNull { it.text("handler") })
        assertFalse(workers.current.requests.any { it.text("handler") == "die" }, "the failed call is not sent again")
    }

    @Test
    fun aModelThatKeepsCrashingTheWorkerIsSetAside() = recovery { workers, client ->
        client.load("bad")
        client.load("good")
        workers.crashOnLoad += "bad"

        assertFailsWith<WorkerGone> { client.run("bad", "die") }

        // `bad` loads last and takes the worker down again, with any call that runs then.
        while (client.runCatching { run("good") }.isFailure) yield()
        assertFailsWith<QvacModelHandleInvalidatedException> { client.run("bad") }
        workers.crashOnLoad.clear()
        client.load("bad")
        client.run("bad")
    }

    @Test
    fun recoveryStopsAfterThreeLossesWithNoCompletedRequest() = recovery { workers, client ->
        for (model in listOf("a", "b", "c")) client.load(model)
        val session = client.openSession()
        session.opened.await()

        for (model in listOf("a", "b", "c")) assertFailsWith<WorkerGone> { client.run(model, "die") }

        assertTrue(workers.current.lost.isCompleted)
        assertEquals(3, workers.started)
        while (session.runCatching { heartbeat() }.exceptionOrNull() !is QvacSessionClosedException) yield()
        assertFailsWith<QvacModelHandleInvalidatedException> { client.run("a") }
    }

    @Test
    fun aCompletedRequestEndsARowOfLosses() = recovery { workers, client ->
        client.load("a")
        repeat(4) {
            assertFailsWith<WorkerGone> { client.run("a", "die") }
            client.run("a")
        }
        assertEquals(5, workers.started)
    }

    @Test
    fun aModelUnloadedDuringRecoveryDoesNotComeBack() = recovery { workers, client ->
        client.load("kept")
        client.load("dropped")
        workers.holdStart = CompletableDeferred()
        assertFailsWith<WorkerGone> { client.run("kept", "die") }

        val unload = async { client.unloadModel(UnloadModelRequest(modelId = "dropped")) }
        workers.holdStart!!.complete(Unit)
        unload.await()

        client.run("kept")
        assertEquals(setOf("kept"), workers.current.loaded)
    }

    @Test
    fun callsMadeTogetherWithNothingToRestoreShareOneNewWorker() = recovery { workers, client ->
        client.heartbeat()
        workers.current.die()

        List(4) { async { client.heartbeat() } }.awaitAll()

        assertEquals(2, workers.started)
    }

    @Test
    fun aReadinessWatchContinuesOnTheReplacement() = recovery { workers, client ->
        client.load("a")
        val states = async {
            client.stream(request("watchReadiness")).take(3).toList().map { it.getValue("readiness").jsonObject }
        }
        workers.current.watched.await()
        workers.current.die()

        val (before, stopped, after) = states.await().map { it.getValue("runtime").jsonObject }
        assertEquals("stopped", stopped.text("state"))
        assertEquals("runtime-crashed", stopped.text("reason"))
        assertEquals(before.text("runtimeId"), stopped.text("runtimeId"))
        assertNotEquals(before.text("runtimeId"), after.text("runtimeId"))
    }

    @Test
    fun closeDuringRecoveryEndsIt() = recovery { workers, client ->
        client.load("a")
        workers.holdStart = CompletableDeferred()
        assertFailsWith<WorkerGone> { client.run("a", "die") }
        val waiting = async { runCatching { client.run("a") } }
        workers.starting.await()

        client.close()

        assertTrue(waiting.await().isFailure)
        assertEquals(1, workers.started)
    }

    private fun recovery(test: suspend CoroutineScope.(Workers, QvacClient) -> Unit) = runTest {
        withContext(Dispatchers.Default) {
            val workers = Workers()
            val client = QvacClient(RecoveringTransport(workers.start(), List(3) { Duration.ZERO }))
            try {
                withTimeout(20_000) { test(workers, client) }
            } finally {
                client.close()
            }
        }
    }
}

private class WorkerGone : Exception("the worker is gone")

/** Workers in memory: models live and die with the worker that loaded them. */
private class Workers {
    val crashOnLoad = HashSet<String>()

    /** Workers each model took down in a row, as the engine reads them from its run record. */
    val crashes = HashMap<String, Int>()
    var started = 0
    var holdStart: CompletableDeferred<Unit>? = null
    val starting = CompletableDeferred<Unit>()
    lateinit var current: Worker

    suspend fun start(): Worker {
        if (holdStart != null) starting.complete(Unit)
        holdStart?.await()
        return Worker(this, ++started).also { current = it }
    }
}

private class Worker(private val workers: Workers, private val number: Int) : QvacTransport {
    override val lost = CompletableDeferred<Unit>()
    override val replacement: suspend () -> QvacTransport = { workers.start() }
    val requests = ArrayList<JsonObject>()
    val loaded = HashSet<String>()
    val watched = CompletableDeferred<Unit>()

    fun die() {
        lost.complete(Unit)
    }

    override suspend fun call(payload: JsonObject): JsonObject {
        if (lost.isCompleted) throw WorkerGone()
        requests += payload
        val type = payload.text("type")!!
        val model = payload.text("modelSrc") ?: payload.text("modelId")
        if (payload.text("handler") == "die" || (type == "loadModel" && model in workers.crashOnLoad)) {
            crash(model!!)
        }
        when (type) {
            "loadModel" -> loaded += model!!
            "unloadModel" -> loaded -= model!!
            "pluginInvoke" -> {
                check(model in loaded) { "$model is not loaded" }
                workers.crashes.remove(model)
            }
        }
        return buildJsonObject {
            put("type", type)
            put("success", true)
            put("number", 1)
            put("worker", number.toString())
            if (model != null) put("modelId", model)
            payload.text("sessionId")?.let { put("sessionId", it) }
        }
    }

    private fun crash(model: String): Nothing {
        workers.crashes[model] = (workers.crashes[model] ?: 0) + 1
        die()
        throw WorkerGone()
    }

    /** Answers `restore` as the engine does. */
    private fun restore(request: JsonObject): Flow<JsonObject> = flow {
        requests += request.getValue("sessions").jsonArray.map { it.jsonObject }
        emit(request("restore"))
        val models = request.getValue("models").jsonArray.map { it.jsonObject.text("modelId")!! }
        for (model in models.sortedBy { it in workers.crashes }) {
            val setAside = (workers.crashes[model] ?: 0) >= 2
            if (!setAside && model in workers.crashOnLoad) crash(model)
            if (!setAside) loaded += model
            emit(
                buildJsonObject {
                    put("type", "restore")
                    put("modelId", model)
                    if (setAside) put("error", "it crashed the worker twice")
                },
            )
        }
    }

    override fun stream(payload: JsonObject): Flow<JsonObject> =
        if (payload.text("type") == "restore") restore(payload) else readiness()

    private fun readiness(): Flow<JsonObject> = flow {
        emit(
            buildJsonObject {
                put("type", "watchReadiness")
                put(
                    "readiness",
                    buildJsonObject {
                        put("runtime", buildJsonObject { put("runtimeId", "runtime-$number"); put("state", "active") })
                        put("capabilities", buildJsonArray { })
                        put("models", buildJsonArray { })
                    },
                )
            },
        )
        watched.complete(Unit)
        select { lost.onAwait { throw WorkerGone() } }
        awaitCancellation()
    }

    override fun duplex(payload: JsonObject, input: Flow<ByteArray>): Flow<JsonObject> = emptyFlow()

    override suspend fun close() {
        lost.complete(Unit)
    }
}

private fun request(type: String) = buildJsonObject { put("type", type) }

private suspend fun QvacCaller.load(model: String) {
    call(buildJsonObject { put("type", "loadModel"); put("modelSrc", model); put("modelType", "fake") })
}

private suspend fun QvacCaller.run(model: String, handler: String = "run"): JsonObject =
    call(buildJsonObject { put("type", "pluginInvoke"); put("modelId", model); put("handler", handler) })

private fun JsonObject.text(key: String): String? = this[key]?.jsonPrimitive?.content
