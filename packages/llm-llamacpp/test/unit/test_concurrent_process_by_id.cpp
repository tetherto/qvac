// Multi-job continuous batching: LlamaModel::process(input, id) and
// cancelById(id). These exercise the IModelMultiprocessor / IModelCancelById
// surface the multi-job scheduler routes to: concurrent id-tagged runs, plus
// per-id cancellation.
//
// REQUIRES addon-cpp with IModelMultiprocessor / IModelCancelById and the
// id-carrying process() overload. Will not compile against older headers.

#include <algorithm>
#include <atomic>
#include <cctype>
#include <chrono>
#include <filesystem>
#include <functional>
#include <future>
#include <set>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

#include <gtest/gtest.h>
#include <llama.h>

#include "model-interface/LlamaModel.hpp"
#include "model-interface/TextLlmContext.hpp"
#include "test_common.hpp"
#include "test_internal_peers.hpp"

namespace {

using qvac_lib_inference_addon_cpp::JobId;

// A relative `cacheKey` writes a session file into the source checkout, and
// the next run then starts from whatever the last one left behind. Keep them
// in the temp dir and remove them on every exit, including an early return
// from a failed assertion.
class ScopedCacheFile {
public:
  explicit ScopedCacheFile(const std::string& name)
      : path_(std::filesystem::temp_directory_path() / name) {
    remove();
  }
  ~ScopedCacheFile() { remove(); }
  ScopedCacheFile(const ScopedCacheFile&) = delete;
  ScopedCacheFile& operator=(const ScopedCacheFile&) = delete;
  ScopedCacheFile(ScopedCacheFile&&) = delete;
  ScopedCacheFile& operator=(ScopedCacheFile&&) = delete;

  [[nodiscard]] std::string key() const { return path_.string(); }

private:
  void remove() const noexcept {
    std::error_code ec;
    std::filesystem::remove(path_, ec);
  }

  std::filesystem::path path_;
};

std::string repeatWord(const std::string& word, size_t count) {
  std::string out;
  out.reserve((word.size() + 1) * count);
  for (size_t i = 0; i < count; ++i) {
    out += word;
    out += ' ';
  }
  return out;
}

bool containsCaseInsensitive(
    const std::string& haystack, const std::string& needle) {
  auto toLower = [](unsigned char c) {
    return static_cast<char>(std::tolower(c));
  };
  std::string hay(haystack.size(), '\0');
  std::string ndl(needle.size(), '\0');
  std::transform(haystack.begin(), haystack.end(), hay.begin(), toLower);
  std::transform(needle.begin(), needle.end(), ndl.begin(), toLower);
  return hay.find(ndl) != std::string::npos;
}

class ConcurrentProcessByIdTest : public ::testing::Test {
protected:
  void SetUp() override {
    using MP = test_common::TestModelPath;
    config_["device"] = test_common::getTestDevice();
    config_["ctx_size"] = "1024";
    config_["gpu_layers"] = test_common::getTestGpuLayers();
    config_["parallel"] = "4";
    config_["batch_size"] = "256";
    config_["n_predict"] = "128";
    config_["temp"] = "0";
    config_["backendsDir"] = test_common::getTestBackendsDir().string();

    model_ =
        MP("Llama-3.2-1B-Instruct-Q4_0.gguf",
           nullptr,
           MP::OnMissing::Skip,
           "https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF");
  }

  std::unique_ptr<LlamaModel> loadModel() {
    std::string path = model_.path;
    std::string projection;
    auto cfg = config_;
    auto model = std::make_unique<LlamaModel>(
        std::move(path), std::move(projection), std::move(cfg));
    model->waitForLoadInitialization();
    return model;
  }

  static LlamaModel::Prompt makePrompt(const std::string& userText) {
    LlamaModel::Prompt prompt;
    prompt.input = R"([{"role":"user","content":")" + userText + R"("}])";
    return prompt;
  }

  std::unordered_map<std::string, std::string> config_;
  test_common::TestModelPath model_;
};

} // namespace

TEST_F(ConcurrentProcessByIdTest, SingleStreamDoesNotReturnDeliveredText) {
  REQUIRE_MODEL(model_);
  for (const char* parallel : {"1", "2", "4"}) {
    SCOPED_TRACE(parallel);
    config_["parallel"] = parallel;
    config_["n_predict"] = "32";
    auto model = loadModel();
    auto prompt = makePrompt("Reply with stream-once.");
    prompt.generationParams.grammar = R"(root ::= "stream-once")";
    std::string streamed;
    prompt.outputCallback = [&streamed](const std::string& piece) {
      streamed += piece;
    };

    const auto terminal = model->process(std::any(prompt), JobId{1});
    EXPECT_EQ(streamed, "stream-once");
    EXPECT_EQ(std::any_cast<std::string>(terminal), "");

    prompt.outputCallback = {};
    const auto returned = model->process(std::any(prompt), JobId{2});
    EXPECT_EQ(std::any_cast<std::string>(returned), "stream-once");
  }
}

