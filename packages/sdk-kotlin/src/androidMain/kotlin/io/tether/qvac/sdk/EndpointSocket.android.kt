package io.tether.qvac.sdk

import android.net.LocalSocket
import android.net.LocalSocketAddress
import java.io.IOException
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.withContext

// A connect waits while the listener's accept queue is full, and LocalSocket
// takes no time limit for it and ignores interrupts. The connect runs here
// rather than in the caller, so a caller whose time limit passes returns at
// once.
private val connects = CoroutineScope(SupervisorJob() + Dispatchers.IO)

// A connect that outlives its caller holds a thread and a socket until the
// listener accepts or refuses it, which a runtime that has stopped accepting
// never does. Only this many may wait at once; a further connect fails.
private const val MAX_WAITING_CONNECTS = 4
private val waitingConnects = AtomicInteger(0)

internal actual suspend fun openEndpointSocket(address: String): EndpointSocket {
    if (waitingConnects.incrementAndGet() > MAX_WAITING_CONNECTS) {
        waitingConnects.decrementAndGet()
        throw IOException("$MAX_WAITING_CONNECTS earlier connects to $address are still waiting")
    }
    val socket = LocalSocket()
    val connecting = connects.async {
        socket.connect(LocalSocketAddress(address, LocalSocketAddress.Namespace.FILESYSTEM))
    }
    connecting.invokeOnCompletion { waitingConnects.decrementAndGet() }
    try {
        connecting.await()
    } catch (error: Throwable) {
        // Closing the socket while the connect still uses it could close a
        // descriptor that was already reused, so it is closed once the connect returns.
        connecting.invokeOnCompletion { socket.close() }
        throw error
    }
    return LocalEndpointSocket(socket)
}

private class LocalEndpointSocket(private val socket: LocalSocket) : EndpointSocket {
    override val data: Flow<ByteArray> = flow {
        val input = socket.inputStream
        val buffer = ByteArray(READ_BUFFER_BYTES)
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            emit(buffer.copyOf(count))
        }
    }.flowOn(Dispatchers.IO)

    override suspend fun write(bytes: ByteArray) = withContext(Dispatchers.IO) {
        socket.outputStream.write(bytes)
        socket.outputStream.flush()
    }

    override fun close() {
        // Closing the descriptor does not wake a read blocked on it; shutting
        // the socket down does.
        runCatching { socket.shutdownInput() }
        runCatching { socket.shutdownOutput() }
        socket.close()
    }
}

private const val READ_BUFFER_BYTES = 64 * 1024
