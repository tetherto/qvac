package demo.generated

import kotlinx.coroutines.flow.Flow
import kotlinx.serialization.json.JsonObject

sealed class OpenRequest {
    data class ByEngine(val value: demo.generated.OpenEngine) : OpenRequest()
    data class ById(val value: demo.generated.OpenById) : OpenRequest()
}

sealed class OpenEngine {
    data class Text(val value: demo.generated.OpenText) : OpenEngine()
    data class Other(val value: demo.generated.OpenOther) : OpenEngine()
}

data class OpenText(
    @SerialName("type") val `type`: String = "open",
    val engine: String = "text",
    val config: OpenTextConfig,
    val parent: Node? = null,
)

data class OpenTextConfig(val maxSize: Long? = null)

data class OpenOther(val `type`: String = "open", val engine: String, val config: JsonObject? = null)

data class OpenById(val `type`: String = "open", val id: String)

sealed class OpenResponse {
    data class A(val value: demo.generated.OpenResponseA) : OpenResponse()
    data class B(val value: demo.generated.OpenResponseB) : OpenResponse()
}

data class OpenResponseA(val kind: String = "a")

data class OpenResponseB(val kind: String = "b")

data class ReadStreamRequest(val data: String, val page: Long? = null)

data class DescribeRequest(val name: String)

data class DescribeResponse(val a: String, val b: DescribeResponseB? = null)

enum class DescribeResponseB { ONE, TWO }

data class Node(val next: Node? = null)

class ReadStreamResponse(val value: List<JsonElement>)

suspend fun RpcCaller.`open`(request: OpenRequest): OpenResponse = callTyped(request)

fun RpcCaller.`readStream`(request: ReadStreamRequest): Flow<ReadStreamResponse> = streamTyped(request)

suspend fun RpcCaller.`describe`(request: DescribeRequest): DescribeResponse = callTyped(request)

suspend fun RpcCaller.`missing`(request: MissingRequest): MissingResponse = callTyped(request)
