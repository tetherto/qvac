package io.tether.qvac.sdk

import io.tether.qvac.sdk.generated.QvacKnownException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

// Fixed values computed with Python's hmac module from the definitions in
// @qvac/inference src/endpoint/protocol.ts. A runtime and this client derive
// the same values only when both follow those definitions byte for byte.
class SessionEndpointProtocolTest {
    private val token = ByteArray(32) { it.toByte() }
    private val tokenHex = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"

    // Not ASCII, so the proof input is UTF-8 encoded, not one byte per character.
    private val address = "/tmp/qe/4321.éabc"
    private val callerNonce = "aa".repeat(32)
    private val runtimeNonce = "bb".repeat(32)
    private val descriptorText =
        "qvac-session-1:7b2261646472657373223a222f746d702f71652f343332312ec3a9616263222c22746f6b656e223a223030303130" +
            "3230333034303530363037303830393061306230633064306530663130313131323133313431353136313731383139316131" +
            "623163316431653166222c2272756e74696d654964223a2230313233343536373839616263646566227d"

    @Test
    fun derivesTheTokenIdAndProofKeyOfTheContract() {
        val keys = deriveTokenKeys(token)

        assertEquals("a1b566e63486fb2ac0c20758c3b1d9ea117cc6327d2a84994caabe09e0b31b83", toHex(keys.tokenId))
        assertEquals("d97a61d94b28d969211cde5dfe3b7989837b507f8fbad00f3541220a0e758a1f", toHex(keys.key))
    }

    @Test
    fun computesTheRuntimeAndCallerProofsOfTheContract() {
        val key = deriveTokenKeys(token).key

        assertEquals(
            "b0fc1b3a7db2fc0bf4159db1cd51420cf85e4ffe024120e4d776841230ab19a9",
            computeProof(key, PROOF_ROLE_RUNTIME, address, callerNonce, runtimeNonce),
        )
        assertEquals(
            "3efe10348ee3b9e68e56ac6627ea2e6e7e651341ee6f4c55da2ac8768481aa4c",
            computeProof(key, PROOF_ROLE_CALLER, address, callerNonce, runtimeNonce),
        )
    }

    @Test
    fun readsTheDescriptorAnOwnerMints() {
        val descriptor = parseSessionDescriptor("  $descriptorText\n")

        assertEquals(SessionDescriptor(address, tokenHex, "0123456789abcdef"), descriptor)
    }

    @Test
    fun refusesTextThatIsNotADescriptorOfThisVersionWithoutQuotingIt() {
        val body = descriptorText.substringAfter(':')
        val cases = mapOf(
            "not-a-descriptor:$body" to "unknown",
            "qvac-session-2:$body" to "2",
            "qvac-session-$tokenHex:$body" to "unknown",
            "qvac-session-+1:$body" to "unknown",
            "qvac-session-1:ffffffff" to "unreadable",
            "qvac-session-1:${body.dropLast(1)}" to "unreadable",
            "qvac-session-1:${body.uppercase()}" to "unreadable",
            "qvac-session-1:${toHex("""{"address":"/x","token":"00","runtimeId":"r"}""".encodeToByteArray())}" to "unreadable",
        )
        for ((text, offered) in cases) {
            val error = assertFailsWith<QvacKnownException.ServerEndpointProtocolIncompatible>(text) {
                parseSessionDescriptor(text)
            }
            assertTrue(error.message.contains("protocol $offered is not supported"), error.message)
            assertFalse(error.message.contains(tokenHex), "the token is not in the message")
            assertFalse(error.payload.toString().contains(body), "the descriptor is not in the payload")
        }
    }

    @Test
    fun comparesProofsByValue() {
        assertTrue(equalText("ab12", "ab12"))
        assertFalse(equalText("ab12", "ab13"))
        assertFalse(equalText("ab12", "ab1"))
    }

    @Test
    fun aConnectFailureCarriesItsReasonAndOnlyATimeoutIsRecoverable() {
        val timeout = connectFailed("timeout", "no session within 5000 ms")
        val wrongRuntime = connectFailed("wrong-runtime", "the process at the address did not prove that it holds the token")

        assertEquals("timeout", timeout.reason)
        assertEquals("wrong-runtime", wrongRuntime.reason)
        assertEquals("Could not connect to the runtime (timeout): no session within 5000 ms", timeout.message)
        assertTrue(timeout.payload.toString().contains("\"recoverable\":true"))
        assertTrue(wrongRuntime.payload.toString().contains("\"recoverable\":false"))
    }
}
