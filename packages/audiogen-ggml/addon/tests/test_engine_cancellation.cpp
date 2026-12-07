#include <atomic>
#include <functional>
#include <stdexcept>
#include <thread>

#include <gtest/gtest.h>

#include "model-interface/EngineCancellation.hpp"

using qvac::audiogenggml::EngineCancellation;

namespace {

using Hook = std::function<void()>;

// The cancellation contract of the pinned ACE-Step and MiniMax engines: a
// call clears the flag when it returns, a cancel() made after that is kept for
// the next call, and a call that sees the flag returns empty output.
class FakeEngine {
public:
  void cancel() { flag_.store(true); }

  // Returns whether the call produced audio. `duringWork` runs while the call
  // works; `afterReset` runs once the call has cleared its flag but before it
  // returns, the window in which a late cancel arms the next call.
  bool generate(const Hook& duringWork = {}, const Hook& afterReset = {}) {
    ++calls_;
    bool produced = false;
    {
      Reset reset(flag_);
      if (!flag_.load())
        produced = work(duringWork);
    }
    if (afterReset)
      afterReset();
    return produced;
  }

  [[nodiscard]] bool armed() const { return flag_.load(); }
  [[nodiscard]] int calls() const { return calls_; }
  [[nodiscard]] int worked() const { return worked_; }

private:
  class Reset {
  public:
    explicit Reset(std::atomic_bool& flag) : flag_(flag) {}
    ~Reset() { flag_.store(false); }
    Reset(const Reset&) = delete;
    Reset& operator=(const Reset&) = delete;
    Reset(Reset&&) = delete;
    Reset& operator=(Reset&&) = delete;

  private:
    std::atomic_bool& flag_;
  };

  bool work(const Hook& duringWork) {
    ++worked_;
    if (duringWork)
      duringWork();
    return !flag_.load();
  }

  std::atomic_bool flag_{false};
  std::atomic_int calls_{0};
  std::atomic_int worked_{0};
};

struct Cancelled : std::runtime_error {
  Cancelled() : std::runtime_error("cancelled") {}
};

struct NoAudio : std::runtime_error {
  NoAudio() : std::runtime_error("no audio") {}
};

struct Hooks {
  Hook beforeCall;
  Hook duringWork;
  Hook afterReset;
  Hook duringConversion;
};

// The shape of AcestepModel::generate and MinimaxModel::generate.
class Model {
public:
  void cancel() { cancellation_.request(); }

  void run(const Hooks& hooks = {}) {
    EngineCancellation::JobScope job(cancellation_);
    if (cancellation_.requested())
      throw Cancelled();
    if (hooks.beforeCall)
      hooks.beforeCall();
    bool produced = false;
    {
      EngineCancellation::EngineCall call(
          cancellation_,
          [this] { engine_.cancel(); },
          [this] {
            engine_.cancel();
            (void)engine_.generate();
          });
      produced = engine_.generate(hooks.duringWork, hooks.afterReset);
    }
    if (cancellation_.requested())
      throw Cancelled();
    if (!produced)
      throw NoAudio();
    if (hooks.duringConversion)
      hooks.duringConversion();
  }

  FakeEngine& engine() { return engine_; }

private:
  EngineCancellation cancellation_;
  FakeEngine engine_;
};

void expectNextJobRendersAudio(Model& model) {
  EXPECT_FALSE(model.engine().armed());
  const int worked = model.engine().worked();
  EXPECT_NO_THROW(model.run());
  EXPECT_EQ(model.engine().worked(), worked + 1);
}

} // namespace

TEST(EngineCancellationTest, ACancelAfterTheEngineResetDoesNotArmTheNextJob) {
  Model model;
  EXPECT_THROW(
      model.run(Hooks{.afterReset = [&] { model.cancel(); }}), Cancelled);
  expectNextJobRendersAudio(model);
}

TEST(EngineCancellationTest, ACancelDuringConversionDoesNotArmTheNextJob) {
  Model model;
  EXPECT_NO_THROW(
      model.run(Hooks{.duringConversion = [&] { model.cancel(); }}));
  expectNextJobRendersAudio(model);
}

TEST(EngineCancellationTest, ACancelDuringTheEngineCallCancelsThatJobOnly) {
  Model model;
  EXPECT_THROW(
      model.run(Hooks{.duringWork = [&] { model.cancel(); }}), Cancelled);
  expectNextJobRendersAudio(model);
}

TEST(EngineCancellationTest, ACancelBeforeTheEngineCallReachesItAtEntry) {
  Model model;
  EXPECT_THROW(
      model.run(Hooks{.beforeCall = [&] { model.cancel(); }}), Cancelled);
  EXPECT_EQ(model.engine().worked(), 0) << "the engine did no work";
  expectNextJobRendersAudio(model);
}

TEST(EngineCancellationTest, ACancelBetweenJobsCancelsOnlyTheNextJob) {
  Model model;
  model.cancel();
  EXPECT_FALSE(model.engine().armed()) << "an idle engine is never armed";
  EXPECT_THROW(model.run(), Cancelled);
  EXPECT_EQ(model.engine().calls(), 0) << "the job stopped before the engine";
  expectNextJobRendersAudio(model);
}

TEST(EngineCancellationTest, AnUncancelledJobMakesOneEngineCall) {
  Model model;
  EXPECT_NO_THROW(model.run());
  EXPECT_EQ(model.engine().calls(), 1) << "nothing to consume";
}

TEST(EngineCancellationTest, AnEmptyResultIsNeverASuccess) {
  Model model;
  // Arm the engine behind the model's back, as the old forwarding did.
  model.engine().cancel();
  EXPECT_THROW(model.run(), NoAudio);
  expectNextJobRendersAudio(model);
}

TEST(EngineCancellationTest, ConcurrentCancelsNeverLeaveAJobWithoutAudio) {
  Model model;
  std::atomic_bool stop{false};
  std::thread canceller([&] {
    while (!stop.load()) {
      model.cancel();
      std::this_thread::yield();
    }
  });
  int noAudio = 0;
  for (int i = 0; i < 2000; ++i) {
    try {
      model.run();
    } catch (const Cancelled&) {
    } catch (const NoAudio&) {
      ++noAudio;
    }
  }
  stop.store(true);
  canceller.join();
  EXPECT_EQ(noAudio, 0);
  // The canceller's last request may still be pending for the next job.
  EXPECT_NO_THROW({
    try {
      model.run();
    } catch (const Cancelled&) {
    }
  });
  expectNextJobRendersAudio(model);
}
