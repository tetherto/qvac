#pragma once

#include <concepts>
#include <memory>
#include <mutex>
#include <optional>
#include <string>

#include <tts-cpp/coreml_options.h>

namespace qvac::ttsggml {

// The Core ML queries the JS binding forwards to a loaded engine
// (getCoremlStatus / coremlPrewarm). Each returns the engine's JSON, or
// nullopt when no engine is loaded or the pinned tts-cpp engine has no such
// entry point.
class ICoremlModel {
public:
  ICoremlModel() = default;
  ICoremlModel(const ICoremlModel&) = delete;
  ICoremlModel& operator=(const ICoremlModel&) = delete;
  ICoremlModel(ICoremlModel&&) = delete;
  ICoremlModel& operator=(ICoremlModel&&) = delete;
  virtual ~ICoremlModel() = default;

  virtual std::optional<std::string> coremlStatusJson() const = 0;
  virtual std::optional<std::string>
  coremlPrewarmJson(tts_cpp::CoremlOptions::Prewarm scope, bool wait) = 0;
};

// The tts-cpp engines adopt the shared Core ML runtime one at a time. These
// checks let every model take the same options and report whatever its pinned
// engine supports: an engine without the member keeps today's behaviour, and
// picks the options up with no addon change once a speech pin brings them.
// Models whose pinned engine must have a member static_assert it.

template <typename Options>
concept AcceptsCoremlOptions =
    requires(Options& options, const tts_cpp::CoremlOptions& coreml) {
      options.coreml = coreml;
    };

template <typename Engine>
concept ReportsCoremlStatus = requires(const Engine& engine) {
  { engine.coreml_status() } -> std::convertible_to<std::string>;
};

template <typename Engine>
concept PrewarmsCoreml =
    requires(Engine& engine, tts_cpp::CoremlOptions::Prewarm scope, bool wait) {
      {
        engine.coreml_prewarm(scope, wait)
      } -> std::convertible_to<std::string>;
    };

template <typename Result>
concept ReportsCoremlPending = requires(const Result& result) {
  { result.coreml_pending } -> std::convertible_to<bool>;
};

template <typename Options>
void assignCoremlOptions(
    Options& options, const tts_cpp::CoremlOptions& coreml) {
  if constexpr (AcceptsCoremlOptions<Options>) {
    options.coreml = coreml;
  }
}

// True when a stage of this call ran on ggml only because its Core ML sidecar
// was not ready yet; false for an engine that does not report it.
template <typename Result> bool coremlPending(const Result& result) {
  if constexpr (ReportsCoremlPending<Result>) {
    return result.coreml_pending;
  } else {
    return false;
  }
}

// The installed engine under its model's lock, so a query runs on it even if
// a reload replaces it meanwhile.
template <typename Engine>
std::shared_ptr<Engine>
lockedEngine(std::mutex& mutex, const std::shared_ptr<Engine>& engine) {
  const std::lock_guard<std::mutex> lock(mutex);
  return engine;
}

template <typename Engine>
std::optional<std::string>
coremlStatusOf(const std::shared_ptr<Engine>& engine) {
  if constexpr (ReportsCoremlStatus<Engine>) {
    if (engine) {
      return engine->coreml_status();
    }
  }
  return std::nullopt;
}

template <typename Engine>
std::optional<std::string> coremlPrewarmOf(
    const std::shared_ptr<Engine>& engine,
    tts_cpp::CoremlOptions::Prewarm scope, bool wait) {
  if constexpr (PrewarmsCoreml<Engine>) {
    if (engine) {
      return engine->coreml_prewarm(scope, wait);
    }
  }
  return std::nullopt;
}

} // namespace qvac::ttsggml
