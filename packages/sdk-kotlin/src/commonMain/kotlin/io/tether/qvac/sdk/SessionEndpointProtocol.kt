package io.tether.qvac.sdk

import to.holepunch.compactEncoding.Codec
import to.holepunch.compactEncoding.DecodingException
import to.holepunch.compactEncoding.State
import to.holepunch.compactEncoding.decode
import to.holepunch.compactEncoding.encode
import to.holepunch.compactEncoding.uint
import to.holepunch.compactEncoding.utf8

// The connection contract of the session endpoint, as packages/inference
// defines it in src/endpoint/protocol.ts. A connection carries bare-rpc frames.
// Its first request has the command HELLO_COMMAND and the body below; every
// later request is a JSON request of the wire contract, sent with the command
// that names how its answer is framed.

internal const val ENDPOINT_PROTOCOL_VERSION = 1
internal val ENDPOINT_PROTOCOL_VERSIONS = listOf(ENDPOINT_PROTOCOL_VERSION)

internal const val HELLO_COMMAND = 0uL

internal const val SESSION_TOKEN_BYTES = 32

internal class HelloRequest(
    val protocol: Int,
    val token: ByteArray,
    /** Label of the connecting client for runtime logs. May be empty. */
    val client: String,
)

internal class HelloResponse(
    val protocol: Int,
    val sessionId: String,
    val grant: List<String>,
    val runtimeId: String,
)

/** What a runtime owner hands to a caller: where the runtime listens and the token for one session. */
internal class SessionDescriptor(val address: String, val token: ByteArray, val runtimeId: String)

/** [SESSION_TOKEN_BYTES] raw bytes, without a length prefix. */
internal val fixed32: Codec<ByteArray> = object : Codec<ByteArray> {
    override fun preencode(state: State, value: ByteArray) {
        state.end += SESSION_TOKEN_BYTES
    }

    override fun encode(state: State, value: ByteArray) {
        require(value.size == SESSION_TOKEN_BYTES) { "fixed32 takes $SESSION_TOKEN_BYTES bytes, got ${value.size}" }
        value.copyInto(state.buffer, state.start)
        state.start += SESSION_TOKEN_BYTES
    }

    override fun decode(state: State): ByteArray {
        if (state.remaining < SESSION_TOKEN_BYTES) {
            throw DecodingException("fixed32 needs $SESSION_TOKEN_BYTES bytes, ${state.remaining} remain")
        }
        val end = state.start + SESSION_TOKEN_BYTES
        return state.buffer.copyOfRange(state.start, end).also { state.start = end }
    }
}

/** A list as a [uint] count followed by that many items. */
internal fun <T> array(item: Codec<T>): Codec<List<T>> = object : Codec<List<T>> {
    override fun preencode(state: State, value: List<T>) {
        uint.preencode(state, value.size.toULong())
        value.forEach { item.preencode(state, it) }
    }

    override fun encode(state: State, value: List<T>) {
        uint.encode(state, value.size.toULong())
        value.forEach { item.encode(state, it) }
    }

    override fun decode(state: State): List<T> {
        val count = uint.decode(state)
        // Every item takes at least one byte, so a larger count cannot be met.
        if (count > state.remaining.toULong()) {
            throw DecodingException("array count $count exceeds the ${state.remaining} bytes remaining")
        }
        return List(count.toInt()) { item.decode(state) }
    }
}

private val grantCodec = array(utf8)

internal val helloRequestCodec: Codec<HelloRequest> = object : Codec<HelloRequest> {
    override fun preencode(state: State, value: HelloRequest) {
        uint.preencode(state, value.protocol.toULong())
        fixed32.preencode(state, value.token)
        utf8.preencode(state, value.client)
    }

    override fun encode(state: State, value: HelloRequest) {
        uint.encode(state, value.protocol.toULong())
        fixed32.encode(state, value.token)
        utf8.encode(state, value.client)
    }

    override fun decode(state: State) = HelloRequest(
        protocol = uint.decode(state).toInt(),
        token = fixed32.decode(state),
        client = utf8.decode(state),
    )
}

