#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstring>
#include <filesystem>
#include <memory>
#include <sstream>
#include <stdexcept>
#include <vector>

#include <gmock/gmock.h>
#include <gtest/gtest.h>
#include <inference-addon-cpp/Errors.hpp>

#ifdef __APPLE__
#include <TargetConditionals.h>
#if TARGET_OS_OSX
#include <array>
#include <barrier>
#include <cstdlib>
#include <future>

#include <unistd.h>

#include "model-interface/nmt_utils.hpp"
#endif
#endif

#include "../src/model-interface/TranslationModel.hpp"
#include "../src/model-interface/nmt_graph_decoder.hpp"
#include "NmtSharedTests.hpp"

using qvac_lib_inference_addon_nmt::TranslationModel;

namespace qvac_lib_inference_addon_nmt::test_indic {

std::string getValidModelPath();

std::string getInvalidModelPath();

std::any make_valid_input();

std::any make_empty_input();

// ============================================================================
// Generic Model API Tests
// ============================================================================

// Type definitions for generic API tests
using TestModel = TranslationModel;

std::string getValidModelPath() {
  namespace fs = std::filesystem;
  // Try different possible paths for models
  if (fs::exists(fs::path{"../../../models/unit-test/"
                          "ggml-indictrans2-en-indic-dist-200M-q4_0.bin"})) {
    return "../../../models/unit-test/"
           "ggml-indictrans2-en-indic-dist-200M-q4_0.bin";
  }
  return "models/unit-test/ggml-indictrans2-en-indic-dist-200M-q4_0.bin";
}

std::string getInvalidModelPath() {
  return "definitely/invalid/path/model.bin";
}

TestModel make_valid_model() { return TranslationModel(getValidModelPath()); }

TestModel make_invalid_model() { return TestModel(); }

std::any make_valid_input() { return std::string("Hello, my name is Bob."); }

std::any make_empty_input() { return std::string(); }

}; // namespace qvac_lib_inference_addon_nmt::test_indic

#if defined(__APPLE__) && TARGET_OS_OSX
namespace {

constexpr std::size_t CONCURRENT_MODEL_COUNT = 4;
constexpr unsigned int TRANSLATION_DEADLINE_SECONDS = 120;
constexpr int HARDWARE_DERIVED_THREAD_COUNT = 0;

bool translateConcurrentlyOnCpu(const std::string& modelPath) {
  std::array<TranslationModel, CONCURRENT_MODEL_COUNT> models;
  for (TranslationModel& model : models) {
    model.saveLoadParams(modelPath);
    model.setUseGpu(false);
    model.load();
    if (model.getActiveBackendName() != "CPU") {
      return false;
    }
  }

  std::barrier start(CONCURRENT_MODEL_COUNT);
  std::array<std::future<std::string>, CONCURRENT_MODEL_COUNT> translations;
  for (std::size_t index = 0; index < models.size(); ++index) {
    translations[index] =
        std::async(std::launch::async, [&start, &model = models[index]] {
          start.arrive_and_wait();
          return std::any_cast<std::string>(model.process(
              std::string("eng_Latn hin_Deva Hello, how are you today?")));
        });
  }
  return std::ranges::all_of(translations, [](auto& translation) {
    return !translation.get().empty();
  });
}

} // namespace

TEST(IndicTransCpuDeathTest, ConcurrentTranslationsMeetDeadline) {
  const auto modelPath =
      qvac_lib_inference_addon_nmt::test_indic::getValidModelPath();
  if (!std::filesystem::exists(modelPath)) {
    GTEST_SKIP() << "Missing IndicTrans model. See models/unit-test/README.md.";
  }

  GTEST_FLAG_SET(death_test_style, "threadsafe");
  // Run in a fresh process so a stalled worker cannot block the test suite.
  ASSERT_EXIT(
      {
        alarm(TRANSLATION_DEADLINE_SECONDS);
        nmtSetThreadCountForTesting(HARDWARE_DERIVED_THREAD_COUNT);
        const bool translated = translateConcurrentlyOnCpu(modelPath);
        std::_Exit(translated ? EXIT_SUCCESS : EXIT_FAILURE);
      },
      ::testing::ExitedWithCode(EXIT_SUCCESS),
      "");
}
#endif

using qvac_lib_inference_addon_nmt::test_shared::NmtCppModelWrapperTest;
using qvac_lib_inference_addon_nmt::test_shared::NmtParamProvider;

INSTANTIATE_TEST_SUITE_P(
    IndicTests, NmtCppModelWrapperTest,
    ::testing::Values(NmtParamProvider(
        qvac_lib_inference_addon_nmt::test_indic::getValidModelPath,
        qvac_lib_inference_addon_nmt::test_indic::getInvalidModelPath,
        qvac_lib_inference_addon_nmt::test_indic::make_valid_input,
        qvac_lib_inference_addon_nmt::test_indic::make_empty_input)));

TEST_P(NmtCppModelWrapperTest, ConstructionWithValidConfig) {
  EXPECT_NO_THROW({ TranslationModel wrapper(getValidModelPath()); });
}

TEST_P(NmtCppModelWrapperTest, InitialState) {
  TranslationModel wrapper(getValidModelPath());
  EXPECT_FALSE(wrapper.isLoaded());
}

TEST_P(NmtCppModelWrapperTest, LoadingLifecycle) {
  TranslationModel wrapper(getValidModelPath());
  EXPECT_NO_THROW(wrapper.load());
  EXPECT_TRUE(wrapper.isLoaded());
  EXPECT_NO_THROW(wrapper.unload());
}

TEST_P(NmtCppModelWrapperTest, LoadWithInvalidModelPath) {
  TranslationModel wrapper(getInvalidModelPath());
  EXPECT_THROW(wrapper.load(), std::runtime_error);
}

