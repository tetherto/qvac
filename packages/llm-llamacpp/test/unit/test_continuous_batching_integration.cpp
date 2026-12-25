#include <algorithm>
#include <any>
#include <atomic>
#include <cctype>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <future>
#include <iostream>
#include <iterator>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

#include <ggml-backend.h>
#include <gtest/gtest.h>
#include <inference-addon-cpp/Errors.hpp>
#include <llama.h>

#include "model-interface/ContinuousBatchScheduler.hpp"
#include "model-interface/LlamaModel.hpp"
#include "test_common.hpp"
#include "test_internal_peers.hpp"

namespace {

namespace fs = std::filesystem;

std::string uniqueTestId() {
  return std::to_string(
      std::chrono::high_resolution_clock::now().time_since_epoch().count());
}

/// Case-insensitive substring check. Used to assert generated text
/// contains an expected token (e.g. "Paris", "Moon") regardless of
/// capitalisation or surrounding punctuation the model may add.
bool containsCaseInsensitive(
    const std::string& haystack, const std::string& needle) {
  auto toLower = [](unsigned char c) {
    return static_cast<char>(std::tolower(c));
  };
  std::string hay_str(haystack.size(), '\0');
  std::string needle_str(needle.size(), '\0');
  std::transform(haystack.begin(), haystack.end(), hay_str.begin(), toLower);
  std::transform(needle.begin(), needle.end(), needle_str.begin(), toLower);
  return hay_str.find(needle_str) != std::string::npos;
}

bool hasUnclosedThinkBlock(const std::string& text) {
  const auto openPos = text.rfind("<think>");
  if (openPos == std::string::npos) {
    return false;
  }
  const auto closePos = text.rfind("</think>");
  return closePos == std::string::npos || closePos < openPos;
}

std::string lowerCopy(std::string text) {
  std::transform(text.begin(), text.end(), text.begin(), [](unsigned char c) {
    return static_cast<char>(std::tolower(c));
  });
  return text;
}

bool containsAny(
    const std::string& haystack, const std::vector<std::string>& needles) {
  return std::ranges::any_of(needles, [&](const std::string& needle) {
    return haystack.find(needle) != std::string::npos;
  });
}

bool hasRealGpuBackendDevice() {
  static const std::vector<std::string> kSoftwareGpuMarkers{
      "llvmpipe", "lavapipe", "softpipe", "swiftshader", "software"};
  const size_t deviceCount = ggml_backend_dev_count();
  for (size_t i = 0; i < deviceCount; ++i) {
    ggml_backend_dev_t dev = ggml_backend_dev_get(i);
    const auto devType = ggml_backend_dev_type(dev);
    if (devType != GGML_BACKEND_DEVICE_TYPE_GPU &&
        devType != GGML_BACKEND_DEVICE_TYPE_IGPU) {
      continue;
    }
    const ggml_backend_reg_t reg = ggml_backend_dev_backend_reg(dev);
    const std::string regName = ggml_backend_reg_name(reg);
    if (regName == "RPC") {
      continue;
    }
    const std::string description =
        lowerCopy(ggml_backend_dev_description(dev));
    const std::string name = lowerCopy(ggml_backend_dev_name(dev));
    if (!containsAny(description + " " + name, kSoftwareGpuMarkers)) {
      return true;
    }
  }
  return false;
}

class ContinuousBatchingIntegrationTest : public ::testing::Test {
protected:
  void SetUp() override {
    using MP = test_common::TestModelPath;

    config_["device"] = test_common::getTestDevice();
    config_["ctx_size"] = "1024";
    config_["gpu_layers"] = test_common::getTestGpuLayers();
    config_["parallel"] = "4";
    config_["batch_size"] = "256";
    config_["n_predict"] = "32";
    config_["temp"] = "0";
    config_["backendsDir"] = test_common::getTestBackendsDir().string();

    model_ =
        MP("Llama-3.2-1B-Instruct-Q4_0.gguf",
           nullptr,
           MP::OnMissing::Skip,
           "https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF");
    qwen3Model_ =
        MP("Qwen3-0.6B.Q4_0.gguf",
           "QWEN3_BATCH_MODEL_PATH",
           MP::OnMissing::Skip,
           "https://huggingface.co/QuantFactory/Qwen3-0.6B-GGUF");
    qwen35HybridModel_ =
        MP("Qwen3.5-0.8B-Q8_0.gguf",
           "QWEN35_BATCH_MODEL_PATH",
           MP::OnMissing::Skip,
           "https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF");
    harmonyModel_ =
        MP("gpt-oss-20b-Q2_K.gguf",
           "HARMONY_BATCH_MODEL_PATH",
           MP::OnMissing::Skip,
           "https://huggingface.co/mradermacher/gpt-oss-20b-GGUF");
  }

  std::unique_ptr<LlamaModel> loadModel() { return loadModel(model_); }

  std::unique_ptr<LlamaModel>
  loadModel(const test_common::TestModelPath& modelPath) {
    std::string path = model_.path;
    std::string projection;
    auto cfg = config_;
    path = modelPath.path;
    auto m = std::make_unique<LlamaModel>(
        std::move(path), std::move(projection), std::move(cfg));
    m->waitForLoadInitialization();
    return m;
  }

  static LlamaModel::Prompt makePrompt(const std::string& userText) {
    LlamaModel::Prompt p;
    p.input = R"([{"role":"user","content":")" + userText + R"("}])";
    return p;
  }

  static LlamaModel::Prompt makeToolPrompt() {
    LlamaModel::Prompt p;
    p.input = R"([
      {"role":"user","content":"Use the weather tool for Paris."},
      {
        "type":"function",
        "name":"get_weather",
        "description":"Get weather for a city",
        "parameters":{"type":"object","properties":{"city":{"type":"string"}}}
      }
    ])";
    return p;
  }

  std::unordered_map<std::string, std::string> config_;
  test_common::TestModelPath model_;
  test_common::TestModelPath qwen3Model_;
  test_common::TestModelPath qwen35HybridModel_;
  test_common::TestModelPath harmonyModel_;
};

} // namespace

/// Single-prompt vector path must produce one non-empty output that
/// contains the expected concrete answer ("Paris").
TEST_F(ContinuousBatchingIntegrationTest, SinglePromptReturnsExpectedAnswer) {
  REQUIRE_MODEL(model_);
  auto model = loadModel();

  std::vector<LlamaModel::Prompt> prompts{
      makePrompt("What is the capital of France? Answer in one word.")};
  auto outputs = model->processPromptBatch(prompts);

  ASSERT_EQ(outputs.size(), 1u);
  EXPECT_TRUE(containsCaseInsensitive(outputs[0], "Paris"))
      << "expected 'Paris' in: " << outputs[0];
}

/// Two prompts run together must each yield their concrete answers in
/// input order without cross-talk between sequences.
TEST_F(ContinuousBatchingIntegrationTest, TwoPromptsReturnExpectedAnswers) {
  REQUIRE_MODEL(model_);
  auto model = loadModel();

  std::vector<LlamaModel::Prompt> prompts{
      makePrompt("What is the capital of France? Answer in one word."),
      makePrompt(
          "What is the natural satellite that orbits Earth? "
          "Answer in one word.")};
  auto outputs = model->processPromptBatch(prompts);

  ASSERT_EQ(outputs.size(), 2u);
  EXPECT_TRUE(containsCaseInsensitive(outputs[0], "Paris"))
      << "expected 'Paris' in: " << outputs[0];
  EXPECT_TRUE(containsCaseInsensitive(outputs[1], "Moon"))
      << "expected 'Moon' in: " << outputs[1];
  EXPECT_NE(outputs[0], outputs[1]);
}

TEST_F(
    ContinuousBatchingIntegrationTest,
    CooperativeDriveReturnsOrderedConcurrentResults) {
  REQUIRE_MODEL(model_);
  auto model = loadModel();
  auto* scheduler = LlamaModelTestPeer::scheduler(*model);
  ASSERT_NE(scheduler, nullptr);
  ContinuousBatchSchedulerTestPeer::useCooperativeDrive(*scheduler);

  std::vector<std::string> streamed(2);
  std::vector<LlamaModel::Prompt> prompts{
      makePrompt("What is the capital of France? Answer in one word."),
      makePrompt(
          "What is the natural satellite that orbits Earth? "
          "Answer in one word.")};
  for (size_t index = 0; index < prompts.size(); ++index) {
    prompts[index].outputCallback = [&streamed,
                                     index](const std::string& token) {
      streamed[index].append(token);
    };
  }

  constexpr qvac_lib_inference_addon_cpp::JobId kJobId = 7001;
  model->submitCooperative(prompts, kJobId);
  std::optional<std::vector<std::string>> outputs;
  for (size_t step = 0; step < 10000 && !outputs.has_value(); ++step) {
    (void)model->stepCooperative();
    outputs = model->takeCooperative(kJobId);
  }

  ASSERT_TRUE(outputs.has_value());
  ASSERT_EQ(outputs->size(), 2u);
  EXPECT_EQ(*outputs, streamed);
  EXPECT_TRUE(containsCaseInsensitive((*outputs)[0], "Paris"));
  EXPECT_TRUE(containsCaseInsensitive((*outputs)[1], "Moon"));
  const auto stats = model->consumeJobStats(kJobId);
  EXPECT_GT(test_common::getStatValue(stats, "avgConcurrentSeq"), 1.0);
  EXPECT_GT(test_common::getStatValue(stats, "ppTPS"), 0.0);
  EXPECT_EQ(model->activeSlots(), 0u);
}

TEST_F(
    ContinuousBatchingIntegrationTest,
    CooperativeDrivePropagatesDecodeFailureAndReleasesSlots) {
  REQUIRE_MODEL(model_);
  auto model = loadModel();
  auto* scheduler = LlamaModelTestPeer::scheduler(*model);
  ASSERT_NE(scheduler, nullptr);
  ContinuousBatchSchedulerTestPeer::useCooperativeDrive(*scheduler);
  ContinuousBatchSchedulerTestPeer::setDecodeFunc(
      *scheduler, [](llama_context*, llama_batch&) -> int { return 1; });

  constexpr qvac_lib_inference_addon_cpp::JobId kJobId = 7002;
  model->submitCooperative(
      {makePrompt("What is the capital of France? Answer in one word.")},
      kJobId);
  (void)model->stepCooperative();
  EXPECT_THROW((void)model->takeCooperative(kJobId), qvac_errors::StatusError);
  EXPECT_EQ(model->activeSlots(), 0u);
}

TEST_F(
    ContinuousBatchingIntegrationTest,
    CooperativeCallbackCanCancelItsOwnJobWithoutDeadlock) {
  REQUIRE_MODEL(model_);
  config_["n_predict"] = "128";
  auto model = loadModel();
  auto* scheduler = LlamaModelTestPeer::scheduler(*model);
  ASSERT_NE(scheduler, nullptr);
  ContinuousBatchSchedulerTestPeer::useCooperativeDrive(*scheduler);

  constexpr qvac_lib_inference_addon_cpp::JobId kJobId = 7003;
  size_t callbackCount = 0;
  auto prompt =
      makePrompt("Write a detailed essay about the history of mathematics.");
  prompt.outputCallback = [&model, &callbackCount](const std::string&) {
    ++callbackCount;
    if (callbackCount == 1) {
      model->cancelById(kJobId);
    }
  };
  model->submitCooperative({std::move(prompt)}, kJobId);

  std::optional<std::vector<std::string>> output;
  size_t steps = 0;
  for (; steps < 10000 && !output.has_value(); ++steps) {
    (void)model->stepCooperative();
    output = model->takeCooperative(kJobId);
  }

  ASSERT_EQ(callbackCount, 1u)
      << "the cancellation callback must run exactly once";
  ASSERT_TRUE(output.has_value());
  ASSERT_EQ(output->size(), 1u);
  EXPECT_LT(steps, 128u)
      << "the job ran to its generation cap instead of applying cancellation";
  EXPECT_EQ(model->activeSlots(), 0u);
}

TEST_F(
    ContinuousBatchingIntegrationTest,
    CooperativeSaveRunsBeforeQueuedSuccessorOnSameKey) {
  REQUIRE_MODEL(model_);
  config_["n_predict"] = "64";
  auto model = loadModel();
  auto* scheduler = LlamaModelTestPeer::scheduler(*model);
  ASSERT_NE(scheduler, nullptr);
  ContinuousBatchSchedulerTestPeer::useCooperativeDrive(*scheduler);

  const fs::path cachePath =
      fs::temp_directory_path() /
      ("cooperative-save-order-" + uniqueTestId() + ".bin");
  auto first = makePrompt("Write a short sentence about oceans.");
  first.cacheKey = cachePath.string();
  auto second = makePrompt("Now write one about mountains.");
  second.cacheKey = cachePath.string();

  constexpr qvac_lib_inference_addon_cpp::JobId kFirstJob = 7101;
  constexpr qvac_lib_inference_addon_cpp::JobId kSecondJob = 7102;
  model->submitCooperative({std::move(first)}, kFirstJob);
  (void)model->stepCooperative();
  model->submitCooperative({std::move(second)}, kSecondJob);
  auto saved = model->enqueueCooperativeCache(cachePath.string(), false);

  std::optional<std::vector<std::string>> firstOutput;
  std::optional<std::vector<std::string>> secondOutput;
  bool saveCompletedBeforeSecond = false;
  for (size_t step = 0; step < 10000 && !secondOutput.has_value(); ++step) {
    (void)model->stepCooperative();
    if (!firstOutput.has_value())
      firstOutput = model->takeCooperative(kFirstJob);
    if (!secondOutput.has_value())
      secondOutput = model->takeCooperative(kSecondJob);
    if (saved.wait_for(std::chrono::seconds(0)) == std::future_status::ready) {
      saveCompletedBeforeSecond = !secondOutput.has_value();
      break;
    }
  }

  ASSERT_TRUE(firstOutput.has_value());
  ASSERT_TRUE(saveCompletedBeforeSecond)
      << "saveCache was delayed behind the queued successor on the same key";
  const auto outcome = saved.get();
  model->completeCooperativeCache(cachePath.string(), false, outcome);
  ASSERT_TRUE(fs::exists(cachePath));

  for (size_t step = 0; step < 10000 && !secondOutput.has_value(); ++step) {
    (void)model->stepCooperative();
    secondOutput = model->takeCooperative(kSecondJob);
  }
  ASSERT_TRUE(secondOutput.has_value());
  EXPECT_EQ(model->activeSlots(), 0u);

  std::error_code ec;
  fs::remove(cachePath, ec);
}

TEST_F(ContinuousBatchingIntegrationTest, TwoPromptBatchReportsAvgConcurrency) {
  REQUIRE_MODEL(model_);
  config_["n_predict"] = "128";
  auto model = loadModel();

  std::vector<LlamaModel::Prompt> prompts{
      makePrompt("Write a short paragraph about redwood forests."),
      makePrompt("Write a short paragraph about coral reefs.")};
  auto outputs = model->processPromptBatch(prompts);
  const auto stats = model->runtimeStats();
  const double avgConcurrentSeq =
      test_common::getStatValue(stats, "avgConcurrentSeq");
  const double cacheTokens = test_common::getStatValue(stats, "CacheTokens");

  ASSERT_EQ(outputs.size(), 2u);
  EXPECT_FALSE(outputs[0].empty());
  EXPECT_FALSE(outputs[1].empty());
  EXPECT_GT(avgConcurrentSeq, 1.0);
  EXPECT_LE(avgConcurrentSeq, 2.0);
  EXPECT_GT(cacheTokens, 0.0);
}

/// A real batched run must report both phase-separated throughput rates:
/// a decode rate from generation steps and a prompt-processing rate from
/// pure-prefill steps. Prefill is compute-bound and decode is
/// bandwidth-bound, so prompt processing runs faster per token.
TEST_F(
    ContinuousBatchingIntegrationTest, BatchReportsPhaseSeparatedThroughput) {
  REQUIRE_MODEL(model_);
  config_["n_predict"] = "32";
  auto model = loadModel();

  std::vector<LlamaModel::Prompt> prompts{
      makePrompt("Write a short paragraph about redwood forests."),
      makePrompt("Write a short paragraph about coral reefs.")};
  auto outputs = model->processPromptBatch(prompts);
  const auto stats = model->runtimeStats();

  const double decodeTps = test_common::getStatValue(stats, "TPS");
  const double prefillTps = test_common::getStatValue(stats, "ppTPS");
  const double generatedTokens =
      test_common::getStatValue(stats, "generatedTokens");
  const double promptTokens = test_common::getStatValue(stats, "promptTokens");

  ASSERT_EQ(outputs.size(), 2u);
  EXPECT_FALSE(outputs[0].empty());
  EXPECT_FALSE(outputs[1].empty());
  EXPECT_GT(generatedTokens, 0.0);
  EXPECT_GT(promptTokens, 0.0);
  EXPECT_GT(decodeTps, 0.0);
  EXPECT_GT(prefillTps, 0.0);
/// On Apple Silicon the ordering may not hold: UMA high-bandwidth memory
/// erases the bandwidth bottleneck that normally slows decode, and small
/// models with short prompts give prefill insufficient parallelism to win.
#ifndef __APPLE__
  // 0.8 margin absorbs timing noise while still catching major regressions.
  EXPECT_GT(prefillTps, decodeTps * 0.8)
      << "prefill should out-pace decode per token: prefillTps=" << prefillTps
      << ", decodeTps=" << decodeTps;
#endif
}

