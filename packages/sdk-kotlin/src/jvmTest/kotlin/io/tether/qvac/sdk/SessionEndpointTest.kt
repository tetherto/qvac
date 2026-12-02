package io.tether.qvac.sdk

import io.tether.qvac.sdk.generated.QvacKnownException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.onCompletion
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import to.holepunch.bare.rpc.IncomingRequest
import to.holepunch.bare.rpc.RemoteException
import to.holepunch.bare.rpc.Reply
import to.holepunch.bare.rpc.Rpc
import to.holepunch.bare.rpc.Transport
import to.holepunch.compactEncoding.decode
import to.holepunch.compactEncoding.encode
import java.net.StandardProtocolFamily
import java.net.UnixDomainSocketAddress
import java.nio.ByteBuffer
import java.nio.channels.ServerSocketChannel
import java.nio.channels.SocketChannel
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.milliseconds

class SessionEndpointTest {
    @Test
    fun aDescriptorFromTheJsCodecParsesAndEncodesBackToTheSameText() {
        val descriptor = parseSessionDescriptor("  $JS_DESCRIPTOR\n")

        assertEquals("/home/qvac/.qvac/ep/4242.a1b2c3", descriptor.address)
        assertContentEquals(TOKEN, descriptor.token)
        assertEquals(RUNTIME_ID, descriptor.runtimeId)
        assertEquals(JS_DESCRIPTOR, encodeSessionDescriptor(descriptor))
    }

    @Test
    fun helloMessagesMatchTheJsCodec() {
        val request = encode(helloRequestCodec, HelloRequest(1, TOKEN, "kotlin-test"))
        assertEquals(JS_HELLO_REQUEST, request.toHex())

        val response = decode(helloResponseCodec, JS_HELLO_RESPONSE.hexToBytes())
        assertEquals(1, response.protocol)
        assertEquals("session-7", response.sessionId)
        assertEquals(GRANT, response.grant)
        assertEquals(RUNTIME_ID, response.runtimeId)
        assertEquals(JS_HELLO_RESPONSE, encode(helloResponseCodec, response).toHex())
    }

    @Test
    fun textThatIsNotADescriptorIsRefusedWithoutQuotingIt() {
        val body = JS_DESCRIPTOR.substringAfter(':')
        val refused = mapOf(
            "not a descriptor" to "unknown",
            "qvac-session-1" to "unknown",
            "qvac-session-x:$body" to "unknown",
            "qvac-session-${TOKEN.toHex()}:00" to "unknown",
            "qvac-session-12345:$body" to "unknown",
            "qvac-session-2:$body" to "2",
            "qvac-session-1:${body.uppercase()}" to "unreadable",
            "qvac-session-1:${body.dropLast(1)}" to "unreadable",
            "qvac-session-1:${body.take(40)}" to "unreadable",
        )
        for ((text, offered) in refused) {
            val error = assertFailsWith<QvacKnownException.ServerEndpointProtocolIncompatible>(text) {
                parseSessionDescriptor(text)
            }
            assertEquals(53629, error.code)
            assertEquals("Session endpoint protocol $offered is not supported; this side supports 1", error.message)
            assertFalse(error.toString().contains(TOKEN.toHex()), "the token is not in the error")
            assertEquals(null, error.cause)
        }
    }

    @Test
    fun connectsAsTheSessionOfTheTokenAndSendsReplyRequestsOnTheCallCommand() = runBlocking {
        withEndpoint { endpoint ->
            val session = connectSession(endpoint.descriptor, client = "kotlin-test")

            assertEquals(SESSION_ID, session.sessionId)
            assertEquals(GRANT, session.grant)
            assertEquals(null, session.name)
            val hello = endpoint.hellos.value.single()
            assertEquals(1, hello.protocol)
            assertContentEquals(TOKEN, hello.token)
            assertEquals("kotlin-test", hello.client)

            assertEquals(1.0, session.heartbeat().number)
            session.heartbeat()

            val requests = endpoint.requests.value
            assertEquals(listOf("heartbeat", "heartbeat"), requests.map { it.type })
            assertEquals(listOf(CALL_COMMAND, CALL_COMMAND), requests.map { it.command })
            assertTrue(requests.all { it.payload["sessionId"]?.jsonPrimitive?.content == SESSION_ID })
        }
    }

    @Test
    fun aStreamRequestIsSentOnTheCallStreamCommandAndAnsweredByAResponseStream() = runBlocking {
        withEndpoint { endpoint ->
            val session = connectSession(endpoint.descriptor)

            val lines = session.stream(buildJsonObject { put("type", "loggingStream") }).toList()

            assertEquals(listOf("first", "second"), lines.map { it["line"]?.jsonPrimitive?.content })
            val request = endpoint.requests.value.single()
            assertEquals("loggingStream", request.type)
            assertEquals(CALL_STREAM_COMMAND, request.command)
            assertEquals(SESSION_ID, request.payload["sessionId"]?.jsonPrimitive?.content)
        }
    }

