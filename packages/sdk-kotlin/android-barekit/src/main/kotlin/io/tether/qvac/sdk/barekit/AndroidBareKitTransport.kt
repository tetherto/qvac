package io.tether.qvac.sdk.barekit

import android.content.Context
import io.tether.qvac.sdk.QvacTransport
import io.tether.qvac.sdk.QvacRecovery
import io.tether.qvac.sdk.QvacRuntimeProfile
import io.tether.qvac.sdk.QvacWorkerStartException
import io.tether.qvac.sdk.startFailureAfterClose
import io.tether.qvac.sdk.RpcLimits
import io.tether.qvac.sdk.WorkerRpc
import io.tether.qvac.sdk.barekit.worker.start
import io.tether.qvac.sdk.recoveryOf
import io.tether.qvac.sdk.requireSuccessfulWorkerControlResponse
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeSource
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import to.holepunch.bare.kit.Worklet
import to.holepunch.bare.stow.host.Ipc
import to.holepunch.bare.stow.host.WorkerError

/** The worker started by bare-stow's `bare-kit` harness, with bare-rpc over its `ipc`. */
class AndroidBareKitTransport private constructor(
    private val rpc: WorkerRpc,
    private val ipc: Ipc,
    private val worklet: Worklet,
    override val runtimeProfile: QvacRuntimeProfile,
    override val replacement: (suspend () -> QvacTransport)?,
) : QvacTransport {
    private val closeMutex = Mutex()
    private var closed = false

    // Ends with the worker's ipc: the worker exited, crashed or was killed, or close() stopped it.
    // The unclean stop is noted first, so a replacement is refused after one.
    override val lost: Deferred<Unit> = exitWatch.async {
        if (runCatching { ipc.wait() }.getOrNull() == null) uncleanStop = true
    }

    override suspend fun call(payload: JsonObject): JsonObject = rpc.call(payload)

    override fun stream(payload: JsonObject): Flow<JsonObject> = rpc.stream(payload)

    override fun duplex(payload: JsonObject, input: Flow<ByteArray>): Flow<JsonObject> = rpc.duplex(payload, input)

    /** Suspends the worker. Does nothing once the worker has exited. */
    fun pause(lingerMs: Int = DEFAULT_LINGER_MS) {
        whileRunning { worklet.suspend(lingerMs) }
    }

    /** Resumes a suspended worker. Does nothing once the worker has exited. */
    fun resume() {
        whileRunning { worklet.resume() }
    }

    // The harness closes the worklet once it exits, after which its methods throw.
    private inline fun whileRunning(block: () -> Unit) {
        try {
            block()
        } catch (_: IllegalStateException) {
        }
    }

    override suspend fun close(): Unit = withContext(NonCancellable) {
        closeMutex.withLock {
            if (closed) return@withLock
            closed = true

            runCatching { rpc.close() }
            val exitCode = withTimeoutOrNull(SHUTDOWN_TIMEOUT) {
                runCatching { ipc.terminate() }.getOrNull()
            }
            // A worker that did not report its exit was killed or died before its
            // cleanup finished, which leaves addon state behind in this process.
            if (exitCode == null) uncleanStop = true
            runCatching { worklet.close() }
        }
    }

    companion object {
        @Volatile
        private var uncleanStop = false

        private val exitWatch = CoroutineScope(SupervisorJob() + Dispatchers.Default)

        // A worker that ends without reporting its exit was killed or died before its
        // cleanup finished, whether or not its transport was closed.
        private fun watchExit(ipc: Ipc) {
            exitWatch.launch {
                if (ipc.wait() == null) uncleanStop = true
            }
        }

        /** Refuses a start once a worker in this process stopped before its cleanup finished. */
        internal fun refuseAfterUncleanStop(stopped: Boolean = uncleanStop) {
            if (!stopped) return
            throw QvacWorkerStartException(
                "A QVAC worker in this process stopped before its cleanup finished; " +
                    "restart the process to start a new one",
                recoverable = false,
            )
        }

        /**
         * Starts the worker in this process. Refused once a worker in this process was
         * killed or died before its cleanup finished, since a new worker could crash
         * on the addon state it left behind; restart the process to start one.
         *
         * A worker that ended after an uncaught JavaScript exception did clean up, and
         * [io.tether.qvac.sdk.QvacClient] replaces it, unless `config` sets `recovery`
         * to `manual`.
         */
        suspend fun connect(
            context: Context,
            homeDirectory: String = context.filesDir.absolutePath,
            config: JsonObject = JsonObject(emptyMap()),
            runtimeContext: JsonObject? = null,
            memoryLimitBytes: Int = DEFAULT_MEMORY_LIMIT_BYTES,
            rpcLimits: RpcLimits = RpcLimits(),
        ): AndroidBareKitTransport {
            refuseAfterUncleanStop()
            val profile = AndroidRuntimeProfile.load(context)
            val launched = TimeSource.Monotonic.markNow()
            val started = try {
                start(
                    context,
                    Worklet.Options(memoryLimit = memoryLimitBytes.toLong()),
                    timeout = START_TIMEOUT,
                    grace = SHUTDOWN_GRACE,
                )
            } catch (error: Throwable) {
                if (error is CancellationException) throw error
                // A start that fails hands back no Ipc to watch, so the error code is the
                // only sign of whether the worker reported its exit.
                val unclean = error is WorkerError && error.code in UNREPORTED_EXIT_CODES
                if (unclean) uncleanStop = true
                throw QvacWorkerStartException("Failed to start QVAC BareKit worker", error, recoverable = !unclean)
            }
            watchExit(started.ipc)
            val rpc = WorkerRpc(data = started.ipc.data, send = started.ipc::write, limits = rpcLimits)
            val replacement = suspend {
                connect(context, homeDirectory, config, runtimeContext, memoryLimitBytes, rpcLimits)
            }
            val transport = AndroidBareKitTransport(
                rpc,
                started.ipc,
                started.worklet,
                profile,
                replacement.takeIf { recoveryOf(config) == QvacRecovery.AUTO },
            )
            try {
                val response = withTimeoutOrNull(START_TIMEOUT - launched.elapsedNow()) {
                    transport.call(
                        buildJsonObject {
                            put("type", "__init_config")
                            if (config.isNotEmpty()) put("config", config)
                            put("runtimeContext", androidRuntimeContext(runtimeContext))
                            put("homeDir", homeDirectory)
                            put("processExits", processExits(context))
                        },
                    )
                } ?: throw QvacWorkerStartException(
                    "QVAC worker did not start within $START_TIMEOUT",
                )
                requireSuccessfulWorkerControlResponse("configuration", response)
                return transport
            } catch (error: Throwable) {
                transport.close()
                throw startFailureAfterClose(error, uncleanStop)
            }
        }

        // Android hosts report device identity so @qvac/inference can apply its
        // device-specific defaults (e.g. Pixel → llama device=cpu) without the
        // caller configuring anything. Caller-supplied keys override the defaults.
        private fun androidRuntimeContext(override: JsonObject?): JsonObject = buildJsonObject {
            put("platform", "android")
            put("deviceBrand", android.os.Build.MANUFACTURER)
            put("deviceModel", android.os.Build.MODEL)
            override?.forEach { (key, value) -> put(key, value) }
        }

        /** bare-stow-host codes for a worker that ended before ready without reporting its exit. */
        private val UNREPORTED_EXIT_CODES = setOf("WORKER_TIMEOUT", "WORKER_CLOSED", "WORKER_KILLED", "TRANSPORT_ERROR")

        private const val DEFAULT_MEMORY_LIMIT_BYTES = 0
        private const val DEFAULT_LINGER_MS = 30_000
        private val START_TIMEOUT = 30.seconds
        private val SHUTDOWN_GRACE = 10.seconds

        // Longer than the grace, so a worker killed when the grace runs out still reports its exit.
        private val SHUTDOWN_TIMEOUT = SHUTDOWN_GRACE + 2.seconds
    }
}
