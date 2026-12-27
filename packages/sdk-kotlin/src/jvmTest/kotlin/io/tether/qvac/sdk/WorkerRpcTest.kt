package io.tether.qvac.sdk

import io.tether.qvac.sdk.generated.QvacKnownException
import io.tether.qvac.sdk.generated.schema.PluginInvokeStreamRequest
import io.tether.qvac.sdk.generated.schema.RequestDeadline
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put
import to.holepunch.bare.rpc.ConnectionClosedException
import to.holepunch.bare.rpc.Message
import to.holepunch.bare.rpc.Messages
import to.holepunch.bare.stow.host.Ipc
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

class WorkerRpcTest {
    @Test
    fun aReplyForAnotherRequestDoesNotDelayHandshakeEof(): Unit = runBlocking {
        val request = CompletableDeferred<Message.Request>()
        val rpc = WorkerRpc(
            data = flow {
                val wrongId = request.await().id + 1uL
                emit(Messages.encode(Message.Response(wrongId, 0u, "{}".encodeToByteArray(), null)))
            },
            send = { bytes ->
                val message = Messages.decode(bytes).message
                if (message is Message.Request) request.complete(message)
            },
        )
        try {
            withTimeout(5_000) {
                assertFailsWith<ConnectionClosedException> {
                    rpc.handshakeCall(buildJsonObject { put("type", ENDPOINT_HELLO) })
                }
            }
        } finally {
            rpc.close()
        }
    }

    @Test
    fun aHandshakeRefusalSurvivesEofBeforeTheWriteResumes(): Unit = runBlocking {
        val request = CompletableDeferred<Message.Request>()
        val eof = CompletableDeferred<Unit>()
        val refusal = buildJsonObject {
            put("type", "error")
            put("name", "SESSION_TOKEN_REJECTED")
            put("code", 53628)
            put("message", "The session token is unknown, expired or already used")
        }
        val rpc = WorkerRpc(
            data = flow {
                val response = Message.Response(request.await().id, 0u, refusal.toString().encodeToByteArray(), null)
                val frame = Messages.encode(response)
                emit(frame.copyOfRange(0, 3))
                emit(frame.copyOfRange(3, frame.size))
                eof.complete(Unit)
            },
            send = { bytes ->
                request.complete(assertIs<Message.Request>(Messages.decode(bytes).message))
                // Simulate a socket write that resumes after the reader sees EOF.
                withTimeout(5_000) { eof.await() }
                delay(100)
            },
        )
        try {
            val reply = withTimeout(5_000) { rpc.handshakeCall(buildJsonObject { put("type", ENDPOINT_HELLO) }) }
            assertIs<QvacKnownException.ServerSessionTokenRejected>(QvacException.from(reply))
        } finally {
            rpc.close()
        }
    }

    @Test
    fun exchangesJsonWithTheWorker() = runBlocking {
        withWorkerSocket { transport, worker ->
            val workerJob = async(Dispatchers.IO) {
                val request = assertIs<Message.Request>(worker.readMessage())
                worker.write(Message.Response(request.id, 0u, "{\"type\":\"heartbeat\",\"number\":7}".encodeToByteArray(), null))
            }

            val response = transport.call(buildJsonObject { put("type", "heartbeat") })

            assertEquals("heartbeat", response["type"]?.jsonPrimitive?.content)
            workerJob.await()
        }
    }

    @Test
    fun cancellingACallCancelsTheRequestOnTheWorker() = runBlocking {
        withWorkerSocket { transport, worker ->
            val request = CompletableDeferred<Message.Request>()
            val workerJob = async(Dispatchers.IO) {
                request.complete(assertIs<Message.Request>(worker.readMessage()))
                assertIs<Message.Cancel>(worker.readMessage())
            }

            val call = launch { transport.call(buildJsonObject { put("type", "heartbeat") }) }
            withTimeout(5_000) {
                request.await()
                call.cancelAndJoin()
                assertEquals(request.await().id, workerJob.await().id)
            }
        }
    }