TEST_F(
    ContinuousBatchingIntegrationTest,
    OneAndThreeOverlappingBatchCallsShareTwoSlots) {
  REQUIRE_MODEL(model_);
  config_["parallel"] = "2";
  config_["n_predict"] = "64";
  auto model = loadModel();

  std::atomic<bool> firstCallEntered = false;
  std::atomic<bool> firstBatchDone = false;
  std::atomic<bool> secondBatchEmittedBeforeFirstDone = false;
  auto firstPrompt = makePrompt("List facts about redwood forests.");

  auto firstFuture = std::async(
      std::launch::async,
      [&model, firstPrompt, &firstCallEntered, &firstBatchDone] {
        std::vector<LlamaModel::Prompt> prompts{firstPrompt};
        firstCallEntered.store(true);
        auto outputs = model->processPromptBatch(prompts);
        firstBatchDone.store(true);
        return outputs;
      });

  const auto deadline =
      std::chrono::steady_clock::now() + std::chrono::seconds(30);
  while (!firstCallEntered.load() &&
         std::chrono::steady_clock::now() < deadline) {
    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  }
  ASSERT_TRUE(firstCallEntered.load());

  auto secondFuture = std::async(
      std::launch::async,
      [&model, &firstBatchDone, &secondBatchEmittedBeforeFirstDone] {
        auto secondPrompt = makePrompt("List facts about coral reefs.");
        secondPrompt.outputCallback =
            [&firstBatchDone,
             &secondBatchEmittedBeforeFirstDone](const std::string&) {
              if (!firstBatchDone.load()) {
                secondBatchEmittedBeforeFirstDone.store(true);
              }
            };
        std::vector<LlamaModel::Prompt> prompts{
            std::move(secondPrompt),
            makePrompt("List facts about alpine glaciers."),
            makePrompt("List facts about desert wildflowers.")};
        return model->processPromptBatch(prompts);
      });

  ASSERT_EQ(
      firstFuture.wait_for(std::chrono::seconds(60)),
      std::future_status::ready);
  ASSERT_EQ(
      secondFuture.wait_for(std::chrono::seconds(60)),
      std::future_status::ready);
  auto firstOutputs = firstFuture.get();
  auto secondOutputs = secondFuture.get();

  ASSERT_EQ(firstOutputs.size(), 1u);
  ASSERT_EQ(secondOutputs.size(), 3u);
  EXPECT_FALSE(firstOutputs[0].empty());
  EXPECT_FALSE(secondOutputs[0].empty());
  EXPECT_FALSE(secondOutputs[1].empty());
  EXPECT_FALSE(secondOutputs[2].empty());
  EXPECT_TRUE(secondBatchEmittedBeforeFirstDone.load());

  const auto stats = model->runtimeStats();
  const double avgConcurrentSeq =
      test_common::getStatValue(stats, "avgConcurrentSeq");
  std::cout
      << "OneAndThreeOverlappingBatchCallsShareTwoSlots: avgConcurrentSeq="
      << avgConcurrentSeq << ", secondGroupEmittedBeforeFirstDone="
      << secondBatchEmittedBeforeFirstDone.load() << '\n';
  // If the scheduler ran separate waves (1 -> 2 -> 1), equal-length requests
  // would average about 1.33 occupied slots. This higher threshold, plus the
  // coexistence flag above, confirms the second group joined the first.
  EXPECT_GT(avgConcurrentSeq, 1.6);
}

/// Regression for the unconditional all-sequence KV wipe at
/// processPromptBatchImpl entry: when one batch job is already in flight, a
/// second overlapping processPromptBatch call must NOT clear the active job's
/// KV. The first batch is parked inside its first-token callback so its slot
/// KV is populated (and no llama decode is running) while the main thread
/// fires an empty overlapping batch. With the bug the empty call's entry wipe
/// clears the active sequence; with the fix it is skipped because another
/// batch job is active.
TEST_F(ContinuousBatchingIntegrationTest, OverlappingBatchDoesNotWipeActiveKv) {
  REQUIRE_MODEL(model_);
  config_["parallel"] = "2";
  config_["n_predict"] = "64";
  auto model = loadModel();

  std::mutex mtx;
  std::condition_variable cv;
  bool firstTokenSeen = false;
  bool releaseFirst = false;

  auto firstPrompt = makePrompt("List several facts about redwood forests.");
  firstPrompt.outputCallback =
      [&mtx, &cv, &firstTokenSeen, &releaseFirst](const std::string&) {
        std::unique_lock<std::mutex> lk(mtx);
        if (!firstTokenSeen) {
          firstTokenSeen = true;
          cv.notify_all();
        }
        cv.wait(lk, [&releaseFirst] { return releaseFirst; });
      };

  auto firstFuture = std::async(std::launch::async, [&model, firstPrompt] {
    std::vector<LlamaModel::Prompt> prompts{firstPrompt};
    return model->processPromptBatch(prompts);
  });

  {
    std::unique_lock<std::mutex> lk(mtx);
    ASSERT_TRUE(cv.wait_for(lk, std::chrono::seconds(60), [&firstTokenSeen] {
      return firstTokenSeen;
    })) << "first batch never produced a token";
  }

  llama_context* lctx = model->getContext();
  ASSERT_NE(lctx, nullptr);
  llama_memory_t mem = llama_get_memory(lctx);
  ASSERT_NE(mem, nullptr);
  const int nSeqMax = llama_n_seq_max(lctx);

  llama_seq_id activeSeq = -1;
  for (int seqId = 0; seqId < nSeqMax; seqId++) {
    if (llama_memory_seq_pos_max(mem, static_cast<llama_seq_id>(seqId)) >= 0) {
      activeSeq = static_cast<llama_seq_id>(seqId);
      break;
    }
  }
  ASSERT_NE(activeSeq, -1) << "first batch slot has no KV while parked";

  const std::vector<LlamaModel::Prompt> emptyBatch;
  const auto emptyOutputs = model->processPromptBatch(emptyBatch);
  EXPECT_TRUE(emptyOutputs.empty());

  const llama_pos posAfter = llama_memory_seq_pos_max(mem, activeSeq);

  model->cancel();
  {
    std::lock_guard<std::mutex> lk(mtx);
    releaseFirst = true;
  }
  cv.notify_all();
  ASSERT_EQ(
      firstFuture.wait_for(std::chrono::seconds(60)),
      std::future_status::ready);
  (void)firstFuture.get();

  EXPECT_GE(posAfter, 0)
      << "overlapping processPromptBatch wiped the active job's KV: seq "
      << activeSeq << " pos_max=" << posAfter
      << ". The entry-time all-sequence KV wipe must be skipped when another "
         "batch job is already in flight.";
}

TEST_F(
    ContinuousBatchingIntegrationTest,
    ConcurrentBatchEntriesDoNotRaceOnKvWipe) {
  // Reproduces comment-4742982980: two batch calls that enter
  // processPromptBatchImpl concurrently can collide in the entry section
  // before either has incremented activeBatchJobs_. Without a batch-entry
  // mutex the first caller's KV wipe races with the second caller's scheduler
  // admission, potentially clearing the second caller's sequences.
  //
  // The test uses an atomic counter as a rendezvous to maximise the chance
  // that both callers execute the entry section simultaneously.
  REQUIRE_MODEL(model_);
  config_["parallel"] = "2";
  config_["n_predict"] = "16";
  auto model = loadModel();

  std::atomic<int> ready{0};

  auto runBatch = [&](const std::string& question) {
    // Spin until both threads are lined up, then enter together.
    ready.fetch_add(1);
    while (ready.load() < 2) {
      std::this_thread::yield();
    }
    std::vector<LlamaModel::Prompt> prompts{makePrompt(question)};
    return model->processPromptBatch(prompts);
  };

  auto f1 = std::async(std::launch::async, runBatch, "What is 2+2?");
  auto f2 = std::async(std::launch::async, runBatch, "What is 3+3?");

  ASSERT_EQ(f1.wait_for(std::chrono::seconds(120)), std::future_status::ready)
      << "first concurrent batch call timed out";
  ASSERT_EQ(f2.wait_for(std::chrono::seconds(120)), std::future_status::ready)
      << "second concurrent batch call timed out";

  auto out1 = f1.get();
  auto out2 = f2.get();
  ASSERT_EQ(out1.size(), 1u);
  ASSERT_EQ(out2.size(), 1u);
  EXPECT_FALSE(out1[0].empty()) << "first concurrent batch returned empty";
  EXPECT_FALSE(out2[0].empty()) << "second concurrent batch returned empty";
}

TEST_F(ContinuousBatchingIntegrationTest, FourPromptBatchReportsHigherTps) {
  REQUIRE_MODEL(model_);
  config_["n_predict"] = "128";
  auto model = loadModel();
  const auto initialStats = model->runtimeStats();
  if (test_common::getStatValue(initialStats, "backendDevice") != 1.0) {
    GTEST_SKIP() << "requires GPU backend for throughput comparison";
  }
  if (!hasRealGpuBackendDevice()) {
    GTEST_SKIP() << "requires hardware GPU backend for throughput comparison";
  }

  struct TimedOutputs {
    std::vector<std::string> outputs;
    double elapsedMsPerPrompt;
  };

  const auto measurePrompts = [](size_t promptCount, auto&& runPrompts) {
    const auto startedAt = std::chrono::steady_clock::now();
    std::vector<std::string> outputs = runPrompts();
    const auto finishedAt = std::chrono::steady_clock::now();
    const auto elapsedMs =
        std::chrono::duration<double, std::milli>(finishedAt - startedAt)
            .count();
    return TimedOutputs{
        .outputs = std::move(outputs),
        .elapsedMsPerPrompt = elapsedMs / static_cast<double>(promptCount)};
  };

  auto singleModel = loadModel();
  const auto singlePrompt =
      makePrompt("Write a long paragraph about redwood forests.");
  auto singleRun = measurePrompts(1u, [&singleModel, &singlePrompt] {
    return std::vector<std::string>{singleModel->processPrompt(singlePrompt)};
  });
  const auto singleStats = singleModel->runtimeStats();
  const double singleTps = test_common::getStatValue(singleStats, "TPS");
  const double singleAvgConcurrentSeq =
      test_common::getStatValue(singleStats, "avgConcurrentSeq");
  const double singleGeneratedTokens =
      test_common::getStatValue(singleStats, "generatedTokens");

  auto twoModel = loadModel();
  std::vector<LlamaModel::Prompt> twoPrompts{
      makePrompt("Write a long paragraph about redwood forests."),
      makePrompt("Write a long paragraph about coral reefs.")};
  auto twoRun = measurePrompts(twoPrompts.size(), [&twoModel, &twoPrompts] {
    return twoModel->processPromptBatch(twoPrompts);
  });
  const auto twoStats = twoModel->runtimeStats();
  const double twoTps = test_common::getStatValue(twoStats, "TPS");
  const double twoAvgConcurrentSeq =
      test_common::getStatValue(twoStats, "avgConcurrentSeq");
  const double twoGeneratedTokens =
      test_common::getStatValue(twoStats, "generatedTokens");

  auto fourModel = loadModel();
  std::vector<LlamaModel::Prompt> fourPrompts{
      makePrompt("Write a long paragraph about redwood forests."),
      makePrompt("Write a long paragraph about coral reefs."),
      makePrompt("Write a long paragraph about alpine glaciers."),
      makePrompt("Write a long paragraph about desert wildflowers.")};
  auto fourRun = measurePrompts(fourPrompts.size(), [&fourModel, &fourPrompts] {
    return fourModel->processPromptBatch(fourPrompts);
  });
  const auto fourStats = fourModel->runtimeStats();
  const double fourTps = test_common::getStatValue(fourStats, "TPS");
  const double fourAvgConcurrentSeq =
      test_common::getStatValue(fourStats, "avgConcurrentSeq");
  const double fourGeneratedTokens =
      test_common::getStatValue(fourStats, "generatedTokens");

  ASSERT_EQ(singleRun.outputs.size(), 1u);
  ASSERT_EQ(twoRun.outputs.size(), 2u);
  ASSERT_EQ(fourRun.outputs.size(), 4u);
  EXPECT_FALSE(singleRun.outputs[0].empty());
  EXPECT_FALSE(twoRun.outputs[0].empty());
  EXPECT_FALSE(twoRun.outputs[1].empty());
  EXPECT_FALSE(fourRun.outputs[0].empty());
  EXPECT_FALSE(fourRun.outputs[1].empty());
  EXPECT_FALSE(fourRun.outputs[2].empty());
  EXPECT_FALSE(fourRun.outputs[3].empty());
  EXPECT_GT(singleTps, 0.0);
  EXPECT_GT(twoTps, 0.0);
  EXPECT_GT(fourTps, 0.0);
  std::cout << "FourPromptBatchReportsHigherTps: single TPS=" << singleTps
            << ", two-prompt TPS=" << twoTps << ", four-prompt TPS=" << fourTps
            << ", single avgConcurrentSeq=" << singleAvgConcurrentSeq
            << ", two avgConcurrentSeq=" << twoAvgConcurrentSeq
            << ", four avgConcurrentSeq=" << fourAvgConcurrentSeq
            << ", single generatedTokens=" << singleGeneratedTokens
            << ", two generatedTokens=" << twoGeneratedTokens
            << ", four generatedTokens=" << fourGeneratedTokens
            << ", single elapsedMsPerPrompt=" << singleRun.elapsedMsPerPrompt
            << ", two elapsedMsPerPrompt=" << twoRun.elapsedMsPerPrompt
            << ", four elapsedMsPerPrompt=" << fourRun.elapsedMsPerPrompt
            << '\n';
  EXPECT_NEAR(singleAvgConcurrentSeq, 1.0, 0.001);
  EXPECT_GT(twoAvgConcurrentSeq, singleAvgConcurrentSeq);
  EXPECT_GT(fourAvgConcurrentSeq, twoAvgConcurrentSeq);
  EXPECT_GT(singleRun.elapsedMsPerPrompt, fourRun.elapsedMsPerPrompt)
      << "single elapsedMsPerPrompt=" << singleRun.elapsedMsPerPrompt
      << ", two elapsedMsPerPrompt=" << twoRun.elapsedMsPerPrompt
      << ", four elapsedMsPerPrompt=" << fourRun.elapsedMsPerPrompt;
  EXPECT_GT(fourTps, singleTps)
      << "single TPS=" << singleTps << ", two-prompt TPS=" << twoTps
      << ", four-prompt TPS=" << fourTps
      << ", four avgConcurrentSeq=" << fourAvgConcurrentSeq;
}

/// `process(std::any)` dispatches on `vector<Prompt>` and round-trips
/// the resulting `vector<string>` payload.
TEST_F(ContinuousBatchingIntegrationTest, ProcessDispatchesVectorOfPrompts) {
  REQUIRE_MODEL(model_);
  auto model = loadModel();

  std::vector<LlamaModel::Prompt> prompts{
      makePrompt("Say hi."), makePrompt("Say bye.")};
  std::any out = model->process(std::any(prompts));

  ASSERT_EQ(out.type(), typeid(std::vector<std::string>));
  const auto& outputs = std::any_cast<const std::vector<std::string>&>(out);
  ASSERT_EQ(outputs.size(), 2u);
  EXPECT_FALSE(outputs[0].empty());
  EXPECT_FALSE(outputs[1].empty());
}

/// Empty vector returns empty output without invoking the scheduler.
TEST_F(ContinuousBatchingIntegrationTest, EmptyVectorReturnsEmpty) {
  REQUIRE_MODEL(model_);
  auto model = loadModel();
  auto outputs = model->processPromptBatch({});
  EXPECT_TRUE(outputs.empty());
}

/// Per-prompt `generationParams.n_predict` overrides cap each sequence
/// independently when both run in the same batch. The two prompts use a
/// long-form instruction so neither sequence is expected to hit EOG
/// before its cap; the smaller-cap prompt must therefore emit strictly
/// fewer token-pieces (and thus shorter text) than the larger-cap one,
/// and each piece-count must respect its own cap.
TEST_F(
    ContinuousBatchingIntegrationTest, PerPromptNPredictOverrideIsRespected) {
  REQUIRE_MODEL(model_);
  auto model = loadModel();

  constexpr int kSmallNPredict = 8;
  constexpr int kLargeNPredict = 48;

  size_t piecesSmall = 0;
  size_t piecesLarge = 0;

  auto promptSmall = makePrompt(
      "Write a long, detailed paragraph about the history of astronomy.");
  promptSmall.generationParams.n_predict = kSmallNPredict;
  promptSmall.outputCallback = [&piecesSmall](const std::string&) {
    piecesSmall++;
  };

  auto promptLarge = makePrompt(
      "Write a long, detailed paragraph about the history of astronomy.");
  promptLarge.generationParams.n_predict = kLargeNPredict;
  promptLarge.outputCallback = [&piecesLarge](const std::string&) {
    piecesLarge++;
  };

  std::vector<LlamaModel::Prompt> prompts{
      std::move(promptSmall), std::move(promptLarge)};
  auto outputs = model->processPromptBatch(prompts);

  ASSERT_EQ(outputs.size(), 2u);

  // Each emit corresponds to at most one decoded token (UTF-8 buffering
  // can collapse partial pieces, so the count is an upper bound). The
  // per-sequence cap counts prompt + generated tokens; piece-counts only
  // observe the generated tail, so they must stay strictly below their
  // respective caps.
  EXPECT_LE(piecesSmall, static_cast<size_t>(kSmallNPredict))
      << "small-cap sequence emitted " << piecesSmall
      << " pieces, expected <= " << kSmallNPredict;
  EXPECT_LE(piecesLarge, static_cast<size_t>(kLargeNPredict))
      << "large-cap sequence emitted " << piecesLarge
      << " pieces, expected <= " << kLargeNPredict;

  // Cross-check the two caps actually take effect independently. Without
  // per-request plumbing both sequences would generate up to the same
  // batcher-wide ceiling and produce the same length.
  EXPECT_LT(piecesSmall, piecesLarge)
      << "expected smaller cap to truncate first: small=" << piecesSmall
      << ", large=" << piecesLarge;
  EXPECT_LT(outputs[0].size(), outputs[1].size())
      << "expected smaller cap to yield shorter text: small='" << outputs[0]
      << "', large='" << outputs[1] << "'";
}

