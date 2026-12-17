#pragma once

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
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
 *
 * Requests are counted rather than set and cleared. A job takes a mark when
 * it is admitted, and only requests after that mark apply to it, so a cancel
 * that lands between admission and processing still applies, and one left
 * over from an earlier job does not.
 */
class CancelRelay {
public:
  static constexpr std::chrono::milliseconds RESEND_INTERVAL{1};

  void request() {
    {
      std::lock_guard lk(mu_);
      requests_.fetch_add(1, std::memory_order_relaxed);
    }
    cv_.notify_all();
  }

  /** The mark a job takes at admission. */
  uint64_t mark() const { return requests_.load(std::memory_order_relaxed); }

  /** Whether a cancel was requested after @p mark. */
  bool requestedSince(uint64_t mark) const {
    return requests_.load(std::memory_order_relaxed) > mark;
  }

  /**
   * Runs call() on this thread and relays a cancel requested after @p mark
   * to engine.cancel().
   */
  template <typename Engine, typename Call>
  decltype(auto) run(Engine& engine, uint64_t mark, Call&& call) {
    bool done = false; // guarded by mu_
    std::thread relay([&] {
      std::unique_lock lk(mu_);
      cv_.wait(lk, [&] { return done || requestedSince(mark); });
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
  std::atomic<uint64_t> requests_{0};
};

} // namespace qvac::ttsggml::qwen3tts
