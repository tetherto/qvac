#include <any>
#include <cstdint>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <random>
#include <string>
#include <system_error>
#include <vector>

#include <gtest/gtest.h>
#include <mtmd/mtmd.h>

#include "inference-addon-cpp/Errors.hpp"
#include "model-interface/cohere/CohereTranscribeConfig.hpp"
#include "model-interface/cohere/CohereTranscribeModel.hpp"

using qvac::asrggml::cohere::CohereTranscribeConfig;
using qvac::asrggml::cohere::CohereTranscribeModel;
using qvac::asrggml::cohere::CohereTranscribeRequest;

namespace {

constexpr char MODEL_ENV[] = "QVAC_TEST_COHERE_TRANSCRIBE_GGUF";
constexpr char ENCODER_ENV[] = "QVAC_TEST_COHERE_TRANSCRIBE_ENCODER";
constexpr char AUDIO_ENV[] = "QVAC_TEST_COHERE_TRANSCRIBE_AUDIO";
constexpr char GPU_ENV[] = "QVAC_TEST_COHERE_TRANSCRIBE_GPU";
constexpr float INT16_SCALE = 32768.0f;

class StubDir {
public:
  StubDir()
      : path_(
            std::filesystem::temp_directory_path() /
            ("qvac-asr-ggml-cohere-tests-" +
             std::to_string(std::random_device{}()))) {
    std::filesystem::create_directories(path_);
  }
  ~StubDir() {
    std::error_code ignored;
    std::filesystem::remove_all(path_, ignored);
  }
  StubDir(const StubDir&) = delete;
  StubDir& operator=(const StubDir&) = delete;

  std::string file(const std::string& name) const {
    const auto path = path_ / name;
    std::ofstream(path, std::ios::binary) << "stub";
    return path.string();
  }

private:
  std::filesystem::path path_;
};

CohereTranscribeConfig stubConfig() {
  static const StubDir dir;
  CohereTranscribeConfig cfg;
  cfg.modelPath = dir.file("decoder.gguf");
  cfg.encoderPath = dir.file("encoder.gguf");
  return cfg;
}

std::string envOrEmpty(const char* name) {
  const char* value = std::getenv(name);
  return value ? value : "";
}

std::vector<float> readRawPcm(const std::string& path) {
  std::ifstream in(path, std::ios::binary);
  std::vector<float> samples;
  int16_t sample = 0;
  while (in.read(reinterpret_cast<char*>(&sample), sizeof(sample)))
    samples.push_back(static_cast<float>(sample) / INT16_SCALE);
  return samples;
}

} // namespace

TEST(CohereTranscribeValidate, BothFilesAreRequired) {
  EXPECT_NO_THROW(CohereTranscribeModel{stubConfig()});

  auto noModel = stubConfig();
  noModel.modelPath.clear();
  EXPECT_THROW(CohereTranscribeModel{noModel}, qvac_errors::StatusError);

  auto noEncoder = stubConfig();
  noEncoder.encoderPath.clear();
  EXPECT_THROW(CohereTranscribeModel{noEncoder}, qvac_errors::StatusError);

  auto missingEncoder = stubConfig();
  missingEncoder.encoderPath = "/nonexistent/mmproj.gguf";
  EXPECT_THROW(CohereTranscribeModel{missingEncoder}, qvac_errors::StatusError);
}

TEST(CohereTranscribeValidate, NegativeThreadsRejected) {
  auto cfg = stubConfig();
  cfg.maxThreads = -1;
  EXPECT_THROW(CohereTranscribeModel{cfg}, qvac_errors::StatusError);
}

TEST(CohereTranscribeValidate, OnlyTrainedLanguagesAccepted) {
  for (const auto* language : {"auto", "en", "ar", "zh"})
    EXPECT_NO_THROW(CohereTranscribeModel::validateRequest({language, false}))
        << language;
  // The vocabulary has tokens for these, but the model was not trained on them.
  for (const auto* language : {"ru", "hi", "EN", ""})
    EXPECT_THROW(
        CohereTranscribeModel::validateRequest({language, false}),
        qvac_errors::StatusError)
        << language;
}

TEST(CohereTranscribePrompt, SelectsLanguageAndMode) {
  const std::string head = std::string(mtmd_default_marker()) +
                           "<|startofcontext|><|startoftranscript|><|pnc|>";
  EXPECT_EQ(
      CohereTranscribeModel::buildPrompt({}), head + "<|verbatim|><|unklang|>");
  EXPECT_EQ(
      CohereTranscribeModel::buildPrompt({"de", true}),
      head + "<|clean|><|de|>");
}