    @Test
    fun aDuplexRequestIsSentOnTheCallDuplexCommandWithTheRequestFirstOnItsRequestStream() = runBlocking {
        withEndpoint { endpoint ->
            val session = connectSession(endpoint.descriptor)

            val output = session.duplex(
                buildJsonObject { put("type", "transcribeStream") },
                flowOf("one".encodeToByteArray(), "two".encodeToByteArray()),
            ).toList()

            assertEquals(listOf("one", "two"), output.map { it["input"]?.jsonPrimitive?.content })
            val request = endpoint.requests.value.single()
            assertEquals("transcribeStream", request.type)
            assertEquals(CALL_DUPLEX_COMMAND, request.command)
            assertEquals(SESSION_ID, request.payload["sessionId"]?.jsonPrimitive?.content)
        }
    }

    @Test
    fun closeSendsCloseSessionOnTheConnectionAndThenEndsIt() = runBlocking {
        withEndpoint { endpoint ->
            val session = connectSession(endpoint.descriptor)

            session.close()

            val close = endpoint.requests.value.single()
            assertEquals("closeSession", close.type)
            assertEquals(CALL_COMMAND, close.command)
            assertEquals(SESSION_ID, close.payload["sessionId"]?.jsonPrimitive?.content)
            endpoint.disconnected.await()
            assertEquals("closed", assertFailsWith<QvacSessionClosedException> { session.heartbeat() }.reason)
            assertEquals("closed", assertFailsWith<QvacSessionClosedException> { session.close() }.reason)
        }
    }

    @Test
    fun closeSucceedsWhenTheRuntimeEndsTheConnectionRightAfterItsReply() = runBlocking {
        // The runtime ends a connection once the reply to its `closeSession` is
        // written, so the reply and the end of the data reach the client together.
        repeat(200) {
            val answer: suspend Endpoint.(IncomingRequest) -> Reply = { request ->
                if (requests.value.lastOrNull()?.type == "closeSession") endAfterNextReply = true
                answerAsTheRuntime(request)
            }
            withEndpoint(answer) { endpoint ->
                val session = connectSession(endpoint.descriptor)

                session.close()

                assertEquals("closed", assertFailsWith<QvacSessionClosedException> { session.heartbeat() }.reason)
            }
        }
    }

    @Test
    fun aRejectedTokenFailsTheConnectWithTheTokenError() = runBlocking {
        val rejected = RemoteException("The session token is unknown, expired or already used", "SESSION_TOKEN_REJECTED", 0)
        withEndpoint(answer = { throw rejected }) { endpoint ->
            val error = assertFailsWith<QvacKnownException.ServerSessionTokenRejected> {
                connectSession(endpoint.descriptor)
            }

            assertEquals(53627, error.code)
            assertEquals("The session token is unknown, expired or already used", error.message)
            endpoint.disconnected.await()
        }
    }

    @Test
    fun aRuntimeThatDoesNotSpeakTheProtocolFailsTheConnectWithTheProtocolError() = runBlocking {
        val incompatible = RemoteException("Session endpoint protocol 1 is not supported", "ENDPOINT_PROTOCOL_INCOMPATIBLE", 0)
        withEndpoint(answer = { throw incompatible }) { endpoint ->
            val error = assertFailsWith<QvacKnownException.ServerEndpointProtocolIncompatible> {
                connectSession(endpoint.descriptor)
            }

            assertEquals(53629, error.code)
        }
    }

    @Test
    fun anAnswerFromAnotherRuntimeFailsTheConnect() = runBlocking {
        withEndpoint(answer = { admit(runtimeId = "another-runtime") }) { endpoint ->
            val error = assertFailsWith<QvacKnownException.ServerEndpointConnectFailed> {
                connectSession(endpoint.descriptor)
            }

            assertEquals(53631, error.code)
            assertEquals("Connecting to the runtime failed: a different runtime answered at this address", error.message)
            endpoint.disconnected.await()
        }
    }

    @Test
    fun noAnswerWithinTheTimeoutFailsTheConnect() = runBlocking {
        withEndpoint(answer = { awaitCancellation() }) { endpoint ->
            val error = assertFailsWith<QvacKnownException.ServerEndpointConnectFailed> {
                connectSession(endpoint.descriptor, timeout = 300.milliseconds)
            }

            assertEquals("Connecting to the runtime failed: no answer within 300 ms", error.message)
            assertFalse(error.toString().contains(TOKEN.toHex()), "the token is not in the error")
            endpoint.disconnected.await()
        }
    }