    @Test
    fun aStreamCollectionStoppedEarlyCancelsTheRequestOnTheWorker() = runBlocking {
        withWorkerSocket { transport, worker ->
            val workerJob = async(Dispatchers.IO) {
                val request = assertIs<Message.Request>(worker.readMessage())
                assertEquals(STREAM_RESPONSE or STREAM_OPEN, assertIs<Message.Stream>(worker.readMessage()).flags)
                worker.write(Message.Response(request.id, STREAM_OPEN, null, null))
                worker.write(Message.Stream(request.id, STREAM_RESPONSE or STREAM_DATA, "{\"type\":\"tick\"}\n".encodeToByteArray(), null))
                assertEquals(request.id, assertIs<Message.Cancel>(worker.readMessage()).id)
            }

            val first = withTimeout(5_000) { transport.stream(buildJsonObject { put("type", "loggingStream") }).first() }

            assertEquals("tick", first["type"]?.jsonPrimitive?.content)
            withTimeout(5_000) { workerJob.await() }
        }
    }

    @Test
    fun aDeadlineTravelsOnTheRequestAndItsExpiryFailsTheStreamWithATypedError() = runBlocking {
        withWorkerSocket { transport, worker ->
            val sent = CompletableDeferred<JsonObject>()
            val workerJob = async(Dispatchers.IO) {
                val request = assertIs<Message.Request>(worker.readMessage())
                sent.complete(Json.parseToJsonElement(requireNotNull(request.data).decodeToString()).jsonObject)
                worker.readMessage()
                worker.write(Message.Response(request.id, STREAM_OPEN, null, null))
                worker.write(Message.Stream(request.id, STREAM_RESPONSE or STREAM_DATA, STALLED_CHUNK.encodeToByteArray(), null))
                worker.write(Message.Stream(request.id, STREAM_RESPONSE or STREAM_DATA, IDLE_DEADLINE_ERROR.encodeToByteArray(), null))
                worker.write(Message.Stream(request.id, STREAM_RESPONSE or STREAM_END, null, null))
            }

            val chunks = mutableListOf<String>()
            val error = withTimeout(5_000) {
                assertFailsWith<QvacKnownException.ServerDeadlineExceeded> {
                    QvacClient(transport).pluginInvokeStream(
                        PluginInvokeStreamRequest(
                            modelId = "stall-model",
                            handler = "stall",
                            params = buildJsonObject {},
                            requestId = "stalled",
                            deadline = RequestDeadline(idleMs = 300),
                        ),
                    ).collect { chunks += it.result.toString() }
                }
            }

            assertEquals(300, sent.await()["deadline"]?.jsonObject?.get("idleMs")?.jsonPrimitive?.long)
            assertEquals(listOf("{\"n\":1}"), chunks)
            assertEquals(52425, error.code)
            val fields = requireNotNull(error.payload["typedFields"]).jsonObject
            assertEquals("idle", fields["boundary"]?.jsonPrimitive?.content)
            assertEquals(300, fields["timeoutMs"]?.jsonPrimitive?.long)
            assertEquals("stalled", fields["requestId"]?.jsonPrimitive?.content)
            workerJob.await()
        }
    }

