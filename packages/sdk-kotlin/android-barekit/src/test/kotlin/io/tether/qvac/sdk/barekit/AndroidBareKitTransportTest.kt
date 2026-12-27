package io.tether.qvac.sdk.barekit

import io.tether.qvac.sdk.QvacWorkerStartException
import kotlin.test.Test
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse

class AndroidBareKitTransportTest {
    @Test
    fun aStartRefusedAfterAnUncleanStopCannotSucceedWhenMadeAgain() {
        val refused = assertFailsWith<QvacWorkerStartException> {
            AndroidBareKitTransport.refuseAfterUncleanStop(stopped = true)
        }
        assertFalse(refused.recoverable)
        AndroidBareKitTransport.refuseAfterUncleanStop(stopped = false)
    }
}
