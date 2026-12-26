package io.tether.qvac.e2e.runner

import io.tether.qvac.sdk.QvacCompletionOptions
import io.tether.qvac.sdk.QvacException
import io.tether.qvac.sdk.QvacGenerationOptions
import io.tether.qvac.sdk.QvacMessage
import io.tether.qvac.sdk.QvacSession
import io.tether.qvac.sdk.QvacSessionClosedException
import io.tether.qvac.sdk.completion
import io.tether.qvac.sdk.connectSession
import io.tether.qvac.sdk.generated.QvacKnownException
import io.tether.qvac.sdk.generated.schema.GetReadinessResponseReadinessRuntimeState
import io.tether.qvac.sdk.generated.schema.MintSessionTokenRequest
import io.tether.qvac.sdk.mintSessionToken
import io.tether.qvac.sdk.models
import io.tether.qvac.sdk.run
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.io.File
import java.io.FileDescriptor
import java.io.FileOutputStream
import java.io.PrintStream
import kotlin.concurrent.thread
import kotlin.system.exitProcess

private const val COMPLETION_PERMISSION = "completion/completionStream"
private const val EVENT_TIMEOUT_MS = 45_000L
private const val CALLER_MAIN = "io.tether.qvac.e2e.runner.SharedRuntimeKt"
private const val CLOSE = "CLOSE"

private val CAPABILITY_NOT_GRANTED = QvacKnownException.ServerCapabilityNotGranted::class.java.simpleName
private val SESSION_TOKEN_REJECTED = QvacKnownException.ServerSessionTokenRejected::class.java.simpleName
private val ENDPOINT_CONNECT_FAILED = QvacKnownException.ServerEndpointConnectFailed::class.java.simpleName
private val SESSION_CLOSED = QvacSessionClosedException::class.java.simpleName
private const val RUNTIME_DISCONNECTED = "runtime-disconnected"

/**
 * The owner loads one model. Two other callers connect with a token each: one may run completions
 * and does so on the owner's model; the other has an empty grant and is refused. The claims are
 * those of `twoCallers` in runners/js/shared/executors/shared-runtime-executor.ts.
 */
internal suspend fun sharedRuntimeTwoCallers(context: BodyContext, params: Map<String, Any?>): StepResult {
    val prompt = params["prompt"].toString()
    val expected = params["expectedAnswerContains"].toString()
    val client = context.client
    val modelId = context.resources.ensureLoaded("llm")
    val leasesBefore = client.models.loadedInfo(modelId).info.leaseCount

    // Each caller is a JVM process of its own, started on this program's classpath, as the JS body
    // starts Node processes. A runtime on Android refuses session tokens, so the catalog skips this
    // test there.
    val start: (String) -> CallerProcess = { descriptor -> CallerProcess(modelId, descriptor) }
    val callers = mutableListOf<CallerProcess>()

    try {
        val allowedAccess = client.mintSessionToken(
            MintSessionTokenRequest(name = "e2e-allowed", grant = listOf(COMPLETION_PERMISSION)),
        )
        val refusedAccess = client.mintSessionToken(MintSessionTokenRequest(name = "e2e-refused", grant = emptyList()))
        if (allowedAccess.runtimeId != refusedAccess.runtimeId) {
            return StepResult.fail("the two tokens name different runtimes")
        }

        val allowed = start(allowedAccess.descriptor).also(callers::add)
        val refused = start(refusedAccess.descriptor).also(callers::add)
        val allowedConnected = allowed.connect()
        val refusedConnected = refused.connect()
        if (allowedConnected.value != allowedAccess.sessionId || refusedConnected.value != refusedAccess.sessionId) {
            return StepResult.fail("a caller did not get the session of its token: $allowedConnected / $refusedConnected")
        }

        // Both callers are connected at the same time when the calls are made.
        val (answer, refusal) = coroutineScope {
            val answer = async { allowed.complete(prompt) }
            val refusal = async { refused.complete(prompt) }
            answer.await() to refusal.await()
        }
        if (answer.value?.contains(expected, ignoreCase = true) != true) {
            return StepResult.fail("the granted caller did not get an answer from the owner's model: $answer")
        }
        if (refusal.error?.className != CAPABILITY_NOT_GRANTED || refusal.error.required != COMPLETION_PERMISSION) {
            return StepResult.fail("the caller with an empty grant was not refused: $refusal")
        }

        val closed = listOf(allowed.close(), refused.close())
        closed.firstOrNull { it.error != null }?.let { return StepResult.fail("a caller did not close its session: $it") }

        // A used token opens nothing: the runtime answers a second connection with a refusal.
        val reused = start(allowedAccess.descriptor).also(callers::add).connect()
        if (reused.error?.className != SESSION_TOKEN_REJECTED) {
            return StepResult.fail("a used token was not refused: $reused")
        }

        val leasesAfter = client.models.loadedInfo(modelId).info.leaseCount
        if (leasesAfter != leasesBefore) {
            return StepResult.fail("the callers changed the model's leases: $leasesBefore -> $leasesAfter")
        }

        return StepResult.ok(
            "two processes connected to runtime ${allowedAccess.runtimeId}; the granted one completed on the " +
                "owner's model, the other was refused with $CAPABILITY_NOT_GRANTED",
        )
    } finally {
        withContext(NonCancellable) { callers.forEach { it.end() } }
    }
}

