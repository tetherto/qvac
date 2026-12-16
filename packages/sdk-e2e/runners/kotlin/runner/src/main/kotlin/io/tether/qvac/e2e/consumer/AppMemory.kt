package io.tether.qvac.e2e.consumer

/** One `qvac/app-memory` reading in kB. */
data class MemoryReading(val metric: String, val kb: Long, val peakKb: Long? = null)

/** For a client the framework cannot sample from outside, such as an app on a device. */
fun interface MemorySampler {
    fun read(): List<MemoryReading>
}