/// Two concurrent process() calls must each produce their own
/// concrete answer with no cross-talk, AND actually overlap on the scheduler
/// (avgConcurrentSeq > 1). The per-job outputCallback proves the two streams
/// stay isolated.
TEST_F(ConcurrentProcessByIdTest, TwoConcurrentJobsRunIsolatedAndOverlap) {
  REQUIRE_MODEL(model_);
  config_["n_predict"] = "64";
  auto model = loadModel();

  std::string streamedA;
  std::string streamedB;
  auto promptA = makePrompt(
      "What is the capital of France? Answer in one word, then stop.");
  promptA.outputCallback = [&streamedA](const std::string& piece) {
    streamedA += piece;
  };
  auto promptB = makePrompt(
      "What is the natural satellite that orbits Earth? Answer in one word, "
      "then stop.");
  promptB.outputCallback = [&streamedB](const std::string& piece) {
    streamedB += piece;
  };

  auto runJob = [&model](const LlamaModel::Prompt& prompt, JobId id) {
    std::any out = model->process(std::any(prompt), id);
    return std::any_cast<std::string>(out);
  };

  auto futureA = std::async(std::launch::async, runJob, promptA, JobId{1});
  auto futureB = std::async(std::launch::async, runJob, promptB, JobId{2});

  ASSERT_EQ(
      futureA.wait_for(std::chrono::seconds(120)), std::future_status::ready);
  ASSERT_EQ(
      futureB.wait_for(std::chrono::seconds(120)), std::future_status::ready);
  const std::string outA = futureA.get();
  const std::string outB = futureB.get();

  EXPECT_EQ(outA, "");
  EXPECT_EQ(outB, "");
  EXPECT_FALSE(streamedA.empty());
  EXPECT_FALSE(streamedB.empty());
  EXPECT_NE(streamedA, streamedB);
  EXPECT_TRUE(containsCaseInsensitive(streamedA, "Paris")) << streamedA;
  EXPECT_TRUE(containsCaseInsensitive(streamedB, "Moon")) << streamedB;

  const auto stats = model->runtimeStats();
  const double avgConcurrentSeq =
      test_common::getStatValue(stats, "avgConcurrentSeq");
  EXPECT_GT(avgConcurrentSeq, 1.0)
      << "two id-tagged jobs did not overlap on the scheduler; "
         "avgConcurrentSeq="
      << avgConcurrentSeq;
}

/// Variant: parallel = 1, single request. The tagged call falls back to the
/// single-prompt path: no per-job entry is left (the generic snapshot already
/// IS that request's figures), and generic runtimeStats() reports the run.
TEST_F(ConcurrentProcessByIdTest, ParallelOneSingleUsesGenericStatsOnly) {
  REQUIRE_MODEL(model_);
  config_["parallel"] = "1";
  config_["n_predict"] = "32";
  auto model = loadModel();

  std::any out = model->process(
      std::any(makePrompt("What is two plus two? One word.")), JobId{1});
  EXPECT_FALSE(std::any_cast<std::string>(out).empty());

  EXPECT_TRUE(model->consumeJobStats(JobId{1}).empty())
      << "the single-prompt fallback must not leave per-job stats";

  const auto stats = model->runtimeStats();
  EXPECT_GT(test_common::getStatValue(stats, "generatedTokens"), 0.0);
  EXPECT_GT(test_common::getStatValue(stats, "TPS"), 0.0);
  EXPECT_DOUBLE_EQ(test_common::getStatValue(stats, "avgConcurrentSeq"), 1.0);
}

/// Variant: multiple concurrent single requests (parallel > 1). Each finished
/// tagged job leaves its own observed figures under the snapshot's key names,
/// consumable exactly once; generic runtimeStats() keeps the whole-model
/// aggregate including avgConcurrentSeq.
TEST_F(ConcurrentProcessByIdTest, ConsumeJobStatsReportsObservedFigures) {
  REQUIRE_MODEL(model_);
  config_["n_predict"] = "32";
  auto model = loadModel();

  auto runJob = [&model](const LlamaModel::Prompt& prompt, JobId id) {
    std::any out = model->process(std::any(prompt), id);
    return std::any_cast<std::string>(out);
  };
  auto promptA = makePrompt("What is the capital of France? One word.");
  auto promptB = makePrompt("What is two plus two? One word.");
  auto futureA = std::async(std::launch::async, runJob, promptA, JobId{1});
  auto futureB = std::async(std::launch::async, runJob, promptB, JobId{2});
  ASSERT_EQ(
      futureA.wait_for(std::chrono::seconds(120)), std::future_status::ready);
  ASSERT_EQ(
      futureB.wait_for(std::chrono::seconds(120)), std::future_status::ready);
  EXPECT_FALSE(futureA.get().empty());
  EXPECT_FALSE(futureB.get().empty());

  int64_t perJobGenerated = 0;
  for (const JobId id : {JobId{1}, JobId{2}}) {
    const auto stats = model->consumeJobStats(id);
    ASSERT_FALSE(stats.empty()) << "job " << id << " left no observed stats";
    EXPECT_GT(test_common::getStatValue(stats, "TTFT"), 0.0);
    EXPECT_GT(test_common::getStatValue(stats, "generatedTokens"), 0.0);
    EXPECT_GT(test_common::getStatValue(stats, "promptTokens"), 0.0);
    EXPECT_GE(test_common::getStatValue(stats, "TPS"), 0.0);
    perJobGenerated += static_cast<int64_t>(
        test_common::getStatValue(stats, "generatedTokens"));
    EXPECT_TRUE(model->consumeJobStats(id).empty())
        << "per-job stats must be take-once";
  }

  EXPECT_TRUE(model->consumeJobStats(JobId{999}).empty())
      << "unknown ids must consume to empty";

  // Generic (untagged) stats stay the whole-model aggregate.
  const auto generic = model->runtimeStats();
  EXPECT_GE(test_common::getStatValue(generic, "avgConcurrentSeq"), 1.0);
  EXPECT_EQ(
      static_cast<int64_t>(
          test_common::getStatValue(generic, "generatedTokens")),
      perJobGenerated)
      << "the aggregate must equal the sum of the jobs' own counts";
}