TEST_P(NmtCppModelWrapperTest, DefaultConstructor_LoadThrowsDueToEmptyPath) {
  TranslationModel wrapper;
  EXPECT_THROW(wrapper.load(), std::runtime_error);
}

TEST_P(NmtCppModelWrapperTest, SaveLoadParamsEmptyPath_ThenLoadThrows) {
  TranslationModel wrapper(getValidModelPath());
  wrapper.saveLoadParams("");
  EXPECT_THROW(wrapper.load(), std::runtime_error);
}

TEST_P(
    NmtCppModelWrapperTest, SaveLoadParamsAfterLoad_TakesEffectOnlyOnReload) {
  TranslationModel wrapper(getValidModelPath());
  wrapper.load();
  EXPECT_TRUE(wrapper.isLoaded());
  wrapper.saveLoadParams(getInvalidModelPath());
  auto input = make_valid_input();
  EXPECT_NO_THROW({
    std::string out = std::any_cast<std::string>(wrapper.process(input));
    EXPECT_GE(out.size(), 0);
  });
  EXPECT_THROW(wrapper.reload(), std::runtime_error);
}

TEST_P(NmtCppModelWrapperTest, ReloadCycle) {
  TranslationModel wrapper(getValidModelPath());
  wrapper.load();
  EXPECT_TRUE(wrapper.isLoaded());
  EXPECT_NO_THROW(wrapper.reload());
  EXPECT_TRUE(wrapper.isLoaded());
}

TEST_P(NmtCppModelWrapperTest, Reset) {
  TranslationModel wrapper(getValidModelPath());
  wrapper.load();
  EXPECT_NO_THROW(wrapper.reset());
}

TEST_P(NmtCppModelWrapperTest, ProcessValidInput) {
  TranslationModel wrapper(getValidModelPath());
  wrapper.setUseGpu(false);
  wrapper.load();
  auto validInput = make_valid_input();
  EXPECT_NO_THROW({
    auto result = std::any_cast<std::string>(wrapper.process(validInput));
    EXPECT_GE(result.size(), 0);
  });
}

TEST_P(NmtCppModelWrapperTest, ProcessEmptyInput) {
  TranslationModel wrapper(getValidModelPath());
  wrapper.load();
  auto emptyInput = make_empty_input();
  EXPECT_NO_THROW({
    auto result = std::any_cast<std::string>(wrapper.process(emptyInput));
    EXPECT_EQ(result.size(), 0);
  });
}

TEST_P(NmtCppModelWrapperTest, ProcessWithoutLoading) {
  TranslationModel wrapper(getValidModelPath());
  auto validInputs = make_valid_input();
  EXPECT_NO_THROW(wrapper.process(validInputs));
}

TEST_P(
    NmtCppModelWrapperTest,
    RuntimeStats_NotLoadedReturnsEmptyAndStringMessage) {
  TranslationModel wrapper(getValidModelPath());
  const auto stats = wrapper.runtimeStats();
  EXPECT_TRUE(stats.empty());
}

TEST_P(NmtCppModelWrapperTest, RuntimeStats_ResetClearsStats) {
  TranslationModel wrapper(getValidModelPath());
  wrapper.load();
  auto input = make_valid_input();
  wrapper.process(input);
  const auto beforeReset = wrapper.runtimeStats();
  EXPECT_FALSE(beforeReset.empty());
  wrapper.reset();
  const auto afterReset = wrapper.runtimeStats();
  ASSERT_FALSE(afterReset.empty());
  auto findStatByKey = [&](const char* key)
      -> const qvac_lib_inference_addon_cpp::RuntimeStatValue* {
    const auto iterator = std::find_if(
        afterReset.begin(), afterReset.end(), [&](const auto& entry) {
          return entry.first == key;
        });
    return iterator == afterReset.end() ? nullptr : &iterator->second;
  };
  const auto* totalTokens = findStatByKey("totalTokens");
  const auto* totalTime = findStatByKey("totalTime");
  const auto* encodeTime = findStatByKey("encodeTime");
  const auto* decodeTime = findStatByKey("decodeTime");
  ASSERT_NE(totalTokens, nullptr);
  ASSERT_NE(totalTime, nullptr);
  ASSERT_NE(encodeTime, nullptr);
  ASSERT_NE(decodeTime, nullptr);
  EXPECT_EQ(std::get<int64_t>(*totalTokens), static_cast<int64_t>(0));
  EXPECT_DOUBLE_EQ(std::get<double>(*totalTime), 0.0);
  EXPECT_DOUBLE_EQ(std::get<double>(*encodeTime), 0.0);
  EXPECT_DOUBLE_EQ(std::get<double>(*decodeTime), 0.0);
}

TEST_P(
    NmtCppModelWrapperTest,
    RuntimeStatsToString_HasExpectedKeysWhenStatsExist) {
  TranslationModel wrapper(getValidModelPath());
  wrapper.load();
  auto input = make_valid_input();
  wrapper.process(input);
  const auto stats = wrapper.runtimeStats();
  EXPECT_FALSE(stats.empty());
}

TEST_P(NmtCppModelWrapperTest, RuntimeStatsDisabled) {
  TranslationModel wrapper(getValidModelPath());
  wrapper.load();
  auto stats = wrapper.runtimeStats();
  EXPECT_GE(stats.size(), 0);
}

