package io.tether.qvac.sdk

import io.tether.qvac.sdk.generated.QvacKnownException
import io.tether.qvac.sdk.generated.schema.GetReadinessResponseReadinessRuntimeReason
import io.tether.qvac.sdk.generated.schema.GetReadinessResponseReadinessRuntimeState
import java.net.StandardProtocolFamily
import java.net.UnixDomainSocketAddress
import java.nio.ByteBuffer
import java.nio.channels.ServerSocketChannel
import java.nio.channels.SocketChannel
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.nanoseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import to.holepunch.bare.rpc.Reply
import to.holepunch.bare.rpc.Rpc
import to.holepunch.bare.rpc.Transport

// connectSession against a runtime's side of the connection contract, served
// on a Unix domain socket in this JVM.
class SessionEndpointTest {
    @Test
    fun connectsAsTheSessionTheRuntimeOpenedAndCloseEndsTheConnection() = withRuntime(
        answer = { body ->
            if (body.type() == "heartbeat") buildJsonObject { put("type", "heartbeat"); put("number", 1) } else null
        },
    ) { runtime ->
        val session = connectSession(runtime.descriptor, client = "kotlin-test")

        assertEquals("session-1", session.sessionId)
        assertEquals("0123456789abcdef", session.runtimeId, "the handle names the runtime it reached")
        assertEquals(listOf("runtime/loadModel"), session.grant)
        val hello = runtime.received.first()
        assertEquals(ENDPOINT_HELLO, hello.type())
        assertEquals(ENDPOINT_PROTOCOL, hello.text("protocol"))
        assertEquals("1", hello.text("version"))
        assertEquals("kotlin-test", hello.text("client"))
        assertEquals(toHex(deriveTokenKeys(runtime.token).tokenId), hello.text("tokenId"))
        assertTrue(Regex("^[0-9a-f]{64}$").matches(hello.text("nonce")))
        assertEquals(ENDPOINT_PROVE, runtime.received[1].type())

        assertEquals("heartbeat", session.call(buildJsonObject { put("type", "heartbeat") }).type())

        session.close()
        runtime.connectionEnded.await()
        val error = assertFailsWith<QvacSessionClosedException> { session.call(buildJsonObject { put("type", "heartbeat") }) }
        assertEquals("closed", error.reason)
    }

    @Test
    fun closeReturnsOnlyOnceTheRuntimeHasEndedTheConnection() = withRuntime(
        holdOpen = CompletableDeferred(),
    ) { runtime ->
        val session = connectSession(runtime.descriptor)

        val closing = async { session.close() }
        runtime.connectionEnded.await()
        delay(100)
        assertFalse(closing.isCompleted, "close() returned while the runtime still had the connection open")

        runtime.dropConnection()
        closing.await()
    }

    @Test
    fun closeClosesTheSocketItselfWhenTheRuntimeNeverEndsItsSide() = withRuntime(
        holdOpen = CompletableDeferred(),
    ) { runtime ->
        val session = connectSession(runtime.descriptor)

        val started = System.nanoTime()
        withTimeout(ENDPOINT_CLOSE_TIMEOUT + 1.seconds) { session.close() }
        val elapsed = (System.nanoTime() - started).nanoseconds
        assertTrue(elapsed >= ENDPOINT_CLOSE_TIMEOUT - 50.milliseconds, "close() returned after $elapsed")
        val error = assertFailsWith<QvacSessionClosedException> { session.call(buildJsonObject { put("type", "heartbeat") }) }
        assertEquals("closed", error.reason)
    }

    @Test
    fun aRuntimeWithoutTheTokenGetsNoProofFromTheCaller() = withRuntime(runtimeProof = "00".repeat(32)) { runtime ->
        val error = assertFailsWith<QvacKnownException.ServerEndpointConnectFailed> {
            connectSession(runtime.descriptor)
        }

        assertEquals("wrong-runtime", error.reason)
        assertEquals(listOf(ENDPOINT_HELLO), runtime.received.map { it.type() })
        runtime.connectionEnded.await()
    }

    @Test
    fun aTokenTheRuntimeRefusesFailsWithItsTypedError() = withRuntime(
        answer = { body ->
            if (body.type() == ENDPOINT_PROVE) {
                buildJsonObject {
                    put("type", "error")
                    put("name", "SESSION_TOKEN_REJECTED")
                    put("code", 53628)
                    put("message", "The session token is unknown, expired or already used")
                }
            } else {
                null
            }
        },
    ) { runtime ->
        assertFailsWith<QvacKnownException.ServerSessionTokenRejected> { connectSession(runtime.descriptor) }
    }

    @Test
    fun aRuntimeAtItsConnectionLimitFailsWithReasonCapacity() = withRuntime(
        answer = { body ->
            if (body.type() == ENDPOINT_HELLO) {
                buildJsonObject {
                    put("type", "error")
                    put("name", "ENDPOINT_CONNECT_FAILED")
                    put("code", 53631)
                    put("message", "Could not connect to the runtime (capacity): full")
                    put("typedFields", buildJsonObject { put("reason", "capacity"); put("recoverable", true) })
                }
            } else {
                null
            }
        },
    ) { runtime ->
        val error = assertFailsWith<QvacKnownException.ServerEndpointConnectFailed> { connectSession(runtime.descriptor) }

        assertEquals("capacity", error.reason)
        assertEquals("true", (error.payload["typedFields"] as JsonObject).text("recoverable"))
        assertEquals(listOf(ENDPOINT_HELLO), runtime.received.map { it.type() })
    }

