package demo

import demo.generated.OpenRequest
import kotlinx.coroutines.flow.Flow
import kotlinx.serialization.json.JsonObject

/** What every client has. */
abstract class RpcCaller internal constructor(private val link: RpcLink)

/** Starts here. */
class RpcClient(link: RpcLink, val name: String = "main") : RpcCaller(link) {
    internal val secret = 1

    suspend fun close() = Unit
}

interface RpcLink {
    /** Sends a message. */
    suspend fun send(payload: JsonObject): JsonObject
}

val RpcCaller.engines: RpcEngines
    get() = RpcEngines(this)

class RpcEngines internal constructor(private val client: RpcCaller) {
    /**
     * Opens an engine, see [OpenRequest].
     *
     * @param config options of the engine,
     *   one by one.
     * @return the id.
     * @throws RpcFailure when it does not open.
     */
    suspend fun open(engine: String, config: JsonObject? = null, vararg tags: String): String = send(engine, config)

    suspend fun open(request: OpenRequest): String = client.open(request)

    suspend fun reopen(engine: String) = open(engine)

    private suspend fun send(engine: String, config: JsonObject?): String = client.open(OpenRequest(engine, config))

    @Deprecated("Use `open` instead")
    fun start(onEnd: suspend (Int) -> Unit = {}): Flow<Map<String, List<Long>>> = TODO()
}

sealed interface RpcEvent {
    data class Text(val text: String) : RpcEvent
    data object End : RpcEvent
}

enum class RpcMode { FAST, SAFE }

class RpcFailure(message: String, val code: Int?) : Exception(message)

data class RpcMessage(val role: String, val parts: List<Any> = emptyList()) {
    companion object {
        fun user(text: String) = RpcMessage("user", listOf(text))
    }
}
