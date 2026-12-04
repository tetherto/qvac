package io.tether.qvac.e2e.runner

import io.tether.qvac.sdk.QvacCompletionOptions
import io.tether.qvac.sdk.QvacException
import io.tether.qvac.sdk.QvacGenerationOptions
import io.tether.qvac.sdk.QvacMessage
import io.tether.qvac.sdk.QvacSession
import io.tether.qvac.sdk.completion
import io.tether.qvac.sdk.connectSession
import io.tether.qvac.sdk.generated.QvacKnownException
import io.tether.qvac.sdk.generated.schema.MintSessionTokenRequest
import io.tether.qvac.sdk.mintSessionToken
import io.tether.qvac.sdk.models
import io.tether.qvac.sdk.run
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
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

    // On a desktop JVM each caller is a process of its own, started on this program's classpath,
    // as the JS body starts Node processes. On Android the runtime's socket is in the app's
    // private directory, where no other app can reach it, so each caller is a separate
    // `connectSession` connection made inside the app process.
    val start: (String) -> Caller = if (context.callerProcesses) {
        { descriptor -> CallerProcess(modelId, descriptor) }
    } else {
        { descriptor -> CallerConnection(modelId, descriptor) }
    }
    val callers = mutableListOf<Caller>()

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

        val kind = if (context.callerProcesses) "processes" else "connections in this process"
        return StepResult.ok(
            "two $kind connected to runtime ${allowedAccess.runtimeId}; the granted one completed on the " +
                "owner's model, the other was refused with $CAPABILITY_NOT_GRANTED",
        )
    } finally {
        withContext(NonCancellable) { callers.forEach { it.end() } }
    }
}

/** What a caller reports for one step: a value, or the error the SDK threw. */
internal class CallerReply(val value: String? = null, val error: CallerError? = null) {
    fun toEvent(event: String): JsonObject = buildJsonObject {
        put("event", event)
        value?.let { put("value", it) }
        error?.let { error ->
            put(
                "error",
                buildJsonObject {
                    put("className", error.className)
                    put("message", error.message)
                    error.required?.let { put("required", it) }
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
                error = error?.let { CallerError(it.text("className").orEmpty(), it.text("message").orEmpty(), it.text("required")) },
            )
        }

        fun of(error: Throwable): CallerReply {
            val fields = (error as? QvacException)?.payload?.get("typedFields") as? JsonObject
            return CallerReply(
                error = CallerError(
                    className = error::class.java.simpleName,
                    message = error.message ?: error.toString(),
                    required = fields?.text("required"),
                ),
            )
        }

        private fun JsonObject.text(key: String): String? = (get(key) as? JsonPrimitive)?.contentOrNull
    }
}

/**
 * [className] is the simple name of the exception the SDK threw, such as `ServerCapabilityNotGranted`
 * for [QvacKnownException.ServerCapabilityNotGranted]; [required] is the permission that error names.
 */
internal class CallerError(val className: String, val message: String, val required: String?)

/** The caller's side of the test. The child process runs it, and the app runs it in place. */
internal class CallerSession(private val modelId: String) {
    private var session: QvacSession? = null

    suspend fun connect(descriptor: String, label: String): CallerReply = reply {
        connectSession(descriptor, client = label).also { session = it }.sessionId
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

private interface Caller {
    /** The id of the session the runtime gave the caller, or the error connecting failed with. */
    suspend fun connect(): CallerReply

    suspend fun complete(prompt: String): CallerReply

    suspend fun close(): CallerReply

    /** Stops a caller that is still running, however the test went. */
    suspend fun end()
}

private class CallerConnection(modelId: String, private val descriptor: String) : Caller {
    private val session = CallerSession(modelId)

    override suspend fun connect() = session.connect(descriptor, "e2e-caller-in-app")

    override suspend fun complete(prompt: String) = session.complete(prompt)

    override suspend fun close() = session.close()

    override suspend fun end() {
        session.close()
    }
}

/** A caller in a JVM of its own, running [main] below, and the events it has printed. */
private class CallerProcess(modelId: String, descriptor: String) : Caller {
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

    /** The next event the caller prints. A caller that could not connect prints `failed` in place of `connected`. */
    private suspend fun next(expected: String): CallerReply {
        val event = withTimeoutOrNull(EVENT_TIMEOUT_MS) { events.receiveCatching().getOrNull() }
            ?: error("the caller process printed no \"$expected\" event")
        val name = (event["event"] as? JsonPrimitive)?.contentOrNull
        check(name == expected || name == "failed") { "the caller process printed $event instead of \"$expected\"" }
        return CallerReply.of(event)
    }

    override suspend fun connect() = next("connected")

    override suspend fun complete(prompt: String): CallerReply {
        send(buildJsonObject { put("prompt", prompt) }.toString())
        return next("completion")
    }

    override suspend fun close(): CallerReply {
        send(CLOSE)
        return next("closed")
    }

    override suspend fun end() {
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
 * stdin, later lines: a JSON object `{ "prompt": string }` to run a completion with, or `CLOSE`.
 * stdout: one JSON object per line, `{ event: "connected" | "completion" | "closed" | "failed" }`
 * with the step's `value` or `error`.
 */
fun main(args: Array<String>) {
    val out = PrintStream(FileOutputStream(FileDescriptor.out), true, "UTF-8")
    val lines = System.`in`.bufferedReader(Charsets.UTF_8)
    val status = runBlocking {
        val caller = CallerSession(args[0])
        val descriptor = lines.readLine() ?: return@runBlocking 2
        val connected = caller.connect(descriptor, "e2e-caller-process")
        if (connected.error != null) {
            out.println(connected.toEvent("failed"))
            return@runBlocking 2
        }
        out.println(connected.toEvent("connected"))
        while (true) {
            val line = lines.readLine() ?: break
            if (line == CLOSE) {
                out.println(caller.close().toEvent("closed"))
                return@runBlocking 0
            }
            val prompt = (Json.parseToJsonElement(line) as JsonObject)["prompt"] as JsonPrimitive
            out.println(caller.complete(prompt.content).toEvent("completion"))
        }
        caller.close()
        0
    }
    exitProcess(status)
}
