package io.tether.qvac.sdk

import io.tether.qvac.sdk.generated.ErrorCodes
import io.tether.qvac.sdk.generated.QvacKnownException
import io.tether.qvac.sdk.generated.schema.CloseSessionRequest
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
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import to.holepunch.bare.rpc.RemoteException
import to.holepunch.compactEncoding.decode
import to.holepunch.compactEncoding.encode

/**
 * Connects to a runtime that another process owns and returns the session its
 * owner minted [descriptor] for: the `descriptor` of a `mintSessionToken`
 * response. The handle has the methods of a session from
 * [QvacClient.openSession]. Its calls go to that runtime and are limited to the
 * grant the owner chose; the runtime, not this process, decides which session
 * the connection runs as. No worker is started in this process.
 *
 * A descriptor works once. When the connection ends without [QvacSession.close],
 * calls in flight and later calls throw
 * [QvacKnownException.ServerEndpointConnectionLost]; connecting again needs a
 * new descriptor from the runtime owner. The descriptor holds a token: pass it
 * between processes on a channel only the caller reads, such as its standard
 * input.
 *
 * The runtime listens on a Unix domain socket, or on a named pipe on Windows.
 * A desktop JVM needs JDK 16 or newer for the Unix domain socket.
 *
 * @param timeout the time connecting and being admitted by the runtime may
 *   take together.
 * @param client label of this process in the runtime's logs.
 * @param rpcLimits wire limits of the connection, as for a worker host.
 * @throws QvacKnownException.ServerEndpointProtocolIncompatible when the text
 *   is not a descriptor this SDK version understands, before any socket is
 *   opened, or when the runtime does not speak this protocol version.
 * @throws QvacKnownException.ServerSessionTokenRejected when the token was
 *   already used, has expired, or belongs to a runtime that has closed.
 * @throws QvacKnownException.ServerEndpointConnectFailed when the runtime
 *   cannot be reached, does not answer in time, or a different runtime answers.
 */
suspend fun connectSession(
    descriptor: String,
    timeout: Duration = 5.seconds,
    client: String = "",
    rpcLimits: RpcLimits = RpcLimits(),
): QvacSession {
    val parsed = parseSessionDescriptor(descriptor)
    val (connection, admitted) = EndpointConnection.connect(parsed, timeout, client, rpcLimits)
    // The runtime opened the session before it answered, so no call waits.
    val transport = SessionTransport(connection, admitted.sessionId, CompletableDeferred(Unit))
    // A close of the handle has ended the session by now, and the first end is kept.
    connection.lost.invokeOnCompletion { transport.markEnded("crashed", connection.lostError()) }
    val json = defaultJson
    return QvacSession(
        sessionId = admitted.sessionId,
        name = null,
        grant = admitted.grant,
        transport = transport,
        json = json,
        untrack = {},
        closeOnRuntime = {
            try {
                val request = json.encodeToJsonElement(CloseSessionRequest(sessionId = admitted.sessionId))
                checkResponse(connection.call(request.jsonObject))
            } catch (_: QvacKnownException.ServerEndpointConnectionLost) {
                // The runtime ends the connection once it has closed the session,
                // and it closes the session of a connection that ends. The end of
                // the connection can be read before the reply, and the session is
                // closed in both orders.
            } finally {
                connection.close()
            }
        },
    )
}

/**
 * Why the connection ended: `runtime-lost` when the runtime or its connection
 * went away, `session-closed` for a call in flight when the handle was closed.
 */
val QvacKnownException.ServerEndpointConnectionLost.reason: String
    get() = typedField("reason")?.contentOrNull ?: RUNTIME_LOST

/** Whether the descriptor can never be used again, so that the caller needs a new one from the runtime owner. */
val QvacKnownException.ServerEndpointConnectionLost.terminal: Boolean
    get() = typedField("terminal")?.booleanOrNull ?: true

