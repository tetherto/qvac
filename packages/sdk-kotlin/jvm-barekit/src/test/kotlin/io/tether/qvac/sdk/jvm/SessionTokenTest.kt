package io.tether.qvac.sdk.jvm

import io.tether.qvac.sdk.QvacClient
import io.tether.qvac.sdk.QvacSessionClosedException
import io.tether.qvac.sdk.connectSession
import io.tether.qvac.sdk.generated.QvacKnownException
import io.tether.qvac.sdk.generated.schema.MintSessionTokenRequest
import io.tether.qvac.sdk.mintSessionToken
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

// A real worker started by this JVM mints a token, and a caller connects to the
// worker's socket with it, as a caller in another process would.
class SessionTokenTest {
    @Test
    fun aMintedDescriptorConnectsAsTheSessionOfItsTokenOnce(): Unit = runBlocking {
        // The worker's socket path has to fit the platform's limit of about 100
        // bytes, so the directory name is short.
        val home = Files.createTempDirectory("qv")
        try {
            withTimeout(60_000) {
                val client = QvacClient(JvmBareKitTransport.connect(homeDirectory = home.toString()))
                try {
                    val minted = client.mintSessionToken(
                        MintSessionTokenRequest(name = "caller", grant = listOf("runtime/loadModel")),
                    )

                    val session = connectSession(minted.descriptor, client = "jvm-barekit-test")

                    assertEquals(minted.sessionId, session.sessionId)
                    assertEquals(listOf("runtime/loadModel"), session.grant)
                    assertTrue(session.heartbeat().number >= 0)
                    assertFailsWith<QvacKnownException.ServerCapabilityNotGranted>("a call outside the grant") {
                        session.call(
                            buildJsonObject {
                                put("type", "embed")
                                put("modelId", "never-loaded")
                                put("text", "hello")
                            },
                        )
                    }

                    session.close()
                    assertFailsWith<QvacKnownException.ServerSessionTokenRejected>("a descriptor works once") {
                        connectSession(minted.descriptor)
                    }
                } finally {
                    client.close()
                }
            }
        } finally {
            home.toFile().deleteRecursively()
        }
    }

    @Test
    fun aConnectedSessionEndsWhenTheOwnerClosesTheWorker(): Unit = runBlocking {
        val home = Files.createTempDirectory("qv")
        try {
            withTimeout(60_000) {
                val client = QvacClient(JvmBareKitTransport.connect(homeDirectory = home.toString()))
                val session = try {
                    val minted = client.mintSessionToken(MintSessionTokenRequest(grant = emptyList()))
                    connectSession(minted.descriptor).also { it.heartbeat() }
                } finally {
                    client.close()
                }

                // The end of the connection is read on another thread, so a call
                // made right after the owner's close can still be sent.
                var ended: QvacSessionClosedException? = null
                while (ended == null) {
                    try {
                        session.heartbeat()
                        delay(20)
                    } catch (_: QvacKnownException.ServerEndpointConnectionLost) {
                        delay(20)
                    } catch (error: QvacSessionClosedException) {
                        ended = error
                    }
                }
                assertEquals("disconnected", ended.reason)
            }
        } finally {
            home.toFile().deleteRecursively()
        }
    }
}