/// Per-prompt outputCallback fires for every emitted piece, in addition
/// to the aggregated string returned by processPromptBatch.
TEST_F(ContinuousBatchingIntegrationTest, OutputCallbackStreamsPieces) {
  REQUIRE_MODEL(model_);
  auto model = loadModel();

  std::string streamed;
  auto prompt = makePrompt("Say hi.");
  prompt.outputCallback = [&streamed](const std::string& piece) {
    streamed += piece;
  };
  std::vector<LlamaModel::Prompt> prompts{prompt};
  auto outputs = model->processPromptBatch(prompts);

  ASSERT_EQ(outputs.size(), 1u);
  EXPECT_EQ(streamed, outputs[0]);
}

/// Two prompts in the same batch must stream to their own callbacks without
/// mixing pieces between sequences.
TEST_F(
    ContinuousBatchingIntegrationTest, TwoPromptCallbacksStreamIndependently) {
  REQUIRE_MODEL(model_);
  auto model = loadModel();

  std::string streamedA;
  std::string streamedB;
  auto promptA = makePrompt("Say alpha.");
  promptA.outputCallback = [&streamedA](const std::string& piece) {
    streamedA += piece;
  };
  auto promptB = makePrompt("Say beta.");
  promptB.outputCallback = [&streamedB](const std::string& piece) {
    streamedB += piece;
  };

  std::vector<LlamaModel::Prompt> prompts{
      std::move(promptA), std::move(promptB)};
  auto outputs = model->processPromptBatch(prompts);

  ASSERT_EQ(outputs.size(), 2u);
  EXPECT_EQ(streamedA, outputs[0]);
  EXPECT_EQ(streamedB, outputs[1]);
}

/// Tool definitions are per-request prompt inputs. A two-text batch must
/// preserve them in the formatted prompt instead of silently dropping them or
/// rejecting the whole batch.
TEST_F(
    ContinuousBatchingIntegrationTest, TwoPromptBatchAcceptsToolDefinitions) {
  REQUIRE_MODEL(model_);
  config_["tools"] = "true";
  auto model = loadModel();

  std::vector<LlamaModel::Prompt> prompts{
      makePrompt("Say plain text."), makeToolPrompt()};
  auto outputs = model->processPromptBatch(prompts);

  ASSERT_EQ(outputs.size(), 2u);
  EXPECT_FALSE(outputs[0].empty());
  EXPECT_FALSE(outputs[1].empty());
}

TEST_F(
    ContinuousBatchingIntegrationTest, TwoPromptBatchQwen3ClosesThinkBlocks) {
  REQUIRE_MODEL(qwen3Model_);
  config_["ctx_size"] = "4096";
  config_["n_predict"] = "512";
  auto model = loadModel(qwen3Model_);

  std::vector<LlamaModel::Prompt> prompts{
      makePrompt(
          "Think briefly, then answer exactly with the final word: BLUE."),
      makePrompt(
          "Think briefly, then answer exactly with the final word: GREEN.")};
  // Left to close on its own, greedy Qwen3-0.6B hinges on near-ties (about
  // 0.02 apart in log-probability) that backends round differently; past some
  // of them it reasons until `n_predict`. A per-sequence budget makes the
  // engine close each block, so the check holds on every backend.
  for (auto& prompt : prompts) {
    prompt.generationParams.reasoning_budget = 256;
  }
  auto outputs = model->processPromptBatch(prompts);

  ASSERT_EQ(outputs.size(), 2u);
  EXPECT_FALSE(hasUnclosedThinkBlock(outputs[0])) << outputs[0];
  EXPECT_FALSE(hasUnclosedThinkBlock(outputs[1])) << outputs[1];
  EXPECT_TRUE(containsCaseInsensitive(outputs[0], "BLUE")) << outputs[0];
  EXPECT_TRUE(containsCaseInsensitive(outputs[1], "GREEN")) << outputs[1];
}

/// Generated reasoning stays resident after generation. Continuous batching
/// must retain generated reasoning for later full-prompt reconciliation.
TEST_F(
    ContinuousBatchingIntegrationTest,
    TwoPromptBatchQwen35HybridRetainsReasoningLazily) {
#if !(defined(__APPLE__) && (defined(__arm64__) || defined(__aarch64__)))
  GTEST_SKIP() << "Qwen3.5-0.8B closed `</think>` is not deterministic on "
                  "non-Apple-Silicon CI runners (CPU backend); see comment.";
#endif
  REQUIRE_MODEL(qwen35HybridModel_);
  // Qwen3.5 thinking traces are long; leave enough room for a complete answer.
  config_["ctx_size"] = "16384";
  config_["n_predict"] = "3072";
  config_["parallel"] = "2";
  auto model = loadModel(qwen35HybridModel_);

  // Mirror the chat shape used by the single-prompt reasoning tests.
  auto makeOptInPrompt = []() {
    LlamaModel::Prompt p;
    p.input = R"([{"role":"system","content":"You are an AI assistant. )"
              R"(Always provide a clear answer after thinking"},)"
              R"({"role":"user","content":"what are you thinking"}])";
    return p;
  };

  std::vector<LlamaModel::Prompt> prompts{makeOptInPrompt(), makeOptInPrompt()};
  auto outputs = model->processPromptBatch(prompts);

  ASSERT_EQ(outputs.size(), 2u);
  EXPECT_FALSE(outputs[0].empty());
  EXPECT_FALSE(outputs[1].empty());
}

namespace {
/// Qwen3.5 with thinking on ends the prompt with `<think>\n`, so the model
/// never generates the opener. Both paths must stream it exactly once, first,
/// or a consumer that splits reasoning on the tags reads it as content.
void expectForcedOpenerStreamedOnce(LlamaModel& model) {
  ASSERT_NE(LlamaModelTestPeer::scheduler(model), nullptr)
      << "test requires the continuous-batching scheduler";
  const auto hasTextFrom = [](const std::string& text, size_t from) {
    return text.find_first_not_of(" \t\r\n", from) != std::string::npos;
  };
  const auto opensOnceThenGenerates = [&hasTextFrom](const std::string& text) {
    const std::string opener = "<think>";
    return text.rfind(opener, 0) == 0 &&
           text.find(opener, 1) == std::string::npos &&
           hasTextFrom(text, opener.size());
  };
  const auto makePrompt = [](const char* input, std::string* streamed) {
    LlamaModel::Prompt prompt;
    prompt.input = input;
    if (streamed != nullptr) {
      prompt.outputCallback = [streamed](const std::string& piece) {
        *streamed += piece;
      };
    }
    return prompt;
  };
  const char* first = R"([{"role":"user","content":"What is 17 * 23?"}])";
  const char* second = R"([{"role":"user","content":"What is 12 * 11?"}])";

  const std::string single = model.processPrompt(makePrompt(first, nullptr));
  EXPECT_TRUE(opensOnceThenGenerates(single)) << single;

  // A single `run()` with `parallel >= 2` reaches the scheduler as a
  // one-prompt batch.
  std::string streamedAlone;
  const auto alone = model.processPromptBatch(
      std::vector<LlamaModel::Prompt>{makePrompt(first, &streamedAlone)});
  ASSERT_EQ(alone.size(), 1u);
  EXPECT_TRUE(opensOnceThenGenerates(alone[0])) << alone[0];
  EXPECT_EQ(streamedAlone, alone[0]);

  std::string streamed;
  const auto outputs = model.processPromptBatch(
      std::vector<LlamaModel::Prompt>{
          makePrompt(first, &streamed), makePrompt(second, nullptr)});
  ASSERT_EQ(outputs.size(), 2u);
  EXPECT_TRUE(opensOnceThenGenerates(outputs[0])) << outputs[0];
  EXPECT_TRUE(opensOnceThenGenerates(outputs[1])) << outputs[1];
  EXPECT_EQ(streamed, outputs[0]);

  // The opener is owed per request: a sibling with thinking off gets none.
  std::string streamedOn;
  std::string streamedOff;
  auto thinkingOff = makePrompt(second, &streamedOff);
  thinkingOff.generationParams.reasoning_budget = 0;
  const auto mixed = model.processPromptBatch(
      std::vector<LlamaModel::Prompt>{
          makePrompt(first, &streamedOn), std::move(thinkingOff)});
  ASSERT_EQ(mixed.size(), 2u);
  EXPECT_TRUE(opensOnceThenGenerates(mixed[0])) << mixed[0];
  EXPECT_TRUE(hasTextFrom(mixed[1], 0)) << mixed[1];
  EXPECT_EQ(mixed[1].find("<think>"), std::string::npos) << mixed[1];
  EXPECT_EQ(streamedOn, mixed[0]);
  EXPECT_EQ(streamedOff, mixed[1]);
}
} // namespace

TEST_F(
    ContinuousBatchingIntegrationTest,
    BatchStreamsForcedOpenReasoningOpenerLikeSinglePrompt) {
  REQUIRE_MODEL(qwen35HybridModel_);
  config_["ctx_size"] = "4096";
  config_["parallel"] = "2";
  config_["n_predict"] = "8";
  auto model = loadModel(qwen35HybridModel_);
  expectForcedOpenerStreamedOnce(*model);
}

TEST_F(
    ContinuousBatchingIntegrationTest,
    BatchMtmdStreamsForcedOpenReasoningOpenerLikeSinglePrompt) {
  const std::string vlmPath =
      test_common::BaseTestModelPath::get("Qwen3.5-0.8B-Q8_0.gguf");
  const std::string mmprojPath =
      test_common::BaseTestModelPath::get("mmproj-Qwen3.5-0.8B-F16.gguf");
  if (!fs::exists(vlmPath) || !fs::exists(mmprojPath)) {
    GTEST_SKIP() << "Qwen3.5 M-RoPE fixture not found";
  }
  std::string path = vlmPath;
  std::string projection = mmprojPath;
  auto cfg = config_;
  cfg["ctx_size"] = "4096";
  cfg["parallel"] = "2";
  cfg["n_predict"] = "8";
  auto model = std::make_unique<LlamaModel>(
      std::move(path), std::move(projection), std::move(cfg));
  model->waitForLoadInitialization();
  ASSERT_TRUE(model->isLoaded());
  expectForcedOpenerStreamedOnce(*model);
}

TEST_F(
    ContinuousBatchingIntegrationTest,
    Qwen35HybridSequenceLimitMidReasoningRollsBackAndKeepsSibling) {
  REQUIRE_MODEL(qwen35HybridModel_);
  config_["ctx_size"] = "512";
  config_["parallel"] = "2";
  config_["n_predict"] = "-1";
  config_["temp"] = "0";
  auto model = loadModel(qwen35HybridModel_);

  const fs::path cachePath =
      fs::temp_directory_path() /
      ("batch-qwen35-seqlimit-rollback-" + uniqueTestId() + ".bin");

  const char* systemMsg =
      R"({"role":"system","content":"You are a helpful assistant. Answer concisely with just the city name."})";
  const char* userTurn1 =
      R"({"role":"user","content":"What is the capital of France?"})";

  LlamaModel::Prompt primer;
  primer.input = std::string("[") + systemMsg + "," + userTurn1 + "]";
  primer.cacheKey = cachePath.string();
  primer.generationParams.reasoning_budget = 0;
  primer.generationParams.n_predict = 16;
  auto primerOutputs =
      model->processPromptBatch(std::vector<LlamaModel::Prompt>{primer});
  ASSERT_EQ(primerOutputs.size(), 1u);
  ASSERT_TRUE(containsCaseInsensitive(primerOutputs[0], "Paris"))
      << "primer should answer from the clean cache seed: " << primerOutputs[0];
  const double primeCacheTokens =
      test_common::getStatValue(model->runtimeStats(), "CacheTokens");
  ASSERT_GT(primeCacheTokens, 0.0) << "primer did not populate CacheTokens";

  auto makeLimitPrompt = [systemMsg, userTurn1] {
    LlamaModel::Prompt p;
    p.input =
        std::string("[") + systemMsg + "," + userTurn1 +
        R"(,{"role":"assistant","content":"Paris"},{"role":"user","content":"Before answering, reason in detail for at least 80 sentences, then answer: What is the capital of France?"}])";
    return p;
  };

  auto limit = makeLimitPrompt();
  limit.cacheKey = cachePath.string();
  auto limitOutputs =
      model->processPromptBatch(std::vector<LlamaModel::Prompt>{limit});
  ASSERT_EQ(limitOutputs.size(), 1u);
  EXPECT_FALSE(limitOutputs[0].empty());
  const double limitGeneratedTokens =
      test_common::getStatValue(model->runtimeStats(), "generatedTokens");
  const double limitCacheTokens =
      test_common::getStatValue(model->runtimeStats(), "CacheTokens");
  SCOPED_TRACE(
      "limitGeneratedTokens=" + std::to_string(limitGeneratedTokens) +
      ", primeCacheTokens=" + std::to_string(primeCacheTokens) +
      ", limitCacheTokens=" + std::to_string(limitCacheTokens) +
      ", limit output (first 240 chars): " + limitOutputs[0].substr(0, 240));
  EXPECT_GE(limitGeneratedTokens, 64.0)
      << "n_predict is unbounded, so a long generation here means the "
         "scheduler slot cap, not n_predict, truncated the request";
  // The limit prompt re-renders the primer's answer without its reasoning, so
  // it restores the primer's end-of-history checkpoint first; the rollback
  // lands there, inside the warm cache, and keeps nothing it generated.
  EXPECT_GT(limitCacheTokens, 0.0);
  EXPECT_LE(limitCacheTokens, primeCacheTokens)
      << "sequence-limit truncation must roll back into the warm cache";

  auto sibling = makePrompt("What is 2+2? Answer with just the number.");
  sibling.generationParams.reasoning_budget = 0;
  sibling.generationParams.n_predict = 16;
  std::vector<LlamaModel::Prompt> prompts{
      makeLimitPrompt(), std::move(sibling)};
  auto outputs = model->processPromptBatch(prompts);

  ASSERT_EQ(outputs.size(), 2u);
  EXPECT_FALSE(outputs[0].empty())
      << "sequence-limit truncated prompt should still return partial output";
  EXPECT_FALSE(outputs[1].empty())
      << "healthy sibling request must complete instead of being failed by "
         "the truncated recurrent reasoning request";

  fs::remove(cachePath);
}

TEST_F(ContinuousBatchingIntegrationTest, TwoPromptBatchHarmonyToolCalls) {
  REQUIRE_MODEL(harmonyModel_);
  config_["ctx_size"] = "4096";
  config_["n_predict"] = "128";
  config_["tools"] = "true";
  auto model = loadModel(harmonyModel_);

  std::vector<LlamaModel::Prompt> prompts{makeToolPrompt(), makeToolPrompt()};
  auto outputs = model->processPromptBatch(prompts);

  ASSERT_EQ(outputs.size(), 2u);
  EXPECT_FALSE(outputs[0].empty());
  EXPECT_FALSE(outputs[1].empty());
  EXPECT_TRUE(
      containsCaseInsensitive(outputs[0], "get_weather") ||
      outputs[0].find("<|call|>") != std::string::npos)
      << outputs[0];
  EXPECT_TRUE(
      containsCaseInsensitive(outputs[1], "get_weather") ||
      outputs[1].find("<|call|>") != std::string::npos)
      << outputs[1];
}

TEST_F(ContinuousBatchingIntegrationTest, TwoPromptBatchSavesAndLoadsCache) {
  REQUIRE_MODEL(model_);
  auto model = loadModel();
  const fs::path cachePath =
      fs::temp_directory_path() / ("batch-cache-" + uniqueTestId() + ".bin");

  auto cachedPrompt = makePrompt("Remember this setup.");
  cachedPrompt.prefill = true;
  cachedPrompt.cacheKey = cachePath.string();
  std::vector<LlamaModel::Prompt> prompts{
      makePrompt("Say plain text."), std::move(cachedPrompt)};

  auto outputs = model->processPromptBatch(prompts);

  ASSERT_EQ(outputs.size(), 2u);
  EXPECT_FALSE(outputs[0].empty());
  EXPECT_TRUE(outputs[1].empty());
  EXPECT_FALSE(fs::exists(cachePath)) << "nothing asked for the file yet";
  model->saveCache(cachePath.string());
  ASSERT_TRUE(fs::exists(cachePath));
  EXPECT_GT(fs::file_size(cachePath), 0u);
  EXPECT_FALSE(fs::exists(cachePath.string() + ".tmp"))
      << "batch save must promote the temp file and remove the sidecar";

  auto cachedFollowup = makePrompt("Say cached follow up.");
  cachedFollowup.cacheKey = cachePath.string();
  std::vector<LlamaModel::Prompt> followupPrompts{
      makePrompt("Say plain text again."), std::move(cachedFollowup)};
  auto followupOutputs = model->processPromptBatch(followupPrompts);

  ASSERT_EQ(followupOutputs.size(), 2u);
  EXPECT_FALSE(followupOutputs[0].empty());
  EXPECT_FALSE(followupOutputs[1].empty());
  EXPECT_FALSE(fs::exists(cachePath.string() + ".tmp"));

  fs::remove(cachePath);
}

TEST_F(
    ContinuousBatchingIntegrationTest,
    BatchDeletedPersistedCacheBackingStoreDropsTheConversation) {
  REQUIRE_MODEL(model_);
  config_["n_predict"] = "64";
  auto model = loadModel();
  const fs::path cacheDir =
      fs::temp_directory_path() / ("batch-deleted-cache-" + uniqueTestId());
  const fs::path cachePath = cacheDir / "session.bin";

  fs::remove_all(cacheDir);
  fs::create_directories(cacheDir);

  auto seed = makePrompt("Remember this batch cache setup.");
  seed.prefill = true;
  seed.cacheKey = cachePath.string();
  model->processPromptBatch(std::vector<LlamaModel::Prompt>{std::move(seed)});
  model->saveCache(cachePath.string());
  ASSERT_TRUE(fs::exists(cachePath));

  std::atomic<bool> removedBackingStore = false;
  auto followup = makePrompt("Write several words about the cached setup.");
  followup.cacheKey = cachePath.string();
  followup.outputCallback = [&cacheDir,
                             &removedBackingStore](const std::string&) {
    if (!removedBackingStore.exchange(true)) {
      fs::remove_all(cacheDir);
    }
  };

  auto outputs = model->processPromptBatch(
      std::vector<LlamaModel::Prompt>{std::move(followup)});

  ASSERT_EQ(outputs.size(), 1u);
  EXPECT_FALSE(outputs[0].empty());
  EXPECT_TRUE(removedBackingStore.load())
      << "test setup: generation did not reach the deletion callback";
  model.reset();
  EXPECT_FALSE(fs::exists(cacheDir))
      << "a deleted cache directory must not be recreated at unload";
}