    @Test
    fun anAddressNothingListensOnFailsTheConnect() = runBlocking {
        val directory = Files.createTempDirectory("qvac-ep")
        try {
            val descriptor = encodeSessionDescriptor(
                SessionDescriptor(directory.resolve("missing").toString(), TOKEN, RUNTIME_ID),
            )

            val error = assertFailsWith<QvacKnownException.ServerEndpointConnectFailed> { connectSession(descriptor) }

            assertEquals(53631, error.code)
        } finally {
            directory.toFile().deleteRecursively()
        }
    }

    @Test
    fun aConnectionLostDuringACallFailsThatCallAndLaterOnesAsRuntimeLost() = runBlocking {
        val callSeen = CompletableDeferred<Unit>()
        val answer: suspend Endpoint.(IncomingRequest) -> Reply = { request ->
            if (request.command == HELLO_COMMAND) {
                admit()
            } else {
                callSeen.complete(Unit)
                awaitCancellation()
            }
        }
        withEndpoint(answer) { endpoint ->
            val session = connectSession(endpoint.descriptor)
            val inFlight = async { runCatching { session.heartbeat() }.exceptionOrNull() }
            callSeen.await()

            endpoint.drop()

            val lost = assertIs<QvacKnownException.ServerEndpointConnectionLost>(inFlight.await())
            assertEquals(53630, lost.code)
            assertEquals("runtime-lost", lost.reason)
            assertTrue(lost.terminal)
            assertEquals("The connection to the runtime ended: runtime-lost", lost.message)
            val later = assertFailsWith<QvacKnownException.ServerEndpointConnectionLost> { session.heartbeat() }
            assertEquals("runtime-lost", later.reason)
            assertTrue(later.terminal)
            assertFailsWith<QvacKnownException.ServerEndpointConnectionLost> { session.close() }
        }
    }
}

private const val RUNTIME_ID = "a1b2c3d4e5f60718"
private const val SESSION_ID = "session-7"
private val GRANT = listOf("completion/completionStream", "runtime/loadModel")
private val TOKEN = ByteArray(32) { (it + 1).toByte() }

// The command ids packages/inference/src/endpoint/spec/hrpc/hrpc.json declares after `hello`.
private const val CALL_COMMAND = 1uL
private const val CALL_STREAM_COMMAND = 2uL
private const val CALL_DUPLEX_COMMAND = 3uL

// Encoded by `compact-encoding` with the codecs of packages/inference/src/endpoint/protocol.ts:
// address /home/qvac/.qvac/ep/4242.a1b2c3, token bytes 1 to 32, runtime id a1b2c3d4e5f60718;
// hello request with the client label kotlin-test; hello response for session-7 with the two
// permissions of GRANT.
private const val JS_DESCRIPTOR =
    "qvac-session-1:1f2f686f6d652f717661632f2e717661632f65702f343234322e613162326333" +
        "0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20" +
        "1061316232633364346535663630373138"
private const val JS_HELLO_REQUEST =
    "01" + "0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20" + "0b6b6f746c696e2d74657374"
private const val JS_HELLO_RESPONSE =
    "010973657373696f6e2d37021b636f6d706c6574696f6e2f636f6d706c6574696f6e53747265616d" +
        "1172756e74696d652f6c6f61644d6f64656c1061316232633364346535663630373138"

private fun ByteArray.toHex(): String = joinToString("") { "%02x".format(it) }

private fun String.hexToBytes(): ByteArray = chunked(2).map { it.toInt(16).toByte() }.toByteArray()

private class Received(val command: ULong, val payload: JsonObject) {
    val type: String? get() = payload["type"]?.jsonPrimitive?.content
}

/**
 * The listener's part of one session connection, on a Unix domain socket, with
 * the bare-rpc library the client uses. A request on a command the contract
 * does not declare is refused with a bare-rpc error, as the runtime refuses
 * it. [answer] replies to every other request; the default admits the `hello`
 * and answers each JSON request with the framing its command names.
 */
