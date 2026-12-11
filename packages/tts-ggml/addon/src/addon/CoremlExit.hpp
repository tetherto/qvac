#pragma once

// Process exit while a Core ML compile or load runs.
//
// tts-cpp loads its Core ML models on a worker of its own. A compile or load
// cannot be cancelled, and exit() destroys framework state a running one
// still reads, so a process that exits mid-load can crash inside the
// frameworks. tts-cpp waits for that job at exit when the process's main
// thread is armed. This addon makes its engines in activate() on a worker,
// so the engine never sees the main thread: createInstance() arms it on the
// JS thread instead, which on the desktop (Bare, Node) is the main thread.
// Hosts whose JS thread is not the main thread (a BareKit worklet) call
// coremlShutdownForExit() right before they exit.

#include <cmath>
#include <cstdint>

#include <inference-addon-cpp/Errors.hpp>
#include <tts-cpp/coreml_exit.h>

namespace qvac::ttsggml {

// The longest wait coremlShutdownForExit() asks for: tts-cpp clamps the
// wait to one hour.
inline constexpr int64_t COREML_EXIT_MAX_WAIT_MS = 3'600'000;

// Arms tts-cpp's Core ML exit guard. True only on the process's main thread
// of a build with Core ML; elsewhere it does nothing and returns false.
inline bool armCoremlExitGuard() { return tts_cpp::coreml_arm_exit_guard(); }

// The wait coremlShutdownForExit() passes to tts-cpp: a finite number of
// milliseconds, 0 or more (0 only stops new work). Fractions are dropped and
// waits over an hour are clamped to an hour.
inline int64_t coremlExitTimeoutMs(double timeoutMs) {
  if (!std::isfinite(timeoutMs) || timeoutMs < 0) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument,
        "coremlShutdownForExit: timeoutMs must be a finite number, 0 or more");
  }
  if (timeoutMs >= static_cast<double>(COREML_EXIT_MAX_WAIT_MS)) {
    return COREML_EXIT_MAX_WAIT_MS;
  }
  return static_cast<int64_t>(timeoutMs);
}

} // namespace qvac::ttsggml