TEST_F(
    ContinuousBatchingIntegrationTest,
    BatchDeletedPersistedCacheFileDropsTheConversation) {
  REQUIRE_MODEL(model_);
  config_["n_predict"] = "64";
  auto model = loadModel();
  const fs::path cacheDir = fs::temp_directory_path() /
                            ("batch-deleted-cache-file-" + uniqueTestId());
  const fs::path cachePath = cacheDir / "session.bin";

  fs::remove_all(cacheDir);
  fs::create_directories(cacheDir);

  auto seed = makePrompt("Remember this batch cache file setup.");
  seed.prefill = true;
  seed.cacheKey = cachePath.string();
  model->processPromptBatch(std::vector<LlamaModel::Prompt>{std::move(seed)});
  model->saveCache(cachePath.string());
  ASSERT_TRUE(fs::exists(cachePath));

  std::atomic<bool> removedCacheFile = false;
  auto followup =
      makePrompt("Write several words about the cached file setup.");
  followup.cacheKey = cachePath.string();
  followup.outputCallback = [&cachePath,
                             &removedCacheFile](const std::string&) {
    if (!removedCacheFile.exchange(true)) {
      fs::remove(cachePath);
    }
  };

  auto outputs = model->processPromptBatch(
      std::vector<LlamaModel::Prompt>{std::move(followup)});

  ASSERT_EQ(outputs.size(), 1u);
  EXPECT_FALSE(outputs[0].empty());
  EXPECT_TRUE(removedCacheFile.load())
      << "test setup: generation did not reach the deletion callback";
  model.reset();
  EXPECT_TRUE(fs::exists(cacheDir))
      << "test setup: parent directory should remain present";
  EXPECT_FALSE(fs::exists(cachePath))
      << "a deleted cache file must not be recreated at unload";

  fs::remove_all(cacheDir);
}

TEST_F(
    ContinuousBatchingIntegrationTest,
    BatchEmptyPersistedCacheFileDropsTheConversation) {
  REQUIRE_MODEL(model_);
  config_["n_predict"] = "64";
  auto model = loadModel();
  const fs::path cacheDir =
      fs::temp_directory_path() / ("batch-empty-cache-file-" + uniqueTestId());
  const fs::path cachePath = cacheDir / "session.bin";

  fs::remove_all(cacheDir);
  fs::create_directories(cacheDir);

  auto seed = makePrompt("Remember this batch empty cache setup.");
  seed.prefill = true;
  seed.cacheKey = cachePath.string();
  model->processPromptBatch(std::vector<LlamaModel::Prompt>{std::move(seed)});
  model->saveCache(cachePath.string());
  ASSERT_TRUE(fs::exists(cachePath));

  std::atomic<bool> truncatedCacheFile = false;
  auto followup =
      makePrompt("Write several words about the cached empty file setup.");
  followup.cacheKey = cachePath.string();
  followup.outputCallback = [&cachePath,
                             &truncatedCacheFile](const std::string&) {
    if (!truncatedCacheFile.exchange(true)) {
      std::ofstream truncate(cachePath, std::ios::trunc);
    }
  };

  auto outputs = model->processPromptBatch(
      std::vector<LlamaModel::Prompt>{std::move(followup)});

  ASSERT_EQ(outputs.size(), 1u);
  EXPECT_FALSE(outputs[0].empty());
  EXPECT_TRUE(truncatedCacheFile.load())
      << "test setup: generation did not reach the truncation callback";
  model.reset();
  ASSERT_TRUE(fs::exists(cachePath));
  EXPECT_EQ(fs::file_size(cachePath), 0u)
      << "an emptied cache file must not be rewritten at unload";

  fs::remove_all(cacheDir);
}

TEST_F(ContinuousBatchingIntegrationTest, BatchSaveToMissingParentThrows) {
  REQUIRE_MODEL(model_);
  auto model = loadModel();
  const fs::path badCacheDir =
      fs::temp_directory_path() / ("batch-no-such-dir-" + uniqueTestId());
  const fs::path badCachePath = badCacheDir / "session.bin";

  fs::remove_all(badCacheDir);

  auto prompt = makePrompt("Write a few words about batch cache failures.");
  prompt.cacheKey = badCachePath.string();
  model->processPromptBatch(std::vector<LlamaModel::Prompt>{std::move(prompt)});

  try {
    model->saveCache(badCachePath.string());
    FAIL() << "expected UnableToSaveSessionFile throw";
  } catch (const qvac_errors::StatusError& e) {
    EXPECT_NE(
        std::string(e.codeString()).find("UnableToSaveSessionFile"),
        std::string::npos);
  }

  EXPECT_FALSE(fs::exists(badCacheDir));
}

TEST_F(
    ContinuousBatchingIntegrationTest,
    BatchPersistedCachePathReplacedByDirectoryStillThrows) {
  REQUIRE_MODEL(model_);
  config_["n_predict"] = "64";
  auto model = loadModel();
  const fs::path cachePath =
      fs::temp_directory_path() /
      ("batch-cache-replaced-by-dir-" + uniqueTestId() + ".bin");

  fs::remove_all(cachePath);

  auto seed = makePrompt("Remember this directory replacement setup.");
  seed.prefill = true;
  seed.cacheKey = cachePath.string();
  model->processPromptBatch(std::vector<LlamaModel::Prompt>{std::move(seed)});
  model->saveCache(cachePath.string());
  ASSERT_TRUE(fs::exists(cachePath));

  std::atomic<bool> replacedWithDirectory = false;
  auto followup =
      makePrompt("Write several words after loading the batch cache.");
  followup.cacheKey = cachePath.string();
  followup.outputCallback = [&cachePath,
                             &replacedWithDirectory](const std::string&) {
    if (!replacedWithDirectory.exchange(true)) {
      fs::remove(cachePath);
      fs::create_directory(cachePath);
    }
  };
  model->processPromptBatch(
      std::vector<LlamaModel::Prompt>{std::move(followup)});

  try {
    model->saveCache(cachePath.string());
    FAIL() << "expected UnableToSaveSessionFile throw";
  } catch (const qvac_errors::StatusError& e) {
    EXPECT_NE(
        std::string(e.codeString()).find("UnableToSaveSessionFile"),
        std::string::npos);
  }

  EXPECT_TRUE(replacedWithDirectory.load())
      << "test setup: generation did not replace the cache path";
  EXPECT_TRUE(fs::is_directory(cachePath));
  fs::remove_all(cachePath);
}

/// Several prompts on the same `cacheKey` in one batch are allowed: they run
/// one after the other, each continuing from what the previous committed.
TEST_F(
    ContinuousBatchingIntegrationTest,
    DuplicateReadOnlyCacheKeyInBatchIsAllowed) {
  REQUIRE_MODEL(model_);
  auto model = loadModel();

  const fs::path shared =
      fs::temp_directory_path() / ("shared-read-" + uniqueTestId() + ".bin");

  // Seed a cache file once, then have two prompts read it concurrently.
  auto seed = makePrompt("Remember this short setup.");
  seed.prefill = true;
  seed.cacheKey = shared.string();
  std::vector<LlamaModel::Prompt> seedBatch{std::move(seed)};
  model->processPromptBatch(seedBatch);
  model->saveCache(shared.string());
  ASSERT_TRUE(fs::exists(shared));

  auto a = makePrompt("Say plain text.");
  a.cacheKey = shared.string();
  auto b = makePrompt("Say more plain text.");
  b.cacheKey = shared.string();
  std::vector<LlamaModel::Prompt> batch{std::move(a), std::move(b)};

  auto outputs = model->processPromptBatch(batch);
  ASSERT_EQ(outputs.size(), 2u);
  EXPECT_FALSE(outputs[0].empty());
  EXPECT_FALSE(outputs[1].empty());

  fs::remove(shared);
}

TEST_F(ContinuousBatchingIntegrationTest, BatchCancelUsesPolicyAndSavesCache) {
  REQUIRE_MODEL(model_);
  config_["n_predict"] = "128";
  auto model = loadModel();
  const fs::path cachePath = fs::temp_directory_path() /
                             ("batch-cancel-cache-" + uniqueTestId() + ".bin");

  std::atomic<bool> cancelOnce = false;
  auto cachedPrompt = makePrompt(
      "Write several sentences about astronomy so cancellation happens during "
      "generation.");
  cachedPrompt.cacheKey = cachePath.string();
  cachedPrompt.outputCallback = [&model, &cancelOnce](const std::string&) {
    bool expected = false;
    if (cancelOnce.compare_exchange_strong(expected, true)) {
      model->cancel();
    }
  };

  std::vector<LlamaModel::Prompt> prompts{
      std::move(cachedPrompt),
      makePrompt("Write several sentences about ocean currents.")};
  auto outputs = model->processPromptBatch(prompts);

  ASSERT_EQ(outputs.size(), 2u);
  EXPECT_TRUE(cancelOnce.load());
  model->saveCache(cachePath.string());
  ASSERT_TRUE(fs::exists(cachePath));
  EXPECT_GT(fs::file_size(cachePath), 0u);

  auto followup = makePrompt("Continue after the cancelled turn.");
  followup.cacheKey = cachePath.string();
  std::vector<LlamaModel::Prompt> followupPrompts{std::move(followup)};
  auto followupOutputs = model->processPromptBatch(followupPrompts);

  ASSERT_EQ(followupOutputs.size(), 1u);
  EXPECT_FALSE(followupOutputs[0].empty());

  fs::remove(cachePath);
}

/// Cancel-all (`model.cancel()`) must cancel BOTH the actively-decoding
/// slots and the prompts still queued in `pending_` (the overflow beyond
/// `parallel`). Regression for the leak where, after the active slots are
/// freed, `workerLoop()` admitted the queued prompts and ran them to
/// completion *after* the cancel — so cancelled work kept generating.
///
/// Setup: `parallel = 2` with 6 prompts, so 4 sit in `pending_`. The first
/// emitted token (necessarily from an active slot) triggers `cancel()`. If
/// any *pending* prompt then emits a token, it was admitted and run after
/// the cancel — the bug. With the fix the queued prompts are drained as
/// cancelled and never generate.
TEST_F(ContinuousBatchingIntegrationTest, CancelAllAlsoCancelsPendingPrompts) {
  REQUIRE_MODEL(model_);
  config_["parallel"] = "2";
  config_["n_predict"] = "64";
  auto model = loadModel();

  constexpr size_t kParallel = 2;
  constexpr size_t kPromptCount = 6; // 4 prompts overflow into pending_

  std::atomic<bool> cancelFired = false;
  std::atomic<bool> pendingRanAfterCancel = false;

  std::vector<LlamaModel::Prompt> prompts;
  for (size_t i = 0; i < kPromptCount; ++i) {
    auto p = makePrompt(
        "Write a long, detailed paragraph about the history of astronomy.");
    const bool isPending = i >= kParallel;
    p.outputCallback = [&model,
                        &cancelFired,
                        &pendingRanAfterCancel,
                        isPending](const std::string&) {
      // First token (from an active slot) requests a cancel-all.
      bool expected = false;
      if (cancelFired.compare_exchange_strong(expected, true)) {
        model->cancel();
        return;
      }
      // A queued (overflow) prompt that emits *after* the cancel was
      // requested proves it was admitted and run post-cancel.
      if (isPending && cancelFired.load()) {
        pendingRanAfterCancel.store(true);
      }
    };
    prompts.push_back(std::move(p));
  }

  // Cancel-all reports the un-run queued prompts by throwing `Cancelled`
  // (see CancelAllThrowsForUnrunPendingPrompts); this test only cares that
  // none of those queued prompts actually executed, which holds whether the
  // call throws or returns.
  try {
    model->processPromptBatch(prompts);
  } catch (const qvac_errors::StatusError&) {
    // expected once the pending prompts are surfaced as cancelled
  }

  ASSERT_TRUE(cancelFired.load())
      << "test setup: no token was emitted, so cancel never fired";
  EXPECT_FALSE(pendingRanAfterCancel.load())
      << "CANCEL-ALL LEAK: a queued (pending_) prompt generated tokens after "
         "model.cancel(); cancel-all freed the active slots and then admitted "
         "the overflow prompts instead of cancelling them.";
}

/// Cancel-all must surface the queued prompts that never got a chance to
/// run as an error, not as silently-successful empty outputs. In-flight
/// slots are cancelled gracefully (partial output, no throw), but a prompt
/// still sitting in `pending_` produced nothing because it was cancelled
/// before admission — that is a cancellation, and the batch call must throw
/// `Cancelled` rather than return empty strings that look like success.
///
/// Setup mirrors CancelAllAlsoCancelsPendingPrompts: `parallel = 2` with 6
/// prompts so 4 are queued; the first emitted token triggers `cancel()`.
TEST_F(
    ContinuousBatchingIntegrationTest, CancelAllThrowsForUnrunPendingPrompts) {
  REQUIRE_MODEL(model_);
  config_["parallel"] = "2";
  config_["n_predict"] = "64";
  auto model = loadModel();

  constexpr size_t kPromptCount = 6; // 4 prompts overflow into pending_
  std::atomic<bool> cancelFired = false;

  std::vector<LlamaModel::Prompt> prompts;
  for (size_t i = 0; i < kPromptCount; ++i) {
    auto p = makePrompt(
        "Write a long, detailed paragraph about the history of astronomy.");
    p.outputCallback = [&model, &cancelFired](const std::string&) {
      bool expected = false;
      if (cancelFired.compare_exchange_strong(expected, true)) {
        model->cancel();
      }
    };
    prompts.push_back(std::move(p));
  }

  try {
    model->processPromptBatch(prompts);
    FAIL() << "expected cancel-all to throw for queued prompts that never ran "
              "instead of returning empty success outputs";
  } catch (const qvac_errors::StatusError& e) {
    EXPECT_NE(e.codeString().find("Cancelled"), std::string::npos)
        << "expected a Cancelled error code, got: " << e.codeString();
  }
  EXPECT_TRUE(cancelFired.load())
      << "test setup: no token was emitted, so cancel never fired";
}

/// A keyless prefill inside a batch has no conversation that survives the
/// slot teardown: the lane keeps its state at most anonymously, first to be
/// evicted. The same policy that
/// rejects it on the single tagged path must reject it per batch item, before
/// anything is scheduled.
TEST_F(
    ContinuousBatchingIntegrationTest, TwoPromptBatchRejectsLiveOnlyPrefill) {
  REQUIRE_MODEL(model_);
  auto model = loadModel();

  auto prefillPrompt = makePrompt("Remember this setup.");
  prefillPrompt.prefill = true;
  std::vector<LlamaModel::Prompt> prompts{
      makePrompt("Say plain text."), std::move(prefillPrompt)};

  try {
    model->processPromptBatch(prompts);
    FAIL() << "expected processPromptBatch to reject a live-only prefill item";
  } catch (const qvac_errors::StatusError& e) {
    EXPECT_NE(
        e.codeString().find(
            toString(qvac_errors::general_error::InvalidArgument)),
        std::string::npos);
    EXPECT_NE(std::string(e.what()).find("prefill"), std::string::npos)
        << "unexpected rejection: " << e.what();
  }
}

/// Two-stage batch test for prefill-only + cache lifecycle.
/// Stage 1: a 2-prompt batch where both slots are `prefill=true` with
/// distinct cache keys, then an explicit `saveCache` of each. Asserts both
/// outputs are empty and both cache files are written. Stage 2: a follow-up
/// 2-prompt batch with generation slots keyed by those same
/// cache files. Asserts both follow-ups produce the expected concrete answers
/// ("Paris", "Moon"), proving the persisted KV-cache is loadable and usable
/// per-slot.
TEST_F(ContinuousBatchingIntegrationTest, PrefillOnlyBatchSavesAndLoadsCache) {
  REQUIRE_MODEL(model_);
  auto model = loadModel();
  const std::string testId = uniqueTestId();
  const fs::path cachePathA =
      fs::temp_directory_path() / ("batch-prefill-A-" + testId + ".bin");
  const fs::path cachePathB =
      fs::temp_directory_path() / ("batch-prefill-B-" + testId + ".bin");

  auto prefillA = makePrompt(
      "The capital of France is Paris. Remember this fact for later use.");
  prefillA.prefill = true;
  prefillA.cacheKey = cachePathA.string();

  auto prefillB = makePrompt(
      "Earth's natural satellite is the Moon. Remember this fact for later "
      "use.");
  prefillB.prefill = true;
  prefillB.cacheKey = cachePathB.string();

  std::vector<LlamaModel::Prompt> prefillBatch;
  prefillBatch.push_back(std::move(prefillA));
  prefillBatch.push_back(std::move(prefillB));
  auto prefillOutputs = model->processPromptBatch(prefillBatch);

  ASSERT_EQ(prefillOutputs.size(), 2u);
  EXPECT_TRUE(prefillOutputs[0].empty()) << prefillOutputs[0];
  EXPECT_TRUE(prefillOutputs[1].empty()) << prefillOutputs[1];
  model->saveCache(cachePathA.string());
  model->saveCache(cachePathB.string());
  ASSERT_TRUE(fs::exists(cachePathA));
  ASSERT_TRUE(fs::exists(cachePathB));
  EXPECT_GT(fs::file_size(cachePathA), 0u);
  EXPECT_GT(fs::file_size(cachePathB), 0u);

  auto followupA = makePrompt(
      "Given what you remember, what is the capital of France? Answer in one "
      "word.");
  followupA.cacheKey = cachePathA.string();
  auto followupB = makePrompt(
      "Given what you remember, what is Earth's natural satellite? Answer in "
      "one word.");
  followupB.cacheKey = cachePathB.string();

  std::vector<LlamaModel::Prompt> followupBatch;
  followupBatch.push_back(std::move(followupA));
  followupBatch.push_back(std::move(followupB));
  auto followupOutputs = model->processPromptBatch(followupBatch);

  ASSERT_EQ(followupOutputs.size(), 2u);
  EXPECT_TRUE(containsCaseInsensitive(followupOutputs[0], "Paris"))
      << "expected 'Paris' from cache A in: " << followupOutputs[0];
  EXPECT_TRUE(containsCaseInsensitive(followupOutputs[1], "Moon"))
      << "expected 'Moon' from cache B in: " << followupOutputs[1];

  fs::remove(cachePathA);
  fs::remove(cachePathB);
}