    @Test
    fun aConnectionClosedOnAcceptFailsWithReasonUnreachable() = runBlocking {
        val directory = Files.createTempDirectory("qe")
        val address = directory.resolve("1.shut").toString()
        val server = ServerSocketChannel.open(StandardProtocolFamily.UNIX).apply {
            bind(UnixDomainSocketAddress.of(address))
        }
        val closer = launch(Dispatchers.IO) { while (true) runCatching { server.accept().close() }.onFailure { return@launch } }
        try {
            val error = assertFailsWith<QvacKnownException.ServerEndpointConnectFailed> {
                connectSession(descriptorText(address, ByteArray(32)))
            }
            assertEquals("unreachable", error.reason)
        } finally {
            server.close()
            closer.join()
            directory.toFile().deleteRecursively()
        }
    }

    @Test
    fun noAnswerWithinTheTimeLimitFailsWithReasonTimeout() = withRuntime(
        answer = { awaitCancellation() },
    ) { runtime ->
        val error = assertFailsWith<QvacKnownException.ServerEndpointConnectFailed> {
            connectSession(runtime.descriptor, timeout = 300.milliseconds)
        }

        assertEquals("timeout", error.reason)
        runtime.connectionEnded.await()
    }

    @Test
    fun nothingListeningAtTheAddressFailsWithReasonUnreachable() = runBlocking {
        val directory = Files.createTempDirectory("qe")
        try {
            val descriptor = descriptorText(directory.resolve("1.none").toString(), ByteArray(32))
            val error = assertFailsWith<QvacKnownException.ServerEndpointConnectFailed> { connectSession(descriptor) }
            assertEquals("unreachable", error.reason)
        } finally {
            directory.toFile().deleteRecursively()
        }
    }

    @Test
    fun aConnectWaitingForAFullAcceptQueueEndsAtTheTimeLimit() = runBlocking {
        val directory = Files.createTempDirectory("qe")
        val address = directory.resolve("1.full").toString()
        // Never accepts, and has room for one waiting connection.
        val server = ServerSocketChannel.open(StandardProtocolFamily.UNIX).apply {
            bind(UnixDomainSocketAddress.of(address), 1)
        }
        val queued = mutableListOf<SocketChannel>()
        try {
            // Fills the queue; a non-blocking connect that finds it full fails at once.
            repeat(8) {
                val channel = SocketChannel.open(StandardProtocolFamily.UNIX).apply { configureBlocking(false) }
                queued += channel
                runCatching { channel.connect(UnixDomainSocketAddress.of(address)) }
            }
            val started = System.nanoTime()
            val error = assertFailsWith<QvacKnownException.ServerEndpointConnectFailed> {
                connectSession(descriptorText(address, ByteArray(32)), timeout = 300.milliseconds)
            }
            val elapsedMs = (System.nanoTime() - started) / 1_000_000
            assertTrue(elapsedMs < 2_000, "connectSession returned after $elapsedMs ms")
            // Linux waits for room in the queue, so the time limit ends the
            // connect; macOS refuses the connect at once.
            assertTrue(error.reason in setOf("timeout", "unreachable"), error.reason)
        } finally {
            queued.forEach { runCatching { it.close() } }
            server.close()
            directory.toFile().deleteRecursively()
        }
    }

    @Test
    fun theEndOfTheConnectionFailsTheCallInFlightAndEndsTheSession() {
        val inFlight = CompletableDeferred<Unit>()
        withRuntime(
            answer = { body ->
                if (body.type() == "heartbeat") {
                    inFlight.complete(Unit)
                    awaitCancellation()
                }
                null
            },
        ) { runtime ->
            val session = connectSession(runtime.descriptor)
            val call = async { runCatching { session.call(buildJsonObject { put("type", "heartbeat") }) } }
            inFlight.await()

            runtime.dropConnection()

            val lost = assertIs<QvacKnownException.ServerEndpointConnectionLost>(call.await().exceptionOrNull())
            assertTrue(lost.message.contains("\"${session.sessionId}\""), lost.message)
            val error = assertFailsWith<QvacSessionClosedException> { session.call(buildJsonObject { put("type", "heartbeat") }) }
            assertEquals("disconnected", error.reason)
            assertFailsWith<QvacSessionClosedException> { session.close() }
        }
    }

    @Test
    fun theEndOfTheConnectionEndsAReadinessWatchWithTheStoppedRuntime() = withRuntime { runtime ->
        val session = connectSession(runtime.descriptor)
        val states = async { session.watchReadiness().toList() }

        runtime.dropConnection()

        val stopped = states.await().single().runtime
        assertEquals(GetReadinessResponseReadinessRuntimeState.STOPPED, stopped.state)
        assertEquals(GetReadinessResponseReadinessRuntimeReason.RUNTIMEDISCONNECTED, stopped.reason)
        assertEquals(false, stopped.recoverable)
        assertEquals("0123456789abcdef", stopped.runtimeId)
    }
}

