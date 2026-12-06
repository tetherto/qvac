#pragma once

#include <atomic>
#include <functional>
#include <mutex>
#include <utility>

namespace qvac::audiogenggml {

// Whole-model cancellation for one audiogen engine (ACE-Step or MiniMax).
//
// Both engines clear their cancel flag when a generate() or understand() call
// returns, and keep a cancel() that lands after that for the next call, which
// then returns empty output as though it had been cancelled. A model must
// therefore never leave its engine armed once the engine call is over: a
// cancel that arrives while the model converts the engine's output would turn
// the next job into empty audio reported as a success.
//
// So a cancel reaches the engine only while one of the model's engine calls is
// in flight, and when one did, the end of that call runs `consume`, which must
// leave the engine disarmed. The engines expose no reset, so the models arm
// the engine and make a call that returns at its first cancellation check.
//
// A cancel requested between jobs is not forwarded and stays pending for the
// next job, which fails as cancelled before reaching the engine: the
// single-job scheduler can dispatch a cancel after it has started a job but
// before the job's process() runs, and that cancel must not be lost.
class EngineCancellation {
public:
  using Action = std::function<void()>;

  // IModelCancel::cancel(), from any thread: cancel the current or next job,
  // and the engine call in flight, if there is one.
  void request() {
    std::lock_guard lock(mutex_);
    requested_.store(true);
    if (cancelEngine_) {
      cancelEngine_();
      forwarded_ = true;
    }
  }

  [[nodiscard]] bool requested() const noexcept { return requested_.load(); }

  // One process() call: its end clears the job's request.
  class JobScope {
  public:
    explicit JobScope(EngineCancellation& owner) : owner_(owner) {}
    ~JobScope() { owner_.requested_.store(false); }

    JobScope(const JobScope&) = delete;
    JobScope& operator=(const JobScope&) = delete;
    JobScope(JobScope&&) = delete;
    JobScope& operator=(JobScope&&) = delete;

  private:
    EngineCancellation& owner_;
  };

  // One engine call. While it lives, request() calls `cancelEngine`; a
  // request already made reaches the engine before the call starts, so the
  // engine sees it at entry. If any did, destruction runs `consume`.
  class EngineCall {
  public:
    EngineCall(EngineCancellation& owner, Action cancelEngine, Action consume)
        : owner_(owner) {
      std::lock_guard lock(owner_.mutex_);
      owner_.cancelEngine_ = std::move(cancelEngine);
      owner_.consume_ = std::move(consume);
      owner_.forwarded_ = false;
      if (owner_.requested_.load() && owner_.cancelEngine_) {
        owner_.cancelEngine_();
        owner_.forwarded_ = true;
      }
    }

    ~EngineCall() {
      Action consume;
      {
        std::lock_guard lock(owner_.mutex_);
        owner_.cancelEngine_ = nullptr;
        if (owner_.forwarded_)
          consume = std::move(owner_.consume_);
        owner_.consume_ = nullptr;
        owner_.forwarded_ = false;
      }
      if (!consume)
        return;
      // A throwing consume still passes through the engine's own cancellation
      // scope, which clears the flag on every exit path.
      try {
        consume();
      } catch (...) { // NOLINT(bugprone-empty-catch)
      }
    }

    EngineCall(const EngineCall&) = delete;
    EngineCall& operator=(const EngineCall&) = delete;
    EngineCall(EngineCall&&) = delete;
    EngineCall& operator=(EngineCall&&) = delete;

  private:
    EngineCancellation& owner_;
  };

private:
  std::atomic_bool requested_{false};
  std::mutex mutex_;
  Action cancelEngine_;
  Action consume_;
  bool forwarded_ = false;
};

} // namespace qvac::audiogenggml