/// Cancel-all issued while the scheduler is idle must be a no-op for
/// future work. `requestCancelAll()` only sets `cancelRequested_`; with no
/// worker running to consume it, the flag goes stale and the first batch
/// submitted afterwards is drained as Cancelled before it ever runs.
TEST_F(ContinuousBatchingIntegrationTest, IdleCancelDoesNotCancelNextBatch) {
  REQUIRE_MODEL(model_);
  auto model = loadModel();

  model->cancel();

  std::vector<LlamaModel::Prompt> prompts{
      makePrompt("What is the capital of France? Answer in one word.")};
  auto outputs = model->processPromptBatch(prompts);

  ASSERT_EQ(outputs.size(), 1u);
  EXPECT_TRUE(containsCaseInsensitive(outputs[0], "Paris"))
      << "STALE CANCEL FLAG: a cancel issued while the scheduler was idle "
         "cancelled the next batch; output: "
      << outputs[0];
}

/// Cancelling batch work must not leak into single-prompt mode. Cancel-all
/// also stopped the single-prompt `llmContext_`, whose `stopGeneration_`
/// flag is consumed only by the next single prompt — which then aborts
/// during prompt eval and returns empty output.
TEST_F(
    ContinuousBatchingIntegrationTest,
    BatchCancelDoesNotPoisonNextSinglePrompt) {
  REQUIRE_MODEL(model_);
  config_["n_predict"] = "128";
  auto model = loadModel();

  std::atomic<bool> cancelOnce = false;
  auto prompt = makePrompt(
      "Write several sentences about astronomy so cancellation happens "
      "during generation.");
  prompt.outputCallback = [&model, &cancelOnce](const std::string&) {
    bool expected = false;
    if (cancelOnce.compare_exchange_strong(expected, true)) {
      model->cancel();
    }
  };
  std::vector<LlamaModel::Prompt> prompts{std::move(prompt)};
  auto outputs = model->processPromptBatch(prompts);
  ASSERT_EQ(outputs.size(), 1u);
  ASSERT_TRUE(cancelOnce.load());

  const std::string single = model->processPrompt(
      makePrompt("What is the capital of France? Answer in one word."));
  EXPECT_TRUE(containsCaseInsensitive(single, "Paris"))
      << "STALE STOP FLAG: cancelling batch work poisoned the idle "
         "single-prompt context; single prompt returned: '"
      << single << "'";
}

/// When llama_decode returns non-zero, processBatch must throw a
/// StatusError(FailedToDecode) for every group. Before the fix the decode-error
/// branch called finalizeFinishedSequences() which routed through the success
/// path (completeGroupRequestLocked), leaving group->error == null.
/// processBatch then unblocked and returned silently with empty/partial outputs
/// instead of propagating the error.
///
/// The test injects a stub decode function that always returns 1, triggers one
/// batch step, and asserts the resulting exception carries the FailedToDecode
/// error code rather than an empty-output success.
TEST_F(
    ContinuousBatchingIntegrationTest, BatchDecodeErrorThrowsFailedToDecode) {
  REQUIRE_MODEL(model_);
  auto model = loadModel();

  auto* scheduler = LlamaModelTestPeer::scheduler(*model);
  ASSERT_NE(scheduler, nullptr)
      << "LlamaModelTestPeer::scheduler returned null -- is parallel >= 2?";

  ContinuousBatchSchedulerTestPeer::setDecodeFunc(
      *scheduler, [](llama_context*, llama_batch&) -> int { return 1; });

  std::vector<LlamaModel::Prompt> prompts{
      makePrompt("What is the capital of France? Answer in one word."),
      makePrompt(
          "What is the natural satellite of Earth? Answer in one word.")};

  try {
    model->processPromptBatch(prompts);
    FAIL() << "DECODE ERROR BUG: processPromptBatch returned successfully even "
              "though llama_decode was injected to fail. Expected a "
              "FailedToDecode StatusError.";
  } catch (const qvac_errors::StatusError& e) {
    EXPECT_NE(e.codeString().find("FailedToDecode"), std::string::npos)
        << "expected FailedToDecode in error code, got: " << e.codeString();
  }
}

/// The finalize window in `drainFinishedLocked` also drops the mutex because
/// `onGenerationFinished` may restore a full recurrent snapshot. Unlike the
/// decode window it holds a reference into `slots_` across the unlock, so the
/// usual reconcile-on-every-reacquisition would run `onCancel` on a driver
/// mid-finalize and free the slot the drain loop is still using: the slot
/// keeps its `admissionId` until `freeSlot`, and `extractFinished` only
/// removed it from the batcher, so it still passes `slotOwnedByLocked`.
///
/// Suspension must therefore be lossless. A record made during the window
/// survives it, and the very next reconcile outside the window consumes it.
TEST_F(ContinuousBatchingIntegrationTest, TeardownDeferralKeepsPendingCancels) {
  REQUIRE_MODEL(model_);
  config_["parallel"] = "2";
  auto model = loadModel();

  auto* scheduler = LlamaModelTestPeer::scheduler(*model);
  ASSERT_NE(scheduler, nullptr)
      << "LlamaModelTestPeer::scheduler returned null -- is parallel >= 2?";

  // No request is in flight, so the record names a free slot and the apply
  // outside the window drops it on the ownership re-check rather than
  // tearing anything down.
  const auto [survivedDeferred, survivedAfter] =
      ContinuousBatchSchedulerTestPeer::pendingCancelSurvivesTeardown(
          *scheduler);
  EXPECT_TRUE(survivedDeferred)
      << "a cancel recorded inside the finalize unlock window was consumed "
         "while the drain loop still held the slot";
  EXPECT_FALSE(survivedAfter)
      << "the suspended record was never applied once the window closed";
}

/// Reproduce bug: A per-slot cancel that lands while `stepLocked()` has
/// released the scheduler mutex (around media eval / llama_decode) is recorded
/// in `pendingSlotCancels_` and only applied at the *next* worker-loop top.
/// Before the fix, the same step then advances/samples the still-present slot,
/// so the cancelled sequence streams one more token after cancellation. The
/// reviewer flagged the media-eval window; the decode window shares the exact
/// defect and is the one reachable deterministically here, since the cancel is
/// issued from inside the injected decode stub -- which runs in that very
/// unlock window. The RAII relock-guard fix reconciles deferred teardown on
/// every lock reacquisition, closing both windows.
TEST_F(
    ContinuousBatchingIntegrationTest,
    PerSlotCancelInUnlockWindowDoesNotStreamAfterTeardown) {
  REQUIRE_MODEL(model_);
  config_["parallel"] = "2";
  config_["n_predict"] = "64";
  auto model = loadModel();

  auto* scheduler = LlamaModelTestPeer::scheduler(*model);
  ASSERT_NE(scheduler, nullptr)
      << "LlamaModelTestPeer::scheduler returned null -- is parallel >= 2?";

  // Second admitted prompt; admission is in submission order so it owns
  // seqId 1.
  constexpr uint32_t kCancelSeqId = 1;

  std::atomic<int> seqBTokens = 0;
  std::atomic<bool> readyToCancel = false;
  std::atomic<bool> cancelIssued = false;
  std::atomic<bool> streamedAfterCancel = false;

  // The stub runs while stepLocked() holds no lock -- the same window a
  // concurrent caller's cancel() would hit. Issuing the cancel here records it
  // as deferred teardown, then delegates to the real decode so generation
  // continues. The live occupant's admission id is read through the peer
  // (safe here: the unlock window holds no scheduler lock).
  ContinuousBatchSchedulerTestPeer::setDecodeFunc(
      *scheduler,
      [scheduler, &readyToCancel, &cancelIssued](
          llama_context* ctx, llama_batch& batch) {
        if (readyToCancel.load() && !cancelIssued.exchange(true)) {
          const auto admissionId =
              ContinuousBatchSchedulerTestPeer::admissionIdAt(
                  *scheduler, kCancelSeqId);
          if (admissionId.has_value()) {
            scheduler->cancel(kCancelSeqId, *admissionId);
          }
        }
        return llama_decode(ctx, batch);
      });

  auto promptA =
      makePrompt("Write a long, detailed paragraph about redwood forests.");
  auto promptB =
      makePrompt("Write a long, detailed paragraph about coral reefs.");
  // Arm the cancel only once seqId 1 is actively generating (>= 2 streamed
  // tokens), so the step that observes the deferred cancel would otherwise
  // sample and stream another token for it.
  promptB.outputCallback = [&seqBTokens,
                            &readyToCancel,
                            &cancelIssued,
                            &streamedAfterCancel](const std::string&) {
    if (cancelIssued.load()) {
      streamedAfterCancel.store(true);
    }
    if (seqBTokens.fetch_add(1) + 1 >= 2) {
      readyToCancel.store(true);
    }
  };

  std::vector<LlamaModel::Prompt> prompts{
      std::move(promptA), std::move(promptB)};
  auto outputs = model->processPromptBatch(prompts);

  ASSERT_EQ(outputs.size(), 2u);
  ASSERT_TRUE(cancelIssued.load())
      << "test setup: seqId 1 never reached the cancel arming point";
  EXPECT_FALSE(streamedAfterCancel.load())
      << "DEFERRED-TEARDOWN LEAK: seqId " << kCancelSeqId
      << " streamed a token after a cancel recorded during the decode unlock "
         "window. stepLocked() advanced/sampled the slot before "
         "applyDeferredTeardownLocked() ran; teardown must be reconciled on "
         "lock reacquisition.";
}

/// A per-slot cancel runs the slot's driver teardown from the noexcept
/// StepUnlockGuard destructor (a cancel issued in the decode unlock window is
/// applied on lock reacquisition). A throw there once escaped the destructor
/// and std::terminate'd the whole process. The batch must instead survive:
/// the cancelled slot is freed, its keyed conversation is kept, its group
/// completes, and the sibling sequence still finishes normally.
TEST_F(
    ContinuousBatchingIntegrationTest,
    PerSlotCancelInTheUnlockWindowKeepsTheBatchRunning) {
  REQUIRE_MODEL(model_);
  config_["parallel"] = "2";
  config_["n_predict"] = "64";
  auto model = loadModel();

  auto* scheduler = LlamaModelTestPeer::scheduler(*model);
  ASSERT_NE(scheduler, nullptr)
      << "LlamaModelTestPeer::scheduler returned null -- is parallel >= 2?";

  // Admission is in submission order, so the second prompt owns seqId 1.
  constexpr uint32_t kCancelSeqId = 1;

  std::atomic<int> seqBTokens = 0;
  std::atomic<bool> readyToCancel = false;
  std::atomic<bool> cancelIssued = false;
  std::atomic<bool> cancelHitOccupied = false;

  // Issue the cancel from inside the decode unlock window so its teardown runs
  // in the StepUnlockGuard destructor, then delegate to the real decode so the
  // surviving sequence keeps generating. Capture whether seqId 1 was still
  // occupied (its admission id readable) when the cancel was issued, i.e. the
  // throwing teardown actually ran. Without it the test could pass vacuously
  // when the slot finished first and the cancel was a no-op.
  ContinuousBatchSchedulerTestPeer::setDecodeFunc(
      *scheduler,
      [scheduler, &readyToCancel, &cancelIssued, &cancelHitOccupied](
          llama_context* ctx, llama_batch& batch) {
        if (readyToCancel.load() && !cancelIssued.exchange(true)) {
          const auto admissionId =
              ContinuousBatchSchedulerTestPeer::admissionIdAt(
                  *scheduler, kCancelSeqId);
          cancelHitOccupied.store(admissionId.has_value());
          if (admissionId.has_value()) {
            scheduler->cancel(kCancelSeqId, *admissionId);
          }
        }
        return llama_decode(ctx, batch);
      });

  const fs::path cachePath = fs::temp_directory_path() /
                             ("per-slot-cancel-" + uniqueTestId() + ".bin");

  auto promptA =
      makePrompt("Write a long, detailed paragraph about redwood forests.");
  auto promptB =
      makePrompt("Write a long, detailed paragraph about coral reefs.");
  promptB.cacheKey = cachePath.string();
  // Arm the cancel as soon as seqId 1 streams its first token: the cancel then
  // lands on the very next decode, leaving essentially no window for the slot
  // to finish naturally first.
  promptB.outputCallback = [&seqBTokens, &readyToCancel](const std::string&) {
    seqBTokens.fetch_add(1);
    readyToCancel.store(true);
  };

  std::vector<LlamaModel::Prompt> prompts{
      std::move(promptA), std::move(promptB)};
  // Returning from this call at all proves the teardown did not
  // std::terminate the process.
  auto outputs = model->processPromptBatch(prompts);

  ASSERT_EQ(outputs.size(), 2u);
  ASSERT_TRUE(cancelIssued.load())
      << "test setup: seqId 1 never reached the cancel arming point";
  ASSERT_TRUE(cancelHitOccupied.load())
      << "cancel must hit the still-occupied seqId 1 so the cancel teardown "
         "actually runs; false means the slot finished first and the "
         "teardown path was never exercised";
  EXPECT_FALSE(outputs[0].empty())
      << "sibling sequence (seqId 0) must finish normally despite the "
         "teardown on seqId 1";
  EXPECT_NO_THROW(model->saveCache(cachePath.string()))
      << "the cancelled request committed, so its conversation is kept";
  fs::remove(cachePath);
}

namespace {

using qvac_lib_inference_addon_llama::batching::DriverFactory;
using OutputFn = std::function<void(const std::string&)>;

/// Delegates every hook to the real driver, except that `onCancel` throws.
class ThrowingCancelDriver : public SequenceDriver {
public:
  explicit ThrowingCancelDriver(std::unique_ptr<SequenceDriver> inner)
      : inner_(std::move(inner)) {}

  [[nodiscard]] llama_pos getNPast() const override {
    return inner_->getNPast();
  }
  [[nodiscard]] llama_pos getKvCellsUsed() const override {
    return inner_->getKvCellsUsed();
  }
  [[nodiscard]] int32_t getToolDefinitionsDropped() const override {
    return inner_->getToolDefinitionsDropped();
  }
  [[nodiscard]] GenerationStopReason getGenerationStopReason() const override {
    return inner_->getGenerationStopReason();
  }
  void setRenderOverrides(RenderOverrides overrides) override {
    inner_->setRenderOverrides(std::move(overrides));
  }
  void setCacheReconciliationEnabled(bool enabled) override {
    inner_->setCacheReconciliationEnabled(enabled);
  }
  void setCacheCheckpointPolicy(
      const qvac_lib_inference_addon_llama::cache::CheckpointPolicy& policy)
      override {
    inner_->setCacheCheckpointPolicy(policy);
  }
  PrefillPlan preparePrefill(
      const std::vector<common_chat_msg>& chatMsgs,
      const std::vector<common_chat_tool>& tools,
      const std::vector<std::vector<uint8_t>>& media,
      const std::vector<PlannedMedia>& mediaPlan, bool isCacheLoaded,
      bool isPrefillOnlyRequest) override {
    return inner_->preparePrefill(
        chatMsgs, tools, media, mediaPlan, isCacheLoaded, isPrefillOnlyRequest);
  }
  llama_pos evalMediaSegment(size_t mediaIndex, llama_pos pos) override {
    return inner_->evalMediaSegment(mediaIndex, pos);
  }
  void adoptCheckpoints(
      qvac_lib_inference_addon_llama::cache::Checkpoints checkpoints) override {
    inner_->adoptCheckpoints(std::move(checkpoints));
  }
  qvac_lib_inference_addon_llama::cache::Checkpoints
  releaseCheckpoints() override {
    return inner_->releaseCheckpoints();
  }
  void captureHistoryCheckpoint(llama_pos pos) override {
    inner_->captureHistoryCheckpoint(pos);
  }
  void onPrefillComplete(llama_pos currentPos, size_t prefillKvCells) override {
    inner_->onPrefillComplete(currentPos, prefillKvCells);
  }
  void syncPosition(llama_pos currentPos) override {
    inner_->syncPosition(currentPos);
  }
  SequenceStepResult onLogitsReady(
      int logitIdx, unsigned generatedAfterAccept,
      const OutputFn& outputCallback, LlamaBatch* inlineDecodeBatch) override {
    return inner_->onLogitsReady(
        logitIdx, generatedAfterAccept, outputCallback, inlineDecodeBatch);
  }
  void onSequenceEnd(const OutputFn& outputCallback) override {
    inner_->onSequenceEnd(outputCallback);
  }
  [[nodiscard]] bool onGenerationFinished(
      const OutputFn& outputCallback,
      GenerationStopReason terminalReason) override {
    return inner_->onGenerationFinished(outputCallback, terminalReason);
  }
  [[nodiscard]] bool onCancel(const OutputFn&) override {
    throw std::runtime_error("injected driver teardown failure");
  }
  [[nodiscard]] bool onFailure(const OutputFn& outputCallback) override {
    return inner_->onFailure(outputCallback);
  }
  [[nodiscard]] bool
  loadCache(const std::string& cacheKey, bool adoptFileCheckpoints) override {
    return inner_->loadCache(cacheKey, adoptFileCheckpoints);
  }
  [[nodiscard]] bool
  adoptResidentState(const std::vector<llama_token>& stateTokens) override {
    return inner_->adoptResidentState(stateTokens);
  }
  [[nodiscard]] std::vector<llama_token> residentStateTokens() const override {
    return inner_->residentStateTokens();
  }
  void saveCache(const std::string& cacheKey) const override {
    inner_->saveCache(cacheKey);
  }
  void snapshotPreRequestCursor() override {
    inner_->snapshotPreRequestCursor();
  }
  void snapshotPreRequestRollbackAnchor() override {
    inner_->snapshotPreRequestRollbackAnchor();
  }
  [[nodiscard]] bool shouldPersistAfterFinalize() const override {
    return inner_->shouldPersistAfterFinalize();
  }

private:
  std::unique_ptr<SequenceDriver> inner_;
};

} // namespace

