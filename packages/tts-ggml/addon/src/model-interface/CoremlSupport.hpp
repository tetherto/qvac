#pragma once

#include <memory>
#include <mutex>
#include <optional>
#include <string>

#include <tts-cpp/coreml_options.h>

namespace qvac::ttsggml {

// The Core ML queries the JS binding forwards to a loaded engine
// (getCoremlStatus / coremlPrewarm). Each returns the engine's JSON, or
// nullopt when no engine is loaded or the engine has no such entry point.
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
  if (!engine) {
    return std::nullopt;
  }
  return engine->coreml_status();
}

template <typename Engine>
std::optional<std::string> coremlPrewarmOf(
    const std::shared_ptr<Engine>& engine,
    tts_cpp::CoremlOptions::Prewarm scope, bool wait) {
  if (!engine) {
    return std::nullopt;
  }
  return engine->coreml_prewarm(scope, wait);
}

} // namespace qvac::ttsggml
