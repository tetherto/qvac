// Kotlin port of packages/sdk/examples/shared-runtime.ts.
//
// One runtime shared by two other processes.
//
// The owner process starts the runtime and mints one session token per caller,
// each with its own grant. It starts two caller processes and hands each its
// descriptor on stdin. Each caller connects with `connectSession()` and gets a
// session limited to the grant the owner chose:
//
//   - "watcher" may read the runtime's log stream;
//   - "caller" has an empty grant, so it may call only operations that need no
//     permission, and its log stream is refused.
//
// The owner then kills "caller". The runtime closes that session, and
// "watcher" reads the log line that says so on its own, still open, stream.
// When the owner closes the runtime, "watcher" loses its connection with
// `QvacKnownException.ServerEndpointConnectionLost` and starts no runtime of
// its own.
//
// No model is loaded, so this runs without a download.
//
// RUN: ./gradlew -p examples run -Pexample=SharedRuntime

import io.tether.qvac.sdk.QvacClient
import io.tether.qvac.sdk.connectSession
import io.tether.qvac.sdk.generated.QvacKnownException
import io.tether.qvac.sdk.generated.schema.MintSessionTokenRequest
import io.tether.qvac.sdk.jvm.JvmBareKitTransport
import io.tether.qvac.sdk.mintSessionToken
import io.tether.qvac.sdk.reason
import io.tether.qvac.sdk.serverLogs
import io.tether.qvac.sdk.terminal
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.File
import kotlin.concurrent.thread

/** The id of the runtime's own log stream. */
private const val RUNTIME_LOG_ID = "__engine__"

fun main(args: Array<String>): Unit = runBlocking {
    when (val role = args.firstOrNull() ?: "owner") {
        "watcher" -> watcher(role)
        "caller" -> caller(role)
        else -> owner(role)
    }
}

private fun say(role: String, text: String) = println("▸ ${role.padEnd(8)} $text")

private fun readStdin(): String = System.`in`.bufferedReader().readText()

private suspend fun watcher(role: String) {
    val session = connectSession(readStdin(), client = role)
    say(role, "connected, session ${session.sessionId}, grant: ${session.grant?.joinToString()}")
    try {
        coroutineScope {
            // Started in place, so the stream request is sent before the heartbeat.
            launch(start = CoroutineStart.UNDISPATCHED) {
                session.serverLogs(RUNTIME_LOG_ID).collect { log ->
                    if (log.message.startsWith("Session")) say(role, "log: ${log.message}")
                }
            }
            session.heartbeat()
            say(role, "log stream open")
        }
    } catch (error: QvacKnownException.ServerEndpointConnectionLost) {
        say(role, "ServerEndpointConnectionLost reason=${error.reason} terminal=${error.terminal}")
    }
}

private suspend fun caller(role: String) {
    val session = connectSession(readStdin(), client = role)
    say(role, "connected, session ${session.sessionId}, grant: (none)")
    session.heartbeat()
    say(role, "heartbeat ok")
    try {
        session.serverLogs(RUNTIME_LOG_ID).collect { }
    } catch (error: QvacKnownException.ServerCapabilityNotGranted) {
        val required = error.payload["typedFields"]?.jsonObject?.get("required")?.jsonPrimitive?.content
        say(role, "loggingStream refused: ServerCapabilityNotGranted ($required)")
    }
    // Stay connected until the owner kills this process.
    awaitCancellation()
}

/** A caller process and what it has printed. */
private class Child(val process: Process) {
    private val output = MutableStateFlow("")

    init {
        thread(isDaemon = true) {
            process.inputStream.bufferedReader().forEachLine { line ->
                println(line)
                output.update { it + line + "\n" }
            }
            output.update { it + EXITED }
        }
    }

    /** Returns once the child has printed [text]. */
    suspend fun printed(text: String) {
        val seen = output.first { text in it || EXITED in it }
        check(text in seen) { "a caller process exited before printing \"$text\"" }
    }

    private companion object {
        const val EXITED = "\u0000"
    }
}

/** Starts this program again in [role], with the descriptor on its stdin. */
private fun startCaller(role: String, descriptor: String): Child {
    val java = File(File(System.getProperty("java.home"), "bin"), "java").path
    val process = ProcessBuilder(java, "-cp", System.getProperty("java.class.path"), "SharedRuntimeKt", role)
        .redirectError(ProcessBuilder.Redirect.INHERIT)
        .start()
    process.outputStream.use { it.write(descriptor.toByteArray()) }
    return Child(process)
}

private suspend fun owner(role: String) {
    val client = QvacClient(JvmBareKitTransport.connect())
    val children = mutableListOf<Process>()
    try {
        client.heartbeat()
        val watcherAccess = client.mintSessionToken(
            MintSessionTokenRequest(name = "watcher", grant = listOf("runtime/loggingStream")),
        )
        say(role, "runtime ${watcherAccess.runtimeId} started")
        say(role, "minted ${watcherAccess.tokenId} for \"watcher\"   grant: runtime/loggingStream")
        val callerAccess = client.mintSessionToken(MintSessionTokenRequest(name = "caller", grant = emptyList()))
        say(role, "minted ${callerAccess.tokenId} for \"caller\"    grant: (none)")

        val watching = startCaller("watcher", watcherAccess.descriptor)
        children += watching.process
        watching.printed("log stream open")

        val calling = startCaller("caller", callerAccess.descriptor)
        children += calling.process
        calling.printed("loggingStream refused")

        say(role, "killing caller")
        calling.process.destroyForcibly()
        watching.printed("Session closed: ${callerAccess.sessionId}")

        say(role, "closing runtime")
        client.close()
        withContext(Dispatchers.IO) { watching.process.waitFor() }
    } finally {
        children.forEach { it.destroyForcibly() }
        client.close()
    }
}
