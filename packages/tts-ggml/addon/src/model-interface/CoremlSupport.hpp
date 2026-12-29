#pragma once

#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <utility>

#include <inference-addon-cpp/Errors.hpp>
#include <tts-cpp/coreml_options.h>

namespace qvac::ttsggml {

// The coremlPrewarm() calls in flight on one model, so its teardown can stop
// them. A prewarm's worker keeps the model, and the engine, alive until the
// call returns; with `wait` that is when every requested sidecar is ready or
// has failed. stop() cancels the engines those calls wait on (an engine's
// cancel() ends a waiting prewarm at its next check), and from then on every
// call throws, including one that finishes after stop().
class CoremlPrewarmGate {
public:
  // Runs `prewarm` with `cancel` registered for stop(). `cancel` runs under
  // the gate's lock, so it must only signal (an engine's cancel() sets
  // flags).
  std::string
  run(std::function<void()> cancel,
      const std::function<std::string()>& prewarm) {
    uint64_t id = 0;
    {
      const std::lock_guard<std::mutex> lock(mutex_);
      if (stopped_) {
        throwStopped();
      }
      id = nextId_++;
      cancels_.emplace(id, std::move(cancel));
    }
    std::string json;
    try {
      json = prewarm();
    } catch (...) {
      leave(id);
      throw;
    }
    if (leave(id)) {
      throwStopped();
    }
    return json;
  }

  // For teardown; does not block.
  void stop() {
    const std::lock_guard<std::mutex> lock(mutex_);
    stopped_ = true;
    for (auto& entry : cancels_) {
      entry.second();
    }
  }

private:
  [[noreturn]] static void throwStopped() {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InternalError,
        "coremlPrewarm: stopped because the model was unloaded");
  }

  // Unregisters a call; true when stop() ran.
  bool leave(uint64_t id) {
    const std::lock_guard<std::mutex> lock(mutex_);
    cancels_.erase(id);
    return stopped_;
  }

  std::mutex mutex_;
  bool stopped_ = false;
  uint64_t nextId_ = 0;
  std::map<uint64_t, std::function<void()>> cancels_;
};

// The Core ML queries the JS binding forwards to a loaded engine
// (getCoremlStatus / coremlPrewarm). Each returns the engine's JSON, or
// nullopt when no engine is loaded or the engine has no such entry point.
// The native destroyInstance() calls stopCoremlPrewarms() before it releases
// the model.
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

  void stopCoremlPrewarms() { prewarmGate_.stop(); }

protected:
  CoremlPrewarmGate& prewarmGate() { return prewarmGate_; }

private:
  CoremlPrewarmGate prewarmGate_;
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

// The engine's prewarm, through the model's gate so a teardown can stop it.
// The registered cancel holds a plain pointer: the gate drops it before this
// call, which keeps the engine alive, returns.
template <typename Engine>
std::optional<std::string> coremlPrewarmOf(
    CoremlPrewarmGate& gate, const std::shared_ptr<Engine>& engine,
    tts_cpp::CoremlOptions::Prewarm scope, bool wait) {
  if (!engine) {
    return std::nullopt;
  }
  Engine* raw = engine.get();
  return gate.run(
      [raw] { raw->cancel(); },
      [&engine, scope, wait] { return engine->coreml_prewarm(scope, wait); });
}

} // namespace qvac::ttsggml
