package io.tether.qvac.e2e

import android.app.ActivityManager
import android.content.Context
import android.os.Process
import android.system.OsConstants
import io.tether.qvac.e2e.runner.Body
import io.tether.qvac.e2e.runner.BodyContext
import io.tether.qvac.e2e.runner.Resources
import io.tether.qvac.e2e.runner.StepResult
import io.tether.qvac.sdk.QvacClient
import io.tether.qvac.sdk.QvacCompletionOptions
import io.tether.qvac.sdk.QvacGenerationOptions
import io.tether.qvac.sdk.QvacMessage
import io.tether.qvac.sdk.barekit.AndroidServiceTransport
import io.tether.qvac.sdk.barekit.QvacWorkerRemoteException
import io.tether.qvac.sdk.completion
import io.tether.qvac.sdk.openSession
import io.tether.qvac.sdk.run
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

private const val LOSS_TIMEOUT_MS = 60_000L

/** The crash tests, on the worker that [AndroidServiceTransport] runs in its own process. */
internal fun workerCrashBodies(app: Context, resourcesFor: (QvacClient) -> Resources): Map<String, Body> {
    val body: Body = { context, params, _ -> workerCrashRecovers(app, resourcesFor, context, params) }
    return mapOf("worker-crash-native-fault" to body, "worker-crash-memory-kill" to body)
}

/**
 * The worker process ends by a signal while a model is loaded and a stream and a session are open.
 * The stream fails. The model and the session continue on the worker that replaces it.
 */
private suspend fun workerCrashRecovers(
    app: Context,
    resourcesFor: (QvacClient) -> Resources,
    context: BodyContext,
    params: Map<String, Any?>,
): StepResult {
    // One worker at a time: both keep their data in the app's files folder, and a phone holds one set of models.
    context.worker.end()
    context.resources.forgetLoaded()
    var client: QvacClient? = null
    try {
        client = QvacClient(AndroidServiceTransport.connect(app))
        return crash(app, client, resourcesFor(client), params)
    } finally {
        withContext(NonCancellable) {
            client?.close()
            context.worker.restart()
        }
    }
}

private suspend fun crash(app: Context, client: QvacClient, resources: Resources, params: Map<String, Any?>): StepResult = coroutineScope {
    val modelId = resources.ensureLoaded("llm")
    val session = client.openSession(name = "e2e-worker-crash")
    val stream = async(start = CoroutineStart.UNDISPATCHED) {
        runCatching {
            client.stream(buildJsonObject { put("type", "loggingStream"); put("id", "e2e-worker-crash") }).first()
        }.exceptionOrNull()
    }
    // The worker has opened the stream once it answers a later request.
    session.heartbeat()
    val before = workerPid(app)

    Process.sendSignal(before, signalNumber(params["signal"].toString()))

    val failure = withTimeout(LOSS_TIMEOUT_MS) { stream.await() }
    if (failure !is QvacWorkerRemoteException) {
        return@coroutineScope StepResult.fail("the open stream did not fail with the loss of the worker: $failure")
    }

    // Waits for the replacement and for the model on it.
    val text = client.completion.run(
        modelId = modelId,
        history = listOf(QvacMessage.user(params["prompt"].toString())),
        options = QvacCompletionOptions(generation = QvacGenerationOptions(temperature = 0.0, seed = 42)),
    ).text()
    if (!text.uppercase().contains(params["expectedAnswerContains"].toString())) {
        return@coroutineScope StepResult.fail("the model did not answer after the crash: $text")
    }
    session.heartbeat()
    session.close()

    val after = workerPid(app)
    if (after == before) return@coroutineScope StepResult.fail("worker process $before was not replaced")

    val exit = client.call(buildJsonObject { put("type", "getLastRuntimeExit") })["exit"] as? JsonObject
    val models = exit?.get("models")?.jsonArray?.map { it.jsonObject["modelId"]?.jsonPrimitive?.contentOrNull }.orEmpty()
    if (exit?.get("reason")?.jsonPrimitive?.contentOrNull != params["exitReason"] || modelId !in models) {
        return@coroutineScope StepResult.fail("the last exit is $exit, expected reason ${params["exitReason"]} and model $modelId")
    }
    StepResult.ok("worker process $after replaced $before with model $modelId and the session")
}

private fun workerPid(app: Context): Int =
    app.getSystemService(ActivityManager::class.java).runningAppProcesses.single { it.processName.endsWith(":qvac_worker") }.pid

private fun signalNumber(name: String): Int = when (name) {
    "SIGSEGV" -> OsConstants.SIGSEGV
    "SIGKILL" -> OsConstants.SIGKILL
    else -> error("no signal number for $name")
}