/**
 * A caller is connected when the owner's runtime ends. Its readiness watch and its next call report
 * the loss. The owner then starts a replacement, which refuses a descriptor of the first runtime and
 * accepts one minted on itself, from the same caller process. The claims are those of
 * `runtimeReplaced` in runners/js/shared/executors/shared-runtime-executor.ts.
 */
internal suspend fun sharedRuntimeReplaced(context: BodyContext): StepResult {
    val client = context.client
    val callers = mutableListOf<CallerProcess>()
    var workerEnded = false
    var workerRestarted = false
    try {
        val first = client.mintSessionToken(MintSessionTokenRequest(name = "e2e-first-runtime", grant = emptyList()))
        val unused = client.mintSessionToken(MintSessionTokenRequest(name = "e2e-first-runtime-unused", grant = emptyList()))

        val caller = CallerProcess("none", first.descriptor).also(callers::add)
        val connected = caller.connect()
        if (connected.runtimeId != first.runtimeId) {
            return StepResult.fail("the caller's session names runtime ${connected.runtimeId}, the owner's token ${first.runtimeId}")
        }
        caller.send(buildJsonObject { put("watch", true) })
        caller.next("watching")

        workerEnded = true
        context.worker.end()
        // Every model the owner had loaded went with the runtime.
        context.resources.forgetLoaded()

        val lossFailure = try {
            lossReported(caller, first.runtimeId)
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            StepResult.fail("${error::class.java.simpleName}: ${error.message}")
        }
        // The owner starts the replacement, after a failed check too, so later tests get a live worker.
        context.worker.restart()
        workerRestarted = true
        lossFailure?.let { return it }
        val second = client.mintSessionToken(MintSessionTokenRequest(name = "e2e-second-runtime", grant = emptyList()))
        if (second.runtimeId == first.runtimeId) {
            return StepResult.fail("the replacement kept runtime id ${first.runtimeId}")
        }

        caller.send(buildJsonObject { put("connect", unused.descriptor) })
        val stale = caller.next("connectFailed")
        val staleClass = stale.error?.className
        if (staleClass != ENDPOINT_CONNECT_FAILED && staleClass != SESSION_TOKEN_REJECTED) {
            return StepResult.fail("an unused descriptor of the first runtime was not refused: $stale")
        }

        caller.send(buildJsonObject { put("connect", second.descriptor) })
        val reconnected = caller.next("connected")
        if (reconnected.runtimeId != second.runtimeId || reconnected.value != second.sessionId) {
            return StepResult.fail("the caller did not get the session of the replacement's token: $reconnected (runtime ${reconnected.runtimeId})")
        }
        caller.send(buildJsonObject { put("heartbeat", true) })
        val answered = caller.next("heartbeat")
        if (answered.error != null) {
            return StepResult.fail("a call on the replacement failed: $answered")
        }

        val closed = caller.close()
        if (closed.error != null) {
            return StepResult.fail("the caller did not close its session on the replacement: $closed")
        }

        return StepResult.ok(
            "the caller lost runtime ${first.runtimeId} with reason runtime-disconnected, was refused with " +
                "$staleClass for a descriptor of that runtime, and connected to its replacement ${second.runtimeId} " +
                "with a new one",
        )
    } finally {
        withContext(NonCancellable) {
            callers.forEach { it.end() }
            // A timeout between end() and restart() would leave later tests a closed worker.
            if (workerEnded && !workerRestarted) context.worker.restart()
        }
    }
}

