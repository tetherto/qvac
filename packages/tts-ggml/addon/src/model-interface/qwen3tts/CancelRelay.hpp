#pragma once

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <mutex>
#include <thread>

namespace qvac::ttsggml::qwen3tts {

/**
 * Carries a cancel request into a Fabric Qwen3-TTS call.
 *
 * The engine ignores cancel() until its request is active, and the request
 * only turns active inside synthesize(). A cancel that lands before then, for
 * example while the addon checks the reference file, would be dropped, and a
 * batch synthesis would run to completion. While a call runs, the relay keeps
 * sending a requested cancel to the engine until the call returns.
 */
class CancelRelay {
public:
  static constexpr std::chrono::milliseconds RESEND_INTERVAL{1};

  void request() {
    {
      std::lock_guard lk(mu_);
      requested_.store(true, std::memory_order_relaxed);
    }
    cv_.notify_all();
  }

  void reset() {
    std::lock_guard lk(mu_);
    requested_.store(false, std::memory_order_relaxed);
  }

  bool requested() const { return requested_.load(std::memory_order_relaxed); }

  /** Runs call() on this thread and relays a cancel to engine.cancel(). */
  template <typename Engine, typename Call>
  decltype(auto) run(Engine& engine, Call&& call) {
    bool done = false; // guarded by mu_
    std::thread relay([&] {
      std::unique_lock lk(mu_);
      cv_.wait(lk, [&] { return done || requested(); });
      while (!done) {
        lk.unlock();
        engine.cancel();
        lk.lock();
        cv_.wait_for(lk, RESEND_INTERVAL, [&] { return done; });
      }
    });
    struct Finish {
      CancelRelay& relay;
      bool& done;
      std::thread& thread;
      ~Finish() {
        {
          std::lock_guard lk(relay.mu_);
          done = true;
        }
        relay.cv_.notify_all();
        thread.join();
      }
    } finish{*this, done, relay};
    return call();
  }

private:
  std::mutex mu_;
  std::condition_variable cv_;
  std::atomic_bool requested_{false};
};

} // namespace qvac::ttsggml::qwen3tts