    @Test
    fun duplexSendsThePayloadThenTheInputThenEndsTheRequestStream() = runBlocking {
        withWorkerSocket { transport, worker ->
            val workerJob = async(Dispatchers.IO) {
                val request = assertIs<Message.Request>(worker.readMessage())
                assertEquals(STREAM_OPEN, request.stream)
                assertNull(request.data)
                assertEquals(STREAM_RESPONSE or STREAM_OPEN, assertIs<Message.Stream>(worker.readMessage()).flags)
                worker.write(Message.Stream(request.id, STREAM_REQUEST or STREAM_OPEN, null, null))

                assertContentEquals("{\"type\":\"duplex\"}".encodeToByteArray(), worker.readRequestData())
                assertContentEquals("input".encodeToByteArray(), worker.readRequestData())
                assertEquals(STREAM_REQUEST or STREAM_END, assertIs<Message.Stream>(worker.readMessage()).flags)

                worker.write(Message.Response(request.id, STREAM_OPEN, null, null))
                worker.write(Message.Stream(request.id, STREAM_RESPONSE or STREAM_DATA, "{\"type\":\"output\"}\n".encodeToByteArray(), null))
                worker.write(Message.Stream(request.id, STREAM_RESPONSE or STREAM_END, null, null))
            }

            val output = transport.duplex(
                buildJsonObject { put("type", "duplex") },
                flowOf("input".encodeToByteArray()),
            ).toList()

            assertEquals("output", output.single()["type"]?.jsonPrimitive?.content)
            workerJob.await()
        }
    }

    @Test
    fun cancellingADuplexCollectionEndsTheRequestStream() = runBlocking {
        withWorkerSocket { transport, worker ->
            val workerJob = async(Dispatchers.IO) {
                val request = assertIs<Message.Request>(worker.readMessage())
                worker.readMessage()
                worker.write(Message.Stream(request.id, STREAM_REQUEST or STREAM_OPEN, null, null))
                worker.readRequestData()
                worker.write(Message.Response(request.id, STREAM_OPEN, null, null))
                worker.write(Message.Stream(request.id, STREAM_RESPONSE or STREAM_DATA, "{\"type\":\"partial\"}\n".encodeToByteArray(), null))

                // The input never ends on its own: the client must end it once
                // the collector stops, so the worker's duplex session can finish.
                assertEquals(STREAM_REQUEST or STREAM_END, assertIs<Message.Stream>(worker.readMessage()).flags)
                worker.write(Message.Stream(request.id, STREAM_RESPONSE or STREAM_END, null, null))
            }

            val first = CompletableDeferred<String>()
            val collector = launch {
                transport.duplex(buildJsonObject { put("type", "duplex") }, flow { awaitCancellation() })
                    .collect { first.complete(it["type"]?.jsonPrimitive?.content.orEmpty()) }
            }
            withTimeout(5_000) {
                assertEquals("partial", first.await())
                collector.cancelAndJoin()
                workerJob.await()
            }
        }
    }

    @Test
    fun closingTheTransportFailsAnInFlightDuplexCollection() = runBlocking {
        withWorkerSocket { transport, worker ->
            val workerJob = async(Dispatchers.IO) {
                val request = assertIs<Message.Request>(worker.readMessage())
                worker.readMessage()
                worker.write(Message.Stream(request.id, STREAM_REQUEST or STREAM_OPEN, null, null))
                worker.readRequestData()
                worker.write(Message.Response(request.id, STREAM_OPEN, null, null))
                worker.write(Message.Stream(request.id, STREAM_RESPONSE or STREAM_DATA, "{\"type\":\"partial\"}\n".encodeToByteArray(), null))
            }

            val first = CompletableDeferred<Unit>()
            val failure = async {
                runCatching {
                    transport.duplex(buildJsonObject { put("type", "duplex") }, flow { awaitCancellation() })
                        .collect { first.complete(Unit) }
                }.exceptionOrNull()
            }
            withTimeout(5_000) {
                first.await()
                workerJob.await()
                launch(Dispatchers.IO) { runCatching { worker.exitOnTerminate() } }
                transport.close()
                // The failure reaches the collector, not the thread's uncaught handler.
                assertIs<ConnectionClosedException>(failure.await())
            }
        }
    }

