package io.tether.qvac.sdk

import android.net.LocalSocket
import android.net.LocalSocketAddress
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.withContext

// Not cancellable: the result of a cancelled `withContext` is dropped, which
// would leave a socket that had just opened without an owner to close it.
internal actual suspend fun openEndpointSocket(address: String): EndpointSocket =
    withContext(Dispatchers.IO + NonCancellable) {
        val socket = LocalSocket()
        try {
            socket.connect(LocalSocketAddress(address, LocalSocketAddress.Namespace.FILESYSTEM))
        } catch (error: Throwable) {
            socket.close()
            throw error
        }
        LocalEndpointSocket(socket)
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