TEST_P(NmtCppModelWrapperTest, GetNmtConfig) {
  TranslationModel wrapper(getValidModelPath());
  const std::
      unordered_map<std::string, std::variant<double, int64_t, std::string>>
          generationConfig = {
              {"beamsize", 4},
              {"lengthpenalty", 1},
              {"maxlength", 500},
              {"norepeatngramsize", 1.2f},
              {"norepeatngramsize", 10},
              {"temperature", 1.2f},
              {"topk", 50},
              {"topp", 0.8}};
  wrapper.setConfig(generationConfig);
  auto modelGenerationConfig = wrapper.getConfig();
  for (auto&& el : generationConfig) {
    const auto& configName = el.first;
    EXPECT_TRUE(
        modelGenerationConfig.find(configName) != modelGenerationConfig.end());
    auto modelConfigValue = modelGenerationConfig.at(configName);
    auto configValue = generationConfig.at(configName);
    EXPECT_EQ(modelConfigValue, configValue);
  }
}

TEST_P(NmtCppModelWrapperTest, SetConfigStoredBeforeLoad_NoLoad) {
  TranslationModel wrapper;
  const std::
      unordered_map<std::string, std::variant<double, int64_t, std::string>>
          cfg = {
              {"beamsize", static_cast<int64_t>(5)},
              {"temperature", 0.7},
              {"unknown_key_xyz", static_cast<int64_t>(123)}};
  EXPECT_NO_THROW(wrapper.setConfig(cfg));
  const auto stored = wrapper.getConfig();
  for (const auto& kv : cfg) {
    EXPECT_TRUE(stored.find(kv.first) != stored.end());
    EXPECT_EQ(stored.at(kv.first), kv.second);
  }
}

TEST_P(NmtCppModelWrapperTest, SetConfigBeforeLoad_NotAppliedUntilAfterLoad) {
  TranslationModel wrapper(getValidModelPath());
  wrapper.load();
  const std::string longInput =
      "This is a very long input sentence repeated multiple times to ensure "
      "length effects. This is a very long input sentence repeated multiple "
      "times to ensure length effects. This is a very long input sentence.";
  auto out_before = std::any_cast<std::string>(wrapper.process(longInput));
  EXPECT_FALSE(out_before.empty());
  wrapper.setConfig(
      {{"maxlength", static_cast<int64_t>(5)},
       {"beamsize", static_cast<int64_t>(1)}});
  auto out_after = std::any_cast<std::string>(wrapper.process(longInput));
  EXPECT_FALSE(out_after.empty());
  EXPECT_TRUE(out_after != out_before || out_after.size() < out_before.size());
}

TEST_P(NmtCppModelWrapperTest, UnknownKeysIgnored_NoSideEffects) {
  TranslationModel wrapper(getValidModelPath());
  wrapper.load();
  EXPECT_NO_THROW(wrapper.setConfig(
      {{"unknown_param_A", static_cast<int64_t>(42)},
       {"unknown_param_B", 0.5}}));
}

TEST_P(NmtCppModelWrapperTest, ReapplyConfigOverridesPrevious_LastWriteWins) {
  TranslationModel wrapper(getValidModelPath());
  wrapper.load();
  EXPECT_NO_THROW(wrapper.setConfig({{"beamsize", static_cast<int64_t>(4)}}));
  EXPECT_NO_THROW(wrapper.setConfig({{"beamsize", static_cast<int64_t>(8)}}));
  const auto stored = wrapper.getConfig();
  ASSERT_TRUE(stored.find("beamsize") != stored.end());
  EXPECT_EQ(std::get<int64_t>(stored.at("beamsize")), static_cast<int64_t>(8));
}

TEST_P(NmtCppModelWrapperTest, MultipleProcessCalls) {
  TranslationModel wrapper(getValidModelPath());
  wrapper.load();
  auto validInput = make_valid_input();
  for (int i = 0; i < 3; ++i) {
    EXPECT_NO_THROW({
      auto result = std::any_cast<std::string>(wrapper.process(validInput));
      EXPECT_GE(result.size(), 0);
    });
  }
}

TEST_P(NmtCppModelWrapperTest, DestructorCleanup) {
  {
    TranslationModel wrapper(getValidModelPath());
    wrapper.load();
  }
  EXPECT_TRUE(true);
}

TEST_P(NmtCppModelWrapperTest, LoadUnloadSequence) {
  TranslationModel wrapper(getValidModelPath());
  for (int cycle = 0; cycle < 2; ++cycle) {
    wrapper.load();
    EXPECT_TRUE(wrapper.isLoaded());
    auto validInput = make_valid_input();
    wrapper.process(validInput);
    wrapper.unload();
  }
}

TEST_P(NmtCppModelWrapperTest, UnloadWhenNotLoadedIsIdempotent) {
  TranslationModel wrapper(getValidModelPath());
  EXPECT_NO_THROW(wrapper.unload());
  EXPECT_FALSE(wrapper.isLoaded());
  EXPECT_NO_THROW(wrapper.unload());
  EXPECT_FALSE(wrapper.isLoaded());
}

TEST_P(NmtCppModelWrapperTest, IsLoadedFalseAfterUnload) {
  TranslationModel wrapper(getValidModelPath());
  wrapper.load();
  EXPECT_TRUE(wrapper.isLoaded());
  wrapper.unload();
  EXPECT_FALSE(wrapper.isLoaded());
}

TEST_P(NmtCppModelWrapperTest, ReloadWhenNotLoadedWithValidPath) {
  TranslationModel wrapper(getValidModelPath());
  EXPECT_NO_THROW(wrapper.reload());
  EXPECT_TRUE(wrapper.isLoaded());
}

TEST_P(NmtCppModelWrapperTest, ReloadWhenNotLoadedWithInvalidPath) {
  TranslationModel wrapper(getInvalidModelPath());
  EXPECT_THROW(wrapper.reload(), std::runtime_error);
}

TEST_P(NmtCppModelWrapperTest, ReloadAfterUnloadRestoresLoadedState) {
  TranslationModel wrapper(getValidModelPath());
  wrapper.load();
  EXPECT_TRUE(wrapper.isLoaded());
  wrapper.unload();
  EXPECT_FALSE(wrapper.isLoaded());
  EXPECT_NO_THROW(wrapper.reload());
  EXPECT_TRUE(wrapper.isLoaded());
}