    @Test
    fun anOversizedReplyFailsOnlyThatCall() = runBlocking {
        withWorkerSocket(RpcLimits(maxFrameBytes = TEST_FRAME_CAP)) { transport, worker ->
            val workerJob = async(Dispatchers.IO) {
                val request = assertIs<Message.Request>(worker.readMessage())
                worker.write(Message.Response(request.id, 0u, ByteArray(TEST_FRAME_CAP), null))
                val next = assertIs<Message.Request>(worker.readMessage())
                worker.write(Message.Response(next.id, 0u, "{\"type\":\"heartbeat\"}".encodeToByteArray(), null))
            }

            withTimeout(20_000) {
                val failure = assertFailsWith<QvacWorkerProtocolException> {
                    transport.call(buildJsonObject { put("type", "big") })
                }
                assertTrue(failure.message.orEmpty().contains("exceeds the cap"), failure.message)
                assertEquals("heartbeat", transport.call(buildJsonObject { put("type", "heartbeat") })["type"]?.jsonPrimitive?.content)
                workerJob.await()
            }
        }
    }

    @Test
    fun aRaisedFrameLimitAcceptsALargerReply() = runBlocking {
        withWorkerSocket(RpcLimits(maxFrameBytes = 4 * TEST_FRAME_CAP)) { transport, worker ->
            val reply = "{\"pad\":\"${"x".repeat(TEST_FRAME_CAP)}\"}".encodeToByteArray()
            val workerJob = async(Dispatchers.IO) {
                val request = assertIs<Message.Request>(worker.readMessage())
                worker.write(Message.Response(request.id, 0u, reply, null))
            }

            withTimeout(20_000) {
                assertEquals(TEST_FRAME_CAP, transport.call(buildJsonObject { put("type", "big") })["pad"]?.jsonPrimitive?.content?.length)
                workerJob.await()
            }
        }
    }

    @Test
    fun anOversizedStreamChunkFailsOnlyThatCollection() = runBlocking {
        withWorkerSocket(RpcLimits(maxFrameBytes = TEST_FRAME_CAP)) { transport, worker ->
            val workerJob = async(Dispatchers.IO) {
                val request = assertIs<Message.Request>(worker.readMessage())
                worker.readMessage()
                worker.write(Message.Response(request.id, STREAM_OPEN, null, null))
                worker.write(Message.Stream(request.id, STREAM_RESPONSE or STREAM_DATA, ByteArray(TEST_FRAME_CAP), null))
                worker.write(Message.Stream(request.id, STREAM_RESPONSE or STREAM_END, null, null))
                val next = assertIs<Message.Request>(worker.readMessage())
                worker.write(Message.Response(next.id, 0u, "{\"type\":\"heartbeat\"}".encodeToByteArray(), null))
            }

            withTimeout(20_000) {
                assertFailsWith<QvacWorkerProtocolException> {
                    transport.stream(buildJsonObject { put("type", "big") }).collect()
                }
                assertEquals("heartbeat", transport.call(buildJsonObject { put("type", "heartbeat") })["type"]?.jsonPrimitive?.content)
                workerJob.await()
            }
        }
    }

    @Test
    fun duplexRepliesPauseTheWorkerUntilTheCollectorCatchesUp() = runBlocking {
        withWorkerSocket { transport, worker ->
            val pauseSeen = CompletableDeferred<Unit>()
            val workerJob = async(Dispatchers.IO) {
                val request = assertIs<Message.Request>(worker.readMessage())
                worker.readMessage()
                worker.write(Message.Stream(request.id, STREAM_REQUEST or STREAM_OPEN, null, null))
                worker.readRequestData()
                assertEquals(STREAM_REQUEST or STREAM_END, assertIs<Message.Stream>(worker.readMessage()).flags)
                worker.replyPastThePauseMark(request.id, pauseSeen)
            }

            var count = 0
            withTimeout(5_000) {
                transport.duplex(buildJsonObject { put("type", "duplex") }, flowOf())
                    .collect { if (count++ == 0) pauseSeen.await() }
                workerJob.await()
            }
            assertEquals(LINES_PAST_THE_PAUSE_MARK, count)
        }
    }