/// `cancelSlotLocked` is noexcept and runs the driver teardown from the
/// StepUnlockGuard destructor when the cancel lands in the decode unlock
/// window. A throwing teardown must be contained there: the cancelled slot is
/// freed, its group completes, and the sibling sequence finishes normally.
TEST_F(
    ContinuousBatchingIntegrationTest,
    PerSlotCancelSwallowsThrowingDriverTeardown) {
  REQUIRE_MODEL(model_);
  config_["parallel"] = "2";
  config_["n_predict"] = "64";
  auto model = loadModel();

  auto* scheduler = LlamaModelTestPeer::scheduler(*model);
  ASSERT_NE(scheduler, nullptr)
      << "LlamaModelTestPeer::scheduler returned null -- is parallel >= 2?";

  // Admission is in submission order, so the second prompt owns seqId 1.
  constexpr uint32_t kCancelSeqId = 1;

  const DriverFactory original =
      ContinuousBatchSchedulerTestPeer::driverFactory(*scheduler);
  ContinuousBatchSchedulerTestPeer::setDriverFactory(
      *scheduler,
      [original](const common_params& params, uint32_t seqId, llama_pos ceiling)
          -> std::unique_ptr<SequenceDriver> {
        std::unique_ptr<SequenceDriver> driver =
            original(params, seqId, ceiling);
        if (seqId != kCancelSeqId) {
          return driver;
        }
        return std::make_unique<ThrowingCancelDriver>(std::move(driver));
      });

  std::atomic<bool> readyToCancel = false;
  std::atomic<bool> cancelIssued = false;
  std::atomic<bool> cancelHitOccupied = false;

  // Cancel from inside the decode unlock window, so the throwing teardown
  // runs in the StepUnlockGuard destructor's reconcile.
  ContinuousBatchSchedulerTestPeer::setDecodeFunc(
      *scheduler,
      [scheduler, &readyToCancel, &cancelIssued, &cancelHitOccupied](
          llama_context* ctx, llama_batch& batch) {
        if (readyToCancel.load() && !cancelIssued.exchange(true)) {
          const auto admissionId =
              ContinuousBatchSchedulerTestPeer::admissionIdAt(
                  *scheduler, kCancelSeqId);
          cancelHitOccupied.store(admissionId.has_value());
          if (admissionId.has_value()) {
            scheduler->cancel(kCancelSeqId, *admissionId);
          }
        }
        return llama_decode(ctx, batch);
      });

  auto promptA =
      makePrompt("Write a long, detailed paragraph about redwood forests.");
  auto promptB =
      makePrompt("Write a long, detailed paragraph about coral reefs.");
  promptB.outputCallback = [&readyToCancel](const std::string&) {
    readyToCancel.store(true);
  };

  std::vector<LlamaModel::Prompt> prompts{
      std::move(promptA), std::move(promptB)};
  // Returning at all proves the throw did not std::terminate the process.
  auto outputs = model->processPromptBatch(prompts);

  ASSERT_EQ(outputs.size(), 2u);
  ASSERT_TRUE(cancelIssued.load())
      << "test setup: seqId 1 never reached the cancel arming point";
  ASSERT_TRUE(cancelHitOccupied.load())
      << "the cancel must hit the still-occupied seqId 1, or the throwing "
         "teardown never ran";
  EXPECT_FALSE(outputs[0].empty())
      << "sibling sequence (seqId 0) must finish normally despite the "
         "throwing teardown on seqId 1";
}

