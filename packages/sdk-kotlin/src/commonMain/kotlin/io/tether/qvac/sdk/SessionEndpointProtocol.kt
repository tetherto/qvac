package io.tether.qvac.sdk

import io.tether.qvac.sdk.generated.ErrorCodes
import io.tether.qvac.sdk.generated.QvacKnownException
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive

// The caller side of the runtime endpoint's connection contract, as
// `@qvac/inference` defines it in src/endpoint/protocol.ts. A caller
// connection carries bare-rpc requests with JSON bodies. The first request is
// `__endpointHello`, the second `__endpointProve`; every later request is a
// request of the wire contract, which the runtime runs as the connection's
// session.

internal const val ENDPOINT_PROTOCOL = "qvac-runtime-endpoint"
internal const val ENDPOINT_PROTOCOL_VERSION = 1
internal const val ENDPOINT_HELLO = "__endpointHello"
internal const val ENDPOINT_PROVE = "__endpointProve"
internal const val NONCE_BYTES = 32
private const val SESSION_TOKEN_BYTES = 32
private const val DESCRIPTOR_PREFIX = "qvac-session-"

internal const val PROOF_ROLE_RUNTIME = "runtime"
internal const val PROOF_ROLE_CALLER = "caller"

@Serializable
internal data class EndpointHelloRequest(
    val type: String = ENDPOINT_HELLO,
    val protocol: String = ENDPOINT_PROTOCOL,
    val version: Int = ENDPOINT_PROTOCOL_VERSION,
    /** Label of the connecting program in the runtime's logs. */
    val client: String? = null,
    val tokenId: String,
    val nonce: String,
)

@Serializable
internal data class EndpointHelloResponse(
    val type: String,
    val version: Int,
    val runtimeId: String,
    val nonce: String,
    val proof: String,
)

@Serializable
internal data class EndpointProveRequest(
    val type: String = ENDPOINT_PROVE,
    val proof: String,
)

@Serializable
internal data class EndpointProveResponse(
    val type: String,
    val sessionId: String,
    val grant: List<String>,
)

/** What a runtime owner hands to a caller: where the runtime listens and the token of one session. */
@Serializable
internal data class SessionDescriptor(
    val address: String,
    /** Hex of the token's bytes. */
    val token: String,
    val runtimeId: String,
)

internal val endpointJson = Json {
    ignoreUnknownKeys = true
    encodeDefaults = true
    explicitNulls = false
}

/** HMAC-SHA256. */
internal expect fun hmacSha256(key: ByteArray, data: ByteArray): ByteArray

internal expect fun secureRandomBytes(size: Int): ByteArray

internal class TokenKeys(
    /** Names the token in `__endpointHello`. */
    val tokenId: ByteArray,
    /** The HMAC key of both proofs. */
    val key: ByteArray,
)

internal fun deriveTokenKeys(token: ByteArray) = TokenKeys(
    tokenId = hmacSha256(token, "$ENDPOINT_PROTOCOL token id".encodeToByteArray()),
    key = hmacSha256(token, "$ENDPOINT_PROTOCOL proof key".encodeToByteArray()),
)

/**
 * Hex of HMAC-SHA256 with the token's key over the UTF-8 bytes of
 * `<protocol> proof\n<role>\n<address>\n<caller nonce hex>\n<runtime nonce hex>`.
 * The address is part of the input, so a process that listens on the
 * descriptor's address and passes the messages on to a runtime at another
 * address gets proofs that do not match.
 */
internal fun computeProof(
    key: ByteArray,
    role: String,
    address: String,
    callerNonce: String,
    runtimeNonce: String,
): String = toHex(
    hmacSha256(key, "$ENDPOINT_PROTOCOL proof\n$role\n$address\n$callerNonce\n$runtimeNonce".encodeToByteArray()),
)

/** Compares in time that does not depend on where the texts differ. */
internal fun equalText(a: String, b: String): Boolean {
    if (a.length != b.length) return false
    var difference = 0
    for (index in a.indices) difference = difference or (a[index].code xor b[index].code)
    return difference == 0
}

internal fun toHex(bytes: ByteArray): String = buildString(bytes.size * 2) {
    for (byte in bytes) {
        val value = byte.toInt() and 0xff
        append(HEX_DIGITS[value ushr 4])
        append(HEX_DIGITS[value and 0x0f])
    }
}

internal fun fromHex(hex: String): ByteArray? {
    if (hex.length % 2 != 0 || !LOWER_HEX.matches(hex)) return null
    return ByteArray(hex.length / 2) { index -> hex.substring(index * 2, index * 2 + 2).toInt(16).toByte() }
}