    @Test
    fun streamRepliesPauseTheWorkerUntilTheCollectorCatchesUp() = runBlocking {
        withWorkerSocket { transport, worker ->
            val pauseSeen = CompletableDeferred<Unit>()
            val workerJob = async(Dispatchers.IO) {
                val request = assertIs<Message.Request>(worker.readMessage())
                worker.readMessage()
                worker.replyPastThePauseMark(request.id, pauseSeen)
            }

            var count = 0
            withTimeout(5_000) {
                transport.stream(buildJsonObject { put("type", "stream") })
                    .collect { if (count++ == 0) pauseSeen.await() }
                workerJob.await()
            }
            assertEquals(LINES_PAST_THE_PAUSE_MARK, count)
        }
    }
}

private const val STALLED_CHUNK = "{\"type\":\"pluginInvokeStream\",\"result\":{\"n\":1},\"done\":false}\n"

/** The envelope the worker writes when a stream's idle deadline passes. */
private const val IDLE_DEADLINE_ERROR =
    "{\"type\":\"error\",\"name\":\"DEADLINE_EXCEEDED\",\"code\":52425," +
        "\"message\":\"Request \\\"stalled\\\" exceeded its idle deadline of 300ms\"," +
        "\"typedFields\":{\"requestId\":\"stalled\",\"boundary\":\"idle\",\"timeoutMs\":300,\"modelId\":\"stall-model\"}}\n"

private const val STREAM_OPEN = 0x1uL
private const val STREAM_PAUSE = 0x4uL
private const val STREAM_RESUME = 0x8uL
private const val STREAM_DATA = 0x10uL
private const val STREAM_END = 0x20uL
private const val STREAM_REQUEST = 0x100uL
private const val STREAM_RESPONSE = 0x200uL

private suspend fun withWorkerSocket(
    limits: RpcLimits = RpcLimits(),
    block: suspend CoroutineScope.(SocketTransport, Socket) -> Unit,
) = coroutineScope {
    val server = ServerSocket(0, 1, InetAddress.getLoopbackAddress())
    val worker = Socket(InetAddress.getLoopbackAddress(), server.localPort)
    val host = withContext(Dispatchers.IO) { server.accept() }
    worker.writeFrame(STOW_CONTROL, "{\"type\":\"ready\"}".encodeToByteArray())
    val transport = SocketTransport.attach(host, limits)
    try {
        block(transport, worker)
    } finally {
        val exiting = launch(Dispatchers.IO) { runCatching { worker.exitOnTerminate() } }
        transport.close()
        exiting.join()
        worker.close()
        server.close()
    }
}

private const val STOW_CONTROL = 0
private const val STOW_USER = 1

/** The next bare-stow frame the host sent, its tag first, or null once the host ends the connection. */
private fun Socket.readFrame(): ByteArray? {
    val input = getInputStream()
    val prefix = input.readNBytes(4)
    if (prefix.size < 4) return null
    val length = (prefix[0].toInt() and 0xff) or
        ((prefix[1].toInt() and 0xff) shl 8) or
        ((prefix[2].toInt() and 0xff) shl 16) or
        ((prefix[3].toInt() and 0xff) shl 24)
    return input.readNBytes(length)
}

/**
 * The next bare-rpc message the host sent, unwrapped from its bare-stow user
 * frame. Control frames, such as the host's `configure`, are skipped.
 */
private fun Socket.readMessage(): Message {
    while (true) {
        val body = requireNotNull(readFrame())
        if (body[0].toInt() == STOW_CONTROL) continue
        assertEquals(STOW_USER, body[0].toInt())
        return Messages.decode(body.copyOfRange(1, body.size)).message
    }
}

