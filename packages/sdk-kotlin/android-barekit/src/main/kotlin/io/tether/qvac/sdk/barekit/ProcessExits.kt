package io.tether.qvac.sdk.barekit

import android.app.ActivityManager
import android.app.Application
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import android.system.OsConstants
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * How Android says earlier processes with this process's name ended, for
 * `getLastRuntimeExit()`. Empty before Android 11, which keeps no record.
 */
internal fun processExits(context: Context): JsonArray {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return JsonArray(emptyList())
    val manager = context.getSystemService(ActivityManager::class.java)
    val name = Application.getProcessName()
    return buildJsonArray {
        for (exit in manager.getHistoricalProcessExitReasons(null, 0, 0)) {
            if (exit.processName != name) continue
            val reason = exitReason(exit.reason, exit.status) ?: continue
            add(
                buildJsonObject {
                    put("pid", exit.pid)
                    put("reason", reason)
                    put("at", exit.timestamp)
                },
            )
        }
    }
}

/** Null when Android does not say more than that the process ended. */
internal fun exitReason(reason: Int, status: Int): String? = when (reason) {
    ApplicationExitInfo.REASON_CRASH,
    ApplicationExitInfo.REASON_CRASH_NATIVE,
    ApplicationExitInfo.REASON_ANR,
    -> "crashed"
    ApplicationExitInfo.REASON_LOW_MEMORY -> "out-of-memory"
    ApplicationExitInfo.REASON_USER_REQUESTED,
    ApplicationExitInfo.REASON_USER_STOPPED,
    -> "user"
    // The status is the signal. SIGKILL has too many senders to name a cause.
    ApplicationExitInfo.REASON_SIGNALED -> if (status in FAULT_SIGNALS) "crashed" else null
    else -> null
}

private val FAULT_SIGNALS = setOf(
    OsConstants.SIGABRT,
    OsConstants.SIGBUS,
    OsConstants.SIGFPE,
    OsConstants.SIGILL,
    OsConstants.SIGSEGV,
)
