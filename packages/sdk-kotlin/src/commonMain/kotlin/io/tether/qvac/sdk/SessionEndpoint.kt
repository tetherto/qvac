package io.tether.qvac.sdk

import io.tether.qvac.sdk.generated.QvacKnownException
import kotlin.concurrent.Volatile
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.onCompletion
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * Opens the session a runtime owner minted [descriptor] for, on that owner's
 * runtime, without starting a worker in this process. [descriptor] is the
 * `descriptor` of the owner's `mintSessionToken` response. The handle has the
 * methods of a [QvacClient.openSession] handle and the grant the owner chose;
 * the runtime refuses the operations only the owner may call.
 *
 * The token never crosses the connection: the runtime proves that it holds
 * it, and this side sends its own proof only after checking the runtime's.
 *
 * The session ends with [QvacSession.close], which ends the connection, or
 * when the runtime goes away. A call in flight when the connection ends throws
 * [QvacKnownException.ServerEndpointConnectionLost]; a later call throws
 * [QvacSessionClosedException] with reason `disconnected`. A descriptor works
 * once, so connecting again needs a new one from the owner.
 *
 * The runtime listens on a Unix domain socket, or a named pipe on Windows. A
 * desktop JVM needs JDK 16 or newer for the Unix domain socket. A runtime on
 * Android accepts no session connections, since only the app that owns it can
 * reach it; the app uses [QvacClient.openSession] for a limited handle.
 *
 * @param client label of this program in the runtime's logs.
 * @param timeout the time connecting and the handshake may take together.
 * @throws QvacKnownException.ServerEndpointProtocolIncompatible when the text
 *   is not a descriptor this SDK understands, before any socket is opened, or
 *   when the runtime does not speak this protocol version.
 * @throws QvacKnownException.ServerSessionTokenRejected when the token is
 *   unknown, expired or already used.
 * @throws QvacKnownException.ServerEndpointConnectFailed when nothing accepts
 *   connections at the address or the connection closes during the handshake
 *   (`unreachable`), connecting takes longer than [timeout] (`timeout`), the
 *   runtime holds its maximum number of caller connections (`capacity`), or
 *   the process at the address does not prove that it holds the token
 *   (`wrong-runtime`); see its `reason`. `timeout` and `capacity` are
 *   recoverable: the token is still unused.
 * @throws UnsupportedOperationException on a JVM older than 16, and on Android.
 */
suspend fun connectSession(
    descriptor: String,
    client: String? = null,
    timeout: Duration = 5.seconds,
): QvacSession {
    val parsed = parseSessionDescriptor(descriptor)
    val (connection, admitted) = EndpointConnection.connect(parsed, client, timeout)
    // The runtime opened the session before it answered `__endpointProve`, so no call waits.
    val transport = SessionTransport(connection, admitted.sessionId, CompletableDeferred(Unit))
    // After the handle's own close this keeps the reason `closed`: the first reason is kept.
    connection.lost.invokeOnCompletion { transport.markEnded("disconnected") }
    return QvacSession(
        sessionId = admitted.sessionId,
        name = null,
        grant = admitted.grant,
        runtimeId = connection.runtimeId,
        transport = transport,
        json = defaultClientJson,
        untrack = {},
        // The runtime closes the session when its connection ends.
        closeOnRuntime = { connection.close() },
    )
}

/**
 * How long [QvacSession.close] of a session from [connectSession] waits for the
 * runtime to end its side of the connection before it closes the socket itself.
 */
internal val ENDPOINT_CLOSE_TIMEOUT: Duration = 2.seconds

/** A connected byte stream to the socket a runtime listens on. */
internal interface EndpointSocket {
    /** The bytes received. It ends or fails when the connection does. */
    val data: Flow<ByteArray>

    suspend fun write(bytes: ByteArray)

    /**
     * Ends this side's sending and keeps receiving; the runtime then ends the
     * connection. Returns false when the socket cannot end one side only.
     */
    fun endOutput(): Boolean

    /** Ends the connection, which ends a read or write in progress. */
    fun close()
}

/**
 * Opens the socket at [address]: the path of a Unix domain socket, or of a
 * named pipe on Windows.
 *
 * @throws UnsupportedOperationException when this platform cannot open it.
 */
internal expect suspend fun openEndpointSocket(address: String): EndpointSocket

/**
 * One caller connection to a runtime. After its handshake every request on it
 * runs as the session the runtime opened for the token.
 */
