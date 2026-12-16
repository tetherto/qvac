#include <algorithm>
#include <any>
#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <memory>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

#include <gtest/gtest.h>

#include "addon/AddonCpp.hpp"
#include "inference-addon-cpp/ModelInterfaces.hpp"
#include "inference-addon-cpp/RuntimeStats.hpp"
#include "inference-addon-cpp/handlers/CppOutputHandlerImplementations.hpp"
#include "inference-addon-cpp/handlers/OutputHandler.hpp"
#include "inference-addon-cpp/queue/OutputCallbackCpp.hpp"

namespace {

auto makeConfig() -> qvac::asrggml::parakeet::ParakeetConfig {
  qvac::asrggml::parakeet::ParakeetConfig config;
  config.modelType = qvac::asrggml::parakeet::ModelType::TDT;
  config.sampleRate = 16000;
  config.channels = 1;
  return config;
}

auto makeInputSamples(size_t seconds) -> std::vector<float> {
  static constexpr size_t kSampleRate = 16000;
  return std::vector<float>(kSampleRate * seconds, 0.0f);
}

auto hasStatKey(
    const qvac_lib_inference_addon_cpp::RuntimeStats& stats,
    const std::string& key) -> bool {
  return std::any_of(stats.begin(), stats.end(), [&](const auto& entry) {
    return entry.first == key;
  });
}

} // namespace

TEST(ParakeetAddonCppTest, RunJobEmitsOutputAndRuntimeStats) {
  auto instance =
      qvac::asrggml::addon_cpp::createParakeetInstance(makeConfig());

  auto input = makeInputSamples(1);
  ASSERT_TRUE(instance.addon->runJob(std::any(std::move(input))));

  auto maybeOutput = instance.transcriptOutput->tryPop(std::chrono::seconds(5));
  ASSERT_TRUE(maybeOutput.has_value());
  ASSERT_FALSE(maybeOutput->empty());
  EXPECT_FALSE(maybeOutput->front().text.empty());

  auto maybeStats = instance.statsOutput->tryPop(std::chrono::seconds(5));
  ASSERT_TRUE(maybeStats.has_value());
  EXPECT_TRUE(hasStatKey(*maybeStats, "totalTime"));
  EXPECT_TRUE(hasStatKey(*maybeStats, "audioDurationMs"));
  EXPECT_TRUE(hasStatKey(*maybeStats, "totalSamples"));
}

// A failure inside the engine call must reach the job's error channel, not
// complete the job with a placeholder transcript. process() only calls the
// engine once it is loaded, hence the GGUF.
TEST(ParakeetAddonCppTest, EngineFailureFailsTheJobIfGgufAvailable) {
  const char* path = std::getenv("QVAC_TEST_GGUF");
  if (path == nullptr || !std::filesystem::exists(path)) {
    GTEST_SKIP() << "Set QVAC_TEST_GGUF to a parakeet GGUF to enable.";
  }
  auto config = makeConfig();
  config.modelPath = path;
  auto model = std::make_unique<qvac::asrggml::parakeet::ParakeetModel>(
      std::move(config));
  ASSERT_NO_THROW(model->load());
  model->setInferenceHookForTesting(
      [] { throw std::runtime_error("engine exploded"); });

  auto instance =
      qvac::asrggml::addon_cpp::createParakeetInstance(std::move(model));
  ASSERT_TRUE(instance.addon->runJob(std::any(makeInputSamples(1))));

  auto error = instance.errorOutput->tryPop(std::chrono::seconds(10));
  ASSERT_TRUE(error.has_value()) << "the engine failure was not reported";
  EXPECT_NE(error->find("engine exploded"), std::string::npos) << *error;
  EXPECT_FALSE(instance.transcriptOutput->tryPop(std::chrono::milliseconds(200))
                   .has_value())
      << "a failed decode must not produce a transcript";
}

TEST(ParakeetAddonCppTest, CancelAllowsNextRun) {
  auto instance =
      qvac::asrggml::addon_cpp::createParakeetInstance(makeConfig());

  auto firstInput = makeInputSamples(5);
  ASSERT_TRUE(instance.addon->runJob(std::any(std::move(firstInput))));
  instance.addon->cancelJob();

  auto maybeCancelError = instance.errorOutput->tryPop(std::chrono::seconds(5));

  if (!maybeCancelError.has_value()) {
    instance.transcriptOutput->tryPop(std::chrono::seconds(1));
    instance.statsOutput->tryPop(std::chrono::seconds(1));
  }

  auto secondInput = makeInputSamples(1);
  bool accepted = false;
  const auto deadline =
      std::chrono::steady_clock::now() + std::chrono::seconds(5);
  while (std::chrono::steady_clock::now() < deadline) {
    if (instance.addon->runJob(std::any(secondInput))) {
      accepted = true;
      break;
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
  }
  ASSERT_TRUE(accepted);

  auto maybeStats = instance.statsOutput->tryPop(std::chrono::seconds(5));
  ASSERT_TRUE(maybeStats.has_value());
}