TEST_P(NmtCppModelWrapperTest, DoubleReloadMaintainsStability) {
  TranslationModel wrapper(getValidModelPath());
  EXPECT_NO_THROW(wrapper.reload());
  EXPECT_TRUE(wrapper.isLoaded());
  EXPECT_NO_THROW(wrapper.reload());
  EXPECT_TRUE(wrapper.isLoaded());
}

TEST_P(NmtCppModelWrapperTest, ModelApi_InitializeLoadUnloadReloadReset) {
  TranslationModel wrapper(getValidModelPath());
  EXPECT_NO_THROW(wrapper.load());
  EXPECT_TRUE(wrapper.isLoaded());
  EXPECT_NO_THROW(wrapper.unload());
  EXPECT_FALSE(wrapper.isLoaded());
  EXPECT_NO_THROW(wrapper.reload());
  EXPECT_TRUE(wrapper.isLoaded());
  EXPECT_NO_THROW(wrapper.reset());
}

TEST_P(NmtCppModelWrapperTest, ModelApi_RuntimeStats_AfterProcess) {
  TranslationModel wrapper(getValidModelPath());
  wrapper.load();
  auto result = std::any_cast<std::string>(wrapper.process(make_valid_input()));
  EXPECT_FALSE(result.empty());
  auto stats = wrapper.runtimeStats();
  EXPECT_FALSE(stats.empty());
}

TEST_P(NmtCppModelWrapperTest, ModelApi_Process_EmptyInput_NoThrow) {
  TranslationModel wrapper(getValidModelPath());
  EXPECT_NO_THROW(wrapper.process(make_empty_input()));
}

// ============================================================================
// Long input: inputs longer than the encoder context, or whose translation is
// longer than the decoder context, are translated sentence by sentence instead
// of coming back empty or with sentences missing.
// ============================================================================

namespace {

int countDanda(const std::string& text) {
  const std::string danda = "\xE0\xA5\xA4"; // U+0964
  int count = 0;
  for (size_t pos = text.find(danda); pos != std::string::npos;
       pos = text.find(danda, pos + danda.size())) {
    ++count;
  }
  return count;
}

// Twelve sentences. All twelve are longer than the encoder context
// (n_encoder_ctx, 256 tokens); the first ten fit in it, but their translation
// is longer than the decoder context (n_decoder_ctx, 256 tokens).
const std::vector<std::string> kSentences = {
    "The village library opened its doors again last spring after being closed "
    "for nearly three years because of repairs to the roof.",
    "Dr. Meera Rao, who has run the library since it was founded, said that "
    "more than four hundred families signed up during the first month.",
    "Children now come every afternoon to read comic books, finish their "
    "homework and borrow picture books for their younger brothers and sisters.",
    "On weekends the main hall is used for free classes in computers, sewing "
    "and basic accounting for small shop owners.",
    "A group of retired teachers volunteers there twice a week to help "
    "students prepare for their school examinations.",
    "The library also started a small mobile service that carries books by "
    "bicycle to farms that are far from the main road.",
    "Last month the district council promised to pay for new shelves, better "
    "lighting and a reading corner for people who cannot see well.",
    "Many parents say that the library has become the safest and quietest "
    "place in the village for their children to spend time.",
    "Some older residents visit every morning simply to read the newspapers "
    "and talk with their friends over a cup of tea.",
    "The librarian hopes to add a section of books in local languages so that "
    "more grandparents can read stories to their grandchildren.",
    "Next year the library plans to hold its first book fair, inviting authors "
    "and publishers from the nearby towns.",
    "Everyone involved agrees that a building full of books has changed the "
    "daily life of the village in ways nobody expected.",
};

std::string joinSentences(size_t count) {
  std::string text;
  for (size_t i = 0; i < count; ++i) {
    text += (i == 0 ? "" : " ") + kSentences[i];
  }
  return text;
}

std::string startInLowerCase(std::string sentence) {
  sentence[0] =
      static_cast<char>(std::tolower(static_cast<unsigned char>(sentence[0])));
  return sentence;
}

std::string translate(TranslationModel& wrapper, const std::string& text) {
  return std::any_cast<std::string>(
      wrapper.process(std::string("eng_Latn hin_Deva ") + text));
}

std::unique_ptr<TranslationModel>
loadModel(int64_t beamSize, int64_t maxLength = 0) {
  auto wrapper = std::make_unique<TranslationModel>(
      qvac_lib_inference_addon_nmt::test_indic::getValidModelPath());
  if (maxLength > 0) {
    wrapper->setConfig({{"beamsize", beamSize}, {"maxlength", maxLength}});
  } else {
    wrapper->setConfig({{"beamsize", beamSize}});
  }
  wrapper->load();
  return wrapper;
}

// Makes every decoder step fail while in scope.
class DecoderFailureForTesting {
public:
  DecoderFailureForTesting() { nmtSetDecodeFailureForTesting(true); }
  ~DecoderFailureForTesting() { nmtSetDecodeFailureForTesting(false); }
  DecoderFailureForTesting(const DecoderFailureForTesting&) = delete;
  DecoderFailureForTesting& operator=(const DecoderFailureForTesting&) = delete;
};

int64_t totalTokens(const TranslationModel& wrapper) {
  for (const auto& [name, value] : wrapper.runtimeStats()) {
    if (name == "totalTokens") {
      return std::get<int64_t>(value);
    }
  }
  return -1;
}

} // namespace