internal class EndpointConnection private constructor(
    private val socket: EndpointSocket,
) : QvacTransport {
    private val ended = MutableStateFlow(false)
    private val lostSignal = CompletableDeferred<Unit>()

    override val lost: Deferred<Unit> get() = lostSignal

    // Set by the handshake; it names the session in the connection-lost error.
    @Volatile
    private var sessionId = ""

    /** The runtime that proved it holds the token. */
    @Volatile
    var runtimeId = ""
        private set

    private val rpc = WorkerRpc(
        // The runtime never ends only its sending side, so the end of its data
        // is the end of the connection. It is seen before the library fails the
        // calls in flight, so they report the lost connection.
        data = socket.data.onCompletion { end() },
        send = { bytes ->
            try {
                socket.write(bytes)
            } catch (error: Throwable) {
                if (error !is CancellationException) end()
                throw error
            }
        },
    )

    private fun end() {
        if (!ended.compareAndSet(expect = false, update = true)) return
        runCatching { socket.close() }
        lostSignal.complete(Unit)
    }

    private fun lostError(): QvacException? = if (ended.value) connectionLost(sessionId) else null

    private suspend fun <T> handshakeCall(request: JsonObject, expectedType: String, reply: KSerializer<T>): T {
        val response = try {
            rpc.handshakeCall(request)
        } catch (error: CancellationException) {
            throw error
        } catch (_: Throwable) {
            throw connectFailed("unreachable", "the connection ended before the runtime answered $expectedType")
        }
        val type = response["type"]?.jsonPrimitive?.contentOrNull
        // The runtime answers a refusal with an error response, then ends the
        // connection; SESSION_TOKEN_REJECTED, ENDPOINT_PROTOCOL_INCOMPATIBLE and
        // ENDPOINT_CONNECT_FAILED (reason `capacity`) arrive as their generated types.
        if (type == "error") throw QvacException.from(response)
        if (type != expectedType) {
            throw QvacWorkerProtocolException("the runtime answered $expectedType with \"$type\"")
        }
        return try {
            endpointJson.decodeFromJsonElement(reply, response)
        } catch (_: Exception) {
            throw QvacWorkerProtocolException("the runtime's answer to $expectedType could not be read")
        }
    }

    /**
     * Checks that the process at the other end holds the descriptor's token,
     * proves the same to it, and returns the session the runtime opened.
     */
    private suspend fun admit(descriptor: SessionDescriptor, client: String?): EndpointProveResponse {
        val keys = deriveTokenKeys(requireNotNull(fromHex(descriptor.token)))
        val callerNonce = toHex(secureRandomBytes(NONCE_BYTES))
        val hello = EndpointHelloRequest(client = client, tokenId = toHex(keys.tokenId), nonce = callerNonce)
        val answer = handshakeCall(
            endpointJson.encodeToJsonElement(EndpointHelloRequest.serializer(), hello).jsonObject,
            ENDPOINT_HELLO,
            EndpointHelloResponse.serializer(),
        )
        val runtimeProof = computeProof(keys.key, PROOF_ROLE_RUNTIME, descriptor.address, callerNonce, answer.nonce)
        // A process that does not hold the token gets no proof from this side.
        if (!equalText(answer.proof, runtimeProof)) {
            throw connectFailed("wrong-runtime", "the process at the address did not prove that it holds the token")
        }
        runtimeId = answer.runtimeId
        val proof = computeProof(keys.key, PROOF_ROLE_CALLER, descriptor.address, callerNonce, answer.nonce)
        val admitted = handshakeCall(
            endpointJson.encodeToJsonElement(EndpointProveRequest.serializer(), EndpointProveRequest(proof = proof)).jsonObject,
            ENDPOINT_PROVE,
            EndpointProveResponse.serializer(),
        )
        sessionId = admitted.sessionId
        return admitted
    }

    override suspend fun call(payload: JsonObject): JsonObject {
        lostError()?.let { throw it }
        return try {
            rpc.call(payload)
        } catch (error: CancellationException) {
            throw error
        } catch (error: Throwable) {
            throw lostError() ?: error
        }
    }

    override fun stream(payload: JsonObject): Flow<JsonObject> = untilLost(rpc.stream(payload))

    override fun duplex(payload: JsonObject, input: Flow<ByteArray>): Flow<JsonObject> =
        untilLost(rpc.duplex(payload, input))

    private fun untilLost(replies: Flow<JsonObject>): Flow<JsonObject> = flow {
        lostError()?.let { throw it }
        emitAll(replies.catch { throw lostError() ?: it })
    }

    /**
     * Ends the connection and returns once the runtime has ended its side too.
     * The runtime closes the session and frees the connection's slot as it
     * ends the connection, so a connect made right after finds the slot free.
     */
    override suspend fun close() {
        if (!ended.value && runCatching { socket.endOutput() }.getOrDefault(false)) {
            // A runtime that never ends its side would hold close() forever.
            withTimeoutOrNull(ENDPOINT_CLOSE_TIMEOUT) { lostSignal.await() }
        }
        abort()
    }

    /** Ends the connection without waiting for the runtime. */
    suspend fun abort() {
        end()
        rpc.close()
    }

    companion object {
        /**
         * Opens the socket, completes the handshake and returns the connection
         * with the session the runtime opened. On any failure the socket is
         * closed.
         */
        suspend fun connect(
            descriptor: SessionDescriptor,
            client: String?,
            timeout: Duration,
        ): Pair<EndpointConnection, EndpointProveResponse> {
            var connection: EndpointConnection? = null
            try {
                return withTimeoutOrNull(timeout) {
                    val socket = try {
                        openEndpointSocket(descriptor.address)
                    } catch (error: CancellationException) {
                        throw error
                    } catch (error: UnsupportedOperationException) {
                        throw error
                    } catch (_: Throwable) {
                        throw connectFailed("unreachable", "nothing accepts connections at ${descriptor.address}")
                    }
                    val opened = EndpointConnection(socket).also { connection = it }
                    opened to opened.admit(descriptor, client)
                } ?: throw connectFailed("timeout", "no session within ${timeout.inWholeMilliseconds} ms")
            } catch (error: Throwable) {
                withContext(NonCancellable) { connection?.abort() }
                throw error
            }
        }
    }
}
