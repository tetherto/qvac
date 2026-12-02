package io.tether.qvac.e2e.runner

import io.tether.qvac.sdk.QvacClient

/** What a hand-written body runs against. */
class BodyContext(
    /** The runner's own client, the owner of the runtime under test. */
    val client: QvacClient,
    val resources: Resources,
    /** Whether this host can start another JVM for a caller of its runtime. An Android app cannot. */
    val callerProcesses: Boolean,
)

/** A hand-written body for a definition that cannot be data: `(context, params, expectation)`. */
typealias Body = suspend (BodyContext, Map<String, Any?>, Map<String, Any?>) -> StepResult

/** testId -> the body that runs it on this client, as `IMPERATIVE` in runners/python/qvac_e2e/imperative.py. */
val IMPERATIVE: Map<String, Body> = mapOf(
    "shared-runtime-two-callers" to { context, params, _ -> sharedRuntimeTwoCallers(context, params) },
)