private fun QvacException.typedField(name: String): JsonPrimitive? =
    (payload["typedFields"] as? JsonObject)?.get(name) as? JsonPrimitive

/** A connected byte stream to the session endpoint of a runtime. */
internal interface EndpointSocket {
    /** The bytes received. It ends or fails when the connection does. */
    val data: Flow<ByteArray>

    suspend fun write(bytes: ByteArray)

    /** Ends the connection, which fails a read or write in progress. */
    fun close()
}

/** Opens the socket at [address]: the path of a Unix domain socket, or of a named pipe on Windows. */
internal expect suspend fun openEndpointSocket(address: String): EndpointSocket

/**
 * One connection to a runtime's session endpoint, after its `hello`. Every
 * request on it runs as the session the runtime opened for the token.
 */
internal class EndpointConnection private constructor(
    private val socket: EndpointSocket,
    limits: RpcLimits,
) : QvacTransport {
    // Why the connection ended, or null while it is open. The first reason is kept.
    private val ended = MutableStateFlow<String?>(null)
    private val lostSignal = CompletableDeferred<Unit>()

    override val lost: Deferred<Unit> get() = lostSignal

    private val rpc = WorkerRpc(
        // The runtime never ends only its sending side, so the end of its data
        // is the end of the connection.
        data = socket.data.onCompletion { end(RUNTIME_LOST) },
        send = { bytes ->
            try {
                socket.write(bytes)
            } catch (error: Throwable) {
                if (error !is CancellationException) end(RUNTIME_LOST)
                throw error
            }
        },
        limits = limits,
        commands = REQUEST_COMMANDS,
    )

    private fun end(reason: String) {
        if (!ended.compareAndSet(null, reason)) return
        runCatching { socket.close() }
        lostSignal.complete(Unit)
    }

    /** The error calls fail with once the connection ended, or null while it is open. */
    fun lostError(): QvacException? = ended.value?.let(::connectionLost)

    private suspend fun hello(token: ByteArray, client: String): HelloResponse {
        val request = encode(helloRequestCodec, HelloRequest(ENDPOINT_PROTOCOL_VERSION, token, client))
        val reply = try {
            rpc.request(HELLO_COMMAND, request)
        } catch (error: CancellationException) {
            throw error
        } catch (error: RemoteException) {
            throw if (error.code == SESSION_TOKEN_REJECTED) {
                tokenRejected()
            } else if (error.code == ENDPOINT_PROTOCOL_INCOMPATIBLE) {
                protocolIncompatible(ENDPOINT_PROTOCOL_VERSION.toString())
            } else {
                connectFailed(error.message.orEmpty())
            }
        } catch (error: Throwable) {
            throw connectFailed(error.message ?: "the connection ended before the runtime answered")
        }
        return try {
            decode(helloResponseCodec, reply)
        } catch (_: Exception) {
            throw connectFailed("the runtime's answer could not be read")
        }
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

    // A call in flight when the connection ends fails with the library's
    // connection error; the caller gets the reason the connection ended instead.
    private fun untilLost(replies: Flow<JsonObject>): Flow<JsonObject> = flow {
        lostError()?.let { throw it }
        emitAll(replies.catch { throw lostError() ?: it })
    }

    /** Ends the connection. The runtime closes the session when it sees that. */
    override suspend fun close() {
        end(SESSION_CLOSED)
        rpc.close()
    }

    companion object {
        /**
         * Opens the socket, sends `hello` with the descriptor's token and returns
         * the connection with the session the runtime opened for it. On any
         * failure the socket is closed.
         */
        suspend fun connect(
            descriptor: SessionDescriptor,
            timeout: Duration,
            client: String,
            limits: RpcLimits,
        ): Pair<EndpointConnection, HelloResponse> {
            var connection: EndpointConnection? = null
            try {
                return withTimeoutOrNull(timeout) {
                    val socket = try {
                        openEndpointSocket(descriptor.address)
                    } catch (error: CancellationException) {
                        throw error
                    } catch (error: Throwable) {
                        throw connectFailed(error.message ?: error.toString())
                    }
                    val opened = EndpointConnection(socket, limits).also { connection = it }
                    val admitted = opened.hello(descriptor.token, client)
                    if (admitted.runtimeId != descriptor.runtimeId) {
                        throw connectFailed("a different runtime answered at this address")
                    }
                    opened to admitted
                } ?: throw connectFailed("no answer within ${timeout.inWholeMilliseconds} ms")
            } catch (error: Throwable) {
                withContext(NonCancellable) { connection?.close() }
                throw error
            }
        }
    }
}

// The command ids packages/inference declares after `hello` in
// src/endpoint/spec/hrpc/hrpc.json: `call`, `call-stream` and `call-duplex`.
// The command names how the answer is framed and is part of the endpoint's
// contract: the runtime refuses any other command, and a request whose framing
// is not the one its command names.
private val REQUEST_COMMANDS = RequestCommands(reply = 1u, stream = 2u, duplex = 3u)

private const val RUNTIME_LOST = "runtime-lost"
private const val SESSION_CLOSED = "session-closed"

private const val SESSION_TOKEN_REJECTED = "SESSION_TOKEN_REJECTED"
private const val ENDPOINT_PROTOCOL_INCOMPATIBLE = "ENDPOINT_PROTOCOL_INCOMPATIBLE"

// The errors below are raised in this process, as the worker's error envelope
// would decode, so a caller catches the same generated types either way.
private fun envelope(name: String, code: Int, message: String, fields: Map<String, JsonElement>) = buildJsonObject {
    put("type", "error")
    put("name", name)
    put("code", code)
    put("message", message)
    put("typedFields", JsonObject(fields))
}

private fun tokenRejected(): QvacKnownException.ServerSessionTokenRejected {
    val code = ErrorCodes.SERVER_SESSION_TOKEN_REJECTED
    val message = "The session token is unknown, expired or already used"
    return QvacKnownException.ServerSessionTokenRejected(
        message,
        envelope(SESSION_TOKEN_REJECTED, code, message, emptyMap()),
        code,
    )
}

internal fun protocolIncompatible(offered: String): QvacKnownException.ServerEndpointProtocolIncompatible {
    val code = ErrorCodes.SERVER_ENDPOINT_PROTOCOL_INCOMPATIBLE
    val supported = ENDPOINT_PROTOCOL_VERSIONS.joinToString(", ")
    val message = "Session endpoint protocol $offered is not supported; this side supports $supported"
    val fields = mapOf("offered" to JsonPrimitive(offered), "supported" to JsonPrimitive(supported))
    return QvacKnownException.ServerEndpointProtocolIncompatible(
        message,
        envelope(ENDPOINT_PROTOCOL_INCOMPATIBLE, code, message, fields),
        code,
    )
}

private fun connectFailed(details: String): QvacKnownException.ServerEndpointConnectFailed {
    val code = ErrorCodes.SERVER_ENDPOINT_CONNECT_FAILED
    val message = "Connecting to the runtime failed: $details"
    val fields = mapOf("details" to JsonPrimitive(details))
    return QvacKnownException.ServerEndpointConnectFailed(
        message,
        envelope("ENDPOINT_CONNECT_FAILED", code, message, fields),
        code,
    )
}

private fun connectionLost(reason: String): QvacKnownException.ServerEndpointConnectionLost {
    val code = ErrorCodes.SERVER_ENDPOINT_CONNECTION_LOST
    val message = "The connection to the runtime ended: $reason"
    val fields = mapOf("reason" to JsonPrimitive(reason), "terminal" to JsonPrimitive(true))
    return QvacKnownException.ServerEndpointConnectionLost(
        message,
        envelope("ENDPOINT_CONNECTION_LOST", code, message, fields),
        code,
    )
}
