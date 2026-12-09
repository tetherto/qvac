#pragma once

#include <cmath>
#include <cstdint>
#include <optional>
#include <string>

#include <audiogen-cpp/coreml_options.h>

#include "inference-addon-cpp/Errors.hpp"

namespace qvac::audiogenggml {

// The ACE-Step VAE decoder's resolved Core ML keys of the JS configuration
// (or assessFit request), as plain values. JS (lib/coreml.js) resolves them
// from the flat coreml* keys and decides every default; an absent key stays
// unset, so the engine resolves it (ACESTEP_COREML_* environment, then its
// own default).
struct CoremlFields {
  std::optional<std::string> use;
  std::optional<std::string> generate;
  std::optional<std::string> wait;
  std::optional<std::string> prewarm;
  std::optional<std::string> cacheDir;
  std::optional<std::string> computeUnits;
  std::optional<double> strictWaitMs;
  std::optional<double> memoryBudgetBytes;
  std::optional<bool> memoryDegrade;
};

[[noreturn]] inline void
throwInvalidCoreml(const char* key, const std::string& expected) {
  throw qvac_errors::StatusError(
      qvac_errors::general_error::InvalidArgument,
      std::string(key) + " must be " + expected);
}

inline tts_cpp::acestep::CoremlOptions::Use
parseCoremlUse(const std::string& value) {
  using Use = tts_cpp::acestep::CoremlOptions::Use;
  if (value == "auto")
    return Use::automatic;
  if (value == "off")
    return Use::off;
  if (value == "require")
    return Use::require;
  throwInvalidCoreml("coremlUse", "auto, off or require");
}

inline tts_cpp::acestep::CoremlOptions::Generate
parseCoremlGenerate(const std::string& value) {
  using Generate = tts_cpp::acestep::CoremlOptions::Generate;
  if (value == "never")
    return Generate::never;
  if (value == "background")
    return Generate::background;
  throwInvalidCoreml("coremlGenerate", "never or background");
}

inline tts_cpp::acestep::CoremlOptions::Wait
parseCoremlWait(const std::string& value) {
  using Wait = tts_cpp::acestep::CoremlOptions::Wait;
  if (value == "none")
    return Wait::none;
  if (value == "construct")
    return Wait::construct;
  if (value == "call")
    return Wait::call;
  throwInvalidCoreml("coremlWait", "none, construct or call");
}

inline tts_cpp::acestep::CoremlOptions::Prewarm
parseCoremlPrewarm(const std::string& value) {
  using Prewarm = tts_cpp::acestep::CoremlOptions::Prewarm;
  if (value == "none")
    return Prewarm::none;
  if (value == "minimal")
    return Prewarm::minimal;
  if (value == "predicted")
    return Prewarm::predicted;
  if (value == "all")
    return Prewarm::all;
  throwInvalidCoreml("coremlPrewarm", "none, minimal, predicted or all");
}

inline std::string parseCoremlComputeUnits(const std::string& value) {
  if (value == "all" || value == "cpu_and_ane" || value == "cpu_and_gpu" ||
      value == "cpu_only") {
    return value;
  }
  throwInvalidCoreml(
      "coremlComputeUnits", "all, cpu_and_ane, cpu_and_gpu or cpu_only");
}

inline std::string parseCoremlCacheDir(const std::string& value) {
  if (value.empty() || value.find('\0') != std::string::npos) {
    throwInvalidCoreml(
        "coremlCache", "a non-empty string without NUL characters");
  }
  return value;
}

// 2^53 - 1: the largest integer a JS number holds exactly.
inline constexpr double K_COREML_MAXIMUM_SAFE_INTEGER = 9007199254740991.0;

inline int64_t
parseCoremlInteger(double value, const char* key, int64_t minimum) {
  if (!std::isfinite(value) || std::trunc(value) != value ||
      value < static_cast<double>(minimum) ||
      value > K_COREML_MAXIMUM_SAFE_INTEGER) {
    throwInvalidCoreml(
        key, "a safe integer of at least " + std::to_string(minimum));
  }
  return static_cast<int64_t>(value);
}

inline tts_cpp::acestep::CoremlOptions
toCoremlOptions(const CoremlFields& fields) {
  tts_cpp::acestep::CoremlOptions options;
  if (fields.use)
    options.use = parseCoremlUse(*fields.use);
  if (fields.generate)
    options.generate = parseCoremlGenerate(*fields.generate);
  if (fields.wait)
    options.wait = parseCoremlWait(*fields.wait);
  if (fields.prewarm)
    options.prewarm = parseCoremlPrewarm(*fields.prewarm);
  if (fields.cacheDir)
    options.cache_dir = parseCoremlCacheDir(*fields.cacheDir);
  if (fields.computeUnits)
    options.compute_units = parseCoremlComputeUnits(*fields.computeUnits);
  if (fields.strictWaitMs) {
    options.strict_wait_ms =
        parseCoremlInteger(*fields.strictWaitMs, "coremlStrictWaitMs", 0);
  }
  if (fields.memoryBudgetBytes) {
    options.memory_budget_bytes = parseCoremlInteger(
        *fields.memoryBudgetBytes, "coremlMemoryBudgetBytes", 1);
  }
  if (fields.memoryDegrade) {
    if (!options.memory_budget_bytes) {
      throwInvalidCoreml(
          "coremlMemoryDegrade", "used together with coremlMemoryBudgetBytes");
    }
    options.memory_degrade = *fields.memoryDegrade;
  }
  return options;
}

} // namespace qvac::audiogenggml