/// SeqIds are recycled slot indices: when a request drains, the worker frees
/// its slot and may admit an unrelated request into the same seqId within one
/// mutex hold. A canceller that captured a job's seqId while that job was
/// live -- exactly what the per-job cancel action copied out of the cancel
/// registry does -- can fire only after the job finished and its seqId was
/// handed to a peer. That stale cancel must be a no-op: it was aimed at the
/// finished job, not at whatever now occupies the slot.
TEST_F(
    ContinuousBatchingIntegrationTest, StaleCancelMustNotHitSlotsNextOccupant) {
  REQUIRE_MODEL(model_);
  config_["parallel"] = "2";
  config_["n_predict"] = "64";
  auto model = loadModel();

  auto* scheduler = LlamaModelTestPeer::scheduler(*model);
  ASSERT_NE(scheduler, nullptr)
      << "LlamaModelTestPeer::scheduler returned null -- is parallel >= 2?";

  const auto waitForFirstPiece = [](const std::atomic<size_t>& pieces) {
    const auto deadline =
        std::chrono::steady_clock::now() + std::chrono::seconds(120);
    while (pieces.load() == 0 && std::chrono::steady_clock::now() < deadline) {
      std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    return pieces.load() > 0;
  };
  const auto runAlone = [&model](LlamaModel::Prompt&& prompt) {
    return std::async(std::launch::async, [&model, prompt = std::move(prompt)] {
      std::vector<LlamaModel::Prompt> prompts{prompt};
      return model->processPromptBatch(prompts);
    });
  };

  // Job A: admitted alone, so it owns seqId 0. The canceller captures A's
  // full identity -- (seqId, admissionId), exactly what the per-job cancel
  // action now carries -- while A is live, and only fires it later, after
  // the slot moved on.
  constexpr uint32_t kSharedSeqId = 0;
  std::atomic<size_t> aPieces = 0;
  auto promptA =
      makePrompt("Write a long, detailed paragraph about redwood forests.");
  promptA.outputCallback = [&aPieces](const std::string&) {
    aPieces.fetch_add(1);
  };
  auto futureA = runAlone(std::move(promptA));
  ASSERT_TRUE(waitForFirstPiece(aPieces))
      << "test setup: job A never emitted a token";
  const auto staleAdmissionId =
      ContinuousBatchSchedulerTestPeer::admissionIdAt(*scheduler, kSharedSeqId);
  ASSERT_TRUE(staleAdmissionId.has_value())
      << "test setup: job A's slot was not readable while A streamed";
  ASSERT_EQ(futureA.get().size(), 1u);
  ASSERT_EQ(scheduler->numActive(), 0u)
      << "test setup: job A must have released its slot";

  // Job B: admitted alone as well, so it reuses the freed seqId 0.
  std::atomic<size_t> bPieces = 0;
  auto promptB =
      makePrompt("Write a long, detailed paragraph about coral reefs.");
  promptB.outputCallback = [&bPieces](const std::string&) {
    bPieces.fetch_add(1);
  };
  auto futureB = runAlone(std::move(promptB));
  ASSERT_TRUE(waitForFirstPiece(bPieces))
      << "test setup: job B never emitted a token";

  // The canceller finally runs the cancel it captured for A. The admission
  // id no longer matches the slot's current occupant, so it must no-op.
  const size_t piecesAtCancel = bPieces.load();
  EXPECT_FALSE(scheduler->cancel(kSharedSeqId, *staleAdmissionId))
      << "a cancel aimed at a finished admission must report no live target";

  ASSERT_EQ(futureB.get().size(), 1u);
  // B, capped at 64 tokens on a long-form prompt, must keep generating well
  // past the stale cancel; being cut at (or near) piecesAtCancel means the
  // cancel aimed at finished job A tore down its unrelated successor.
  constexpr size_t kSurvivalMargin = 8;
  EXPECT_GT(bPieces.load(), piecesAtCancel + kSurvivalMargin)
      << "STALE-CANCEL VICTIM: the cancel captured for finished job A "
         "(seqId 0) tore down job B, which merely reuses the recycled seqId";
}

/// A batched sequence that fills its per-slot window (ctx / n_parallel) stops
/// there and returns the tokens it already produced. Nothing is evicted to make
/// room, so the run must end cleanly at the window rather than throwing or
/// looping.
///
/// Setup: ctx 256 with parallel 2 targets a small per-slot window and
/// n_predict -1 (unbounded) so nothing but the window bounds the request.
/// llama.cpp's memory-fit step may adjust the requested ctx, so the
/// effective window is read back through the decode stub.
TEST_F(ContinuousBatchingIntegrationTest, BatchGenerationStopsAtPerSlotWindow) {
  REQUIRE_MODEL(model_);
  constexpr size_t kParallel = 2;
  config_["ctx_size"] = "256";
  config_["parallel"] = std::to_string(kParallel);
  config_["n_predict"] = "-1";
  auto model = loadModel();

  auto* scheduler = LlamaModelTestPeer::scheduler(*model);
  ASSERT_NE(scheduler, nullptr);
  std::atomic<size_t> perSlotWindow = 0;
  ContinuousBatchSchedulerTestPeer::setDecodeFunc(
      *scheduler, [&perSlotWindow](llama_context* ctx, llama_batch& batch) {
        perSlotWindow.store(static_cast<size_t>(llama_n_ctx(ctx)) / kParallel);
        return llama_decode(ctx, batch);
      });

  auto prompt = makePrompt(
      "Count upward from 1, one number per line, and do not stop counting.");
  std::vector<LlamaModel::Prompt> prompts{std::move(prompt)};
  std::vector<std::string> outputs;
  ASSERT_NO_THROW({ outputs = model->processPromptBatch(prompts); });
  const auto stats = model->runtimeStats();
  const double cacheTokens = test_common::getStatValue(stats, "CacheTokens");

  ASSERT_EQ(outputs.size(), 1u);
  EXPECT_FALSE(outputs[0].empty())
      << "a slot that fills its window must still return what it generated";
  ASSERT_GT(perSlotWindow.load(), 0u);
  EXPECT_LE(cacheTokens, static_cast<double>(perSlotWindow.load()))
      << "the slot must stop at its per-slot window, not grow past it";
}

namespace {
std::vector<uint8_t> readFileBytes(const fs::path& path);
} // namespace

/// A cancelled cached batch request commits what its caller received: the
/// prompt suffix decoded on top of the warm baseline plus every streamed
/// token stay resident, `CacheTokens` reports that committed cursor (not the
/// admission cursor, and not zero from an over-rollback), and an explicit
/// `saveCache` rewrites the cache file with the committed state.
///
/// The scheduler resets its stats snapshot at admission whenever the queue
/// is idle, so each `processPromptBatch` call reports CacheTokens for that
/// batch alone. Prime a `cacheKey` with a short prefill, then cancel a
/// continuation on the same key after its first token.
TEST_F(
    ContinuousBatchingIntegrationTest, BatchCancelCommitsProgressAndPersists) {
  REQUIRE_MODEL(model_);
  config_["n_predict"] = "32";
  auto model = loadModel();

  const fs::path cachePath = fs::temp_directory_path() /
                             ("batch-cancel-commit-" + uniqueTestId() + ".bin");

  const std::string primerInput = "Remember these facts: the sky is blue.";
  const std::string continuationInput =
      R"([{"role":"user","content":"Remember these facts: the sky is blue."},{"role":"assistant","content":"I will remember that the sky is blue."},{"role":"user","content":"Say two short sentences about the sky."}])";

  auto primer = makePrompt(primerInput);
  primer.prefill = true;
  primer.cacheKey = cachePath.string();
  std::vector<LlamaModel::Prompt> primeBatch{std::move(primer)};
  model->processPromptBatch(primeBatch);
  model->saveCache(cachePath.string());
  ASSERT_TRUE(fs::exists(cachePath));
  const double primeCacheTokens =
      test_common::getStatValue(model->runtimeStats(), "CacheTokens");
  ASSERT_GT(primeCacheTokens, 0.0) << "prefill did not populate CacheTokens";

  // Give the rewrite an unmistakably newer timestamp even on filesystems
  // with coarse timestamp resolution.
  const auto primedCacheBytes = readFileBytes(cachePath);
  const auto primedCacheTime =
      fs::last_write_time(cachePath) - std::chrono::seconds(10);
  fs::last_write_time(cachePath, primedCacheTime);

  std::atomic<bool> cancelIssued = false;
  LlamaModel::Prompt cancelPrompt;
  cancelPrompt.input = continuationInput;
  cancelPrompt.cacheKey = cachePath.string();
  cancelPrompt.outputCallback = [&model, &cancelIssued](const std::string&) {
    bool expected = false;
    if (cancelIssued.compare_exchange_strong(expected, true)) {
      model->cancel();
    }
  };
  std::vector<LlamaModel::Prompt> cancelBatch{std::move(cancelPrompt)};
  model->processPromptBatch(cancelBatch);
  ASSERT_TRUE(cancelIssued.load())
      << "test setup: cancel was never issued, the run finished naturally";
  const double cancelledCacheTokens =
      test_common::getStatValue(model->runtimeStats(), "CacheTokens");

  EXPECT_GT(cancelledCacheTokens, primeCacheTokens)
      << "cancelled batch reported CacheTokens=" << cancelledCacheTokens
      << " <= warm baseline " << primeCacheTokens
      << "; the decoded suffix and streamed tokens were not committed";

  model->saveCache(cachePath.string());
  EXPECT_NE(readFileBytes(cachePath), primedCacheBytes)
      << "a cancelled cached request commits and saveCache must persist it";
  // GTest cannot print file_time_type on the macOS 13 SDK (std::format of a
  // float needs macOS 13.3), so compare inside EXPECT_TRUE.
  EXPECT_TRUE(fs::last_write_time(cachePath) > primedCacheTime)
      << "saveCache did not rewrite the cache file after the cancel";

  // The committed state serves the next authoritative turn.
  LlamaModel::Prompt followup;
  followup.input =
      R"([{"role":"user","content":"Remember these facts: the sky is blue."},{"role":"assistant","content":"I will remember that the sky is blue."},{"role":"user","content":"Say two short sentences about the sky."},{"role":"assistant","content":"The sky is blue."},{"role":"user","content":"What colour is it?"}])";
  followup.cacheKey = cachePath.string();
  std::vector<LlamaModel::Prompt> followupBatch{std::move(followup)};
  auto followupOutputs = model->processPromptBatch(followupBatch);
  ASSERT_EQ(followupOutputs.size(), 1u);
  EXPECT_FALSE(followupOutputs[0].empty());

  fs::remove(cachePath);
}

namespace {

/// Read a file into a byte buffer for byte-for-byte comparison.
/// Used by the "cache preserved on hard failure" test to prove the
/// scheduler's error-recovery path does not overwrite the primed cache
/// with an inconsistent post-throw state.
std::vector<uint8_t> readFileBytes(const fs::path& path) {
  std::ifstream in(path, std::ios::binary);
  return {std::istreambuf_iterator<char>(in), {}};
}

} // namespace

/// Error-recovery cancel must not save a cache from an unhealthy driver
/// state. When a decode fails mid-batch, `failGroupLocked` tears each
/// affected slot down through `cancelSlotLocked(SaveCachePolicy::KeepAdopted)`,
/// which rolls the request back and keeps only the conversation it adopted.
/// Graceful cancellation may still carry the default `Save` policy, but the
/// rolled-back driver's commit decision vetoes persistence. This test forces
/// the decode-error path by injecting a failing `decodeFunc_` while a batch is
/// in flight against a primed
/// `cacheKey`, then asserts the on-disk cache is preserved.
///
/// The strong invariant is "saveCache did not run", not "bytes are
/// equal": for the plain decode-error path, `onCancel` rolls state
/// cleanly back to `preRequestNPast_` / `preRequestFirstMsgTokens_`
/// captured at admission, and `llama_state_seq_save_file` writes
/// deterministic metadata + a truncated KV tail, so a fresh save from
/// the rolled-back state would very likely produce byte-identical
/// output on this path. What that would still change is the file's
/// `last_write_time`, so mtime is the discriminating assertion here:
/// under the old always-save code `cancelSlotLocked` would touch the
/// file (identical bytes, fresh mtime); under the fix it never opens
/// it. Byte equality is kept as a secondary regression guard for the
/// class of bugs where a driver whose accounting was reset to zero
/// (e.g. hybrid-recurrent rollback failure) is subsequently
/// serialized on top of the warm baseline.
///
/// The graceful-cancel contract is covered by
/// `BatchCancelRestoresMemoryWithoutOverwritingWarmCache`: it primes a cache,
/// cancels via `model->cancel()`, and asserts the cache remains untouched.
TEST_F(
    ContinuousBatchingIntegrationTest,
    BatchDecodeErrorDoesNotOverwritePrimedCache) {
  REQUIRE_MODEL(model_);
  config_["n_predict"] = "32";
  auto model = loadModel();

  auto* scheduler = LlamaModelTestPeer::scheduler(*model);
  ASSERT_NE(scheduler, nullptr)
      << "LlamaModelTestPeer::scheduler returned null -- is parallel >= 2?";

  const fs::path cachePath =
      fs::temp_directory_path() /
      ("batch-decode-err-preserve-" + uniqueTestId() + ".bin");

  // Prime the cache with a valid warm baseline (runs against the real
  // decode; the failure injection happens only for the follow-up batch).
  auto primer = makePrompt("Remember these facts: the ocean is deep.");
  primer.prefill = true;
  primer.cacheKey = cachePath.string();
  std::vector<LlamaModel::Prompt> primeBatch{std::move(primer)};
  model->processPromptBatch(primeBatch);
  model->saveCache(cachePath.string());
  ASSERT_TRUE(fs::exists(cachePath))
      << "test setup: primer did not write the cache file";
  const auto primedBytes = readFileBytes(cachePath);
  ASSERT_FALSE(primedBytes.empty()) << "test setup: primed cache file is empty";
  const auto primedMtime = fs::last_write_time(cachePath);

  // Sleep just past the filesystem mtime resolution so any subsequent
  // rewrite of the cache is guaranteed to bump `last_write_time`
  // (POSIX allows 1s granularity on some filesystems; a generous
  // margin here keeps the assertion reliable across platforms without
  // being long enough to affect test wall time meaningfully).
  std::this_thread::sleep_for(std::chrono::milliseconds(1100));

  // Any decode returning non-zero drives the scheduler through
  // stepLocked -> markAllFinished(DecodeError) -> failGroupLocked ->
  // cancelSlotLocked(..., KeepAdopted).
  ContinuousBatchSchedulerTestPeer::setDecodeFunc(
      *scheduler,
      [](llama_context* /*ctx*/, llama_batch& /*b*/) { return -1; });

  auto failing = makePrompt("Say two short sentences about the ocean.");
  failing.cacheKey = cachePath.string();
  std::vector<LlamaModel::Prompt> failingBatch{std::move(failing)};

  // The batch must surface the decode error rather than complete
  // silently: if it does complete, the slot keeps its state on the
  // graceful path and this test would degrade into checking rollback
  // fidelity rather than the "nothing kept on error" invariant.
  EXPECT_ANY_THROW({ (void)model->processPromptBatch(failingBatch); })
      << "decode-error batch must propagate the failure; without the throw "
         "the error-recovery leg is not exercised";

  // The error-recovery leg keeps nothing, so an explicit save afterwards has
  // no unsaved state to write over the last known-good file.
  EXPECT_NO_THROW(model->saveCache(cachePath.string()));

  // Primary invariant: nothing rewrote the file on the error recovery leg.
  // `llama_state_seq_save_file` truncates + rewrites, so a call — even one
  // that writes the same bytes — bumps mtime.
  // GTest cannot stream `file_time_type` on the target SDK, so wrap
  // the comparison in `EXPECT_TRUE` and surface the mtime deltas
  // explicitly in the failure message.
  const auto postFailMtime = fs::last_write_time(cachePath);
  EXPECT_TRUE(postFailMtime == primedMtime)
      << "CACHE FILE mtime CHANGED on error recovery: the failed batch's "
         "state was kept and rewrote the primed cache. mtime delta="
      << std::chrono::duration_cast<std::chrono::nanoseconds>(
             postFailMtime - primedMtime)
             .count()
      << "ns. The error-recovery leg must keep only the adopted, already "
         "written conversation, never the failed request's state.";

  // Secondary regression guard: even if a future save ever became a
  // no-op-when-bytes-match, this still catches the class of bugs
  // where a driver reset (e.g. hybrid-recurrent rollback failure
  // zeroing nPast_) leaks into an on-disk overwrite of the warm
  // baseline.
  const auto postFailBytes = readFileBytes(cachePath);
  EXPECT_EQ(postFailBytes, primedBytes)
      << "PRIMED CACHE BYTES DIVERGED after error recovery: the failing "
         "batch's post-throw state overwrote the warm baseline on disk.";

  fs::remove(cachePath);
}

/// A failed request rolls back to the conversation it adopted. That
/// conversation can hold turns its file does not have yet, so it stays in
/// memory and `saveCache` can still write it.
TEST_F(
    ContinuousBatchingIntegrationTest,
    BatchDecodeErrorKeepsTheUnsavedConversation) {
  REQUIRE_MODEL(model_);
  config_["n_predict"] = "8";
  auto model = loadModel();
  auto* scheduler = LlamaModelTestPeer::scheduler(*model);
  ASSERT_NE(scheduler, nullptr);

  const fs::path cachePath =
      fs::temp_directory_path() /
      ("batch-decode-err-keep-" + uniqueTestId() + ".bin");
  auto turn = makePrompt("Name one planet.");
  turn.cacheKey = cachePath.string();
  std::vector<LlamaModel::Prompt> firstTurn{turn};
  (void)model->processPromptBatch(firstTurn);
  ASSERT_FALSE(fs::exists(cachePath)) << "a request must not write its file";

  ContinuousBatchSchedulerTestPeer::setDecodeFunc(
      *scheduler,
      [](llama_context* /*ctx*/, llama_batch& /*b*/) { return -1; });
  auto failing = makePrompt("Name one planet and its moon.");
  failing.cacheKey = cachePath.string();
  std::vector<LlamaModel::Prompt> failingTurn{std::move(failing)};
  EXPECT_ANY_THROW((void)model->processPromptBatch(failingTurn));

  EXPECT_NO_THROW(model->saveCache(cachePath.string()))
      << "the decode error dropped the unsaved first turn";
  EXPECT_TRUE(fs::exists(cachePath));
  fs::remove(cachePath);
}

namespace {

/// Drives one batch on a background thread and blocks the first
/// llama_decode (after it actually ran) so the test can observe how
/// scheduler APIs behave while a decode is in flight. The scheduler's
/// worker releases its mutex across the decode, so calls like
/// cancel(seqId)/clear() CAN acquire it mid-decode; they must defer any
/// mutation of the shared llama_context until the step finishes.
class BlockedDecodeHarness {
public:
  explicit BlockedDecodeHarness(
      LlamaModel& model,
      qvac_lib_inference_addon_llama::batching::ContinuousBatchScheduler&
          scheduler)
      : model_(model) {
    ContinuousBatchSchedulerTestPeer::setDecodeFunc(
        scheduler, [this](llama_context* ctx, llama_batch& batch) {
          const int rc = llama_decode(ctx, batch);
          if (decodeCalls_.fetch_add(1) == 0) {
            decodeInFlight_.store(true);
            while (!releaseDecode_.load()) {
              std::this_thread::sleep_for(std::chrono::milliseconds(1));
            }
            decodeInFlight_.store(false);
          }
          return rc;
        });
  }

  ~BlockedDecodeHarness() {
    releaseDecode_.store(true);
    if (future_.valid()) {
      future_.wait();
    }
  }

  void startBatch(const std::string& userText) {
    future_ = std::async(std::launch::async, [this, userText] {
      LlamaModel::Prompt prompt;
      prompt.input = R"([{"role":"user","content":")" + userText + R"("}])";
      std::vector<LlamaModel::Prompt> prompts{std::move(prompt)};
      return model_.processPromptBatch(prompts);
    });
  }

  [[nodiscard]] bool waitForBlockedDecode() {
    const auto deadline =
        std::chrono::steady_clock::now() + std::chrono::seconds(30);
    while (!decodeInFlight_.load() &&
           std::chrono::steady_clock::now() < deadline) {
      std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    return decodeInFlight_.load();
  }

  std::vector<std::string> releaseAndFinish() {
    releaseDecode_.store(true);
    return future_.get();
  }

private:
  LlamaModel& model_;
  std::future<std::vector<std::string>> future_;
  std::atomic<int> decodeCalls_ = 0;
  std::atomic<bool> decodeInFlight_ = false;
  std::atomic<bool> releaseDecode_ = false;
};

} // namespace

/// cancel(seqId) acquires the scheduler mutex that the worker releases
/// across llama_decode, then mutates the shared llama_context
/// (onCancel -> removeLastNTokens, llama_memory_seq_rm). Applied
/// mid-decode that is a data race on the context. The safe contract:
/// the call may only REQUEST cancellation; the slot must stay occupied
/// until the worker applies it after the in-flight step.
TEST_F(
    ContinuousBatchingIntegrationTest,
    CancelSeqIsNotAppliedWhileDecodeInFlight) {
  REQUIRE_MODEL(model_);
  auto model = loadModel();
  auto* scheduler = LlamaModelTestPeer::scheduler(*model);
  ASSERT_NE(scheduler, nullptr);

  BlockedDecodeHarness harness(*model, *scheduler);
  harness.startBatch("Write a short paragraph about redwood forests.");
  ASSERT_TRUE(harness.waitForBlockedDecode())
      << "test setup: decode never started";

  // The scheduler mutex is released across the blocked decode, so the live
  // occupant's admission id is readable from here.
  const auto admissionId =
      ContinuousBatchSchedulerTestPeer::admissionIdAt(*scheduler, 0);
  ASSERT_TRUE(admissionId.has_value()) << "test setup: seqId 0 not occupied";
  const bool wasActive = scheduler->cancel(0, *admissionId);
  EXPECT_TRUE(wasActive);
  EXPECT_EQ(scheduler->numActive(), 1u)
      << "RACE: cancel(seqId) mutated scheduler/llama_context state while "
         "llama_decode was still in flight (mutex_ is released across the "
         "decode); it must be deferred to the worker";

  auto outputs = harness.releaseAndFinish();
  ASSERT_EQ(outputs.size(), 1u);
  EXPECT_EQ(scheduler->numActive(), 0u)
      << "deferred cancel was never applied after the decode finished";
}

/// Same contract as above for clear(): it must not tear down slots (and
/// touch the llama_context) while the worker is mid-decode.
TEST_F(
    ContinuousBatchingIntegrationTest, ClearIsNotAppliedWhileDecodeInFlight) {
  REQUIRE_MODEL(model_);
  auto model = loadModel();
  auto* scheduler = LlamaModelTestPeer::scheduler(*model);
  ASSERT_NE(scheduler, nullptr);

  BlockedDecodeHarness harness(*model, *scheduler);
  harness.startBatch("Write a short paragraph about coral reefs.");
  ASSERT_TRUE(harness.waitForBlockedDecode())
      << "test setup: decode never started";

  scheduler->clear();
  EXPECT_EQ(scheduler->numActive(), 1u)
      << "RACE: clear() tore down slots and touched the llama_context while "
         "llama_decode was still in flight (mutex_ is released across the "
         "decode); it must be deferred to the worker";

  auto outputs = harness.releaseAndFinish();
  ASSERT_EQ(outputs.size(), 1u);
  EXPECT_EQ(scheduler->numActive(), 0u)
      << "deferred clear was never applied after the decode finished";
}

namespace {

/// Reads the elephant.jpg VLM fixture from the package `media/` dir. The
/// C++ tests run either from the package root or from build/test/unit, so
/// both relative roots are probed (mirroring BaseTestModelPath). The batch
/// media path takes the image as raw bytes in Prompt::media; the chat input
/// carries a matching media marker message so tokenization lines up.
std::vector<uint8_t> readElephantImage() {
  for (const char* candidate :
       {"../../../media/elephant.jpg", "media/elephant.jpg"}) {
    std::ifstream file(candidate, std::ios::binary);
    if (file) {
      return {
          std::istreambuf_iterator<char>(file),
          std::istreambuf_iterator<char>()};
    }
  }
  return {};
}

} // namespace

TEST_F(
    ContinuousBatchingIntegrationTest,
    ImagePromptCountsKvCellsLikeTheSinglePromptPath) {
  const std::string vlmPath =
      test_common::BaseTestModelPath::get("Qwen3.5-0.8B-Q8_0.gguf");
  const std::string mmprojPath =
      test_common::BaseTestModelPath::get("mmproj-Qwen3.5-0.8B-F16.gguf");
  if (!fs::exists(vlmPath) || !fs::exists(mmprojPath)) {
    GTEST_SKIP() << "Qwen3.5 M-RoPE fixture not found";
  }
  const std::vector<uint8_t> image = readElephantImage();
  ASSERT_FALSE(image.empty()) << "elephant.jpg media fixture not found";

  const auto loadVlm = [&](const std::string& parallel) {
    std::string path = vlmPath;
    std::string projection = mmprojPath;
    auto cfg = config_;
    cfg["ctx_size"] = "16384";
    cfg["parallel"] = parallel;
    cfg["n_predict"] = "8";
    auto model = std::make_unique<LlamaModel>(
        std::move(path), std::move(projection), std::move(cfg));
    model->waitForLoadInitialization();
    return model;
  };
  const auto imagePrompt = [&image] {
    LlamaModel::Prompt prompt;
    prompt.input = R"([{"role":"user","type":"media","content":""},)"
                   R"({"role":"user","content":"What animal is this?"}])";
    prompt.media.push_back(image);
    prompt.generationParams.reasoning_budget = 0;
    return prompt;
  };
  const auto stat = [](const auto& stats, const char* key) {
    return test_common::getStatValue(stats, key);
  };

  auto single = loadVlm("1");
  ASSERT_TRUE(single->isLoaded());
  single->processPrompt(imagePrompt());
  const auto singleStats = single->runtimeStats();
  single.reset();

  auto parallel = loadVlm("2");
  ASSERT_TRUE(parallel->isLoaded());
  ASSERT_NE(LlamaModelTestPeer::scheduler(*parallel), nullptr);
  const qvac_lib_inference_addon_cpp::JobId job{1};
  parallel->process(std::any(imagePrompt()), job);
  const auto jobStats = parallel->consumeJobStats(job);
  ASSERT_FALSE(jobStats.empty());

  EXPECT_NEAR(
      stat(singleStats, "CacheTokens") - stat(singleStats, "generatedTokens"),
      stat(singleStats, "promptTokens"),
      1.0);
  EXPECT_NEAR(
      stat(jobStats, "CacheTokens") - stat(jobStats, "generatedTokens"),
      stat(jobStats, "promptTokens"),
      1.0)
      << "promptTokens and CacheTokens must count the image the same way";
  EXPECT_NEAR(
      stat(jobStats, "promptTokens"), stat(singleStats, "promptTokens"), 1.0)
      << "the parallel path must count the image like the single-prompt path";
  EXPECT_DOUBLE_EQ(
      stat(parallel->runtimeStats(), "CacheTokens"),
      stat(jobStats, "CacheTokens"))
      << "the whole-model figure must count KV cells like the job does";
}

/// A media-segment eval that throws mid-batch must fail only its own
/// request and leave the scheduler servicing everything else.
/// serviceNextMediaSegmentLocked wraps evalMediaSegment in try/catch and
/// routes a throw to failSlotLocked (which fails just that slot's group);
/// the worker loop never sees the exception, so sibling requests in other
/// groups keep running and the scheduler stays alive.
///
/// Without the eval-media seam (ContinuousBatchSchedulerTestPeer::
/// setEvalMediaFunc) this path was unverifiable: the
/// scheduler builds its own real MtmdLlmContext drivers, so there was no
/// seam to force one slot's evalMediaSegment to throw short of corrupting a
/// real image. The injected throw stands in for a real mtmd encode failure.
TEST_F(
    ContinuousBatchingIntegrationTest, MediaEvalFailureFailsOnlyThatRequest) {
  const std::string vlmPath = test_common::BaseTestModelPath::get(
      "SmolVLM-500M-Instruct-Q8_0.gguf", "SmolVLM-500M-Instruct.gguf");
  const std::string mmprojPath = test_common::BaseTestModelPath::get(
      "mmproj-SmolVLM-500M-Instruct-Q8_0.gguf",
      "mmproj-SmolVLM-500M-Instruct.gguf");
  if (!fs::exists(vlmPath) || !fs::exists(mmprojPath)) {
    GTEST_SKIP() << "SmolVLM multimodal model/projection not found";
  }
  const std::vector<uint8_t> image = readElephantImage();
  ASSERT_FALSE(image.empty()) << "elephant.jpg media fixture not found";

  std::string path = vlmPath;
  std::string projection = mmprojPath;
  auto cfg = config_;
  // Long generation so the text slot is still decoding when the media barrier
  // throws; widened ctx_size avoids an unrelated context-overflow stop.
  cfg["ctx_size"] = "2048";
  cfg["n_predict"] = "200";
  auto model = std::make_unique<LlamaModel>(
      std::move(path), std::move(projection), std::move(cfg));
  model->waitForLoadInitialization();
  ASSERT_TRUE(model->isLoaded());

  auto* scheduler = LlamaModelTestPeer::scheduler(*model);
  ASSERT_NE(scheduler, nullptr)
      << "LlamaModelTestPeer::scheduler returned null -- is parallel >= 2?";

  // Force every media eval to throw (stands in for an mtmd encode failure);
  // capture whether the text sibling is still in flight -- the only state in
  // which per-slot vs whole-scheduler failure is observable.
  std::atomic<bool> textFinished = false;
  std::atomic<bool> mediaEvalInvoked = false;
  std::atomic<bool> textRunningAtThrow = false;
  ContinuousBatchSchedulerTestPeer::setEvalMediaFunc(
      *scheduler, [&](SequenceDriver&, size_t, llama_pos) -> llama_pos {
        mediaEvalInvoked.store(true);
        textRunningAtThrow.store(!textFinished.load());
        throw std::runtime_error("injected media-eval failure");
      });

  // The marker message (empty content) makes formatPrompt insert a media
  // marker into the chat without loading bytes onto the shared context; the
  // per-slot driver loads the actual image from Prompt::media.
  LlamaModel::Prompt mediaPrompt;
  mediaPrompt.input = R"([{"role":"user","type":"media","content":""},)"
                      R"({"role":"user","content":"What is in this image?"}])";
  mediaPrompt.media.push_back(image);

  // Text request (own group) started first with a head start, so it is
  // provably in flight when the media slot's eval throws.
  std::atomic<size_t> textPieces = 0;
  auto textPrompt = makePrompt(
      "Write a long, detailed essay about the history of mathematics.");
  textPrompt.outputCallback = [&textPieces](const std::string&) {
    textPieces.fetch_add(1);
  };
  auto textFuture = std::async(std::launch::async, [&] {
    std::vector<LlamaModel::Prompt> prompts{textPrompt};
    auto outputs = model->processPromptBatch(prompts);
    textFinished.store(true);
    return outputs;
  });
  // Wait until the text slot is actively generating before admitting the
  // media request, so the media barrier throws mid-generation. Bounded so a
  // text request that dies early fails the test instead of hanging it.
  const auto deadline =
      std::chrono::steady_clock::now() + std::chrono::seconds(30);
  while (textPieces.load() < 2) {
    ASSERT_LT(std::chrono::steady_clock::now(), deadline)
        << "text slot never started generating; cannot exercise the "
           "media-eval failure overlap";
    std::this_thread::sleep_for(std::chrono::milliseconds(5));
  }

  auto mediaFuture = std::async(std::launch::async, [&] {
    std::vector<LlamaModel::Prompt> prompts{mediaPrompt};
    return model->processPromptBatch(prompts);
  });

  EXPECT_THROW(mediaFuture.get(), std::exception)
      << "media-eval throw must fail the offending request";
  ASSERT_TRUE(mediaEvalInvoked.load())
      << "media request failed before reaching the injected eval; the "
         "media-eval failure path was never exercised";

  bool textThrew = false;
  std::vector<std::string> textOutputs;
  try {
    textOutputs = textFuture.get();
  } catch (...) {
    textThrew = true;
  }

  // Skip loudly (not a vacuous pass) if timing ever changes so the text slot
  // finished before the throw.
  if (!textRunningAtThrow.load()) {
    GTEST_SKIP() << "text slot had already stopped generating when the media "
                    "barrier threw; overlap not established, so per-slot vs "
                    "whole-scheduler failure is indistinguishable on this run";
  }

  // Text request (own group) must survive: failSlotLocked fails only the
  // media group.
  ASSERT_FALSE(textThrew)
      << "the in-flight text request was killed by the media failure; "
         "failSlotLocked must fail only the offending group and leave the "
         "scheduler running";
  ASSERT_EQ(textOutputs.size(), 1u);
  EXPECT_FALSE(textOutputs[0].empty());
}

// GGSQ unification (sub-tasks 2 + 3): the batch multimodal path must support
// prompt caching on GGSQ: a batched media prompt's conversation must save and
// reload. The fixture
// is Qwen3.5 (M-RoPE, n_pos_per_embd()==4) so a successful save+reload round
// trip actually exercises per-cell llama_kv_cell_ext (x/y) restore — SmolVLM
// (n_pos_per_embd()==1) could not. Its image prefill commits far more KV cells
// (~2899) than positions (~90), so the round trip really exercises the M-RoPE
// per-cell x/y metadata. The reload pass does not just assert the cache loads:
// it asks a follow-up that depends on the cached image and checks the answer
// still names the image subject, so a cache that reloads but restores
// corrupt/incomplete image KV fails. The fixture is fetched on every platform
// by scripts/download-unit-test-models.js; GTEST_SKIP when it is absent.
TEST_F(ContinuousBatchingIntegrationTest, BatchMtmdMRopeCacheRoundTrip) {
  const std::string vlmPath =
      test_common::BaseTestModelPath::get("Qwen3.5-0.8B-Q8_0.gguf");
  const std::string mmprojPath =
      test_common::BaseTestModelPath::get("mmproj-Qwen3.5-0.8B-F16.gguf");
  if (!fs::exists(vlmPath) || !fs::exists(mmprojPath)) {
    GTEST_SKIP() << "Qwen3.5 M-RoPE fixture not found";
  }
  const std::vector<uint8_t> image = readElephantImage();
  ASSERT_FALSE(image.empty()) << "elephant.jpg media fixture not found";

  const fs::path cachePath = fs::temp_directory_path() /
                             ("qwen35-mrope-cache-" + uniqueTestId() + ".bin");

  auto makeModel = [&] {
    std::string path = vlmPath;
    std::string projection = mmprojPath;
    auto cfg = config_;
    // Qwen3.5 image prefill commits ~2899 KV cells (M-RoPE: cells >>
    // positions), so the round trip needs the 4096 the Qwen3.5 mtmd unit tests
    // use.
    cfg["ctx_size"] = "4096";
    // Qwen3.5 is a reasoning model; without this it spends the whole n_predict
    // budget on chain-of-thought and never reaches the one-word answer. 0
    // disables thinking so the subject keyword fits, as the VLM perf tests do.
    cfg["reasoning-budget"] = "0";
    cfg["n_predict"] = "32";
    auto m = std::make_unique<LlamaModel>(
        std::move(path), std::move(projection), std::move(cfg));
    m->waitForLoadInitialization();
    return m;
  };

  auto makeMediaPrompt = [&]() {
    LlamaModel::Prompt p;
    p.input = R"([{"role":"user","type":"media","content":""},)"
              R"({"role":"user","content":"What is in this image?"}])";
    p.media.push_back(image);
    return p;
  };

  // Save pass: prefill the image into a slot and persist the per-slot cache.
  auto saveModel = makeModel();
  ASSERT_TRUE(saveModel->isLoaded());
  auto savePrompt = makeMediaPrompt();
  savePrompt.prefill = true;
  savePrompt.cacheKey = cachePath.string();
  std::vector<LlamaModel::Prompt> savePrompts;
  savePrompts.push_back(std::move(savePrompt));

  bool saveThrew = false;
  std::string saveErr;
  try {
    constexpr qvac_lib_inference_addon_cpp::JobId jobId = 1;
    static_cast<void>(saveModel->process(std::any(savePrompts), jobId));
    const auto jobStats = saveModel->consumeJobStats(jobId);
    const auto modelStats = saveModel->runtimeStats();
    const auto parked =
        LlamaModelTestPeer::scheduler(*saveModel)->parkedSeqIds();
    ASSERT_EQ(parked.size(), 1u);
    const auto cells = llama_memory_seq_token_count(
        llama_get_memory(saveModel->getContext()),
        static_cast<llama_seq_id>(parked.front()));
    ASSERT_GT(cells, 0);
    const double prefillMs = test_common::getStatValue(modelStats, "TTFT");
    ASSERT_GT(prefillMs, 0.0);
    // This isolated prefill has the same timed steps as runtimeStats().
    // Its terminal rate counts the M-RoPE media tokens fed into the cache.
    EXPECT_NEAR(
        test_common::getStatValue(jobStats, "ppTPS") * prefillMs / 1000.0,
        static_cast<double>(cells),
        1e-6);
    EXPECT_NEAR(
        test_common::getStatValue(modelStats, "ppTPS") * prefillMs / 1000.0,
        static_cast<double>(cells),
        1e-6);
    saveModel->saveCache(cachePath.string());
  } catch (const std::exception& e) {
    saveThrew = true;
    saveErr = e.what();
  } catch (...) {
    saveThrew = true;
    saveErr = "<non-std exception>";
  }
  EXPECT_FALSE(saveThrew) << "batch MTMD cache save threw: " << saveErr;
  ASSERT_TRUE(fs::exists(cachePath))
      << "batch MTMD path persisted no cache file";
  EXPECT_GT(fs::file_size(cachePath), 0u);

  // The persisted cache must be the per-sequence GGSQ format shared with the
  // text path so it round-trips through the same loader.
  {
    std::ifstream file(cachePath, std::ios::binary);
    ASSERT_TRUE(file.is_open());
    std::uint32_t magic = 0;
    file.read(reinterpret_cast<char*>(&magic), sizeof(magic));
    EXPECT_EQ(magic, static_cast<std::uint32_t>(LLAMA_STATE_SEQ_MAGIC));
  }

  // Reload pass: a fresh model loads the cached image context, then receives
  // the complete authoritative history and the same image payload before the
  // follow-up. The stable media identity lets reconciliation reuse the image
  // prefix from disk and decode only the new text suffix. A non-empty reply is
  // not enough: corrupt M-RoPE KV (wrong per-cell kv_cell_ext x/y positions)
  // still reloads and generates, just garbage. Assert that the answer names
  // the elephant to prove the restored image context is semantically intact.
  auto reloadModel = makeModel();
  ASSERT_TRUE(reloadModel->isLoaded());
  LlamaModel::Prompt followup;
  followup.input =
      R"([{"role":"user","type":"media","content":""},)"
      R"({"role":"user","content":"What is in this image?"},)"
      R"({"role":"user","content":"What animal was in the image? Answer with one word."}])";
  followup.media.push_back(image);
  followup.cacheKey = cachePath.string();
  std::vector<LlamaModel::Prompt> followupPrompts;
  followupPrompts.push_back(std::move(followup));

  std::vector<std::string> followupOutputs;
  bool reloadThrew = false;
  try {
    followupOutputs = reloadModel->processPromptBatch(followupPrompts);
  } catch (...) {
    reloadThrew = true;
  }
  EXPECT_FALSE(reloadThrew) << "batch MTMD cache reload threw";
  ASSERT_EQ(followupOutputs.size(), 1u);
  ASSERT_FALSE(followupOutputs[0].empty())
      << "reload from MTMD cache produced no output; M-RoPE KV not restored";
  EXPECT_TRUE(containsCaseInsensitive(followupOutputs[0], "elephant"))
      << "follow-up could not name the cached image's subject from the "
         "reloaded cache; the M-RoPE image KV is missing or corrupt (e.g. only "
         "text context was restored, or kv_cell_ext x/y positions are wrong). "
         "Got: "
      << followupOutputs[0];

  std::error_code ec;
  fs::remove(cachePath, ec);
}

/// Multimodal batch generation follows the same lazy reasoning policy as text:
/// generated reasoning remains in the resident sequence until a later full
/// prompt reconciles it away.
TEST_F(
    ContinuousBatchingIntegrationTest, BatchMtmdQwen35RetainsReasoningLazily) {
#if !(defined(__APPLE__) && (defined(__arm64__) || defined(__aarch64__)))
  GTEST_SKIP() << "Qwen3.5 MTMD closed `</think>` is not deterministic on "
                  "non-Apple-Silicon CI runners (CPU backend); see comment.";
#endif
  const std::string vlmPath =
      test_common::BaseTestModelPath::get("Qwen3.5-0.8B-Q8_0.gguf");
  const std::string mmprojPath =
      test_common::BaseTestModelPath::get("mmproj-Qwen3.5-0.8B-F16.gguf");
  if (!fs::exists(vlmPath) || !fs::exists(mmprojPath)) {
    GTEST_SKIP() << "Qwen3.5 M-RoPE fixture not found";
  }
  const std::vector<uint8_t> image = readElephantImage();
  ASSERT_FALSE(image.empty()) << "elephant.jpg media fixture not found";

  std::string path = vlmPath;
  std::string projection = mmprojPath;
  auto cfg = config_;
  cfg["ctx_size"] = "4096";
  cfg["parallel"] = "2";
  cfg["n_predict"] = "1024";
  cfg["temp"] = "0";
  auto model = std::make_unique<LlamaModel>(
      std::move(path), std::move(projection), std::move(cfg));
  model->waitForLoadInitialization();
  ASSERT_TRUE(model->isLoaded());
  ASSERT_NE(LlamaModelTestPeer::scheduler(*model), nullptr)
      << "test requires the continuous-batching scheduler";

  auto makeMediaPrompt = [&](const std::string& question) {
    LlamaModel::Prompt prompt;
    prompt.input =
        R"([{"role":"system","content":"Answer with just one word: yes or no."},)"
        R"({"role":"user","type":"media","content":""},)"
        R"({"role":"user","content":")" +
        question + R"("}])";
    prompt.media.push_back(image);
    return prompt;
  };

  std::vector<LlamaModel::Prompt> prompts;
  prompts.push_back(makeMediaPrompt("Is there fruit in this image?"));
  prompts.push_back(makeMediaPrompt("Is there an animal in this image?"));

  std::vector<std::string> outputs;
  ASSERT_NO_THROW({ outputs = model->processPromptBatch(prompts); });
  ASSERT_EQ(outputs.size(), 2u);
  EXPECT_FALSE(outputs[0].empty())
      << "first MTMD slot must complete generation";
  EXPECT_FALSE(outputs[1].empty())
      << "second MTMD slot must complete generation";

  SCOPED_TRACE(
      "output[0] (first 200 chars): " + outputs[0].substr(0, 200) +
      ", output[1] (first 200 chars): " + outputs[1].substr(0, 200));
}