/** Answers the host's `terminate` as bare-stow's runtime does: an `exit` frame, then the end of the connection. */
private fun Socket.exitOnTerminate() {
    while (true) {
        val body = readFrame() ?: return
        if (body[0].toInt() == STOW_CONTROL && body.decodeToString(1, body.size).contains("\"terminate\"")) {
            writeFrame(STOW_CONTROL, "{\"type\":\"exit\",\"code\":0}".encodeToByteArray())
            close()
            return
        }
    }
}

private fun Socket.writeFrame(tag: Int, payload: ByteArray) {
    val length = payload.size + 1
    val header = byteArrayOf(
        length.toByte(),
        (length ushr 8).toByte(),
        (length ushr 16).toByte(),
        (length ushr 24).toByte(),
        tag.toByte(),
    )
    getOutputStream().write(header + payload)
    getOutputStream().flush()
}

private fun Socket.readRequestData(): ByteArray? {
    val chunk = assertIs<Message.Stream>(readMessage())
    assertEquals(STREAM_REQUEST or STREAM_DATA, chunk.flags)
    return chunk.data
}

private fun Socket.write(message: Message) = writeFrame(STOW_USER, Messages.encode(message))

/** 20 lines of 2 KiB: well past the library's 16 KiB pause mark while the collector holds the first. */
private const val LINES_PAST_THE_PAUSE_MARK = 20

/** A payload of exactly this many bytes fills a frame cap of the same size; the prefix and header push it over. */
private const val TEST_FRAME_CAP = 64 * 1024

/** bare-rpc over bare-stow's host side of a socket, as the BareKit transports run it over a worklet. */
private class SocketTransport(private val socket: Socket, private val ipc: Ipc, limits: RpcLimits) : QvacTransport {
    private val rpc = WorkerRpc(data = ipc.data, send = ipc::write, limits = limits)

    override suspend fun call(payload: JsonObject): JsonObject = rpc.call(payload)

    override fun stream(payload: JsonObject): Flow<JsonObject> = rpc.stream(payload)

    override fun duplex(payload: JsonObject, input: Flow<ByteArray>): Flow<JsonObject> = rpc.duplex(payload, input)

    override suspend fun close() {
        rpc.close()
        withTimeoutOrNull(SHUTDOWN_TIMEOUT_MS) { runCatching { ipc.terminate() } }
        withContext(Dispatchers.IO) { socket.close() }
    }

    companion object {
        suspend fun attach(socket: Socket, limits: RpcLimits): SocketTransport {
            val ipc = Ipc(data = socket.chunks(), write = socket::writeAll, kill = { socket.close() })
            ipc.ready()
            return SocketTransport(socket, ipc, limits)
        }

        private const val SHUTDOWN_TIMEOUT_MS = 10_000L
    }
}

private fun Socket.chunks(): Flow<ByteArray> = flow {
    val input = getInputStream()
    val buffer = ByteArray(64 * 1024)
    while (true) {
        val count = input.read(buffer)
        if (count < 0) break
        emit(buffer.copyOf(count))
    }
}.flowOn(Dispatchers.IO)

private suspend fun Socket.writeAll(bytes: ByteArray) = withContext(Dispatchers.IO) {
    getOutputStream().write(bytes)
    getOutputStream().flush()
}

private suspend fun Socket.replyPastThePauseMark(id: ULong, pauseSeen: CompletableDeferred<Unit>) {
    val line = "{\"pad\":\"${"x".repeat(2048)}\"}\n".encodeToByteArray()
    write(Message.Response(id, STREAM_OPEN, null, null))
    repeat(LINES_PAST_THE_PAUSE_MARK) { write(Message.Stream(id, STREAM_RESPONSE or STREAM_DATA, line, null)) }
    assertEquals(STREAM_RESPONSE or STREAM_PAUSE, assertIs<Message.Stream>(readMessage()).flags)
    pauseSeen.complete(Unit)
    assertEquals(STREAM_RESPONSE or STREAM_RESUME, assertIs<Message.Stream>(readMessage()).flags)
    write(Message.Stream(id, STREAM_RESPONSE or STREAM_END, null, null))
}
