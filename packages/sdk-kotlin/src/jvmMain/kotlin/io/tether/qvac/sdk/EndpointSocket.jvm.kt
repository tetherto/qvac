package io.tether.qvac.sdk

import java.net.StandardProtocolFamily
import java.net.UnixDomainSocketAddress
import java.nio.ByteBuffer
import java.nio.channels.AsynchronousFileChannel
import java.nio.channels.CompletionHandler
import java.nio.channels.SocketChannel
import java.nio.file.Paths
import java.nio.file.StandardOpenOption
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

internal actual suspend fun openEndpointSocket(address: String): EndpointSocket {
    if (address.startsWith(WINDOWS_PIPE_PREFIX)) {
        // Opening a named pipe does not wait: it fails at once when every
        // instance is busy. A `withContext` cancelled while the open runs
        // drops its result, so a pipe that opened by then is closed here.
        var opened: NamedPipeSocket? = null
        try {
            return withContext(Dispatchers.IO) { NamedPipeSocket.open(address).also { opened = it } }
        } catch (error: CancellationException) {
            opened?.close()
            throw error
        }
    }
    val jdk = Runtime.version().feature()
    if (jdk < UNIX_SOCKET_JDK) {
        throw UnsupportedOperationException(
            "connectSession needs JDK $UNIX_SOCKET_JDK or newer for Unix domain sockets; this is JDK $jdk",
        )
    }
    return UnixSocket.open(address)
}

private const val WINDOWS_PIPE_PREFIX = "\\\\.\\pipe\\"
private const val UNIX_SOCKET_JDK = 16
private const val READ_BUFFER_BYTES = 64 * 1024

// The JDK 16 classes are named only in this class, which loads after the
// version check above, so an older JVM reports the requirement instead of a
// linkage error.
private class UnixSocket(private val channel: SocketChannel) : EndpointSocket {
    override val data: Flow<ByteArray> = flow {
        val buffer = ByteBuffer.allocate(READ_BUFFER_BYTES)
        while (channel.read(buffer) >= 0) {
            buffer.flip()
            val chunk = ByteArray(buffer.remaining())
            buffer.get(chunk)
            buffer.clear()
            emit(chunk)
        }
    }.flowOn(Dispatchers.IO)

    override suspend fun write(bytes: ByteArray) = withContext(Dispatchers.IO) {
        val buffer = ByteBuffer.wrap(bytes)
        while (buffer.hasRemaining()) channel.write(buffer)
    }

    override fun endOutput(): Boolean {
        channel.shutdownOutput()
        return true
    }

    override fun close() = channel.close()

    companion object {
        suspend fun open(path: String): UnixSocket {
            val channel = SocketChannel.open(StandardProtocolFamily.UNIX)
            try {
                // On Linux a connect waits while the listener's accept queue
                // is full. Cancelling interrupts the thread, which closes the
                // channel and ends the connect, so the time limit holds.
                runInterruptible(Dispatchers.IO) { channel.connect(UnixDomainSocketAddress.of(path)) }
            } catch (error: Throwable) {
                channel.close()
                throw error
            }
            return UnixSocket(channel)
        }
    }
}

// Windows runs the reads and writes of a handle opened for synchronous I/O,
// such as a RandomAccessFile's, one at a time, so a read waiting for the
// runtime would hold back every write. A channel opened for overlapped I/O
// does not. The position argument has no meaning for a pipe.
private class NamedPipeSocket(private val channel: AsynchronousFileChannel) : EndpointSocket {
    override val data: Flow<ByteArray> = flow {
        val buffer = ByteBuffer.allocate(READ_BUFFER_BYTES)
        while (transfer { channel.read(buffer, 0L, Unit, it) } >= 0) {
            buffer.flip()
            val chunk = ByteArray(buffer.remaining())
            buffer.get(chunk)
            buffer.clear()
            emit(chunk)
        }
    }

    override suspend fun write(bytes: ByteArray) {
        val buffer = ByteBuffer.wrap(bytes)
        while (buffer.hasRemaining()) transfer { channel.write(buffer, 0L, Unit, it) }
    }

    // A named pipe has no half-close.
    override fun endOutput(): Boolean = false

    override fun close() = channel.close()

    private suspend fun transfer(start: (CompletionHandler<Int, Unit>) -> Unit): Int =
        suspendCancellableCoroutine { continuation ->
            start(
                object : CompletionHandler<Int, Unit> {
                    override fun completed(result: Int, attachment: Unit) = continuation.resume(result)

                    override fun failed(error: Throwable, attachment: Unit) = continuation.resumeWithException(error)
                },
            )
        }

    companion object {
        fun open(path: String) = NamedPipeSocket(
            AsynchronousFileChannel.open(Paths.get(path), StandardOpenOption.READ, StandardOpenOption.WRITE),
        )
    }
}
