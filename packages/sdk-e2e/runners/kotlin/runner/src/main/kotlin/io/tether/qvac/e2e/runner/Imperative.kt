package io.tether.qvac.e2e.runner

import io.tether.qvac.sdk.QvacClient

/** What a hand-written body runs against. */
class BodyContext(
    /** The runner's own client, the owner of the runtime under test. */
    val client: QvacClient,
    val resources: Resources,
    /** The worker under [client], which a body may end and restart. */
    val worker: RestartableTransport,
)

/** A hand-written body for a definition that cannot be data: `(context, params, expectation)`. */
typealias Body = suspend (BodyContext, Map<String, Any?>, Map<String, Any?>) -> StepResult

/** testId -> the body that runs it on this client. */
val IMPERATIVE: Map<String, Body> = mapOf(
    "model-fit-invalid-settings" to ::modelFitInvalidSettings,
    "model-fit-refuse-load" to ::modelFitRefuseLoad,
    "shared-runtime-two-callers" to { context, params, _ -> sharedRuntimeTwoCallers(context, params) },
    "shared-runtime-replaced" to { context, _, _ -> sharedRuntimeReplaced(context) },
)