private class Endpoint(
    private val address: String,
    private val answer: suspend Endpoint.(IncomingRequest) -> Reply,
) {
    val descriptor: String get() = encodeSessionDescriptor(SessionDescriptor(address, TOKEN, RUNTIME_ID))
    val hellos = MutableStateFlow<List<HelloRequest>>(emptyList())
    val requests = MutableStateFlow<List<Received>>(emptyList())

    /** Completes once the client's side of the connection has ended. */
    val disconnected = CompletableDeferred<Unit>()

    /** Ends the connection as soon as the next reply is written, as the runtime does after `closeSession`. */
    @Volatile
    var endAfterNextReply = false

    @Volatile
    private var channel: SocketChannel? = null

    @Volatile
    private var rpc: Rpc? = null

    fun serve(channel: SocketChannel, scope: CoroutineScope) {
        this.channel = channel
        rpc = Rpc(
            transport = Transport(
                channel.chunks().onCompletion { disconnected.complete(Unit) },
                { bytes ->
                    channel.writeAll(bytes)
                    if (endAfterNextReply) channel.close()
                },
            ) { channel.close() },
            scope = scope,
            onRequest = { request ->
                when (request.command) {
                    HELLO_COMMAND -> hellos.update { it + decode(helloRequestCodec, request.data) }
                    CALL_COMMAND, CALL_STREAM_COMMAND -> record(request.command, request.data)
                    // The request JSON is the first chunk of the request stream, which the answer reads.
                    CALL_DUPLEX_COMMAND -> Unit
                    else -> throw RemoteException(
                        "Unknown request type received: command ${request.command}",
                        "RPC_UNKNOWN_REQUEST_TYPE",
                        0,
                    )
                }
                answer(request)
            },
        )
    }

    private fun record(command: ULong, requestJson: ByteArray): Received {
        val received = Received(command, Json.parseToJsonElement(requestJson.decodeToString()).jsonObject)
        requests.update { it + received }
        return received
    }

    fun admit(runtimeId: String = RUNTIME_ID): Reply =
        Reply.Data(encode(helloResponseCodec, HelloResponse(1, SESSION_ID, GRANT, runtimeId)))

    fun answerAsTheRuntime(request: IncomingRequest): Reply = when (request.command) {
        HELLO_COMMAND -> admit()
        CALL_COMMAND -> Reply.Data(
            when (requests.value.last().type) {
                "heartbeat" -> "{\"type\":\"heartbeat\",\"number\":1}"
                "closeSession" -> "{\"type\":\"closeSession\",\"success\":true,\"sessionId\":\"$SESSION_ID\"}"
                else -> "{\"type\":\"error\",\"message\":\"unexpected request\"}"
            }.encodeToByteArray(),
        )
        CALL_STREAM_COMMAND -> {
            val type = requests.value.last().type
            Reply.Stream(flowOf("first", "second").map { "{\"type\":\"$type\",\"line\":\"$it\"}\n".encodeToByteArray() })
        }
        else -> Reply.Stream(inputLines(request))
    }

    /** One response line for each chunk of the request stream after the request JSON, which is its first chunk. */
    private fun inputLines(request: IncomingRequest): Flow<ByteArray> = flow {
        var received: Received? = null
        requireNotNull(request.body) { "a duplex request has a request stream" }.collect { chunk ->
            val type = received?.type
            if (received == null) {
                received = record(request.command, chunk)
            } else {
                emit("{\"type\":\"$type\",\"input\":\"${chunk.decodeToString()}\"}\n".encodeToByteArray())
            }
        }
    }

    /** Ends the connection from the runtime's side. */
    fun drop() {
        channel?.close()
    }

    suspend fun stop() {
        channel?.close()
        rpc?.close()
    }
}

private suspend fun withEndpoint(
    answer: suspend Endpoint.(IncomingRequest) -> Reply = { answerAsTheRuntime(it) },
    block: suspend CoroutineScope.(Endpoint) -> Unit,
) = coroutineScope {
    val directory = Files.createTempDirectory("qvac-ep")
    val path = directory.resolve("s")
    val server = ServerSocketChannel.open(StandardProtocolFamily.UNIX).bind(UnixDomainSocketAddress.of(path))
    val endpoint = Endpoint(path.toString(), answer)
    val accepting = launch(Dispatchers.IO) {
        val channel = runCatching { server.accept() }.getOrNull() ?: return@launch
        endpoint.serve(channel, this@coroutineScope)
    }
    try {
        withTimeout(20_000) { block(endpoint) }
    } finally {
        server.close()
        accepting.join()
        endpoint.stop()
        directory.toFile().deleteRecursively()
    }
}

private fun SocketChannel.chunks(): Flow<ByteArray> = flow {
    val buffer = ByteBuffer.allocate(64 * 1024)
    while (read(buffer) >= 0) {
        buffer.flip()
        val chunk = ByteArray(buffer.remaining())
        buffer.get(chunk)
        buffer.clear()
        emit(chunk)
    }
}.flowOn(Dispatchers.IO)

private suspend fun SocketChannel.writeAll(bytes: ByteArray) = withContext(Dispatchers.IO) {
    val buffer = ByteBuffer.wrap(bytes)
    while (buffer.hasRemaining()) write(buffer)
}