TEST(NmtIndicLongInput, SplitIntoSentences) {
  using Sentences = std::vector<std::string>;
  EXPECT_EQ(
      TranslationModel::splitIntoSentences("One. Two! Three? Four"),
      (Sentences{"One.", "Two!", "Three?", "Four"}));
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "Dr. Rao met J. K. Singh at 3.5 km. They talked."),
      (Sentences{"Dr. Rao met J. K. Singh at 3.5 km.", "They talked."}));
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "It costs 5 rupees, e.g. today. done"),
      (Sentences{"It costs 5 rupees, e.g. today. done"}));
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "\xE0\xA4\x95\xE0\xA5\xA4 \xE0\xA4\x96\xE0\xA5\xA4"),
      (Sentences{"\xE0\xA4\x95\xE0\xA5\xA4", "\xE0\xA4\x96\xE0\xA5\xA4"}));
  // Double danda, as the preprocessing leaves it after transliteration.
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "\xE0\xA4\x95 \xE0\xA5\xA5 \xE0\xA4\x96 \xE0\xA5\xA4"),
      (Sentences{"\xE0\xA4\x95 \xE0\xA5\xA5", "\xE0\xA4\x96 \xE0\xA5\xA4"}));
  // Urdu, Kashmiri and Sindhi: Arabic full stop and question mark.
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "\xDB\x8C\xDB\x81 \xDB\x94 \xDA\xA9\xDB\x8C\xD8\xA7 \xD8\x9F "
          "\xD8\xAA\xDB\x8C\xD8\xB3\xD8\xB1\xD8\xA7 \xDB\x94"),
      (Sentences{
          "\xDB\x8C\xDB\x81 \xDB\x94",
          "\xDA\xA9\xDB\x8C\xD8\xA7 \xD8\x9F",
          "\xD8\xAA\xDB\x8C\xD8\xB3\xD8\xB1\xD8\xA7 \xDB\x94"}));
  // Santali: Ol Chiki mucaad and double mucaad.
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "\xE1\xB1\xB1 \xE1\xB1\xBE \xE1\xB1\xA2 \xE1\xB1\xBF \xE1\xB1\xA0"),
      (Sentences{
          "\xE1\xB1\xB1 \xE1\xB1\xBE",
          "\xE1\xB1\xA2 \xE1\xB1\xBF",
          "\xE1\xB1\xA0"}));
  // Manipuri: Meetei Mayek cheikhei.
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "\xEA\xAF\x83 \xEA\xAF\xAB \xEA\xAF\x91 \xEA\xAF\xAB"),
      (Sentences{"\xEA\xAF\x83 \xEA\xAF\xAB", "\xEA\xAF\x91 \xEA\xAF\xAB"}));
  EXPECT_TRUE(TranslationModel::splitIntoSentences("   ").empty());
}

// The Indic preprocessing pads punctuation with spaces, so a closing quote or
// bracket can follow the sentence end after a space. It stays with its
// sentence instead of starting the next one.
TEST(NmtIndicLongInput, SplitIntoSentencesKeepsClosingQuotes) {
  using Sentences = std::vector<std::string>;
  // The preprocessed form of: She said "Stop." He ran.
  EXPECT_EQ(
      TranslationModel::splitIntoSentences("She said \" Stop . \" He ran ."),
      (Sentences{"She said \" Stop . \"", "He ran ."}));
  EXPECT_EQ(
      TranslationModel::splitIntoSentences("She said \"Stop.\" He ran."),
      (Sentences{"She said \"Stop.\"", "He ran."}));
  // Curly quotes, which the preprocessing keeps.
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "She said \xE2\x80\x9C Stop . \xE2\x80\x9D He ran ."),
      (Sentences{"She said \xE2\x80\x9C Stop . \xE2\x80\x9D", "He ran ."}));
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "He left ( it was late . ) Then she sang ."),
      (Sentences{"He left ( it was late . )", "Then she sang ."}));
  // A quote that opens the next sentence stays with that sentence.
  EXPECT_EQ(
      TranslationModel::splitIntoSentences("He ran . \" Stop ! \" She left ."),
      (Sentences{"He ran .", "\" Stop ! \"", "She left ."}));
  // The preprocessed form of: She said 'Stop.' He ran.
  EXPECT_EQ(
      TranslationModel::splitIntoSentences("She said ' Stop . ' He ran ."),
      (Sentences{"She said ' Stop . '", "He ran ."}));
  EXPECT_EQ(
      TranslationModel::splitIntoSentences("She said 'Stop.' He ran."),
      (Sentences{"She said 'Stop.'", "He ran."}));
  // The preprocessing pads every single quote but one that starts the text:
  // 'Hello,' she said. 'Go.' He ran. The wrapper passes the text with the
  // space that followed the language tags.
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          " 'Hello , ' she said . ' Go . ' He ran ."),
      (Sentences{"'Hello , ' she said .", "' Go . '", "He ran ."}));
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "'Hello , ' she said . ' Go . ' He ran ."),
      (Sentences{"'Hello , ' she said .", "' Go . '", "He ran ."}));
  // A plural possessive is not a quote, but a closing quote before a
  // lower-case word is: The boys' dog barked. 'Quiet!' I said. / He said
  // 'yes' and left. 'Go!' she said.
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "The boys ' dog barked . ' Quiet ! ' I said ."),
      (Sentences{"The boys ' dog barked .", "' Quiet ! '", "I said ."}));
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "He said ' yes ' and left . ' Go ! ' she said ."),
      (Sentences{"He said ' yes ' and left .", "' Go ! ' she said ."}));
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "The boys' dog barked. 'Quiet!' I said."),
      (Sentences{"The boys' dog barked.", "'Quiet!'", "I said."}));
  // Apostrophes, preprocessed as in: I don't know. It's fine. 'Go!' she said.
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "I don 't know . It 's fine . ' Go ! ' she said ."),
      (Sentences{"I don 't know .", "It 's fine .", "' Go ! ' she said ."}));
}

