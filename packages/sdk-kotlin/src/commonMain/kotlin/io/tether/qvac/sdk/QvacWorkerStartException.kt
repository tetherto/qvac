package io.tether.qvac.sdk

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive

class QvacWorkerStartException(
    message: String,
    cause: Throwable? = null,
    /**
     * False when no worker can start in this process again: a worker in it
     * stopped before its cleanup finished, and the process has to be restarted.
     */
    val recoverable: Boolean = true,
) : Exception(message, cause)

/**
 * The error a start that failed after its worker launched rethrows once the
 * worker is closed. Closing it can find that the worker stopped before its
 * cleanup finished, which [uncleanStop] then reports, so the error says no
 * start can succeed again.
 */
fun startFailureAfterClose(error: Throwable, uncleanStop: Boolean): Throwable {
    if (error is kotlinx.coroutines.CancellationException) return error
    val failure = error as? QvacWorkerStartException
        ?: QvacWorkerStartException("Failed to start QVAC BareKit worker", error)
    if (!uncleanStop || !failure.recoverable) return failure
    return QvacWorkerStartException(failure.message ?: "Failed to start QVAC BareKit worker", failure.cause, recoverable = false)
}

fun requireSuccessfulWorkerControlResponse(
    operation: String,
    response: JsonObject,
) {
    val success = response["success"]?.jsonPrimitive?.booleanOrNull
    if (success == true) return
    val detail = response["error"]?.jsonPrimitive?.contentOrNull
        ?: if (success == false) "worker rejected the request" else "worker returned an invalid response"
    throw QvacWorkerStartException("QVAC worker $operation failed: $detail")
}