/** Null when the caller's watch and its next call both report the loss of [runtimeId]. */
private suspend fun lossReported(caller: CallerProcess, runtimeId: String): StepResult? {
    val stopped = caller.next("stopped")
    if (stopped.reason != RUNTIME_DISCONNECTED || stopped.recoverable != false || stopped.runtimeId != runtimeId) {
        return StepResult.fail(
            "the caller's readiness watch ended with $stopped (runtime ${stopped.runtimeId}, reason ${stopped.reason}, " +
                "recoverable ${stopped.recoverable}), expected a runtime $runtimeId that stopped with reason " +
                "$RUNTIME_DISCONNECTED and is not recoverable",
        )
    }
    caller.send(buildJsonObject { put("heartbeat", true) })
    val lost = caller.next("heartbeat")
    if (lost.error?.className != SESSION_CLOSED || lost.error.reason != "disconnected") {
        return StepResult.fail("a call on the lost session was not refused as disconnected: $lost")
    }
    return null
}

/**
 * What a caller reports for one step: a value, or the error the SDK threw. [runtimeId] is the runtime
 * a `connected`, `watching` or `stopped` event names; [reason] and [recoverable] are those of the
 * runtime in a `stopped` event.
 */
internal class CallerReply(
    val value: String? = null,
    val error: CallerError? = null,
    val runtimeId: String? = null,
    val reason: String? = null,
    val recoverable: Boolean? = null,
) {
    fun toEvent(event: String): JsonObject = buildJsonObject {
        put("event", event)
        value?.let { put("value", it) }
        runtimeId?.let { put("runtimeId", it) }
        reason?.let { put("reason", it) }
        recoverable?.let { put("recoverable", it) }
        error?.let { error ->
            put(
                "error",
                buildJsonObject {
                    put("className", error.className)
                    put("message", error.message)
                    error.required?.let { put("required", it) }
                    error.reason?.let { put("reason", it) }
                },
            )
        }
    }

    override fun toString() = error?.let { "${it.className}: ${it.message}" } ?: value.toString()

    companion object {
        fun of(event: JsonObject): CallerReply {
            val error = event["error"] as? JsonObject
            return CallerReply(
                value = event.text("value"),
                error = error?.let {
                    CallerError(it.text("className").orEmpty(), it.text("message").orEmpty(), it.text("required"), it.text("reason"))
                },
                runtimeId = event.text("runtimeId"),
                reason = event.text("reason"),
                recoverable = (event["recoverable"] as? JsonPrimitive)?.booleanOrNull,
            )
        }

        fun of(error: Throwable): CallerReply {
            val fields = (error as? QvacException)?.payload?.get("typedFields") as? JsonObject
            return CallerReply(
                error = CallerError(
                    className = error::class.java.simpleName,
                    message = error.message ?: error.toString(),
                    required = fields?.text("required"),
                    reason = (error as? QvacSessionClosedException)?.reason,
                ),
            )
        }

        private fun JsonObject.text(key: String): String? = (get(key) as? JsonPrimitive)?.contentOrNull
    }
}

