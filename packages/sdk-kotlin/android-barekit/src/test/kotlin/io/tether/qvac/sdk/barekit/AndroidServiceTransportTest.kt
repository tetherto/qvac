package io.tether.qvac.sdk.barekit

import android.content.ComponentName
import android.content.ContextWrapper
import android.content.ServiceConnection
import android.os.DeadObjectException
import android.os.IBinder
import android.os.IInterface
import android.os.Parcel
import io.tether.qvac.sdk.QvacRuntimeProfile
import java.io.FileDescriptor
import kotlin.test.Test
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject

class AndroidServiceTransportTest {
    @Test
    fun theWorkerIsLostAndItsCallsFailWhenTheServiceProcessDies() = runBlocking {
        val binder = ServiceBinder()
        val transport = transportOver(binder)
        assertFalse(transport.lost.isCompleted)

        val open = async(start = CoroutineStart.UNDISPATCHED) {
            runCatching { transport.call(JsonObject(emptyMap())) }
        }
        binder.die()

        withTimeout(5_000) { transport.lost.await() }
        assertIs<QvacWorkerRemoteException>(withTimeout(5_000) { open.await() }.exceptionOrNull())
        assertFailsWith<QvacWorkerRemoteException> { transport.call(JsonObject(emptyMap())) }
        Unit
    }

    @Test
    fun aServiceWhoseProcessDiedBeforeTheTransportWatchedItIsLostAtOnce() {
        val transport = transportOver(ServiceBinder(alreadyDead = true))

        assertTrue(transport.lost.isCompleted)
    }

    private fun transportOver(binder: ServiceBinder) = AndroidServiceTransport(
        context = ContextWrapper(null),
        service = SilentService(binder),
        connection = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName, service: IBinder) = Unit
            override fun onServiceDisconnected(name: ComponentName) = Unit
        },
        json = Json,
        runtimeProfile = QvacRuntimeProfile(name = "test", sdkVersion = "0.0.0", capabilities = emptySet()),
    )
}

/** The binder of a service in another process, which the test ends with [die]. */
private class ServiceBinder(private val alreadyDead: Boolean = false) : IBinder {
    private var recipient: IBinder.DeathRecipient? = null

    fun die() {
        recipient?.binderDied()
    }

    override fun linkToDeath(recipient: IBinder.DeathRecipient, flags: Int) {
        if (alreadyDead) throw DeadObjectException()
        this.recipient = recipient
    }

    override fun unlinkToDeath(recipient: IBinder.DeathRecipient, flags: Int): Boolean {
        this.recipient = null
        return true
    }

    override fun getInterfaceDescriptor(): String? = null
    override fun pingBinder(): Boolean = !alreadyDead
    override fun isBinderAlive(): Boolean = !alreadyDead
    override fun queryLocalInterface(descriptor: String): IInterface? = null
    override fun dump(fd: FileDescriptor, args: Array<out String>?) = Unit
    override fun dumpAsync(fd: FileDescriptor, args: Array<out String>?) = Unit
    override fun transact(code: Int, data: Parcel, reply: Parcel?, flags: Int): Boolean = false
}

/** A worker service that never answers, as one whose process is about to die. */
private class SilentService(private val binder: IBinder) : IQvacWorkerService {
    override fun asBinder(): IBinder = binder
    override fun call(payload: String, callback: IQvacWorkerCallback) = Unit
    override fun stream(requestId: String, payload: String, callback: IQvacWorkerCallback) = Unit
    override fun duplex(requestId: String, payload: String, callback: IQvacWorkerCallback) = Unit
    override fun duplexChunk(requestId: String, chunk: ByteArray, endOfInput: Boolean) = Unit
    override fun requestChunk(requestId: String, chunk: String, endOfRequest: Boolean) = Unit
    override fun callAssembled(requestId: String, callback: IQvacWorkerCallback) = Unit
    override fun streamAssembled(requestId: String, callback: IQvacWorkerCallback) = Unit
    override fun duplexAssembled(requestId: String, callback: IQvacWorkerCallback) = Unit
    override fun close() = Unit
    override fun cancelStream(requestId: String) = Unit
    override fun cancelDuplex(requestId: String) = Unit
}
