package io.tether.qvac.e2e.runner

import io.tether.qvac.sdk.QvacException
import kotlin.math.floor
import kotlin.math.max

private const val GIB = 1073741824.0
private val DEFAULT_FIT_SETTINGS: Map<String, Any?> = mapOf("strategy" to "use-free-memory")
private val LLAMA_MODEL_TYPES = setOf("llamacpp-completion", "llamacpp-embedding")

private fun fitCandidate(args: Resources.LoadArgs): Map<String, Any?> = buildMap {
    put("modelSrc", args.src)
    put("modelType", args.type)
    args.config?.let { put("modelConfig", it) }
}

private fun pinnedToCpu(args: Resources.LoadArgs): Boolean =
    args.type in LLAMA_MODEL_TYPES && jsString(fromJson(args.config?.get("device"))).lowercase() == "cpu"

/** The pool's reserve, `reserveBytes` or the smaller of 1 GiB and 10% of its figure, and the limit that leaves. */
private fun expectedLimit(pool: Map<String, Any?>, settings: Map<String, Any?>): Pair<Double?, Double?> {
    val base = asDouble(pool[if (settings["strategy"] == "use-free-memory") "freeBytes" else "totalBytes"])
        ?: return null to null
    val reserve = asDouble(settings["reserveBytes"]) ?: minOf(GIB, floor(base * 0.1))
    return reserve to max(0.0, base - reserve)
}

private fun expectedVerdict(answer: Map<String, Any?>): String {
    val pools = asList(answer["pools"]).map(::asMap)
    val short = pools.any { pool ->
        val limit = asDouble(pool["limitBytes"])
        limit != null && asDouble(pool["usedBytes"])!! > limit
    }
    if (short) return "does-not-fit"
    val unmeasured = pools.isEmpty() ||
        asList(answer["models"]).any { asMap(it)["status"] == "unknown" } ||
        pools.any { it["limitBytes"] == null }
    return if (unmeasured) "unknown" else "fits"
}

private fun judgedChecks(answer: Map<String, Any?>, settings: Map<String, Any?>): Map<String, Boolean> {
    val reported = asMap(answer["settings"])
    return linkedMapOf(
        "settingsReported" to (reported["strategy"] == settings["strategy"] &&
            asDouble(reported["reserveBytes"]) == asDouble(settings["reserveBytes"])),
        "availableFollowsSettings" to asList(answer["pools"]).map(::asMap).all {
            (asDouble(it["reserveBytes"]) to asDouble(it["limitBytes"])) == expectedLimit(it, reported)
        },
        "verdictFollowsPools" to (answer["verdict"] == expectedVerdict(answer)),
    )
}

suspend fun modelFitInvalidSettings(
    context: BodyContext,
    params: Map<String, Any?>,
    expectation: Map<String, Any?>,
): StepResult {
    val dep = jsString(params["dep"])
    val candidate = fitCandidate(context.resources.loadArgs(context.resources.sourceOf(dep)))
    val invalid = asList(params["invalid"]).map(::asMap)
    val wrong = mutableListOf<String>()
    for (check in invalid) {
        val key = check.keys.first()
        try {
            Wire(context.client).send(mapOf("type" to "assessModelFit", "models" to listOf(candidate)) + check)
            wrong += "${describe(check)} was accepted"
        } catch (error: QvacException) {
            if (key !in error.message.orEmpty()) wrong += "${describe(check)} failed with: ${error.message}"
        }
    }
    if (wrong.isNotEmpty()) return StepResult.fail("Invalid settings mishandled: ${wrong.joinToString("; ")}")
    return Validation.validate("dep=$dep, refused ${invalid.size} invalid settings", expectation)
}

suspend fun modelFitRefuseLoad(
    context: BodyContext,
    params: Map<String, Any?>,
    expectation: Map<String, Any?>,
): StepResult {
    val dep = jsString(params["dep"])
    val check = asMap(params["check"])
    val args = context.resources.loadArgs(context.resources.sourceOf(dep))
    val wire = Wire(context.client)
    val answer = wire.send(mapOf("type" to "assessModelFit", "models" to listOf(fitCandidate(args))) + check)
    val checks = judgedChecks(answer, DEFAULT_FIT_SETTINGS + check)
    val verdict = jsString(answer["verdict"])
    val summary = "dep=$dep, verdict=$verdict, pools=${describe(answer["pools"])}, checks=$checks"
    if (!checks.values.all { it }) return StepResult.fail("Assessment mismatch: $summary")

    if (pinnedToCpu(args)) {
        if (verdict != "unknown") return StepResult.fail("A CPU load answered $verdict, owed unknown")
        return Validation.validate("$summary, cpu=true", expectation)
    }
    if (verdict != "does-not-fit") return StepResult.fail("The assessment did not refuse: $summary")

    // A load of a resident model shares it without a fit check.
    context.resources.evict(dep)
    val load = buildMap {
        put("type", "loadModel")
        putAll(fitCandidate(args))
        args.sha256Checksum?.let { put("sha256Checksum", it) }
        put("modelFit", mapOf("policy" to "refuse") + check)
    }
    try {
        val response = wire.send(load)
        (response["modelId"] as? String)?.let { context.resources.adoptTestLoad(it) }
        if (response["success"] == false) {
            return StepResult.fail("Unexpected load error: ${describe(response["error"])}")
        }
        return StepResult.fail("The load under refuse was not stopped: $summary")
    } catch (error: QvacException) {
        val message = error.message.orEmpty()
        if (error.errorName != "MODEL_FIT_REFUSED" || "available" !in message) {
            return StepResult.fail("Unexpected load error: ${error.errorName}: $message")
        }
        return Validation.validate("$summary, refused: $message", expectation)
    }
}