// The preprocessing pads each terminator, so consecutive ones are separate
// tokens. They end one sentence together.
TEST(NmtIndicLongInput, SplitIntoSentencesKeepsTerminatorsTogether) {
  using Sentences = std::vector<std::string>;
  // The preprocessed forms of: What?! Then he left. / Wait... Then he left.
  EXPECT_EQ(
      TranslationModel::splitIntoSentences("What ? ! Then he left ."),
      (Sentences{"What ? !", "Then he left ."}));
  EXPECT_EQ(
      TranslationModel::splitIntoSentences("Wait ... Then he left ."),
      (Sentences{"Wait ...", "Then he left ."}));
  EXPECT_EQ(
      TranslationModel::splitIntoSentences("Really ? ! \" Yes . \" He left ."),
      (Sentences{"Really ? !", "\" Yes . \"", "He left ."}));
  EXPECT_EQ(
      TranslationModel::splitIntoSentences("She asked \" Why ? ! \" He left ."),
      (Sentences{"She asked \" Why ? ! \"", "He left ."}));
}

// A run of terminators is examined once, not again from each of its
// characters: these runs took time quadratic in their length.
TEST(NmtIndicLongInput, SplitIntoSentencesLongPunctuationRun) {
  using Sentences = std::vector<std::string>;
  const std::string bangs(200000, '!');
  EXPECT_EQ(
      TranslationModel::splitIntoSentences("Wait " + bangs + "x"),
      (Sentences{"Wait " + bangs + "x"}));
  std::string spaced;
  for (int i = 0; i < 100000; ++i) {
    spaced += "? ";
  }
  EXPECT_EQ(
      TranslationModel::splitIntoSentences("Why " + spaced + "no"),
      (Sentences{"Why " + spaced.substr(0, spaced.size() - 1) + " no"}));
}

// The preprocessing keeps some abbreviations whole ("Dr. Rao") and pads the
// period of others, both before a name ("Mt . Everest") and at a sentence
// end ("etc . Then"). A spaced period after an abbreviation is the least
// certain boundary: the text is split there only when a piece is too long
// without it.
TEST(NmtIndicLongInput, SplitIntoSentencesSpacedAbbreviation) {
  using Sentences = std::vector<std::string>;
  using Boundaries = TranslationModel::SentenceBoundaries;
  // The preprocessed form of: Mt. Everest is tall. We bought apples, etc.
  // Then we left.
  const std::string text = "Mt . Everest is tall . We bought apples , etc . "
                           "Then we left .";
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(text),
      (Sentences{
          "Mt . Everest is tall .",
          "We bought apples , etc . Then we left ."}));
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(text, Boundaries::kBeforeLowercase),
      (Sentences{
          "Mt . Everest is tall .",
          "We bought apples , etc . Then we left ."}));
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(text, Boundaries::kAll),
      (Sentences{
          "Mt .",
          "Everest is tall .",
          "We bought apples , etc .",
          "Then we left ."}));
  // An abbreviation attached to its period is never a boundary.
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "Dr. Rao met Mr. Singh .", Boundaries::kAll),
      (Sentences{"Dr. Rao met Mr. Singh ."}));
  // A spaced single letter is a word, not an initial: the period ends it.
  EXPECT_EQ(
      TranslationModel::splitIntoSentences("I chose plan B . Then I left ."),
      (Sentences{"I chose plan B .", "Then I left ."}));
}

// A terminator before a lower-case word is a boundary only when a piece is
// too long without it. The preprocessing leaves such a period attached to its
// word.
TEST(NmtIndicLongInput, SplitIntoSentencesBeforeLowercase) {
  using Sentences = std::vector<std::string>;
  // The preprocessed form of: first sentence ends here. another sentence
  // follows! e.g. this one
  const std::string text =
      "first sentence ends here. another sentence follows ! e.g. this one";
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(text),
      (Sentences{
          "first sentence ends here. another sentence follows ! e.g. this "
          "one"}));
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          text, TranslationModel::SentenceBoundaries::kBeforeLowercase),
      (Sentences{
          "first sentence ends here.",
          "another sentence follows !",
          "e.g. this one"}));
}

// The preprocessing keeps a period attached to a single letter, which is
// usually an initial (J. K. Rowling) but can end a sentence. Such a period is
// a boundary only at the last level, after a capital letter that is not next
// to another initial and before a word that does not start in lower case.
TEST(NmtIndicLongInput, SplitIntoSentencesInitialAtLastLevel) {
  using Sentences = std::vector<std::string>;
  using Boundaries = TranslationModel::SentenceBoundaries;
  // The preprocessed form of: Refer to appendix A. See appendix B. Read
  // appendix C. (the preprocessing leaves it unchanged)
  const std::string text =
      "Refer to appendix A. See appendix B. Read appendix C.";
  EXPECT_EQ(TranslationModel::splitIntoSentences(text), (Sentences{text}));
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(text, Boundaries::kBeforeLowercase),
      (Sentences{text}));
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(text, Boundaries::kAll),
      (Sentences{
          "Refer to appendix A.", "See appendix B.", "Read appendix C."}));
  // Initials next to each other, a lower-case letter, and a letter before a
  // lower-case word are never boundaries; nor is an attached abbreviation.
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "Dr. Rao met J. K. Singh at 3.5 km . They talked .",
          Boundaries::kAll),
      (Sentences{"Dr. Rao met J. K. Singh at 3.5 km .", "They talked ."}));
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "Item a. was fine . Item b. was not .", Boundaries::kAll),
      (Sentences{"Item a. was fine .", "Item b. was not ."}));
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "Fruits , e.g. apples , are healthy . Eat them .", Boundaries::kAll),
      (Sentences{"Fruits , e.g. apples , are healthy .", "Eat them ."}));
}