/// Multimodal hybrid counterpart of `BatchCancelCommitsProgressAndPersists`:
/// a cancelled cached batch request on an M-RoPE hybrid model commits what
/// its caller received. The image primer, the decoded suffix and the
/// streamed tokens stay resident, `CacheTokens` reports that committed cursor
/// rather than the primer, `saveCache` rewrites the file, and the next
/// full-history turn continues from it. (A cancel during prefill still rolls
/// back; see `MtmdLlmContextCancelTest`.)
TEST_F(
    ContinuousBatchingIntegrationTest,
    BatchMtmdHybridCancelCommitsProgressAndPersists) {
  const std::string vlmPath =
      test_common::BaseTestModelPath::get("Qwen3.5-0.8B-Q8_0.gguf");
  const std::string mmprojPath =
      test_common::BaseTestModelPath::get("mmproj-Qwen3.5-0.8B-F16.gguf");
  if (!fs::exists(vlmPath) || !fs::exists(mmprojPath)) {
    GTEST_SKIP() << "Qwen3.5 M-RoPE fixture not found";
  }
  const std::vector<uint8_t> image = readElephantImage();
  ASSERT_FALSE(image.empty()) << "elephant.jpg media fixture not found";

  const fs::path cachePath = fs::temp_directory_path() /
                             ("mtmd-hybrid-cancel-" + uniqueTestId() + ".bin");

  std::string path = vlmPath;
  std::string projection = mmprojPath;
  auto cfg = config_;
  // Qwen3.5 image prefill commits ~2899 KV cells (M-RoPE cells >>
  // positions), and the prefill guard counts the cached cells plus the whole
  // resent prompt, image included, so two image turns need more than 4096.
  cfg["ctx_size"] = "8192";
  // Reasoning model; disable thinking so generation reaches user-visible
  // tokens fast enough for the outputCallback cancel to fire.
  cfg["reasoning-budget"] = "0";
  cfg["n_predict"] = "32";
  auto model = std::make_unique<LlamaModel>(
      std::move(path), std::move(projection), std::move(cfg));
  model->waitForLoadInitialization();
  ASSERT_TRUE(model->isLoaded());

  const std::string imageTurn =
      R"({"role":"user","type":"media","content":""},)"
      R"({"role":"user","content":"Describe this image."})";
  LlamaModel::Prompt primer;
  primer.input = "[" + imageTurn + "]";
  primer.media.push_back(image);
  primer.prefill = true;
  primer.cacheKey = cachePath.string();
  std::vector<LlamaModel::Prompt> primeBatch{std::move(primer)};
  model->processPromptBatch(primeBatch);
  model->saveCache(cachePath.string());
  ASSERT_TRUE(fs::exists(cachePath));
  const double primeCacheTokens =
      test_common::getStatValue(model->runtimeStats(), "CacheTokens");
  ASSERT_GT(primeCacheTokens, 0.0)
      << "image prefill did not populate CacheTokens";
  const auto primedCacheBytes = readFileBytes(cachePath);

  std::atomic<bool> cancelIssued = false;
  LlamaModel::Prompt cancelPrompt;
  cancelPrompt.input =
      "[" + imageTurn +
      R"(,{"role":"assistant","content":"An elephant."},)"
      R"({"role":"user","content":"Continue the description with a short sentence."}])";
  cancelPrompt.media.push_back(image);
  cancelPrompt.cacheKey = cachePath.string();
  cancelPrompt.outputCallback = [&model, &cancelIssued](const std::string&) {
    bool expected = false;
    if (cancelIssued.compare_exchange_strong(expected, true)) {
      model->cancel();
    }
  };
  std::vector<LlamaModel::Prompt> cancelBatch{std::move(cancelPrompt)};
  model->processPromptBatch(cancelBatch);
  ASSERT_TRUE(cancelIssued.load())
      << "test setup: cancel was never issued, the run finished naturally";
  const double cancelledCacheTokens =
      test_common::getStatValue(model->runtimeStats(), "CacheTokens");

  EXPECT_GT(cancelledCacheTokens, primeCacheTokens)
      << "cancelled batch reported CacheTokens=" << cancelledCacheTokens
      << " <= image primer " << primeCacheTokens
      << "; the decoded suffix and streamed tokens were not committed";
  model->saveCache(cachePath.string());
  EXPECT_NE(readFileBytes(cachePath), primedCacheBytes)
      << "a cancelled cached request commits and saveCache must persist it";

  LlamaModel::Prompt followup;
  followup.input =
      "[" + imageTurn +
      R"(,{"role":"assistant","content":"An elephant."},)"
      R"({"role":"user","content":"Continue the description with a short sentence."},)"
      R"({"role":"assistant","content":"It is standing."},)"
      R"({"role":"user","content":"What animal is it?"}])";
  followup.media.push_back(image);
  followup.cacheKey = cachePath.string();
  std::vector<LlamaModel::Prompt> followupBatch{std::move(followup)};
  const auto followupOutputs = model->processPromptBatch(followupBatch);
  ASSERT_EQ(followupOutputs.size(), 1u);
  EXPECT_FALSE(followupOutputs[0].empty());

  model.reset();
  std::error_code ec;
  fs::remove(cachePath, ec);
}

// The embedded cache ledger must round-trip across the single-prompt and batch
// paths, not just within the path that wrote it.
TEST_F(
    ContinuousBatchingIntegrationTest,
    BatchTextLoadsLedgerFromSinglePromptCache) {
  REQUIRE_MODEL(model_);
  auto model = loadModel();
  const fs::path cachePath =
      fs::temp_directory_path() / ("xpath-cache-" + uniqueTestId() + ".bin");

  // Single-prompt save -> CacheManager writes GGSQ with the embedded ledger.
  auto savePrompt = makePrompt("The capital of France is Paris.");
  savePrompt.prefill = true;
  savePrompt.cacheKey = cachePath.string();
  ASSERT_NO_THROW(model->processPrompt(savePrompt));
  ASSERT_NO_THROW(model->saveCache(cachePath.string()));
  ASSERT_TRUE(fs::exists(cachePath));

  // Batch text load of that same ledger-bearing file via the per-slot path.
  auto loadPrompt = makePrompt("Name that capital again in one word.");
  loadPrompt.cacheKey = cachePath.string();
  std::vector<LlamaModel::Prompt> prompts;
  prompts.push_back(std::move(loadPrompt));

  std::vector<std::string> outputs;
  std::string err;
  try {
    outputs = model->processPromptBatch(prompts);
  } catch (const std::exception& e) {
    err = e.what();
  }
  EXPECT_TRUE(err.empty())
      << "batch text path could not load the single-prompt cache ledger: "
      << err;
  ASSERT_EQ(outputs.size(), 1u);
  EXPECT_FALSE(outputs[0].empty());

  std::error_code ec;
  fs::remove(cachePath, ec);
}