TEST(CohereTranscribeTranscripts, ChunksShareOutTheDuration) {
  const auto transcripts = CohereTranscribeModel::toTranscripts(
      {{" First. ", 300}, {"  ", 100}, {"Last.", 100}}, 40.0);
  ASSERT_EQ(transcripts.size(), 2u);
  EXPECT_EQ(transcripts[0].text, "First.");
  EXPECT_FLOAT_EQ(transcripts[0].start, 0.0f);
  EXPECT_FLOAT_EQ(transcripts[0].end, 24.0f);
  // The silent chunk is dropped but still takes up its time.
  EXPECT_EQ(transcripts[1].text, "Last.");
  EXPECT_FLOAT_EQ(transcripts[1].start, 32.0f);
  EXPECT_FLOAT_EQ(transcripts[1].end, 40.0f);
}

TEST(CohereTranscribeTranscripts, NoChunksGiveNoSegments) {
  EXPECT_TRUE(CohereTranscribeModel::toTranscripts({}, 1.0).empty());
}

TEST(CohereTranscribeLoad, InvalidModelRejected) {
  CohereTranscribeModel model(stubConfig());
  EXPECT_THROW(model.load(), qvac_errors::StatusError);
  EXPECT_FALSE(model.isLoaded());
}

TEST(CohereTranscribeLoad, UnavailableExplicitBackendRejected) {
  auto cfg = stubConfig();
  cfg.backend = "NoSuchDevice0";
  CohereTranscribeModel model(cfg);
  EXPECT_THROW(model.load(), qvac_errors::StatusError);
}

TEST(CohereTranscribeProcess, UnloadedModelRejected) {
  CohereTranscribeModel model(stubConfig());
  CohereTranscribeModel::AnyInput input;
  input.samples.assign(16000, 0.0f);
  EXPECT_THROW(model.process(std::any(input)), qvac_errors::StatusError);
}

TEST(CohereTranscribeProcess, CancelBeforeStartStopsOnlyThatJob) {
  CohereTranscribeModel model(stubConfig());
  const auto failure = [&](const CohereTranscribeModel::AnyInput& input) {
    try {
      model.process(std::any(input));
    } catch (const std::exception& e) {
      return std::string(e.what());
    }
    return std::string();
  };
  const auto submitted = model.makeInput({0.0f}, {});
  model.cancel();
  EXPECT_NE(failure(submitted).find("cancelled"), std::string::npos);
  // The next job gets past the cancel check, to the missing engine.
  EXPECT_NE(
      failure(model.makeInput({0.0f}, {})).find("not loaded"),
      std::string::npos);
}

TEST(CohereTranscribeReal, TranscribesARecording) {
  CohereTranscribeConfig cfg;
  cfg.modelPath = envOrEmpty(MODEL_ENV);
  cfg.encoderPath = envOrEmpty(ENCODER_ENV);
  const auto audioPath = envOrEmpty(AUDIO_ENV);
  if (cfg.modelPath.empty() || cfg.encoderPath.empty() || audioPath.empty())
    GTEST_SKIP() << "set " << MODEL_ENV << ", " << ENCODER_ENV << " and "
                 << AUDIO_ENV;
  cfg.useGPU = envOrEmpty(GPU_ENV) == "1";

  CohereTranscribeModel model(cfg);
  model.load();
  CohereTranscribeModel::AnyInput input;
  input.samples = readRawPcm(audioPath);
  // The second run must not see anything the first one left in the context.
  const auto first = std::any_cast<CohereTranscribeModel::Output>(
      model.process(std::any(input)));
  const auto second = std::any_cast<CohereTranscribeModel::Output>(
      model.process(std::any(input)));
  ASSERT_FALSE(first.empty());
  ASSERT_EQ(first.size(), second.size());
  for (size_t i = 0; i < first.size(); ++i) {
    EXPECT_FALSE(first[i].text.empty());
    EXPECT_LT(first[i].start, first[i].end);
    EXPECT_EQ(first[i].text, second[i].text);
  }

  // Shorter than two feature frames: nothing to transcribe, not an error.
  input.samples.assign(100, 0.0f);
  EXPECT_TRUE(
      std::any_cast<CohereTranscribeModel::Output>(
          model.process(std::any(input)))
          .empty());
}