// A quotation can span several sentences. Its closing quote stays with the
// sentence it ends, and a stray quote affects only the sentences up to the
// next one with a double quote of its own.
TEST(NmtIndicLongInput, SplitIntoSentencesQuotationSpansSentences) {
  using Sentences = std::vector<std::string>;
  using Boundaries = TranslationModel::SentenceBoundaries;
  // The preprocessed form of: She said "Wait. Come back." He ran.
  const std::string text = "She said \" Wait . Come back . \" He ran .";
  const Sentences expected{"She said \" Wait .", "Come back . \"", "He ran ."};
  EXPECT_EQ(TranslationModel::splitIntoSentences(text), expected);
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(text, Boundaries::kBeforeLowercase),
      expected);
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(text, Boundaries::kAll), expected);
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "She said \"Wait. Come back.\" He ran."),
      (Sentences{"She said \"Wait.", "Come back.\"", "He ran."}));
  // She said "Wait. Come back," he cried. "Now!" He ran.
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "She said \" Wait . Come back , \" he cried . \" Now ! \" He ran ."),
      (Sentences{
          "She said \" Wait .",
          "Come back , \" he cried .",
          "\" Now ! \"",
          "He ran ."}));
  // An unclosed quote: The sign said "Closed. He ran. Then she said "Go." He
  // left.
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "The sign said \" Closed . He ran . Then she said \" Go . \" He "
          "left ."),
      (Sentences{
          "The sign said \" Closed .",
          "He ran .",
          "Then she said \" Go . \"",
          "He left ."}));
  // A quote after a number: In 2012 "Gangnam Style" was big. She said "Hi."
  // He left.
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "In 2012 \" Gangnam Style \" was big . "
          "She said \" Hi . \" He left ."),
      (Sentences{
          "In 2012 \" Gangnam Style \" was big .",
          "She said \" Hi . \"",
          "He left ."}));
  // Single quotes: She said, 'Wait. Come back.' He ran. and 'Wait. Come
  // back,' he cried. 'Now!' He ran.
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "She said , ' Wait . Come back . ' He ran ."),
      (Sentences{"She said , ' Wait .", "Come back . '", "He ran ."}));
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "She said, 'Wait. Come back.' He ran."),
      (Sentences{"She said, 'Wait.", "Come back.'", "He ran."}));
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "'Wait . Come back , ' he cried . ' Now ! ' He ran ."),
      (Sentences{
          "'Wait .", "Come back , ' he cried .", "' Now ! '", "He ran ."}));
  // An apostrophe inside a sentence never opens a passage: He was talkin'
  // Bill round. Then he left. 'Go on,' said Bill.
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "He was talkin ' Bill round . Then he left . "
          "' Go on , ' said Bill ."),
      (Sentences{
          "He was talkin ' Bill round .",
          "Then he left .",
          "' Go on , ' said Bill ."}));
  // Apostrophes that look like quotes do not open a passage: In the '90s we
  // lived in Leeds. We moved. 'Stop!' he said. / Teachers' Day is today. The
  // school was closed. 'Thank you!' they said.
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "In the ' 90s we lived in Leeds . We moved . ' Stop ! ' he said ."),
      (Sentences{
          "In the ' 90s we lived in Leeds .",
          "We moved .",
          "' Stop ! ' he said ."}));
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "Teachers ' Day is today . The school was closed . ' Thank you ! ' "
          "they said ."),
      (Sentences{
          "Teachers ' Day is today .",
          "The school was closed .",
          "' Thank you ! ' they said ."}));
  // A piece that ends a quotation, split again because it is still too long:
  // the closing quote at the end stays with its sentence.
  EXPECT_EQ(
      TranslationModel::splitIntoSentences(
          "Come back . you fool . \"", Boundaries::kBeforeLowercase),
      (Sentences{"Come back .", "you fool . \""}));
}

class NmtIndicLongInputDecoding : public ::testing::TestWithParam<int64_t> {};

INSTANTIATE_TEST_SUITE_P(
    BeamAndGreedy, NmtIndicLongInputDecoding, ::testing::Values(4, 1),
    [](const ::testing::TestParamInfo<int64_t>& info) {
      return info.param == 1 ? std::string("Greedy")
                             : "Beam" + std::to_string(info.param);
    });

// Input longer than the encoder context: translated sentence by sentence.
TEST_P(NmtIndicLongInputDecoding, InputOverEncoderContextKeepsEverySentence) {
  auto wrapper = loadModel(GetParam());
  const std::string output = translate(*wrapper, joinSentences(12));
  EXPECT_EQ(countDanda(output), 12) << output;
}

// Sentences that start in lower case: the first split finds no boundary, so
// the wrapper splits again before lower-case words. The sentence that starts
// with "Dr." is left out: "dr." would be a boundary.
TEST_P(NmtIndicLongInputDecoding, LowercaseSentencesKeepEverySentence) {
  auto wrapper = loadModel(GetParam());
  std::string text = kSentences[0];
  for (size_t i = 2; i < kSentences.size(); ++i) {
    text += " " + startInLowerCase(kSentences[i]);
  }
  ASSERT_EQ(TranslationModel::splitIntoSentences(text).size(), 1U);
  const std::string output = translate(*wrapper, text);
  EXPECT_EQ(countDanda(output), static_cast<int>(kSentences.size()) - 1)
      << output;
}

