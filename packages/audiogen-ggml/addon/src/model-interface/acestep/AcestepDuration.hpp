#pragma once

#include <cmath>

namespace qvac::audiogenggml {

// The longest ACE-Step track, in seconds. The pinned engine's LM caps the
// duration it plans at 600 seconds, but casts the requested duration to int
// before that cap (and so does the DiT metadata prompt), so the request must
// be bounded before it reaches the engine.
inline constexpr double K_ACESTEP_MAX_DURATION_SECONDS = 600.0;

// 0 asks the LM to choose the duration; otherwise up to the engine cap.
inline bool isValidAcestepDuration(double seconds) {
  return std::isfinite(seconds) && seconds >= 0.0 &&
         seconds <= K_ACESTEP_MAX_DURATION_SECONDS;
}

} // namespace qvac::audiogenggml
