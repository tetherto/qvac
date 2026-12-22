// Kotlin port of packages/sdk/examples/advisory-model-fit.ts.
//
// `modelFit.policy` decides what happens to a load that does not fit: `LOG`
// (the default) reports it and loads anyway, `REFUSE` rejects it, `OFF` skips
// the check.
//
// The load uses the generated typed llama.cpp request, so the fit settings and
// the KV cache types are typed fields rather than JSON keys. The log listener
// is a child coroutine: cancelling it in `finally` unsubscribes the log
// stream. A refusal arrives as the typed
// `QvacKnownException.ServerModelFitRefused`, caught here because it is the
// outcome this example demonstrates.
//
// RUN: ./gradlew -p examples run -Pexample=AdvisoryModelFit

import io.tether.qvac.sdk.QvacClient
import io.tether.qvac.sdk.generated.Models
import io.tether.qvac.sdk.generated.QvacKnownException
import io.tether.qvac.sdk.generated.SDK_LOG_ID
import io.tether.qvac.sdk.generated.schema.LoadModelFit
import io.tether.qvac.sdk.generated.schema.LoadModelRequest
import io.tether.qvac.sdk.generated.schema.LoadModelSrcRequest
import io.tether.qvac.sdk.generated.schema.LoadModelSrcRequestLlamacppCompletion
import io.tether.qvac.sdk.generated.schema.LoadModelSrcRequestLlamacppCompletionModelConfig
import io.tether.qvac.sdk.generated.schema.ModelFitPolicy
import io.tether.qvac.sdk.jvm.JvmBareKitTransport
import io.tether.qvac.sdk.models
import io.tether.qvac.sdk.serverLogs
import kotlin.system.exitProcess
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking

fun main(): Unit = runBlocking {
    val client = QvacClient(JvmBareKitTransport.connect())
    // Answers go to the SDK server log stream, not stdout.
    val verdicts = launch {
        client.serverLogs(SDK_LOG_ID)
            .catch { }
            .collect { log -> if ("[advisory-fit:" in log.message) println("▸ ${log.message}") }
    }
    val loaded = try {
        // gpt-oss-20B fits here at the default KV cache type and does not at f32.
        val model = Models.GPT_OSS_20B_INST_Q4_K_M
        val response = client.models.load(
            LoadModelRequest.LoadModelSrcRequest(
                LoadModelSrcRequest.LlamacppCompletion(
                    LoadModelSrcRequestLlamacppCompletion(
                        modelSrc = model.src,
                        modelName = model.name,
                        modelConfig = LoadModelSrcRequestLlamacppCompletionModelConfig(
                            ctxSize = 131072.0,
                            cacheTypeK = "f32",
                            cacheTypeV = "f32",
                        ),
                        modelFit = LoadModelFit(policy = ModelFitPolicy.REFUSE),
                    ),
                ),
            ),
        )
        response.modelId ?: error(response.error ?: "loadModel failed")
        println("▸ Loaded — the fit check passed this one here")
        true
    } catch (refused: QvacKnownException.ServerModelFitRefused) {
        System.err.println("✖ ${refused.message}")
        false
    } finally {
        verdicts.cancelAndJoin()
        client.close()
    }
    if (!loaded) exitProcess(1)
}