/**
 * [className] is the simple name of the exception the SDK threw, such as `ServerCapabilityNotGranted`
 * for [QvacKnownException.ServerCapabilityNotGranted]; [required] is the permission that error names;
 * [reason] is the reason of a [QvacSessionClosedException].
 */
internal class CallerError(val className: String, val message: String, val required: String?, val reason: String? = null)

/** The caller's side of the test, which the child process runs. */
internal class CallerSession(private val modelId: String) {
    @Volatile
    private var session: QvacSession? = null

    /** Connects with [descriptor]; a later step uses the new session. */
    suspend fun connect(descriptor: String, label: String): CallerReply = try {
        val connected = connectSession(descriptor, client = label)
        session = connected
        CallerReply(value = connected.sessionId, runtimeId = connected.runtimeId)
    } catch (error: CancellationException) {
        throw error
    } catch (error: Exception) {
        CallerReply.of(error)
    }

    suspend fun heartbeat(): CallerReply = reply {
        checkNotNull(session) { "the caller is not connected" }.call(buildJsonObject { put("type", "heartbeat") })
        ""
    }

    /** Reports the first state as `watching`, then the stopped state the watch ends with as `stopped`. */
    suspend fun watch(report: (JsonObject) -> Unit) {
        val watched = checkNotNull(session) { "the caller is not connected" }
        var watching = false
        try {
            watched.watchReadiness().collect { state ->
                val runtime = state.runtime
                if (!watching) {
                    watching = true
                    report(CallerReply(value = "", runtimeId = runtime.runtimeId).toEvent("watching"))
                } else if (runtime.state == GetReadinessResponseReadinessRuntimeState.STOPPED) {
                    val reason = runtime.reason?.let { Json.encodeToJsonElement(it).jsonPrimitive.content }
                    report(
                        CallerReply(value = "", runtimeId = runtime.runtimeId, reason = reason, recoverable = runtime.recoverable)
                            .toEvent("stopped"),
                    )
                }
            }
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            report(CallerReply.of(error).toEvent("stopped"))
        }
    }

    suspend fun complete(prompt: String): CallerReply = reply {
        checkNotNull(session) { "the caller is not connected" }.completion.run(
            modelId = modelId,
            history = listOf(
                QvacMessage.system("You are a helpful assistant. Answer briefly."),
                QvacMessage.user(prompt),
            ),
            options = QvacCompletionOptions(generation = QvacGenerationOptions(predict = 24)),
        ).text()
    }

    suspend fun close(): CallerReply = reply {
        val open = session ?: return@reply ""
        session = null
        open.close()
        ""
    }

    private suspend fun reply(step: suspend () -> String): CallerReply = try {
        CallerReply(value = step())
    } catch (error: CancellationException) {
        throw error
    } catch (error: Exception) {
        CallerReply.of(error)
    }
}

/** A caller in a JVM of its own, running [main] below, and the events it has printed. */
private class CallerProcess(modelId: String, descriptor: String) {
    private val process: Process = ProcessBuilder(javaBinary(), "-cp", System.getProperty("java.class.path"), CALLER_MAIN, modelId)
        .redirectError(ProcessBuilder.Redirect.INHERIT)
        .start()
    private val events = Channel<JsonObject>(Channel.UNLIMITED)

    init {
        thread(isDaemon = true, name = "shared-runtime-caller") {
            process.inputStream.bufferedReader(Charsets.UTF_8).forEachLine { line ->
                // Anything else is not one of the caller's own lines.
                val event = runCatching { Json.parseToJsonElement(line) as? JsonObject }.getOrNull()
                if (event?.containsKey("event") == true) events.trySend(event)
            }
            events.close()
        }
        // The descriptor travels on stdin, where no other process can read it.
        send(descriptor)
    }

    private fun send(line: String) {
        process.outputStream.write("$line\n".toByteArray(Charsets.UTF_8))
        process.outputStream.flush()
    }