private fun JsonObject.text(key: String): String = getValue(key).jsonPrimitive.content

private fun JsonObject.type(): String = text("type")

private fun descriptorText(address: String, token: ByteArray): String {
    val body = buildJsonObject {
        put("address", address)
        put("token", toHex(token))
        put("runtimeId", "0123456789abcdef")
    }
    return "qvac-session-1:" + toHex(body.toString().encodeToByteArray())
}

private fun withRuntime(
    runtimeProof: String? = null,
    answer: suspend (JsonObject) -> JsonObject? = { null },
    holdOpen: Deferred<Unit> = CompletableDeferred(Unit),
    block: suspend CoroutineScope.(FakeRuntime) -> Unit,
) = runBlocking {
    val runtime = FakeRuntime(runtimeProof, answer, holdOpen)
    try {
        withTimeout(20_000) { block(runtime) }
    } finally {
        runtime.close()
    }
}

/**
 * The runtime's side of one caller connection: it answers `__endpointHello`
 * and `__endpointProve` as the contract says, unless [answer] returns a reply
 * for a request, and passes every later request to [answer]. When the caller
 * ends its side, the runtime keeps its own open until [holdOpen] completes.
 */
private class FakeRuntime(
    private val runtimeProof: String?,
    private val answer: suspend (JsonObject) -> JsonObject?,
    private val holdOpen: Deferred<Unit>,
) {
    // The socket path has to fit the platform's limit of about 100 bytes.
    private val directory = Files.createTempDirectory("qe")
    private val address = directory.resolve("1.abcd").toString()
    val token = ByteArray(32) { (it * 7).toByte() }
    val descriptor = descriptorText(address, token)
    val received = CopyOnWriteArrayList<JsonObject>()
    val connectionEnded = CompletableDeferred<Unit>()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val server = ServerSocketChannel.open(StandardProtocolFamily.UNIX).apply {
        bind(UnixDomainSocketAddress.of(address))
    }
    private val connection = CompletableDeferred<SocketChannel>()

    init {
        scope.launch {
            val channel = server.accept()
            connection.complete(channel)
            serve(channel)
        }
    }

    private fun serve(channel: SocketChannel) {
        val keys = deriveTokenKeys(token)
        val runtimeNonce = "cc".repeat(32)
        var callerNonce = ""
        Rpc(
            Transport(channel.chunks(connectionEnded, holdOpen), { bytes -> channel.writeAll(bytes) }, { channel.close() }),
            scope,
            { request ->
                val body = Json.parseToJsonElement(request.data?.decodeToString().orEmpty()).jsonObject
                received += body
                val reply = answer(body) ?: when (body.type()) {
                    ENDPOINT_HELLO -> {
                        callerNonce = body.text("nonce")
                        buildJsonObject {
                            put("type", ENDPOINT_HELLO)
                            put("version", 1)
                            put("runtimeId", "0123456789abcdef")
                            put("nonce", runtimeNonce)
                            put(
                                "proof",
                                runtimeProof ?: computeProof(keys.key, PROOF_ROLE_RUNTIME, address, callerNonce, runtimeNonce),
                            )
                        }
                    }
                    ENDPOINT_PROVE -> {
                        assertEquals(
                            computeProof(keys.key, PROOF_ROLE_CALLER, address, callerNonce, runtimeNonce),
                            body.text("proof"),
                        )
                        buildJsonObject {
                            put("type", ENDPOINT_PROVE)
                            put("sessionId", "session-1")
                            putJsonArray("grant") { add("runtime/loadModel") }
                        }
                    }
                    else -> error("no answer for ${body.type()}")
                }
                Reply.Data(reply.toString().encodeToByteArray())
            },
            { _ -> },
            RpcLimits().maxFrameBytes,
            4 * RpcLimits().maxFrameBytes,
        )
    }

    /** Ends the connection as a runtime that exits does. */
    suspend fun dropConnection() = withContext(Dispatchers.IO) { connection.await().close() }

    fun close() {
        scope.cancel()
        if (connection.isCompleted) runCatching { connection.getCompleted().close() }
        server.close()
        directory.toFile().deleteRecursively()
    }
}

private fun SocketChannel.chunks(ended: CompletableDeferred<Unit>, holdOpen: Deferred<Unit>): Flow<ByteArray> = flow {
    val buffer = ByteBuffer.allocate(64 * 1024)
    try {
        while (read(buffer) >= 0) {
            buffer.flip()
            val chunk = ByteArray(buffer.remaining())
            buffer.get(chunk)
            buffer.clear()
            emit(chunk)
        }
        ended.complete(Unit)
        holdOpen.await()
    } finally {
        ended.complete(Unit)
    }
}.flowOn(Dispatchers.IO)

private suspend fun SocketChannel.writeAll(bytes: ByteArray) = withContext(Dispatchers.IO) {
    val buffer = ByteBuffer.wrap(bytes)
    while (buffer.hasRemaining()) write(buffer)
}
