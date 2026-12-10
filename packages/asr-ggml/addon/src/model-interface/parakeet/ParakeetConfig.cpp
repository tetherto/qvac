#include "ParakeetConfig.hpp"

#include <array>
#include <cstddef>
#include <string_view>
#include <utility>

#include "inference-addon-cpp/Errors.hpp"

namespace qvac::asrggml::parakeet {

namespace {

using CoremlOptions = ::parakeet::CoremlOptions;

template <typename Enum, size_t N>
using NameTable = std::array<std::pair<std::string_view, Enum>, N>;

// The JS spellings of the engine's Core ML enums.
constexpr NameTable<CoremlOptions::Use, 3> USE_NAMES{{
    {"auto", CoremlOptions::Use::automatic},
    {"off", CoremlOptions::Use::off},
    {"require", CoremlOptions::Use::require},
}};

constexpr NameTable<CoremlOptions::Generate, 2> GENERATE_NAMES{{
    {"never", CoremlOptions::Generate::never},
    {"background", CoremlOptions::Generate::background},
}};

constexpr NameTable<CoremlOptions::Wait, 3> WAIT_NAMES{{
    {"none", CoremlOptions::Wait::none},
    {"construct", CoremlOptions::Wait::construct},
    {"call", CoremlOptions::Wait::call},
}};

constexpr NameTable<CoremlOptions::Prewarm, 4> PREWARM_NAMES{{
    {"none", CoremlOptions::Prewarm::none},
    {"minimal", CoremlOptions::Prewarm::minimal},
    {"predicted", CoremlOptions::Prewarm::predicted},
    {"all", CoremlOptions::Prewarm::all},
}};

constexpr NameTable<bool, 4> COMPUTE_UNIT_NAMES{{
    {"all", true},
    {"cpu_and_ane", true},
    {"cpu_and_gpu", true},
    {"cpu_only", true},
}};

template <typename Enum, size_t N>
Enum parseCoremlValue(
    const std::string& value, const NameTable<Enum, N>& names,
    const char* key) {
  std::string accepted;
  for (const auto& [name, parsed] : names) {
    if (value == name)
      return parsed;
    accepted += accepted.empty() ? "" : ", ";
    accepted += "'" + std::string(name) + "'";
  }
  throw qvac_errors::StatusError(
      qvac_errors::general_error::InvalidArgument,
      std::string(key) + " must be one of " + accepted + " (got '" + value +
          "')");
}

} // namespace

CoremlOptions::Use parseCoremlUse(const std::string& value) {
  return parseCoremlValue(value, USE_NAMES, "coremlUse");
}

CoremlOptions::Generate parseCoremlGenerate(const std::string& value) {
  return parseCoremlValue(value, GENERATE_NAMES, "coremlGenerate");
}

CoremlOptions::Wait parseCoremlWait(const std::string& value) {
  return parseCoremlValue(value, WAIT_NAMES, "coremlWait");
}

CoremlOptions::Prewarm parseCoremlPrewarm(const std::string& value) {
  return parseCoremlValue(value, PREWARM_NAMES, "coremlPrewarm");
}

void validateCoremlComputeUnits(const std::string& value) {
  (void)parseCoremlValue(value, COMPUTE_UNIT_NAMES, "coremlComputeUnits");
}

bool coremlOptionsEqual(const CoremlOptions& lhs, const CoremlOptions& rhs) {
  return lhs.use == rhs.use && lhs.generate == rhs.generate &&
         lhs.wait == rhs.wait && lhs.prewarm == rhs.prewarm &&
         lhs.cache_dir == rhs.cache_dir &&
         lhs.compute_units == rhs.compute_units &&
         lhs.strict_wait_ms == rhs.strict_wait_ms &&
         lhs.memory_budget_bytes == rhs.memory_budget_bytes;
}

} // namespace qvac::asrggml::parakeet