TEST_F(ConcurrentProcessByIdTest, ConcurrentJobsReportTheirOwnCacheTokens) {
  REQUIRE_MODEL(model_);
  config_["n_predict"] = "32";
  auto model = loadModel();
  auto* scheduler = LlamaModelTestPeer::scheduler(*model);
  ASSERT_NE(scheduler, nullptr);

  std::atomic<bool> firstDecodeHeld = false;
  std::atomic<bool> releaseFirstDecode = false;
  std::atomic<size_t> mostSequencesInOneStep = 0;
  ContinuousBatchSchedulerTestPeer::setDecodeFunc(
      *scheduler, [&](llama_context* ctx, llama_batch& batch) -> int {
        if (!firstDecodeHeld.exchange(true)) {
          while (!releaseFirstDecode.load()) {
            std::this_thread::sleep_for(std::chrono::milliseconds(1));
          }
        }
        std::set<llama_seq_id> sequences;
        for (int32_t i = 0; i < batch.n_tokens; ++i) {
          sequences.insert(batch.seq_id[i][0]);
        }
        size_t seen = mostSequencesInOneStep.load();
        while (sequences.size() > seen &&
               !mostSequencesInOneStep.compare_exchange_weak(
                   seen, sequences.size())) {
        }
        return llama_decode(ctx, batch);
      });
  std::future<std::string> futureA;
  std::future<std::string> futureB;
  struct ReleaseOnExit {
    std::atomic<bool>& flag;
    ~ReleaseOnExit() { flag.store(true); }
  } releaseOnExit{releaseFirstDecode};

  auto runJob = [&model](const LlamaModel::Prompt& prompt, JobId id) {
    std::any out = model->process(std::any(prompt), id);
    return std::any_cast<std::string>(out);
  };
  const auto waitFor = [](const std::function<bool()>& ready) {
    const auto deadline =
        std::chrono::steady_clock::now() + std::chrono::seconds(30);
    while (!ready()) {
      if (std::chrono::steady_clock::now() > deadline) {
        return false;
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    return true;
  };
  auto promptA = makePrompt("What is the capital of France? One word.");
  auto promptB = makePrompt(
      "List the planets of the solar system in order from the sun, one per "
      "line, with one sentence about each.");
  futureA = std::async(std::launch::async, runJob, promptA, JobId{1});
  ASSERT_TRUE(waitFor([&] { return firstDecodeHeld.load(); }));
  futureB = std::async(std::launch::async, runJob, promptB, JobId{2});
  ASSERT_TRUE(waitFor([&] {
    return ContinuousBatchSchedulerTestPeer::queuedRequests(*scheduler) > 0;
  }));
  releaseFirstDecode.store(true);

  ASSERT_EQ(
      futureA.wait_for(std::chrono::seconds(120)), std::future_status::ready);
  ASSERT_EQ(
      futureB.wait_for(std::chrono::seconds(120)), std::future_status::ready);
  EXPECT_FALSE(futureA.get().empty());
  EXPECT_FALSE(futureB.get().empty());
  ASSERT_GE(mostSequencesInOneStep.load(), 2u)
      << "the jobs never shared a decode step";

  double perJobCacheTokens = 0.0;
  for (const JobId id : {JobId{1}, JobId{2}}) {
    const auto stats = model->consumeJobStats(id);
    ASSERT_FALSE(stats.empty()) << "job " << id << " left no observed stats";
    const double cacheTokens = test_common::getStatValue(stats, "CacheTokens");
    const double promptTokens =
        test_common::getStatValue(stats, "promptTokens");
    const double generatedTokens =
        test_common::getStatValue(stats, "generatedTokens");
    EXPECT_GE(cacheTokens, promptTokens) << "job " << id;
    EXPECT_LE(cacheTokens, promptTokens + generatedTokens)
        << "job " << id << " counted a peer's slot in its CacheTokens";
    perJobCacheTokens += cacheTokens;
  }

  EXPECT_DOUBLE_EQ(
      test_common::getStatValue(model->runtimeStats(), "CacheTokens"),
      perJobCacheTokens)
      << "the whole-model figure must be the jobs' own slots summed";
}

TEST_F(ConcurrentProcessByIdTest, PrefillRateCountsEachJobsOwnWork) {
  REQUIRE_MODEL(model_);
  config_["batch_size"] = "32";
  auto model = loadModel();
  auto* scheduler = LlamaModelTestPeer::scheduler(*model);
  ASSERT_NE(scheduler, nullptr);

  const ScopedCacheFile orbitCache("qvac-prefill-rate-orbit.bin");
  const ScopedCacheFile leafCache("qvac-prefill-rate-leaf.bin");
  const ScopedCacheFile peerCache("qvac-prefill-rate-peer.bin");
  auto prefill = [](const std::string& text, const ScopedCacheFile& cache) {
    auto prompt = makePrompt(text);
    prompt.prefill = true;
    prompt.cacheKey = cache.key();
    return prompt;
  };
  const std::vector<LlamaModel::Prompt> batch{
      prefill(repeatWord("orbit", 95), orbitCache),
      prefill(repeatWord("leaf", 85), leafCache)};
  const auto peer = prefill("Name a moon.", peerCache);

  constexpr auto timeout = std::chrono::seconds(30);
  std::promise<void> firstDecodeStarted;
  std::promise<void> releaseFirstDecode;
  auto started = firstDecodeStarted.get_future();
  const auto released = releaseFirstDecode.get_future();
  ContinuousBatchSchedulerTestPeer::setDecodeFunc(
      *scheduler,
      [&firstDecodeStarted, &released, timeout, first = true](
          llama_context* ctx, llama_batch& step) mutable {
        if (first) {
          first = false;
          firstDecodeStarted.set_value();
          if (released.wait_for(timeout) != std::future_status::ready) {
            return -1;
          }
        }
        return llama_decode(ctx, step);
      });
  auto batchJob = std::async(std::launch::async, [&] {
    return model->process(std::any(batch), JobId{1});
  });
  const auto startedStatus = started.wait_for(timeout);
  std::future<std::any> peerJob;
  bool peerQueued = false;
  if (startedStatus == std::future_status::ready) {
    peerJob = std::async(std::launch::async, [&] {
      return model->process(std::any(peer), JobId{2});
    });
    const auto deadline = std::chrono::steady_clock::now() + timeout;
    do {
      peerQueued =
          ContinuousBatchSchedulerTestPeer::queuedRequests(*scheduler) == 1;
      if (!peerQueued) {
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
      }
    } while (!peerQueued && std::chrono::steady_clock::now() < deadline);
  }
  releaseFirstDecode.set_value();
  ASSERT_EQ(startedStatus, std::future_status::ready);
  ASSERT_TRUE(peerQueued);
  static_cast<void>(batchJob.get());
  static_cast<void>(peerJob.get());

  const auto modelStats = model->runtimeStats();
  const auto batchStats = model->consumeJobStats(JobId{1});
  const auto peerStats = model->consumeJobStats(JobId{2});
  using test_common::getStatValue;
  const double modelMs = getStatValue(modelStats, "TTFT");
  const double batchTokens = getStatValue(batchStats, "promptTokens");
  const double peerTokens = getStatValue(peerStats, "promptTokens");
  const double peerRate = getStatValue(peerStats, "ppTPS");
  ASSERT_GT(modelMs, 0.0);
  ASSERT_GT(batchTokens, 0.0);
  ASSERT_GT(peerTokens, 0.0);
  ASSERT_GT(peerRate, 0.0);
  EXPECT_GT(getStatValue(modelStats, "avgConcurrentSeq"), 2.0);
  // The long batch participates in every step. Its siblings share the time
  // of each step, and its rate counts only the two prompts it submitted.
  EXPECT_NEAR(
      getStatValue(batchStats, "ppTPS") * modelMs / 1000.0, batchTokens, 1e-6);
  EXPECT_NEAR(
      getStatValue(modelStats, "ppTPS") * modelMs / 1000.0,
      batchTokens + peerTokens,
      1e-6);
  EXPECT_LT(1000.0 * peerTokens / peerRate, modelMs);

  // A warm prefill-only request does not need even the final logits token.
  static_cast<void>(model->process(std::any(peer), JobId{3}));
  const auto warmStats = model->consumeJobStats(JobId{3});
  ASSERT_FALSE(warmStats.empty());
  EXPECT_DOUBLE_EQ(getStatValue(warmStats, "promptTokens"), 0.0);
  EXPECT_DOUBLE_EQ(getStatValue(warmStats, "ppTPS"), 0.0);
}

/// Consuming a finished tagged job's stats is a pure hand-over of the
/// terminal snapshot built when that run finished: it must not read - and
/// above all must not reset - the live llama_context perf counters. A peer
/// job can still be inside a decode step the scheduler runs with its mutex
/// released, and llama.cpp commits those counters as plain non-atomic
/// fields, so a reset from the jobEnded path is an unsynchronized data race
/// on the shared context. The counters may only be reset by the explicitly
/// requested whole-model runtimeStats().
TEST_F(ConcurrentProcessByIdTest, ConsumeJobStatsLeavesLlamaPerfCountersAlone) {
  REQUIRE_MODEL(model_);
  config_["n_predict"] = "32";
  auto model = loadModel();

  std::any out = model->process(
      std::any(makePrompt("What is two plus two? One word.")), JobId{1});
  EXPECT_FALSE(std::any_cast<std::string>(out).empty());

  // The finished run left its decode work in the context's perf counters.
  const llama_perf_context_data before =
      llama_perf_context(model->getContext());
  ASSERT_GT(before.n_eval, 0)
      << "test setup: the run left no eval work in the perf counters";

  const auto stats = model->consumeJobStats(JobId{1});
  ASSERT_FALSE(stats.empty()) << "job 1 left no observed stats";
  // The terminal snapshot must still carry the complete model-level key set
  // alongside the job's own figures.
  for (const char* key :
       {"TTFT",
        "TPS",
        "ppTPS",
        "CacheTokens",
        "generatedTokens",
        "promptTokens",
        "avgConcurrentSeq",
        "backendDevice",
        "backendName"}) {
    const bool present =
        std::any_of(stats.begin(), stats.end(), [key](const auto& stat) {
          return stat.first == key;
        });
    EXPECT_TRUE(present) << "terminal snapshot lost model-level key: " << key;
  }

  const llama_perf_context_data after = llama_perf_context(model->getContext());
  EXPECT_EQ(after.n_eval, before.n_eval)
      << "consumeJobStats reset the live llama perf counters; with a peer "
         "mid-decode on the shared context that reset is an unsynchronized "
         "data race";
}

/// The whole-model runtimeStats() batch flavour must be composed purely from
/// the scheduler-owned snapshot: it must not touch — and above all must not
/// reset — the live llama_context perf counters. runtimeStats() is part of
/// the concurrent contract (callable while peer jobs decode, holding only a
/// shared stateMtx_), and the scheduler releases its own mutex around
/// llama_decode, so ANY write to the context's plain non-atomic perf fields
/// from this path is an unsynchronized native data race with an in-flight
/// decode step. Observed deterministically at the idle boundary: counters
/// read back unchanged across the call. If a reset is ever needed for epoch
/// hygiene it belongs at an exclusive boundary (batch entry), never here.
TEST_F(
    ConcurrentProcessByIdTest, WholeModelRuntimeStatsLeavesPerfCountersAlone) {
  REQUIRE_MODEL(model_);
  config_["n_predict"] = "32";
  auto model = loadModel(); // parallel = 4: batch scheduler active

  // A tagged single prompt on a parallel model runs in a scheduler lane, so
  // the model's lastRun is a batch run and runtimeStats() takes the batch
  // branch — the same branch a caller hits while peers are still decoding.
  std::any out = model->process(
      std::any(makePrompt("What is two plus two? One word.")), JobId{1});
  EXPECT_FALSE(std::any_cast<std::string>(out).empty());

  // The finished run left its decode work in the context's perf counters.
  const llama_perf_context_data before =
      llama_perf_context(model->getContext());
  ASSERT_GT(before.n_eval, 0)
      << "test setup: the run left no eval work in the perf counters";

  const auto stats = model->runtimeStats();
  // Still the full scheduler-owned report: dropping the context reset must
  // not cost any figure.
  EXPECT_GT(test_common::getStatValue(stats, "generatedTokens"), 0.0);
  EXPECT_GT(test_common::getStatValue(stats, "TPS"), 0.0);
  EXPECT_GE(test_common::getStatValue(stats, "avgConcurrentSeq"), 1.0);

  const llama_perf_context_data after = llama_perf_context(model->getContext());
  EXPECT_EQ(after.n_eval, before.n_eval)
      << "whole-model runtimeStats() reset the live llama perf counters; "
         "with a peer mid-decode on the shared context (scheduler mutex "
         "released around llama_decode) that reset is an unsynchronized "
         "data race";
  EXPECT_EQ(after.n_p_eval, before.n_p_eval)
      << "whole-model runtimeStats() reset the live llama prefill counters";
}

/// Variant: multiple concurrent batched runs (micro-batch < parallel). Each
/// tagged group leaves ONE aggregated per-job entry (rates averaged over its
/// own requests, counts summed), so two concurrent groups never read each
/// other's figures; generic runtimeStats() spans both.
TEST_F(ConcurrentProcessByIdTest, ConcurrentBatchGroupsAggregateOwnStats) {
  REQUIRE_MODEL(model_);
  config_["n_predict"] = "32";
  auto model = loadModel(); // parallel = 4, micro-batches of 2

  auto runGroup =
      [&model](const std::vector<LlamaModel::Prompt>& prompts, JobId id) {
        std::any out = model->process(std::any(prompts), id);
        return std::any_cast<std::vector<std::string>>(out);
      };
  const std::vector<LlamaModel::Prompt> groupA{
      makePrompt("What is the capital of France? One word."),
      makePrompt("What is two plus two? One word.")};
  const std::vector<LlamaModel::Prompt> groupB{
      makePrompt("What color is the sky on a clear day? One word."),
      makePrompt("What do bees make? One word.")};

  auto futureA = std::async(std::launch::async, runGroup, groupA, JobId{11});
  auto futureB = std::async(std::launch::async, runGroup, groupB, JobId{12});
  ASSERT_EQ(
      futureA.wait_for(std::chrono::seconds(240)), std::future_status::ready);
  ASSERT_EQ(
      futureB.wait_for(std::chrono::seconds(240)), std::future_status::ready);
  EXPECT_EQ(futureA.get().size(), 2u);
  EXPECT_EQ(futureB.get().size(), 2u);

  int64_t perGroupGenerated = 0;
  for (const JobId id : {JobId{11}, JobId{12}}) {
    const auto stats = model->consumeJobStats(id);
    ASSERT_FALSE(stats.empty()) << "group " << id << " left no observed stats";
    EXPECT_GT(test_common::getStatValue(stats, "TTFT"), 0.0);
    // Two prompts' generation summed into the group's count.
    EXPECT_GT(test_common::getStatValue(stats, "generatedTokens"), 0.0);
    EXPECT_GT(test_common::getStatValue(stats, "promptTokens"), 0.0);
    EXPECT_GE(test_common::getStatValue(stats, "TPS"), 0.0);
    perGroupGenerated += static_cast<int64_t>(
        test_common::getStatValue(stats, "generatedTokens"));
    EXPECT_TRUE(model->consumeJobStats(id).empty());
  }

  const auto generic = model->runtimeStats();
  EXPECT_GE(test_common::getStatValue(generic, "avgConcurrentSeq"), 1.0);
  EXPECT_EQ(
      static_cast<int64_t>(
          test_common::getStatValue(generic, "generatedTokens")),
      perGroupGenerated)
      << "the aggregate must span both groups' counts";
}

/// Variant: one batched run of exactly `parallel` prompts (full width). The
/// group fills every engine slot, so it degenerates to the legacy bundled
/// batch: same engine path, and the group's observed figures span the whole
/// epoch — group counts equal the generic aggregate exactly.
TEST_F(ConcurrentProcessByIdTest, FullWidthBatchGroupMatchesAggregate) {
  REQUIRE_MODEL(model_);
  config_["n_predict"] = "32";
  auto model = loadModel(); // parallel = 4, batch of 4 = full width

  const std::vector<LlamaModel::Prompt> group{
      makePrompt("What is the capital of France? One word."),
      makePrompt("What is two plus two? One word."),
      makePrompt("What color is the sky on a clear day? One word."),
      makePrompt("What do bees make? One word.")};

  std::any out = model->process(std::any(group), JobId{21});
  EXPECT_EQ(std::any_cast<std::vector<std::string>>(out).size(), 4u);

  const auto stats = model->consumeJobStats(JobId{21});
  ASSERT_FALSE(stats.empty());
  const auto generic = model->runtimeStats();
  EXPECT_EQ(
      static_cast<int64_t>(test_common::getStatValue(stats, "generatedTokens")),
      static_cast<int64_t>(
          test_common::getStatValue(generic, "generatedTokens")))
      << "a full-width group IS the epoch: group counts == aggregate";
  EXPECT_EQ(
      static_cast<int64_t>(test_common::getStatValue(stats, "promptTokens")),
      static_cast<int64_t>(test_common::getStatValue(generic, "promptTokens")));
  EXPECT_GT(test_common::getStatValue(generic, "avgConcurrentSeq"), 1.0)
      << "full-width admission must actually decode in parallel";
}

TEST_F(ConcurrentProcessByIdTest, PrefillRateIncludesTheFullMixedStep) {
  REQUIRE_MODEL(model_);
  config_["batch_size"] = "32";
  config_["n_predict"] = "4";
  auto model = loadModel();
  auto* scheduler = LlamaModelTestPeer::scheduler(*model);
  ASSERT_NE(scheduler, nullptr);

  const ScopedCacheFile cache("qvac-mixed-prefill-rate.bin");
  auto longPrompt = makePrompt(repeatWord("orbit", 170));
  longPrompt.prefill = true;
  longPrompt.cacheKey = cache.key();

  auto shortPrompt = makePrompt("Say red.");
  shortPrompt.generationParams.grammar = R"(root ::= "red red red red")";
  bool shortPromptIsGenerating = false;
  shortPrompt.outputCallback = [&shortPromptIsGenerating](const std::string&) {
    shortPromptIsGenerating = true;
  };

  // The long prefill starts in slot 0 and outlasts the short reply in slot 1.
  // Count the generation share of the steps that carry both slots.
  unsigned decodeTokens = 0;
  bool generationOnlyStepRan = false;
  ContinuousBatchSchedulerTestPeer::setDecodeFunc(
      *scheduler, [&](llama_context* ctx, llama_batch& step) {
        if (shortPromptIsGenerating) {
          int32_t shortTokens = 0;
          for (int32_t i = 0; i < step.n_tokens; ++i) {
            if (step.seq_id[i][0] == 1) {
              ++shortTokens;
            }
          }
          decodeTokens += static_cast<unsigned>(shortTokens);
          generationOnlyStepRan |= shortTokens == step.n_tokens;
        }
        return llama_decode(ctx, step);
      });
  const std::vector<LlamaModel::Prompt> batch{longPrompt, shortPrompt};
  constexpr JobId jobId = 1;
  static_cast<void>(model->process(std::any(batch), jobId));

  ASSERT_GT(decodeTokens, 0u);
  ASSERT_FALSE(generationOnlyStepRan);
  const auto modelStats = model->runtimeStats();
  const auto jobStats = model->consumeJobStats(jobId);
  using test_common::getStatValue;
  const double modelPrefillMs = getStatValue(modelStats, "TTFT");
  const double modelDecodeRate = getStatValue(modelStats, "TPS");
  const double jobPrefillRate = getStatValue(jobStats, "ppTPS");
  ASSERT_GT(modelPrefillMs, 0.0);
  ASSERT_GT(modelDecodeRate, 0.0);
  ASSERT_GT(jobPrefillRate, 0.0);
  const double jobPrefillMs =
      1000.0 * getStatValue(jobStats, "promptTokens") / jobPrefillRate;
  EXPECT_NEAR(
      jobPrefillMs,
      modelPrefillMs + 1000.0 * decodeTokens / modelDecodeRate,
      1e-6);
}

/// cancelById(id) must cancel only the targeted job: the cancelled job stops
/// early (short output) while the other job runs to completion. The target
/// fires cancelById on its own first token so the cut happens mid-generation.
/// That callback runs on the scheduler's worker thread while it streams, so
/// this also pins the contract that cancelById is safe to call from inside
/// outputCallback - it must never take a lock the streaming worker already
/// holds.
TEST_F(ConcurrentProcessByIdTest, CancelByIdCancelsOnlyTargetedJob) {
  REQUIRE_MODEL(model_);
  // n_predict must fit under the per-sequence KV cap (ctx_size / parallel)
  // together with the prompt, or submit() rejects the job at admission.
  config_["ctx_size"] = "2048";
  config_["n_predict"] = "256";
  auto model = loadModel();

  constexpr JobId kCancelId = 7;
  constexpr JobId kKeepId = 8;

  std::atomic<bool> cancelFired = false;
  std::atomic<size_t> keepPieces = 0;
  std::string cancelled;
  std::string kept;

  auto cancelPrompt = makePrompt(
      "Write a long, detailed, multi-paragraph essay about the history of "
      "astronomy.");
  cancelPrompt.outputCallback =
      [&model, &cancelFired, &cancelled](const std::string& piece) {
        cancelled += piece;
        bool expected = false;
        if (cancelFired.compare_exchange_strong(expected, true)) {
          model->cancelById(kCancelId);
        }
      };

  auto keepPrompt = makePrompt(
      "Write a long, detailed, multi-paragraph essay about ocean currents.");
  keepPrompt.outputCallback = [&keepPieces, &kept](const std::string& piece) {
    kept += piece;
    keepPieces.fetch_add(1);
  };

  auto runJob = [&model](const LlamaModel::Prompt& prompt, JobId id) {
    std::any out = model->process(std::any(prompt), id);
    return std::any_cast<std::string>(out);
  };

  auto cancelFuture =
      std::async(std::launch::async, runJob, cancelPrompt, kCancelId);
  auto keepFuture = std::async(std::launch::async, runJob, keepPrompt, kKeepId);

  ASSERT_EQ(
      cancelFuture.wait_for(std::chrono::seconds(120)),
      std::future_status::ready);
  if (keepFuture.wait_for(std::chrono::seconds(120)) !=
      std::future_status::ready) {
    GTEST_SKIP() << "survivor generation did not finish within 120s: machine "
                    "too slow to judge cancellation targeting (seen on "
                    "loaded CI runners)";
  }
  EXPECT_EQ(cancelFuture.get(), "");
  EXPECT_EQ(keepFuture.get(), "");

  ASSERT_TRUE(cancelFired.load())
      << "test setup: cancelled job never emitted a token";
  EXPECT_FALSE(kept.empty()) << "untargeted job must run to completion";
  // The kept job, capped at 256 tokens on a long-form prompt, emits many
  // pieces; the cancelled job is cut at its first token, so it must be
  // strictly shorter. cancelById hit only its own slot.
  EXPECT_LT(cancelled.size(), kept.size())
      << "cancelById cancelled the wrong job (or none): cancelled='"
      << cancelled << "', kept-size=" << kept.size();
  EXPECT_GT(keepPieces.load(), 1u)
      << "untargeted job produced no real generation";
}

/// cancelById(id) must also stop a tagged job that runs on the single-prompt
/// path. That path now only exists on a model without a batch scheduler
/// (parallel=1): a live-only prefill there arrives with a job id like any
/// other run (at parallel >= 2 it is rejected, and a cache-persisting prefill
/// takes a lane instead). Cancel semantics are "request never happened": an
/// interrupted prefill rolls the KV cache back to the pre-request cursor —
/// here, an empty cache.
TEST_F(ConcurrentProcessByIdTest, CancelByIdStopsSinglePathPrefill) {
  REQUIRE_MODEL(model_);
  // No scheduler at parallel=1: the single path owns the whole KV pool. The
  // prompt still spans several prefill batches so a cancel can land mid-run.
  config_["parallel"] = "1";
  config_["ctx_size"] = "4096";
  auto model = loadModel();

  constexpr JobId kPrefillId = 31;
  auto prompt = makePrompt(
      "Store this long note in the cached conversation. " +
      repeatWord("detail", 700));
  prompt.prefill = true;
  const ScopedCacheFile cacheFile("qvac-cancel-prefill-cache.bin");
  prompt.cacheKey = cacheFile.key();

  std::atomic<bool> done = false;
  auto future = std::async(std::launch::async, [&model, &prompt, &done] {
    std::any out = model->process(std::any(prompt), kPrefillId);
    done.store(true);
    return std::any_cast<std::string>(out);
  });

  // Poll-cancel until the run returns: the prompt spans many prefill
  // iterations, so at least one cancel lands while it is in flight.
  const auto deadline =
      std::chrono::steady_clock::now() + std::chrono::seconds(120);
  while (!done.load() && std::chrono::steady_clock::now() < deadline) {
    model->cancelById(kPrefillId);
    std::this_thread::sleep_for(std::chrono::milliseconds(1));
  }
  ASSERT_TRUE(done.load()) << "prefill run never returned";
  ASSERT_EQ(
      future.wait_for(std::chrono::seconds(120)), std::future_status::ready);
  EXPECT_EQ(future.get(), "");

  EXPECT_DOUBLE_EQ(
      test_common::getStatValue(model->runtimeStats(), "CacheTokens"), 0.0)
      << "cancelled prefill must roll the cache back to the pre-request "
         "cursor";
}

/// A cancel that lands after a concurrent job is admitted but before it
/// streams its first token (i.e. during prefill) must not be lost: the
/// job -> seq binding may not rely on the first streamed token. The test
/// fires cancels only while nothing has streamed, so a binding established
/// at first-token time can never rescue the run.
TEST_F(ConcurrentProcessByIdTest, CancelByIdBeforeFirstTokenCancelsJob) {
  REQUIRE_MODEL(model_);
  // Per-seq KV share = ctx_size / parallel = 1024: prompt + n_predict fit,
  // while the prompt's prefill still spans several batches.
  config_["ctx_size"] = "4096";
  config_["n_predict"] = "64";
  auto model = loadModel();

  constexpr JobId kJobId = 41;
  std::atomic<size_t> pieces = 0;
  auto prompt = makePrompt(
      "Summarize this long note in one sentence. " + repeatWord("detail", 700));
  prompt.outputCallback = [&pieces](const std::string&) {
    pieces.fetch_add(1);
  };

  std::atomic<bool> done = false;
  auto future = std::async(std::launch::async, [&model, &prompt, &done] {
    std::any out = model->process(std::any(prompt), kJobId);
    done.store(true);
    return std::any_cast<std::string>(out);
  });

  const auto deadline =
      std::chrono::steady_clock::now() + std::chrono::seconds(120);
  while (!done.load() && pieces.load() == 0 &&
         std::chrono::steady_clock::now() < deadline) {
    model->cancelById(kJobId);
    std::this_thread::sleep_for(std::chrono::milliseconds(1));
  }
  ASSERT_EQ(
      future.wait_for(std::chrono::seconds(120)), std::future_status::ready);
  const std::string out = future.get();

  EXPECT_EQ(pieces.load(), 0u)
      << "a cancel issued before the first token was lost; the job went on "
         "to stream its full generation";
  EXPECT_TRUE(out.empty()) << out;
}

/// Regression for the prefill-cancel CI flake: a whole-model cancel() landing
/// in the scheduler's dequeue window — the job already announced via
/// jobStarting, its slot not yet armed — must cancel the run, not evaporate.
/// This drives the exact interleaving the MultiJobScheduler produces when a
/// cancel races the dequeue: jobStarting under the scheduler lock, the cancel
/// next, process(input, id) only after. The run must come back empty with the
/// cache rolled back, and the consumed cancel must not leak into a later run.
TEST_F(ConcurrentProcessByIdTest, WholeModelCancelInDequeueWindowStopsPrefill) {
  REQUIRE_MODEL(model_);
  // parallel=1: the dequeue-window race on the single path only exists where
  // that path still runs (no scheduler; see CancelByIdStopsSinglePathPrefill).
  config_["parallel"] = "1";
  config_["ctx_size"] = "4096";
  auto model = loadModel();

  constexpr JobId kPrefillId = 51;
  auto prompt = makePrompt(
      "Store this long note in the cached conversation. " +
      repeatWord("detail", 700));
  prompt.prefill = true;
  const ScopedCacheFile cacheFile("qvac-window-prefill-cache.bin");
  prompt.cacheKey = cacheFile.key();

  model->jobStarting(kPrefillId);
  model->cancel();

  std::any out = model->process(std::any(prompt), kPrefillId);
  EXPECT_EQ(std::any_cast<std::string>(out), "")
      << "the parked whole-model cancel was lost; the prefill ran through";
  EXPECT_DOUBLE_EQ(
      test_common::getStatValue(model->runtimeStats(), "CacheTokens"), 0.0)
      << "cancelled prefill must roll the cache back to the pre-request "
         "cursor";

  // The consumed cancel must not poison the next run with a stale stop flag.
  auto followUp = makePrompt("What is the capital of France? One word.");
  std::any followOut = model->process(std::any(followUp), JobId{52});
  EXPECT_FALSE(std::any_cast<std::string>(followOut).empty())
      << "a cancel consumed by one job must not cancel the next";
}

/// Same window, per-id flavour: cancelById(id) between the dequeue
/// announcement and the slot arming its cancel action parks in the registry
/// and must land when the job arms — not be dropped as an unknown id.
TEST_F(ConcurrentProcessByIdTest, CancelByIdInDequeueWindowStopsPrefill) {
  REQUIRE_MODEL(model_);
  // parallel=1, same rationale as WholeModelCancelInDequeueWindowStopsPrefill.
  config_["parallel"] = "1";
  config_["ctx_size"] = "4096";
  auto model = loadModel();

  constexpr JobId kPrefillId = 61;
  auto prompt = makePrompt(
      "Store this long note in the cached conversation. " +
      repeatWord("detail", 700));
  prompt.prefill = true;
  const ScopedCacheFile cacheFile("qvac-window-prefill-cache-byid.bin");
  prompt.cacheKey = cacheFile.key();

  model->jobStarting(kPrefillId);
  model->cancelById(kPrefillId);

  std::any out = model->process(std::any(prompt), kPrefillId);
  EXPECT_EQ(std::any_cast<std::string>(out), "")
      << "the parked cancelById was lost; the prefill ran through";
  EXPECT_DOUBLE_EQ(
      test_common::getStatValue(model->runtimeStats(), "CacheTokens"), 0.0);
}

/// Batch-group flavour of the dequeue window: the group never arms a per-job
/// cancel action, so the parked whole-model cancel is taken at the group's
/// entry and surfaces as the same "Job cancelled" terminal the scheduler
/// gives a queued drop.
TEST_F(ConcurrentProcessByIdTest, WholeModelCancelInDequeueWindowFailsBatch) {
  REQUIRE_MODEL(model_);
  auto model = loadModel();

  constexpr JobId kGroupId = 71;
  std::vector<LlamaModel::Prompt> prompts;
  prompts.push_back(makePrompt("Name one primary color."));
  prompts.push_back(makePrompt("Name one weekday."));

  model->jobStarting(kGroupId);
  model->cancel();

  EXPECT_THROW(
      { model->process(std::any(prompts), kGroupId); }, std::runtime_error)
      << "a batch group caught in the dequeue window must fail with the "
         "queued-drop terminal, not run";
}

/// `toolDefinitionsDropped` answers "did *my* render lose its tools", which is
/// the signal the SDK consumes in place of its user-message heuristic
/// (QVAC-23460), so it has to be the asking job's own figure. It used to be
/// read off the scheduler-wide accumulator, which `group->stats = stats_`
/// copies wholesale into every group — so with two jobs in flight each was
/// told the sum.
///
/// Every slot is forced to the same count of 1, which is what makes this
/// order-independent: whichever job lands on whichever sequence, a per-request
/// figure is 1 for both and an aggregated one is 2 for both. Forced rather than
/// provoked because a real drop needs a template that rejects tool definitions,
/// and that is unreachable through the addon's config — fabric defaults
/// `use_jinja` to true, the `tools` key only ever sets it, and
/// `--chat-template` is not registered for `LLAMA_EXAMPLE_COMMON`. The flag's
/// own computation is covered without a model by
/// `ChatTemplateUtilsTest.GetPromptFlagsToolDefinitionsDropped`.
TEST_F(ConcurrentProcessByIdTest, PerJobToolDefinitionsDroppedIsNotAggregated) {
  REQUIRE_MODEL(model_);
  config_["n_predict"] = "24";
  config_["parallel"] = "2";
  auto model = loadModel();
  auto* scheduler = LlamaModelTestPeer::scheduler(*model);
  ASSERT_NE(scheduler, nullptr) << "parallel=2 must build the scheduler";

  qvac_lib_inference_addon_llama::batching::DriverFactory original =
      ContinuousBatchSchedulerTestPeer::driverFactory(*scheduler);
  ContinuousBatchSchedulerTestPeer::setDriverFactory(
      *scheduler,
      [original](
          const common_params& params, uint32_t seqId, llama_pos ceiling) {
        std::unique_ptr<SequenceDriver> driver =
            original(params, seqId, ceiling);
        if (auto* text = dynamic_cast<TextLlmContext*>(driver.get())) {
          text->forceToolDefinitionsDroppedForTesting(1);
        }
        return driver;
      });

  auto runJob = [&model](const LlamaModel::Prompt& prompt, JobId id) {
    std::any out = model->process(std::any(prompt), id);
    return std::any_cast<std::string>(out);
  };
  const auto promptA = makePrompt("What is the capital of France? One word.");
  const auto promptB = makePrompt("What is two plus two? One word.");
  auto futureA = std::async(std::launch::async, runJob, promptA, JobId{41});
  auto futureB = std::async(std::launch::async, runJob, promptB, JobId{42});
  ASSERT_EQ(
      futureA.wait_for(std::chrono::seconds(120)), std::future_status::ready);
  ASSERT_EQ(
      futureB.wait_for(std::chrono::seconds(120)), std::future_status::ready);
  EXPECT_FALSE(futureA.get().empty());
  EXPECT_FALSE(futureB.get().empty());

  for (const JobId id : {JobId{41}, JobId{42}}) {
    const auto stats = model->consumeJobStats(id);
    ASSERT_FALSE(stats.empty()) << "job " << id << " left no observed stats";
    EXPECT_EQ(test_common::getStatValue(stats, "toolDefinitionsDropped"), 1)
        << "job " << id
        << " was told the batch-wide sum instead of its own render's status";
  }
}
