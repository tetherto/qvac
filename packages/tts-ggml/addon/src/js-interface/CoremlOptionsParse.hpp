#pragma once

#include <array>
#include <cmath>
#include <cstdint>
#include <optional>
#include <string>

#include <tts-cpp/coreml_options.h>

#include "inference-addon-cpp/Errors.hpp"

namespace qvac::ttsggml {

// The Core ML keys of a createInstance, reload or assessFit configuration.
// The JS wrapper resolves the `coreml` switch into coremlUse / coremlGenerate
// and passes the other keys as given; none of them is accepted per call.
inline constexpr std::array<const char*, 9> COREML_OPTION_KEYS = {
    "coreml",
    "coremlCache",
    "coremlUse",
    "coremlGenerate",
    "coremlWait",
    "coremlComputeUnits",
    "coremlPrewarm",
    "coremlStrictWaitMs",
    "coremlMemoryBudgetBytes",
};

// The resolved coreml* keys as JSAdapter reads them: each field is unset when
// its key is absent.
struct CoremlOptionFields {
  std::optional<std::string> use;
  std::optional<std::string> generate;
  std::optional<std::string> wait;
  std::optional<std::string> prewarm;
  std::optional<std::string> cacheDir;
  std::optional<std::string> computeUnits;
  std::optional<double> strictWaitMs;
  std::optional<double> memoryBudgetBytes;
};

namespace coreml_parse {

// JS numbers are exact integers up to 2^53 - 1.
inline constexpr double MAX_EXACT_INTEGER = 9007199254740991.0;

[[noreturn]] inline void invalid(const std::string& message) {
  throw qvac_errors::StatusError(
      qvac_errors::general_error::InvalidArgument, message);
}

inline int64_t wholeNumber(double value, const char* key, double minimum) {
  if (!std::isfinite(value) || std::trunc(value) != value || value < minimum ||
      value > MAX_EXACT_INTEGER) {
    invalid(
        std::string(key) + " must be an integer from " +
        std::to_string(static_cast<int64_t>(minimum)) +
        " to Number.MAX_SAFE_INTEGER");
  }
  return static_cast<int64_t>(value);
}

} // namespace coreml_parse

inline tts_cpp::CoremlOptions::Use parseCoremlUse(const std::string& value) {
  using Use = tts_cpp::CoremlOptions::Use;
  if (value == "auto")
    return Use::automatic;
  if (value == "off")
    return Use::off;
  if (value == "require")
    return Use::require;
  coreml_parse::invalid("coremlUse must be auto, off or require");
}

inline tts_cpp::CoremlOptions::Generate
parseCoremlGenerate(const std::string& value) {
  using Generate = tts_cpp::CoremlOptions::Generate;
  if (value == "never")
    return Generate::never;
  if (value == "background")
    return Generate::background;
  coreml_parse::invalid("coremlGenerate must be never or background");
}

inline tts_cpp::CoremlOptions::Wait parseCoremlWait(const std::string& value) {
  using Wait = tts_cpp::CoremlOptions::Wait;
  if (value == "none")
    return Wait::none;
  if (value == "construct")
    return Wait::construct;
  if (value == "call")
    return Wait::call;
  coreml_parse::invalid("coremlWait must be none, construct or call");
}

// Also the scope of coremlPrewarm(), hence the key is a parameter.
inline tts_cpp::CoremlOptions::Prewarm
parseCoremlPrewarm(const std::string& value, const char* key) {
  using Prewarm = tts_cpp::CoremlOptions::Prewarm;
  if (value == "none")
    return Prewarm::none;
  if (value == "minimal")
    return Prewarm::minimal;
  if (value == "predicted")
    return Prewarm::predicted;
  if (value == "all")
    return Prewarm::all;
  coreml_parse::invalid(
      std::string(key) + " must be none, minimal, predicted or all");
}

inline std::string parseCoremlComputeUnits(const std::string& value) {
  if (value == "all" || value == "cpu_and_ane" || value == "cpu_and_gpu" ||
      value == "cpu_only") {
    return value;
  }
  coreml_parse::invalid(
      "coremlComputeUnits must be all, cpu_and_ane, cpu_and_gpu or cpu_only");
}

// Validates every field and converts it to tts-cpp's CoremlOptions. An absent
// field stays unset, so the engine resolves it (environment, then default).
inline tts_cpp::CoremlOptions
toCoremlOptions(const CoremlOptionFields& fields) {
  tts_cpp::CoremlOptions options;
  if (fields.use)
    options.use = parseCoremlUse(*fields.use);
  if (fields.generate)
    options.generate = parseCoremlGenerate(*fields.generate);
  if (fields.wait)
    options.wait = parseCoremlWait(*fields.wait);
  if (fields.prewarm)
    options.prewarm = parseCoremlPrewarm(*fields.prewarm, "coremlPrewarm");
  if (fields.cacheDir) {
    // An explicit empty directory would also hide QVAC_COREML_CACHE_DIR.
    if (fields.cacheDir->empty())
      coreml_parse::invalid("coremlCache must not be empty");
    options.cache_dir = *fields.cacheDir;
  }
  if (fields.computeUnits)
    options.compute_units = parseCoremlComputeUnits(*fields.computeUnits);
  if (fields.strictWaitMs) {
    options.strict_wait_ms = coreml_parse::wholeNumber(
        *fields.strictWaitMs, "coremlStrictWaitMs", 0);
  }
  if (fields.memoryBudgetBytes) {
    options.memory_budget_bytes = coreml_parse::wholeNumber(
        *fields.memoryBudgetBytes, "coremlMemoryBudgetBytes", 1);
  }
  return options;
}

} // namespace qvac::ttsggml
