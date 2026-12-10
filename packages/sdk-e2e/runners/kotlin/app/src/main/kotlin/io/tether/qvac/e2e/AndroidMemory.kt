package io.tether.qvac.e2e

import android.os.Debug
import io.tether.qvac.e2e.consumer.MemoryReading
import io.tether.qvac.e2e.consumer.MemorySampler
import java.io.File

/**
 * The app samples itself, so Device Farm runs get memory too. The worker runs in this process.
 * Series match `dumpsys meminfo`.
 */
object AndroidMemory : MemorySampler {
    private val procField = Regex("""^(\w+):\s+(\d+) kB""")

    override fun read(): List<MemoryReading> = buildList {
        val status = procKb("/proc/self/status")
        status["VmRSS"]?.let { add(MemoryReading("status.VmRSS", it, peakKb = status["VmHWM"])) }
        val info = Debug.MemoryInfo().also(Debug::getMemoryInfo)
        add(MemoryReading("meminfo.totalPss", info.totalPss.toLong()))
        // dumpsys's TOTAL SWAP PSS; skipped on kernels without smaps_rollup.
        procKb("/proc/self/smaps_rollup")["SwapPss"]?.let { add(MemoryReading("meminfo.swapPss", it)) }
        stat(info, "summary.native-heap")?.let { add(MemoryReading("meminfo.nativeHeap", it)) }
        stat(info, "summary.graphics")?.let { add(MemoryReading("meminfo.graphics", it)) }
    }

    private fun stat(info: Debug.MemoryInfo, name: String): Long? = info.getMemoryStat(name)?.toLongOrNull()

    private fun procKb(path: String): Map<String, Long> {
        val lines = try {
            File(path).readLines()
        } catch (_: Exception) {
            return emptyMap()
        }
        return lines.mapNotNull { line ->
            procField.find(line)?.let { it.groupValues[1] to it.groupValues[2].toLong() }
        }.toMap()
    }
}
