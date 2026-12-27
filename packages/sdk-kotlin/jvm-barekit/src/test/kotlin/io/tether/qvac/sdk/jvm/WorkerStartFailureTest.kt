package io.tether.qvac.sdk.jvm

import io.tether.qvac.sdk.QvacWorkerStartException
import io.tether.qvac.sdk.startFailureAfterClose
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertSame
import kotlin.test.assertTrue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import to.holepunch.bare.stow.host.WorkerError

class WorkerStartFailureTest {
    @Test
    fun aStartThatEndsWithoutAReportedExitBlocksLaterStarts() = runBlocking {
        for (code in listOf("WORKER_TIMEOUT", "WORKER_CLOSED", "WORKER_KILLED", "TRANSPORT_ERROR")) {
            assertEquals(1, uncleanStopsAfterAStartFailingWith(WorkerError("failed", code = code)), code)
        }
    }

    @Test
    fun aStartThatEndsWithAReportedExitLeavesTheProcessUsable() = runBlocking {
        for (code in listOf("WORKER_EXITED", "WORKER_ERROR")) {
            assertEquals(0, uncleanStopsAfterAStartFailingWith(WorkerError("failed", code = code)), code)
        }
    }

    @Test
    fun aStartThatFailsBeforeTheWorkletRunsLeavesTheProcessUsable() = runBlocking {
        assertEquals(0, uncleanStopsAfterAStartFailingWith(IllegalStateException("no bundle")))
    }

    @Test
    fun aCancelledStartIsRethrownAndLeavesTheProcessUsable() = runBlocking {
        val cancelled = CancellationException("cancelled")
        var uncleanStops = 0
        val thrown = assertFailsWith<CancellationException> {
            JvmBareKitTransport.startWorker(onUncleanStop = { uncleanStops++ }) { throw cancelled }
        }
        assertSame(cancelled, thrown)
        assertEquals(0, uncleanStops)
    }

    @Test
    fun aStartRefusedAfterAnUncleanStopCannotSucceedWhenMadeAgain() {
        val refused = assertFailsWith<QvacWorkerStartException> {
            JvmBareKitTransport.refuseAfterUncleanStop(stopped = true)
        }
        assertFalse(refused.recoverable)
        JvmBareKitTransport.refuseAfterUncleanStop(stopped = false)
    }

    @Test
    fun aStartThatFailsWithoutAnUncleanStopCanBeMadeAgain() = runBlocking {
        val failed = assertFailsWith<QvacWorkerStartException> {
            JvmBareKitTransport.startWorker(onUncleanStop = {}) { throw WorkerError("failed", code = "WORKER_EXITED") }
        }
        assertTrue(failed.recoverable)
    }

    @Test
    fun theStartThatEndsWithoutAReportedExitSaysItCannotSucceedAgain() = runBlocking {
        val failed = assertFailsWith<QvacWorkerStartException> {
            JvmBareKitTransport.startWorker(onUncleanStop = {}) { throw WorkerError("failed", code = "WORKER_TIMEOUT") }
        }
        assertFalse(failed.recoverable)
    }

    @Test
    fun aStartWhoseWorkerStoppedUncleanlyWhileClosedSaysItCannotSucceedAgain() {
        val timedOut = QvacWorkerStartException("QVAC worker did not start")
        assertFalse((startFailureAfterClose(timedOut, uncleanStop = true) as QvacWorkerStartException).recoverable)
        assertSame(timedOut, startFailureAfterClose(timedOut, uncleanStop = false))
    }

    private suspend fun uncleanStopsAfterAStartFailingWith(error: Throwable): Int {
        var uncleanStops = 0
        val thrown = assertFailsWith<QvacWorkerStartException> {
            JvmBareKitTransport.startWorker(onUncleanStop = { uncleanStops++ }) { throw error }
        }
        assertSame(error, thrown.cause)
        return uncleanStops
    }
}