private const val HEX_DIGITS = "0123456789abcdef"
private val LOWER_HEX = Regex("^[0-9a-f]*$")
private val TOKEN_HEX = Regex("^[0-9a-f]{${SESSION_TOKEN_BYTES * 2}}$")
private val SHORT_VERSION = Regex("^\\d{1,4}$")

/**
 * Reads `qvac-session-<protocol version>:<hex of the UTF-8 JSON of the descriptor>`.
 *
 * @throws QvacKnownException.ServerEndpointProtocolIncompatible when the text
 *   is not a session descriptor or names a protocol version this SDK does not
 *   speak. The text holds a token, so neither it nor a parse error that quotes
 *   it goes into the error.
 */
internal fun parseSessionDescriptor(text: String): SessionDescriptor {
    val trimmed = text.trim()
    val colon = trimmed.indexOf(':')
    if (!trimmed.startsWith(DESCRIPTOR_PREFIX) || colon == -1) throw protocolIncompatible("unknown")
    val version = trimmed.substring(DESCRIPTOR_PREFIX.length, colon)
    if (!SHORT_VERSION.matches(version) || version.toInt() != ENDPOINT_PROTOCOL_VERSION) {
        // Only a short number is reported: malformed text can hold token bytes
        // where the version belongs.
        throw protocolIncompatible(if (SHORT_VERSION.matches(version)) version else "unknown")
    }
    val descriptor = fromHex(trimmed.substring(colon + 1))?.let { body ->
        try {
            endpointJson.decodeFromString(SessionDescriptor.serializer(), body.decodeToString(throwOnInvalidSequence = true))
        } catch (_: Exception) {
            null
        }
    }
    if (descriptor == null || descriptor.address.isEmpty() || !TOKEN_HEX.matches(descriptor.token)) {
        throw protocolIncompatible("unreadable")
    }
    return descriptor
}

/**
 * Why connecting failed: `timeout` or `capacity` (the runtime holds its
 * maximum number of caller connections), both worth a retry with the same
 * descriptor; `unreachable`; or `wrong-runtime` when the process at the
 * address did not prove that it holds the token.
 */
val QvacKnownException.ServerEndpointConnectFailed.reason: String?
    get() = (payload["typedFields"] as? JsonObject)?.get(REASON)?.jsonPrimitive?.contentOrNull

private const val REASON = "reason"

// Errors raised in this process carry the payload the runtime's error response
// would, so a caller catches the same generated types either way.
private fun errorPayload(name: String, code: Int, message: String, fields: Map<String, JsonElement>) = JsonObject(
    mapOf(
        "type" to JsonPrimitive("error"),
        "name" to JsonPrimitive(name),
        "code" to JsonPrimitive(code),
        "message" to JsonPrimitive(message),
        "typedFields" to JsonObject(fields),
    ),
)

internal fun protocolIncompatible(offered: String): QvacKnownException.ServerEndpointProtocolIncompatible {
    val code = ErrorCodes.SERVER_ENDPOINT_PROTOCOL_INCOMPATIBLE
    val supported = ENDPOINT_PROTOCOL_VERSION.toString()
    val message = "Runtime endpoint protocol $offered is not supported; this side supports $supported"
    val fields = mapOf("offered" to JsonPrimitive(offered), "recoverable" to JsonPrimitive(false))
    return QvacKnownException.ServerEndpointProtocolIncompatible(
        message,
        errorPayload("ENDPOINT_PROTOCOL_INCOMPATIBLE", code, message, fields),
        code,
    )
}

/** [reason] is `timeout`, `unreachable` or `wrong-runtime`; only `timeout` is recoverable. */
internal fun connectFailed(reason: String, details: String): QvacKnownException.ServerEndpointConnectFailed {
    val code = ErrorCodes.SERVER_ENDPOINT_CONNECT_FAILED
    val message = "Could not connect to the runtime ($reason): $details"
    val fields = mapOf(REASON to JsonPrimitive(reason), "recoverable" to JsonPrimitive(reason == "timeout" || reason == "capacity"))
    return QvacKnownException.ServerEndpointConnectFailed(
        message,
        errorPayload("ENDPOINT_CONNECT_FAILED", code, message, fields),
        code,
    )
}

internal fun connectionLost(sessionId: String): QvacKnownException.ServerEndpointConnectionLost {
    val code = ErrorCodes.SERVER_ENDPOINT_CONNECTION_LOST
    val message = "The connection of session \"$sessionId\" to the runtime ended; the session is gone"
    val fields = mapOf("sessionId" to JsonPrimitive(sessionId), "recoverable" to JsonPrimitive(false))
    return QvacKnownException.ServerEndpointConnectionLost(
        message,
        errorPayload("ENDPOINT_CONNECTION_LOST", code, message, fields),
        code,
    )
}