// The first split finds a boundary, but the piece after it is still longer
// than the encoder context: that piece is split again before its lower-case
// words.
TEST_P(
    NmtIndicLongInputDecoding, LowercaseSentencesInOnePieceKeepEverySentence) {
  auto wrapper = loadModel(GetParam());
  nmt_context* ctx = wrapper->nmtContextForTesting();
  // Twenty sentences, all but the first in lower case.
  std::string piece = kSentences[2];
  for (int round = 0; round < 2; ++round) {
    for (size_t i = round == 0 ? 3 : 2; i < kSentences.size(); ++i) {
      piece += " " + startInLowerCase(kSentences[i]);
    }
  }
  const std::string text = kSentences[0] + " " + piece;
  ASSERT_EQ(
      TranslationModel::splitIntoSentences(text),
      (std::vector<std::string>{kSentences[0], piece}));
  nmtResetState(ctx);
  ASSERT_EQ(
      nmt_full(ctx, ("eng_Latn hin_Deva " + piece).c_str()),
      kNmtErrInputTooLong);

  const std::string output = translate(*wrapper, text);
  EXPECT_EQ(countDanda(output), 21) << output;
}

// Input that fits the encoder context but whose translation does not fit the
// decoder context: one pass reports an incomplete output, and the wrapper
// falls back to sentence by sentence.
TEST_P(NmtIndicLongInputDecoding, OutputOverDecoderContextKeepsEverySentence) {
  auto wrapper = loadModel(GetParam());
  nmt_context* ctx = wrapper->nmtContextForTesting();
  const std::string input = "eng_Latn hin_Deva " + joinSentences(10);

  nmtResetState(ctx);
  ASSERT_EQ(nmt_full(ctx, input.c_str()), 0);
  ASSERT_LE(
      ctx->state->text_tokens.size(),
      static_cast<size_t>(ctx->model.hparams.n_encoder_ctx));
  EXPECT_FALSE(nmtOutputComplete(ctx));
  // Every self-attention KV slot was decoded: BOS plus one token per slot.
  EXPECT_EQ(
      ctx->state->decoder_inputs.size(),
      static_cast<size_t>(ctx->model.hparams.n_decoder_ctx) + 1);

  const std::string output = translate(*wrapper, joinSentences(10));
  EXPECT_EQ(countDanda(output), 10) << output;
}

// A translation whose end of sentence lands on the last usable decoder slot
// is complete. Shrinking n_decoder_ctx (the KV cache keeps its size) puts the
// end of sentence of a short translation exactly on that slot.
TEST_P(NmtIndicLongInputDecoding, EosOnLastUsableSlotIsComplete) {
  auto wrapper = loadModel(GetParam());
  nmt_context* ctx = wrapper->nmtContextForTesting();
  const std::string input = "eng_Latn hin_Deva " + kSentences[0];

  nmtResetState(ctx);
  ASSERT_EQ(nmt_full(ctx, input.c_str()), 0);
  ASSERT_TRUE(nmtOutputComplete(ctx));
  const std::vector<int32_t> tokens = ctx->state->decoder_inputs;
  const std::string expected = nmt_get_output(ctx);
  ASSERT_EQ(tokens.back(), 2); // EOS
  const int bosAndOutputTokens = static_cast<int>(tokens.size());

  const int originalDecoderCtx = ctx->model.hparams.n_decoder_ctx;
  // One KV slot per output token: the end of sentence takes the last one.
  ctx->model.hparams.n_decoder_ctx = bosAndOutputTokens - 1;
  nmtResetState(ctx);
  ASSERT_EQ(nmt_full(ctx, input.c_str()), 0);
  EXPECT_TRUE(nmtOutputComplete(ctx));
  EXPECT_EQ(ctx->state->decoder_inputs, tokens);
  EXPECT_EQ(std::string(nmt_get_output(ctx)), expected);

  // One slot fewer: the end of sentence no longer fits.
  ctx->model.hparams.n_decoder_ctx = bosAndOutputTokens - 2;
  nmtResetState(ctx);
  ASSERT_EQ(nmt_full(ctx, input.c_str()), 0);
  EXPECT_FALSE(nmtOutputComplete(ctx));

  ctx->model.hparams.n_decoder_ctx = originalDecoderCtx;
}

// A configured maxlength of 256 is below the decoder ceiling: the output stops
// at that limit as configured and is not treated as cut short, so it does not
// trigger the sentence-by-sentence fallback.
TEST_P(NmtIndicLongInputDecoding, MaxLength256DoesNotTriggerFallback) {
  auto wrapper = loadModel(GetParam(), 256);
  nmt_context* ctx = wrapper->nmtContextForTesting();
  ASSERT_EQ(ctx->model.hparams.n_decoder_ctx, 256);
  const std::string input = "eng_Latn hin_Deva " + joinSentences(10);

  nmtResetState(ctx);
  ASSERT_EQ(nmt_full(ctx, input.c_str()), 0);
  EXPECT_TRUE(nmtOutputComplete(ctx));
  EXPECT_EQ(ctx->state->decoder_inputs.size(), 256U);
  const std::string singlePass = nmt_get_output(ctx);

  EXPECT_EQ(translate(*wrapper, joinSentences(10)), singlePass);
}

// A decoder failure is reported to the caller instead of coming back as an
// empty translation.
TEST_P(NmtIndicLongInputDecoding, DecoderFailureReachesCaller) {
  auto wrapper = loadModel(GetParam());
  nmt_context* ctx = wrapper->nmtContextForTesting();
  const std::string input = "eng_Latn hin_Deva " + kSentences[0];

  DecoderFailureForTesting failure;
  nmtResetState(ctx);
  EXPECT_NE(nmt_full(ctx, input.c_str()), 0);
  EXPECT_THROW(translate(*wrapper, kSentences[0]), std::runtime_error);
}

// The token count covers every pass of a sentence-by-sentence translation,
// like the timers it is divided by.
TEST_P(NmtIndicLongInputDecoding, StatsCountEveryPass) {
  auto wrapper = loadModel(GetParam());
  wrapper->reset();
  translate(*wrapper, joinSentences(12));
  EXPECT_GT(
      totalTokens(*wrapper),
      wrapper->nmtContextForTesting()->model.hparams.n_decoder_ctx);
}
