package io.tether.qvac.sdk.jvm

import io.tether.qvac.sdk.QvacClient
import io.tether.qvac.sdk.connectSession
import io.tether.qvac.sdk.generated.QvacKnownException
import io.tether.qvac.sdk.generated.schema.MintSessionTokenRequest
import io.tether.qvac.sdk.mintSessionToken
import io.tether.qvac.sdk.reason
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout

class SessionTokenTest {
    @Test
    fun aMintedDescriptorConnectsToTheWorkerAsTheSessionOfItsToken(): Unit = runBlocking {
        // The worker's socket path is under its home directory and has to fit the
        // platform's limit of about 100 bytes, so the directory name is short.
        val home = Files.createTempDirectory("qv")
        try {
            withTimeout(60_000) {
                val client = QvacClient(JvmBareKitTransport.connect(homeDirectory = home.toString()))
                try {
                    val access = client.mintSessionToken(MintSessionTokenRequest(name = "caller", grant = emptyList()))

                    val session = connectSession(access.descriptor, client = "jvm-barekit-test")

                    assertEquals(access.sessionId, session.sessionId)
                    assertEquals(emptyList(), session.grant)
                    assertTrue(session.heartbeat().number >= 0)

                    session.close()
                    assertFailsWith<QvacKnownException.ServerSessionTokenRejected>("a descriptor works once") {
                        connectSession(access.descriptor)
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
    fun aConnectedSessionLosesItsConnectionWhenTheOwnerClosesTheRuntime(): Unit = runBlocking {
        val home = Files.createTempDirectory("qv")
        try {
            withTimeout(60_000) {
                val client = QvacClient(JvmBareKitTransport.connect(homeDirectory = home.toString()))
                val session = try {
                    val access = client.mintSessionToken(MintSessionTokenRequest(grant = emptyList()))
                    connectSession(access.descriptor).also { it.heartbeat() }
                } finally {
                    client.close()
                }

                // The end of the connection is read on another thread, so a call
                // made right after the owner's close can still be sent.
                var lost: QvacKnownException.ServerEndpointConnectionLost? = null
                while (lost == null) {
                    try {
                        session.heartbeat()
                        delay(20)
                    } catch (error: QvacKnownException.ServerEndpointConnectionLost) {
                        lost = error
                    }
                }
                assertEquals("runtime-lost", lost.reason)
            }
        } finally {
            home.toFile().deleteRecursively()
        }
    }
}