    /** One command of [main]'s stdin protocol. */
    fun send(command: JsonObject) = send(command.toString())

    /** The next event the caller prints. A caller that could not connect prints `failed` in place of `connected`. */
    suspend fun next(expected: String): CallerReply {
        val event = withTimeoutOrNull(EVENT_TIMEOUT_MS) { events.receiveCatching().getOrNull() }
            ?: error("the caller process printed no \"$expected\" event")
        val name = (event["event"] as? JsonPrimitive)?.contentOrNull
        check(name == expected || name == "failed") { "the caller process printed $event instead of \"$expected\"" }
        return CallerReply.of(event)
    }

    /** The id of the session the runtime gave the caller, or the error connecting failed with. */
    suspend fun connect() = next("connected")

    suspend fun complete(prompt: String): CallerReply {
        send(buildJsonObject { put("prompt", prompt) }.toString())
        return next("completion")
    }

    suspend fun close(): CallerReply {
        send(CLOSE)
        return next("closed")
    }

    /** Stops a caller that is still running, however the test went. */
    fun end() {
        process.destroyForcibly()
    }

    private companion object {
        fun javaBinary(): String {
            val name = if (System.getProperty("os.name").startsWith("Windows")) "java.exe" else "java"
            return File(File(System.getProperty("java.home"), "bin"), name).path
        }
    }
}

/**
 * The caller process of the desktop leg. It connects to the runtime of the process that started it
 * and starts none itself.
 *
 * argv: the model id.
 * stdin, first line: the session descriptor.
 * stdin, later lines: `CLOSE`, or a JSON object:
 *   `{ "prompt": string }`   runs a completion
 *   `{ "watch": true }`      opens a readiness watch on the session
 *   `{ "heartbeat": true }`  makes one call on the session
 *   `{ "connect": string }`  connects again with that descriptor; later lines use the new session
 * stdout: one JSON object per line, `{ event: "connected" | "completion" | "watching" | "stopped" |
 * "heartbeat" | "connectFailed" | "closed" | "failed" }` with the step's `value` or `error`.
 */
fun main(args: Array<String>) {
    val out = PrintStream(FileOutputStream(FileDescriptor.out), true, "UTF-8")
    val report: (JsonObject) -> Unit = { event -> synchronized(out) { out.println(event) } }
    val lines = System.`in`.bufferedReader(Charsets.UTF_8)
    val status = runBlocking {
        val caller = CallerSession(args[0])
        val descriptor = withContext(Dispatchers.IO) { lines.readLine() } ?: return@runBlocking 2
        val connected = caller.connect(descriptor, "e2e-caller-process")
        if (connected.error != null) {
            report(connected.toEvent("failed"))
            return@runBlocking 2
        }
        report(connected.toEvent("connected"))
        val watches = mutableListOf<Job>()
        while (true) {
            val line = withContext(Dispatchers.IO) { lines.readLine() } ?: break
            if (line == CLOSE) {
                report(caller.close().toEvent("closed"))
                watches.forEach { it.cancel() }
                return@runBlocking 0
            }
            val command = Json.parseToJsonElement(line) as JsonObject
            val next = (command["connect"] as? JsonPrimitive)?.contentOrNull
            when {
                next != null -> {
                    val reconnected = caller.connect(next, "e2e-caller-process")
                    report(reconnected.toEvent(if (reconnected.error == null) "connected" else "connectFailed"))
                }
                (command["watch"] as? JsonPrimitive)?.booleanOrNull == true -> watches += launch { caller.watch(report) }
                (command["heartbeat"] as? JsonPrimitive)?.booleanOrNull == true -> report(caller.heartbeat().toEvent("heartbeat"))
                else -> {
                    val prompt = (command["prompt"] as JsonPrimitive).content
                    report(caller.complete(prompt).toEvent("completion"))
                }
            }
        }
        caller.close()
        watches.forEach { it.cancel() }
        0
    }
    exitProcess(status)
}