internal val helloResponseCodec: Codec<HelloResponse> = object : Codec<HelloResponse> {
    override fun preencode(state: State, value: HelloResponse) {
        uint.preencode(state, value.protocol.toULong())
        utf8.preencode(state, value.sessionId)
        grantCodec.preencode(state, value.grant)
        utf8.preencode(state, value.runtimeId)
    }

    override fun encode(state: State, value: HelloResponse) {
        uint.encode(state, value.protocol.toULong())
        utf8.encode(state, value.sessionId)
        grantCodec.encode(state, value.grant)
        utf8.encode(state, value.runtimeId)
    }

    override fun decode(state: State) = HelloResponse(
        protocol = uint.decode(state).toInt(),
        sessionId = utf8.decode(state),
        grant = grantCodec.decode(state),
        runtimeId = utf8.decode(state),
    )
}

private val descriptorCodec: Codec<SessionDescriptor> = object : Codec<SessionDescriptor> {
    override fun preencode(state: State, value: SessionDescriptor) {
        utf8.preencode(state, value.address)
        fixed32.preencode(state, value.token)
        utf8.preencode(state, value.runtimeId)
    }

    override fun encode(state: State, value: SessionDescriptor) {
        utf8.encode(state, value.address)
        fixed32.encode(state, value.token)
        utf8.encode(state, value.runtimeId)
    }

    override fun decode(state: State) = SessionDescriptor(
        address = utf8.decode(state),
        token = fixed32.decode(state),
        runtimeId = utf8.decode(state),
    )
}

private const val DESCRIPTOR_PREFIX = "qvac-session-"
private const val HEX = "0123456789abcdef"

private fun toHex(bytes: ByteArray): String = buildString(bytes.size * 2) {
    for (byte in bytes) {
        append(HEX[(byte.toInt() shr 4) and 15])
        append(HEX[byte.toInt() and 15])
    }
}

private fun fromHex(hex: String): ByteArray? {
    if (hex.length % 2 != 0) return null
    val bytes = ByteArray(hex.length / 2)
    for (index in bytes.indices) {
        val high = HEX.indexOf(hex[index * 2])
        val low = HEX.indexOf(hex[index * 2 + 1])
        if (high < 0 || low < 0) return null
        bytes[index] = ((high shl 4) or low).toByte()
    }
    return bytes
}

/** `qvac-session-<protocol version>:<hex of the encoded descriptor>` */
internal fun encodeSessionDescriptor(descriptor: SessionDescriptor): String =
    "$DESCRIPTOR_PREFIX$ENDPOINT_PROTOCOL_VERSION:${toHex(encode(descriptorCodec, descriptor))}"

/**
 * Fails with `ENDPOINT_PROTOCOL_INCOMPATIBLE` when [text] is not a session
 * descriptor or names a protocol version this side does not speak. The text
 * holds a token, so the error carries no part of it other than a short
 * numeric version, and no cause whose message could quote it.
 */
internal fun parseSessionDescriptor(text: String): SessionDescriptor {
    val trimmed = text.trim()
    val colon = trimmed.indexOf(':')
    if (!trimmed.startsWith(DESCRIPTOR_PREFIX) || colon == -1) throw protocolIncompatible("unknown")
    val version = trimmed.substring(DESCRIPTOR_PREFIX.length, colon)
    val numeric = version.isNotEmpty() && version.all { it in '0'..'9' }
    if (!numeric || version.toIntOrNull() !in ENDPOINT_PROTOCOL_VERSIONS) {
        // Malformed text can hold token bytes where the version belongs.
        throw protocolIncompatible(if (numeric && version.length <= 4) version else "unknown")
    }
    val body = fromHex(trimmed.substring(colon + 1)) ?: throw protocolIncompatible("unreadable")
    return try {
        decode(descriptorCodec, body)
    } catch (_: Exception) {
        throw protocolIncompatible("unreadable")
    }
}
