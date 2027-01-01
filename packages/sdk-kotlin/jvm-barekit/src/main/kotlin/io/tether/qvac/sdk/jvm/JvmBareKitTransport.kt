package io.tether.qvac.sdk.jvm

import io.tether.qvac.sdk.QvacRecovery
import io.tether.qvac.sdk.QvacRuntimeProfile
import io.tether.qvac.sdk.QvacTransport
import io.tether.qvac.sdk.QvacWorkerStartException
import io.tether.qvac.sdk.startFailureAfterClose
import io.tether.qvac.sdk.RpcLimits
import io.tether.qvac.sdk.WorkerRpc
import io.tether.qvac.sdk.jvm.worker.start
import io.tether.qvac.sdk.recoveryOf
import io.tether.qvac.sdk.requireSuccessfulWorkerControlResponse
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeSource
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import to.holepunch.bare.kit.Worklet
import to.holepunch.bare.stow.host.Ipc
import to.holepunch.bare.stow.host.WorkerError

/** The worker started in this JVM by bare-stow's `bare-kit` harness, with bare-rpc over its `ipc`. */
class JvmBareKitTransport private constructor(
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

        /**
         * Watches a started worker until its transport ends. One that ends without
         * reporting its exit was killed or died before its cleanup finished, whether
         * or not its transport was closed.
         */
        internal fun watchExit(ipc: Ipc, onUncleanStop: () -> Unit = { uncleanStop = true }): Job =
            exitWatch.launch {
                if (ipc.wait() == null) onUncleanStop()
            }

        /**
         * Runs [start]. A start that fails hands back no `Ipc` for [watchExit], so the
         * bare-stow-host error code is the only sign of whether the worker reported its
         * exit; one that did not may have loaded addons before it was killed.
         */
        internal suspend fun <T> startWorker(
            onUncleanStop: () -> Unit = { uncleanStop = true },
            start: suspend () -> T,
        ): T =
            try {
                start()
            } catch (error: Throwable) {
                if (error is CancellationException) throw error
                val unclean = error is WorkerError && error.code in UNREPORTED_EXIT_CODES
                if (unclean) onUncleanStop()
                throw QvacWorkerStartException("Failed to start QVAC BareKit worker", error, recoverable = !unclean)
            }

        /** bare-stow-host codes for a worker that ended before ready without reporting its exit. */
        private val UNREPORTED_EXIT_CODES = setOf("WORKER_TIMEOUT", "WORKER_CLOSED", "WORKER_KILLED", "TRANSPORT_ERROR")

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
         * Starts the worker in this JVM. Refused once a worker in this process was
         * killed or died before its cleanup finished, since a new worker could crash
         * on the addon state it left behind; restart the process to start one.
         *
         * A worker that ended after an uncaught JavaScript exception did clean up, and
         * [io.tether.qvac.sdk.QvacClient] replaces it, unless `config` sets `recovery`
         * to `manual`.
         */
        suspend fun connect(
            homeDirectory: String = defaultHomeDirectory(),
            config: JsonObject = JsonObject(emptyMap()),
            runtimeContext: JsonObject? = null,
            memoryLimitBytes: Int = DEFAULT_MEMORY_LIMIT_BYTES,
            rpcLimits: RpcLimits = RpcLimits(),
        ): JvmBareKitTransport {
            refuseAfterUncleanStop()
            val profile = loadProfile()
            val launched = TimeSource.Monotonic.markNow()
            val started = startWorker {
                start(
                    Worklet.Options(memoryLimit = memoryLimitBytes.toLong()),
                    timeout = START_TIMEOUT,
                    grace = SHUTDOWN_GRACE,
                )
            }
            watchExit(started.ipc)
            val rpc = WorkerRpc(data = started.ipc.data, send = started.ipc::write, limits = rpcLimits)
            val replacement = suspend { connect(homeDirectory, config, runtimeContext, memoryLimitBytes, rpcLimits) }
            val transport = JvmBareKitTransport(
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
                            val withName = withDefaultAppName(config)
                            if (withName.isNotEmpty()) put("config", withName)
                            put("runtimeContext", desktopRuntimeContext(runtimeContext))
                            put("homeDir", homeDirectory)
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

        private val json = Json { ignoreUnknownKeys = true }

        private fun loadProfile(): QvacRuntimeProfile {
            val resource = JvmBareKitTransport::class.java.classLoader.getResourceAsStream(PROFILE_RESOURCE)
                ?: throw QvacWorkerStartException("QVAC runtime profile $PROFILE_RESOURCE is missing from the classpath")
            return resource.bufferedReader().use { json.decodeFromString<QvacRuntimeProfile>(it.readText()) }
        }

        // Caller-supplied keys override the defaults.
        private fun desktopRuntimeContext(override: JsonObject?): JsonObject = buildJsonObject {
            put("runtime", "jvm")
            put("platform", desktopPlatform())
            override?.forEach { (key, value) -> put(key, value) }
        }

        private fun desktopPlatform(): String {
            val osName = System.getProperty("os.name").orEmpty().lowercase()
            return when {
                osName.contains("mac") || osName.contains("darwin") -> "darwin"
                osName.contains("win") -> "win32"
                else -> "linux"
            }
        }

        /** `config` with `appName` set to [defaultAppName] when it sets none. */
        internal fun withDefaultAppName(
            config: JsonObject,
            appName: String? = defaultAppName(),
        ): JsonObject {
            if (config.containsKey("appName") || appName == null) return config
            return JsonObject(config + ("appName" to JsonPrimitive(appName)))
        }

        /**
         * The name this app's storage goes under when the config sets none:
         * `QVAC_APP_NAME`, else the jar or main class the JVM was launched with.
         */
        internal fun defaultAppName(
            fromEnv: String? = System.getenv("QVAC_APP_NAME"),
            command: String? = System.getProperty("sun.java.command"),
            isFile: (String) -> Boolean = { java.io.File(it).isFile },
        ): String? {
            fromEnv?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
            val trimmed = command?.trim().orEmpty()
            val first = trimmed.split(Regex("\\s+")).first()
            if (first.isEmpty()) return null
            // A jar path may hold spaces, as under `C:\Program Files` or in `My App.jar`. A main
            // class never has a separator, and a jar named without one is checked on disk.
            val jar = Regex("""^(.*?\.jar)(?=\s|$)""").find(trimmed)?.let { it.groupValues[1] }
            val hasSeparator = first.contains('/') || first.contains('\\')
            val launched = if (jar != null && (hasSeparator || isFile(jar))) jar else first
            return if (launched.endsWith(".jar")) {
                launched.substringAfterLast('/').substringAfterLast('\\').removeSuffix(".jar")
            } else {
                launched
            }
        }

        private fun defaultHomeDirectory(): String {
            return System.getenv("QVAC_HOME_DIR")
                ?: System.getProperty("user.home")
                ?: System.getProperty("java.io.tmpdir")
        }

        private const val PROFILE_RESOURCE = "qvac/profile.json"
        private const val DEFAULT_MEMORY_LIMIT_BYTES = 0
        private val START_TIMEOUT = 30.seconds
        private val SHUTDOWN_GRACE = 10.seconds

        // Longer than the grace, so a worker killed when the grace runs out still reports its exit.
        private val SHUTDOWN_TIMEOUT = SHUTDOWN_GRACE + 2.seconds
    }
}
