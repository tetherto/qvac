#pragma once

#include <atomic>
#include <cstdint>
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
// A cancel that arrives outside a job is pinned to a scheduler job, not left
// for whichever job runs next. The single-job scheduler calls cancel() while
// its slot is occupied, and from the model's side that covers two windows:
// after the scheduler started a job but before the job's process() runs, and
// after process() returned but before the scheduler freed the slot. Each job
// therefore carries the ticket admit() gave it when it was handed to the
// scheduler. A cancel between jobs is kept for the latest admitted ticket, and
// a job is cancelled on entry only when that is its own ticket: a job
// admitted and not yet started is cancelled, and a late cancel for a job
// that already returned matches nothing and is dropped.
//
// A ticket counts only once the scheduler accepts its job. admit() runs
// before the scheduler sees the job, so a job the busy scheduler refuses has
// already replaced the occupant's ticket; refuse() puts the occupant's ticket
// back, and moves a cancel kept for the refused ticket back onto it, since
// that cancel was the scheduler's and aimed at its occupant.
class EngineCancellation {
public:
  using Action = std::function<void()>;
  using Ticket = std::uint64_t;
  static constexpr Ticket kNoTicket = 0;

  // Before a job is handed to the scheduler: the ticket the job's JobScope
  // takes. A job without one (kNoTicket) is never cancelled before it starts.
  Ticket admit() {
    std::lock_guard lock(mutex_);
    beforeLast_ = lastAdmitted_;
    lastAdmitted_ = ++nextTicket_;
    return lastAdmitted_;
  }

  // The scheduler refused the job admit() gave `ticket`. Admissions run on
  // one thread, so no later admit() came between the two calls.
  void refuse(Ticket ticket) {
    std::lock_guard lock(mutex_);
    if (ticket == kNoTicket || lastAdmitted_ != ticket)
      return;
    lastAdmitted_ = beforeLast_;
    if (pending_ == ticket)
      pending_ = beforeLast_;
  }

  // IModelCancel::cancel(), from any thread: cancel the running job and its
  // engine call in flight, or, between jobs, the latest admitted job if it has
  // not started yet.
  void request() {
    std::lock_guard lock(mutex_);
    if (!inJob_) {
      pending_ = lastAdmitted_;
      return;
    }
    requested_.store(true);
    if (cancelEngine_) {
      cancelEngine_();
      forwarded_ = true;
    }
  }

  [[nodiscard]] bool requested() const noexcept { return requested_.load(); }

  // One process() call for the job admitted under `ticket`. Its start takes a
  // cancel kept for that ticket and drops any other; its end clears the job's
  // request.
  class JobScope {
  public:
    JobScope(EngineCancellation& owner, Ticket ticket) : owner_(owner) {
      std::lock_guard lock(owner_.mutex_);
      owner_.inJob_ = true;
      owner_.requested_.store(ticket != kNoTicket && owner_.pending_ == ticket);
      owner_.pending_ = kNoTicket;
    }
    ~JobScope() {
      std::lock_guard lock(owner_.mutex_);
      owner_.inJob_ = false;
      owner_.requested_.store(false);
    }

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
  bool inJob_ = false;
  Ticket nextTicket_ = kNoTicket;
  Ticket lastAdmitted_ = kNoTicket;
  Ticket beforeLast_ = kNoTicket;
  Ticket pending_ = kNoTicket;
  Action cancelEngine_;
  Action consume_;
  bool forwarded_ = false;
};

} // namespace qvac::audiogenggml
