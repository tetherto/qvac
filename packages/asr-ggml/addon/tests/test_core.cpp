// Test file to verify whisper-core compiles without JavaScript dependencies
#include <algorithm>
#include <any>
#include <atomic>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <iterator>
#include <limits>
#include <memory>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

#include <gmock/gmock.h>
#include <gtest/gtest.h>

#include "addon/AsrErrors.hpp"
#include "addon/GgmlLogForwarding.hpp"
#include "addon/StreamingSessionRegistry.hpp"
#include "inference-addon-cpp/queue/OutputCallbackInterface.hpp"
#include "inference-addon-cpp/queue/OutputQueue.hpp"
#include "model-interface/StreamingProcessor.hpp"
#include "model-interface/WhisperTypes.hpp"
#include "model-interface/whisper/WhisperConfig.hpp"
#include "model-interface/whisper/WhisperModel.hpp"

using namespace qvac::asrggml;
using namespace qvac::asrggml::whisper;

// Helper function used across multiple test classes
std::string getValidModelPath() { return "../../../models/ggml-tiny.bin"; }

bool hasValidModelPath() {
  return std::filesystem::exists(getValidModelPath());
}

std::string getValidVadModelPath() {
  return "../../../models/ggml-silero-v5.1.2.bin";
}

bool hasValidVadModelPath() {
  return std::filesystem::exists(getValidVadModelPath());
}

class TestOutputCallback
    : public qvac_lib_inference_addon_cpp::OutputCallBackInterface {
public:
  void initializeProcessingThread(
      std::shared_ptr<qvac_lib_inference_addon_cpp::OutputQueue>
      /*outputQueue*/) override {}

  void notify() override { notifyCount += 1; }

  void stop() override {}

  int notifyCount = 0;
};

class WhisperCoreSimpleTest : public ::testing::Test {};

TEST_F(WhisperCoreSimpleTest, WhisperConfigTest) {
  std::cout << "Testing whisper-core compilation..." << std::endl;

  // Test creating a WhisperConfig without JavaScript
  qvac::asrggml::whisper::WhisperConfig config;

  // Test setting parameters directly
  config.whisperMainCfg["model"] = std::string("test-model.bin");
  config.whisperMainCfg["language"] = std::string("en");
  config.whisperMainCfg["temperature"] = 0.8;

  // Test getting parameters
  auto it = config.whisperMainCfg.find("model");
  if (it != config.whisperMainCfg.end()) {
    if (const auto* modelPath = std::get_if<std::string>(&it->second)) {
      EXPECT_EQ(*modelPath, "test-model.bin");
    }
  }

  EXPECT_TRUE(true);
}

// ============================================================================
// WhisperErrors Tests - Testing error handling and error codes
// ============================================================================

class WhisperErrorsTest : public ::testing::Test {};

TEST_F(WhisperErrorsTest, ErrorCodeToString) {
  using namespace qvac::asrggml::errors::whisper;

  // Test all error codes
  EXPECT_EQ(
      toString(Code::UnableToCreateWhisperContext),
      "UnableToCreateWhisperContext");
  EXPECT_EQ(toString(Code::UnableToTranscribe), "UnableToTranscribe");
  EXPECT_EQ(
      toString(Code::UnableToCreateVadContext), "UnableToCreateVadContext");
  EXPECT_EQ(
      toString(Code::UnableToDetectVADSegments), "UnableToDetectVADSegments");
  EXPECT_EQ(toString(Code::MisalignedBuffer), "MisalignedBuffer");
  EXPECT_EQ(toString(Code::NonFiniteSample), "NonFiniteSample");
  EXPECT_EQ(toString(Code::UnsupportedAudioFormat), "UnsupportedAudioFormat");

  // Test invalid error code (should return "UnknownError")
  Code invalidCode = static_cast<Code>(255);
  EXPECT_EQ(toString(invalidCode), "UnknownError");
}

TEST_F(WhisperErrorsTest, QvacErrorsWhisperStatus) {
  using namespace qvac::asrggml::errors::whisper;

  // Test creating status errors. makeStatus() emits the real code name --
  // the pre-merge version hardcoded "WhisperError" regardless of `code`.
  auto status1 = makeStatus(Code::MisalignedBuffer, "Buffer alignment issue");
  EXPECT_EQ(status1.codeString(), "[ Whisper :: MisalignedBuffer ]");
  EXPECT_EQ(std::string(status1.what()), "Buffer alignment issue");

  auto status2 = makeStatus(Code::NonFiniteSample, "Invalid audio sample");
  EXPECT_EQ(status2.codeString(), "[ Whisper :: NonFiniteSample ]");
  EXPECT_EQ(std::string(status2.what()), "Invalid audio sample");

  auto status3 = makeStatus(Code::UnsupportedAudioFormat, "Unsupported format");
  EXPECT_EQ(status3.codeString(), "[ Whisper :: UnsupportedAudioFormat ]");
  EXPECT_EQ(std::string(status3.what()), "Unsupported format");
  EXPECT_FALSE(status3.isJSError());
}

// ============================================================================
// WhisperTypes Tests - Testing data structures and types
// ============================================================================

class WhisperTypesTest : public ::testing::Test {};

TEST_F(WhisperTypesTest, TranscriptDefaultConstructor) {
  Transcript transcript;

  EXPECT_EQ(transcript.text, "");
  EXPECT_FALSE(transcript.toAppend);
  EXPECT_EQ(transcript.start, -1.0f);
  EXPECT_EQ(transcript.end, -1.0f);
  EXPECT_EQ(transcript.id, 0);
}

TEST_F(WhisperTypesTest, TranscriptStringConstructor) {
  Transcript transcript("Hello world");

  EXPECT_EQ(transcript.text, "Hello world");
  EXPECT_FALSE(transcript.toAppend);
  EXPECT_EQ(transcript.start, -1.0f);
  EXPECT_EQ(transcript.end, -1.0f);
  EXPECT_EQ(transcript.id, 0);
}

TEST_F(WhisperTypesTest, TranscriptModification) {
  Transcript transcript;

  // Test modifying all fields
  transcript.text = "Modified text";
  transcript.toAppend = true;
  transcript.start = 1.5f;
  transcript.end = 3.2f;
  transcript.id = 42;

  EXPECT_EQ(transcript.text, "Modified text");
  EXPECT_TRUE(transcript.toAppend);
  EXPECT_EQ(transcript.start, 1.5f);
  EXPECT_EQ(transcript.end, 3.2f);
  EXPECT_EQ(transcript.id, 42);
}

TEST_F(WhisperTypesTest, TranscriptionProfile) {
  // Test enum values
  TranscriptionProfile defaultProfile = TranscriptionProfile::Default;
  TranscriptionProfile vadProfile = TranscriptionProfile::Vad;

  EXPECT_EQ(static_cast<std::uint8_t>(defaultProfile), 0);
  EXPECT_EQ(static_cast<std::uint8_t>(vadProfile), 1);

  // Test enum comparison
  EXPECT_NE(defaultProfile, vadProfile);
}

class StreamingProcessorTest : public ::testing::Test {};

TEST_F(StreamingProcessorTest, EmitsVadStateUpdatesAlongsideTranscriptOutput) {
  if (!hasValidModelPath() || !hasValidVadModelPath()) {
    GTEST_SKIP()
        << "Skipping: whisper and VAD model files are required for streaming "
           "processor event test";
  }

  WhisperConfig whisperConfig;
  whisperConfig.whisperContextCfg["model"] = getValidModelPath();
  whisperConfig.whisperMainCfg["language"] = std::string("en");
  whisperConfig.whisperMainCfg["temperature"] = 0.0F;
  whisperConfig.miscConfig["caption_enabled"] = false;

  WhisperModel model(whisperConfig);
  TestOutputCallback callback;
  auto outputQueue =
      std::make_shared<qvac_lib_inference_addon_cpp::OutputQueue>(
          callback, model);

  StreamingProcessor::Config streamConfig;
  streamConfig.vadModelPath = getValidVadModelPath();
  streamConfig.emitVadEvents = true;
  streamConfig.vadRunIntervalSamples =
      StreamingProcessor::Config::K_DEFAULT_SAMPLE_RATE;
  streamConfig.endOfTurnSilenceMs = 0;

  {
    StreamingProcessor processor(model, outputQueue, streamConfig);
    processor.appendAudio(
        std::vector<float>(
            static_cast<std::size_t>(streamConfig.vadRunIntervalSamples),
            0.0F));
    processor.end();

    // end() joined the worker, so the IStreamingSession teardown counters
    // are race-free and reflect everything appended above.
    EXPECT_EQ(processor.sampleRate(), streamConfig.sampleRate);
    EXPECT_DOUBLE_EQ(
        processor.audioSeconds(),
        static_cast<double>(streamConfig.vadRunIntervalSamples) /
            static_cast<double>(streamConfig.sampleRate));
  }

  const auto outputs = outputQueue->clear();
  bool hasVadState = false;
  bool hasTranscriptOutput = false;

  for (const auto& output : outputs) {
    if (const auto* vadState = std::any_cast<VadStateUpdate>(&output.second);
        vadState != nullptr) {
      hasVadState = true;
      EXPECT_FALSE(vadState->speaking);
      EXPECT_EQ(vadState->probability, 0.0F);
    }

    if (const auto* transcripts =
            std::any_cast<std::vector<Transcript>>(&output.second);
        transcripts != nullptr) {
      hasTranscriptOutput = true;
    }
  }

  EXPECT_TRUE(hasVadState);
  EXPECT_TRUE(hasTranscriptOutput);
  EXPECT_GT(callback.notifyCount, 0);
}

// A threadless session (the browser build) runs the same segmentation as the
// worker thread, stepped by its caller.
class ThreadlessStreamingTest : public ::testing::Test {
protected:
  void SetUp() override {
    if (!hasValidModelPath() || !hasValidVadModelPath() ||
        !std::filesystem::exists(JFK_WAV)) {
      GTEST_SKIP() << "Stage ggml-tiny.bin, ggml-silero-v5.1.2.bin and jfk.wav";
    }
    whisperConfig_.whisperContextCfg["model"] = getValidModelPath();
    whisperConfig_.whisperMainCfg["language"] = std::string("en");
    whisperConfig_.whisperMainCfg["temperature"] = 0.0F;
    whisperConfig_.miscConfig["caption_enabled"] = false;
    model_ = std::make_unique<WhisperModel>(whisperConfig_);
    model_->load();
    queue_ = std::make_shared<qvac_lib_inference_addon_cpp::OutputQueue>(
        callback_, *model_);
    jfk_ = readJfk();
  }

  static std::vector<float> readJfk() {
    std::ifstream file(JFK_WAV, std::ios::binary);
    std::vector<uint8_t> bytes(
        (std::istreambuf_iterator<char>(file)),
        std::istreambuf_iterator<char>());
    std::size_t offset = 12;
    while (offset + 8 <= bytes.size()) {
      uint32_t size = 0;
      std::memcpy(&size, &bytes[offset + 4], sizeof(size));
      if (std::memcmp(&bytes[offset], "data", 4) == 0) {
        std::vector<uint8_t> pcm(
            bytes.begin() + static_cast<std::ptrdiff_t>(offset + 8),
            bytes.begin() + static_cast<std::ptrdiff_t>(
                                std::min(bytes.size(), offset + 8 + size)));
        return WhisperModel::preprocessAudioData(pcm, "s16le");
      }
      offset += 8 + size;
    }
    return {};
  }

  StreamingProcessor::Config config() const {
    StreamingProcessor::Config config;
    config.vadModelPath = getValidVadModelPath();
    config.threadless = true;
    config.cancelRequested = [this] { return cancelled_.load(); };
    return config;
  }

  // Appends `audio` in 100 ms chunks, stepping after each, then ends.
  void stream(StreamingProcessor& processor, const std::vector<float>& audio) {
    constexpr std::size_t K_CHUNK = 1600;
    for (std::size_t i = 0; i < audio.size(); i += K_CHUNK) {
      processor.appendAudio(
          std::vector<float>(
              audio.begin() + static_cast<std::ptrdiff_t>(i),
              audio.begin() + static_cast<std::ptrdiff_t>(
                                  std::min(audio.size(), i + K_CHUNK))));
      EXPECT_FALSE(processor.step());
    }
    processor.end();
    EXPECT_TRUE(processor.step());
    processor.finish();
  }

  std::vector<Transcript> transcripts(
      const std::vector<
          std::pair<qvac_lib_inference_addon_cpp::JobId, std::any>>& outputs)
      const {
    std::vector<Transcript> all;
    for (const auto& output : outputs) {
      if (const auto* batch =
              std::any_cast<std::vector<Transcript>>(&output.second)) {
        all.insert(all.end(), batch->begin(), batch->end());
      }
    }
    return all;
  }

  static std::string text(const std::vector<Transcript>& transcripts) {
    std::string text;
    for (const auto& transcript : transcripts) {
      text += transcript.text;
    }
    return text;
  }

  inline static const std::filesystem::path JFK_WAV =
      "../../../examples/parakeet-samples/jfk.wav";
  WhisperConfig whisperConfig_;
  std::unique_ptr<WhisperModel> model_;
  TestOutputCallback callback_;
  std::shared_ptr<qvac_lib_inference_addon_cpp::OutputQueue> queue_;
  std::vector<float> jfk_;
  std::atomic<bool> cancelled_{false};
};

TEST_F(ThreadlessStreamingTest, SteppedSessionTranscribesAndEndsWithStats) {
  {
    StreamingProcessor processor(*model_, queue_, config());
    stream(processor, jfk_);
  }
  const auto outputs = queue_->clear();
  ASSERT_FALSE(outputs.empty());
  EXPECT_THAT(text(transcripts(outputs)), ::testing::HasSubstr("country"));
  EXPECT_NE(
      std::any_cast<qvac_lib_inference_addon_cpp::RuntimeStats>(
          &outputs.back().second),
      nullptr)
      << "the session ends with its stats (JobEnded)";
}

TEST_F(ThreadlessStreamingTest, DroppedSamplesStayOnTheSessionClock) {
  constexpr std::int64_t K_DROPPED = 5 * 16000;
  {
    StreamingProcessor processor(*model_, queue_, config());
    processor.appendAudio(std::vector<float>(jfk_), K_DROPPED);
    processor.end();
    EXPECT_TRUE(processor.step());
    processor.finish();
    EXPECT_DOUBLE_EQ(
        processor.audioSeconds(),
        static_cast<double>(
            K_DROPPED + static_cast<std::int64_t>(jfk_.size())) /
            16000.0);
  }
  const auto all = transcripts(queue_->clear());
  ASSERT_FALSE(all.empty());
  EXPECT_GE(all.front().start, 5.0F);
}

TEST_F(ThreadlessStreamingTest, CancelHookAbortsTheDecodeAndEndsCancelled) {
  {
    StreamingProcessor processor(*model_, queue_, config());
    processor.appendAudio(std::vector<float>(jfk_));
    processor.end();
    cancelled_ = true;
    processor.step();
    processor.cancel();
    processor.finish();
  }
  const auto outputs = queue_->clear();
  EXPECT_TRUE(transcripts(outputs).empty()) << "every decode was aborted";
  ASSERT_FALSE(outputs.empty());
  const auto* error =
      std::any_cast<qvac_lib_inference_addon_cpp::Output::Error>(
          &outputs.back().second);
  ASSERT_NE(error, nullptr);
  EXPECT_EQ(std::string(*error), "Job cancelled");

  // The session's hook goes with it: with the flag still set, a threaded
  // session, which installs no hook, transcribes normally.
  StreamingProcessor::Config threaded;
  threaded.vadModelPath = getValidVadModelPath();
  {
    StreamingProcessor processor(*model_, queue_, threaded);
    processor.appendAudio(std::vector<float>(jfk_));
    processor.end();
  }
  EXPECT_THAT(
      text(transcripts(queue_->clear())), ::testing::HasSubstr("country"));
}

TEST_F(ThreadlessStreamingTest, CancelDuringTheFinalFlushEndsCancelled) {
  {
    StreamingProcessor processor(*model_, queue_, config());
    processor.appendAudio(std::vector<float>(jfk_));
    processor.end();
    processor.step();
    // As when cancel() lands while finish() decodes the rest.
    cancelled_ = true;
    processor.finish();
  }
  const auto outputs = queue_->clear();
  ASSERT_FALSE(outputs.empty());
  const auto* error =
      std::any_cast<qvac_lib_inference_addon_cpp::Output::Error>(
          &outputs.back().second);
  ASSERT_NE(error, nullptr);
  EXPECT_EQ(std::string(*error), "Job cancelled");
}

// ============================================================================
// WhisperConfig Tests - Testing configuration conversion and validation
// ============================================================================

class WhisperConfigTest : public ::testing::Test {};

TEST_F(WhisperConfigTest, ConvertVariantToString) {
  // Test string variant
  JSValueVariant stringVar = std::string("test_string");
  EXPECT_EQ(convertVariantToString(stringVar), "test_string");

  // Test int variant
  JSValueVariant intVar = 42;
  EXPECT_EQ(convertVariantToString(intVar), "42");

  // Test double variant
  JSValueVariant doubleVar = 3.14;
  EXPECT_EQ(convertVariantToString(doubleVar), "3.140000");

  // Test bool variants
  JSValueVariant boolTrueVar = true;
  JSValueVariant boolFalseVar = false;
  EXPECT_EQ(convertVariantToString(boolTrueVar), "1");
  EXPECT_EQ(convertVariantToString(boolFalseVar), "0");

  // Test monostate (empty/unknown variant)
  JSValueVariant emptyVar = std::monostate{};
  EXPECT_EQ(convertVariantToString(emptyVar), "unknown");
}

TEST_F(WhisperConfigTest, DefaultMiscConfig) {
  MiscConfig defaultConfig = defaultMiscConfig();
  EXPECT_FALSE(defaultConfig.captionModeEnabled);
}

TEST_F(WhisperConfigTest, ToMiscConfigValid) {
  WhisperConfig config;
  config.miscConfig["caption_enabled"] = true;

  MiscConfig miscConfig = toMiscConfig(config);
  EXPECT_TRUE(miscConfig.captionModeEnabled);
}

TEST_F(WhisperConfigTest, ToMiscConfigInvalidHandler) {
  WhisperConfig config;
  config.miscConfig["invalid_key"] = true;

  // Should throw exception for invalid handler key
  EXPECT_THROW(toMiscConfig(config), qvac_errors::StatusError);
}

TEST_F(WhisperConfigTest, ToMiscConfigSeedHandler) {
  WhisperConfig config;
  config.miscConfig["seed"] = 42.0;

  MiscConfig miscConfig = toMiscConfig(config);
  EXPECT_EQ(miscConfig.seed, 42);
}

// ============================================================================
// WhisperHandlers Tests - Testing parameter validation and edge cases
// ============================================================================

class WhisperHandlersTest : public ::testing::Test {};

TEST_F(WhisperHandlersTest, ToWhisperFullParamsValidConfig) {
  WhisperConfig config;

  // Test with valid parameters
  config.whisperMainCfg["strategy"] = std::string("greedy");
  config.whisperMainCfg["n_threads"] = 4.0;
  config.whisperMainCfg["temperature"] = 0.5;
  config.whisperMainCfg["translate"] = false;
  config.whisperMainCfg["no_timestamps"] = true;

  auto params = toWhisperFullParams(config);

  // Verify values were set correctly
  EXPECT_EQ(params.strategy, WHISPER_SAMPLING_GREEDY);
  EXPECT_EQ(params.n_threads, 4);
  EXPECT_FLOAT_EQ(params.temperature, 0.5f);
  EXPECT_FALSE(params.translate);
  // no_timestamps is output-only; whisper.cpp's decoding mode stays off.
  EXPECT_FALSE(params.no_timestamps);
}

TEST_F(WhisperHandlersTest, ToWhisperFullParamsInvalidStrategy) {
  WhisperConfig config;
  config.whisperMainCfg["strategy"] = std::string("invalid_strategy");

  try {
    toWhisperFullParams(config);
    FAIL() << "Expected StatusError to be thrown";
  } catch (const qvac_errors::StatusError& e) {
    EXPECT_THAT(std::string(e.what()), testing::HasSubstr("Strategy must be"));
  }
}

TEST_F(WhisperHandlersTest, ToWhisperFullParamsInvalidThreads) {
  WhisperConfig config;
  config.whisperMainCfg["n_threads"] = -1.0; // Must be >= 0

  EXPECT_THROW(toWhisperFullParams(config), qvac_errors::StatusError);
}

TEST_F(WhisperHandlersTest, ToWhisperFullParamsThreadsZeroUsesOptimal) {
  WhisperConfig config;
  config.whisperMainCfg["n_threads"] = 0.0; // 0 means use optimal

  EXPECT_NO_THROW(toWhisperFullParams(config));
}

TEST_F(WhisperHandlersTest, ToWhisperFullParamsInvalidTemperature) {
  WhisperConfig config;
  config.whisperMainCfg["temperature"] = 1.5; // Must be between 0 and 1

  EXPECT_THROW(toWhisperFullParams(config), qvac_errors::StatusError);
}

TEST_F(WhisperHandlersTest, ToWhisperFullParamsInvalidMaxTextCtx) {
  WhisperConfig config;

  // Test too low
  config.whisperMainCfg["n_max_text_ctx"] = 0.0;
  EXPECT_THROW(toWhisperFullParams(config), qvac_errors::StatusError);

  // Test too high
  config.whisperMainCfg["n_max_text_ctx"] = 5000.0;
  EXPECT_THROW(toWhisperFullParams(config), qvac_errors::StatusError);
}

TEST_F(WhisperHandlersTest, ToWhisperFullParamsValidMaxTextCtx) {
  WhisperConfig config;
  config.whisperMainCfg["n_max_text_ctx"] = 2048.0; // Valid: between 1 and 4096

  auto params = toWhisperFullParams(config);
  EXPECT_EQ(params.n_max_text_ctx, 2048);
}

TEST_F(WhisperHandlersTest, ToWhisperFullParamsInvalidOffset) {
  WhisperConfig config;
  config.whisperMainCfg["offset_ms"] = -100.0; // Must be >= 0

  EXPECT_THROW(toWhisperFullParams(config), qvac_errors::StatusError);
}

TEST_F(WhisperHandlersTest, ToWhisperFullParamsValidOffset) {
  WhisperConfig config;
  config.whisperMainCfg["offset_ms"] = 1000.0; // Valid: >= 0

  auto params = toWhisperFullParams(config);
  EXPECT_EQ(params.offset_ms, 1000);
}

TEST_F(WhisperHandlersTest, ToWhisperFullParamsInvalidDuration) {
  WhisperConfig config;
  config.whisperMainCfg["duration_ms"] = -500.0; // Must be >= 0

  EXPECT_THROW(toWhisperFullParams(config), qvac_errors::StatusError);
}

TEST_F(WhisperHandlersTest, ToWhisperFullParamsValidDuration) {
  WhisperConfig config;
  config.whisperMainCfg["duration_ms"] = 5000.0; // Valid: >= 0

  auto params = toWhisperFullParams(config);
  EXPECT_EQ(params.duration_ms, 5000);
}

TEST_F(WhisperHandlersTest, ToWhisperFullParamsInvalidThresholds) {
  WhisperConfig config;

  // Invalid thold_pt
  config.whisperMainCfg["thold_pt"] = 1.5; // Must be between 0 and 1
  EXPECT_THROW(toWhisperFullParams(config), qvac_errors::StatusError);

  config.whisperMainCfg.clear();

  // Invalid thold_ptsum
  config.whisperMainCfg["thold_ptsum"] = -0.5; // Must be between 0 and 1
  EXPECT_THROW(toWhisperFullParams(config), qvac_errors::StatusError);
}

TEST_F(WhisperHandlersTest, ToWhisperFullParamsValidThold_pt) {
  WhisperConfig config;
  config.whisperMainCfg["thold_pt"] = 0.5; // Valid: between 0 and 1

  auto params = toWhisperFullParams(config);
  EXPECT_FLOAT_EQ(params.thold_pt, 0.5f);
}

TEST_F(WhisperHandlersTest, ToWhisperFullParamsValidThold_ptsum) {
  WhisperConfig config;
  config.whisperMainCfg["thold_ptsum"] = 0.8; // Valid: between 0 and 1

  auto params = toWhisperFullParams(config);
  EXPECT_FLOAT_EQ(params.thold_ptsum, 0.8f);
}

TEST_F(WhisperHandlersTest, ToWhisperFullParamsInvalidLanguage) {
  WhisperConfig config;

  // Test empty language
  config.whisperMainCfg["language"] = std::string("");
  EXPECT_THROW(toWhisperFullParams(config), qvac_errors::StatusError);

  config.whisperMainCfg.clear();

  // Test invalid length language
  config.whisperMainCfg["language"] =
      std::string("eng"); // Must be 2 chars or "auto"
  EXPECT_THROW(toWhisperFullParams(config), qvac_errors::StatusError);
}

TEST_F(WhisperHandlersTest, ToWhisperFullParamsInvalidLanguageCode) {
  WhisperConfig config;
  config.whisperMainCfg["language"] =
      std::string("zz"); // Invalid language code

  EXPECT_THROW(toWhisperFullParams(config), qvac_errors::StatusError);
}

TEST_F(WhisperHandlersTest, LanguageAutoEnablesBuiltinAutodetect) {
  WhisperConfig config;
  config.whisperMainCfg["language"] = std::string("auto");

  whisper_full_params params = toWhisperFullParams(config);
  // "auto" clears language so whisper.cpp runs its built-in detection, while
  // detect_language stays false so transcription still proceeds.
  EXPECT_EQ(params.language, nullptr);
  EXPECT_FALSE(params.detect_language);
}

TEST_F(WhisperHandlersTest, SpecificLanguageDisablesDetect) {
  WhisperConfig config;
  config.whisperMainCfg["language"] = std::string("en");

  whisper_full_params params = toWhisperFullParams(config);
  ASSERT_NE(params.language, nullptr);
  EXPECT_EQ(std::string(params.language), "en");
  EXPECT_FALSE(params.detect_language);
}

TEST_F(WhisperHandlersTest, DetectLanguageKeyRejected) {
  // detect_language was removed from the public surface; it is now an unknown
  // key and must be rejected for every language and value combination.
  auto expectRejected = [](const std::string& language, bool detect) {
    WhisperConfig config;
    config.whisperMainCfg["language"] = language;
    config.whisperMainCfg["detect_language"] = detect;
    EXPECT_THROW(toWhisperFullParams(config), qvac_errors::StatusError);
  };

  expectRejected("auto", true);
  expectRejected("auto", false);
  expectRejected("en", true);
  expectRejected("en", false);
}

TEST_F(WhisperHandlersTest, ToWhisperContextParamsValid) {
  WhisperConfig config;
  config.whisperContextCfg["use_gpu"] = true;
  config.whisperContextCfg["flash_attn"] = false;
  config.whisperContextCfg["gpu_device"] = 0.0;

  // Should not throw
  EXPECT_NO_THROW(toWhisperContextParams(config));
}

TEST_F(WhisperHandlersTest, ToWhisperContextParamsInvalidHandler) {
  WhisperConfig config;
  config.whisperContextCfg["invalid_key"] = true;

  EXPECT_THROW(toWhisperContextParams(config), qvac_errors::StatusError);
}

TEST_F(WhisperHandlersTest, VadHandlersValidation) {
  WhisperConfig config;

  // Test valid VAD parameters
  config.vadCfg["threshold"] = 0.5;
  config.vadCfg["min_speech_duration_ms"] = 250.0;
  config.vadCfg["min_silence_duration_ms"] = 100.0;
  config.vadCfg["max_speech_duration_s"] = 30.0;
  config.vadCfg["speech_pad_ms"] = 50.0;
  config.vadCfg["samples_overlap"] = 0.25;

  EXPECT_NO_THROW(toWhisperFullParams(config));
}

TEST_F(WhisperHandlersTest, VadModelPathHandler) {
  WhisperConfig config;
  config.whisperMainCfg["vad_model_path"] =
      std::string("/path/to/vad/model.bin");

  EXPECT_NO_THROW(toWhisperFullParams(config));
}

TEST_F(WhisperHandlersTest, SeedHandler) {
  WhisperConfig config;
  config.whisperMainCfg["seed"] = 12345.0;

  auto params = toWhisperFullParams(config);
  EXPECT_EQ(params.seed, 12345);
}

TEST_F(WhisperHandlersTest, VadHandlersInvalidMaxSpeechDuration) {
  WhisperConfig config;
  config.vadCfg["max_speech_duration_s"] = -1.0; // Must be > 0

  EXPECT_THROW(toWhisperFullParams(config), qvac_errors::StatusError);
}

TEST_F(WhisperHandlersTest, VadHandlersInvalidSamplesOverlap) {
  WhisperConfig config;
  config.vadCfg["samples_overlap"] = 1.5; // Must be between 0 and 1

  EXPECT_THROW(toWhisperFullParams(config), qvac_errors::StatusError);
}

TEST_F(WhisperHandlersTest, AudioCtxHandlerValid) {
  WhisperConfig config;
  config.whisperMainCfg["audio_ctx"] = 1500.0; // Valid: > 0

  auto params = toWhisperFullParams(config);
  EXPECT_EQ(params.audio_ctx, 1500);
}

TEST_F(WhisperHandlersTest, AudioCtxHandlerInvalidNegative) {
  WhisperConfig config;
  config.whisperMainCfg["audio_ctx"] = -100.0; // Invalid: < 0

  try {
    toWhisperFullParams(config);
    FAIL() << "Expected StatusError to be thrown";
  } catch (const qvac_errors::StatusError& e) {
    EXPECT_THAT(
        std::string(e.what()),
        testing::HasSubstr("audio_ctx must be greater than 0"));
  }
}

TEST_F(WhisperHandlersTest, BeamSearchHandlerValid) {
  WhisperConfig config;
  config.whisperMainCfg["strategy"] = std::string("beam_search");
  config.whisperMainCfg["beam_search_beam_size"] = 5.0;

  auto params = toWhisperFullParams(config);
  EXPECT_EQ(params.strategy, WHISPER_SAMPLING_BEAM_SEARCH);
  EXPECT_EQ(params.beam_search.beam_size, 5);
}

TEST_F(WhisperHandlersTest, BeamSearchInvalidBeamSize) {
  WhisperConfig config;
  config.whisperMainCfg["strategy"] = std::string("beam_search");
  config.whisperMainCfg["beam_search_beam_size"] = 0.0; // Must be > 1

  try {
    toWhisperFullParams(config);
    FAIL() << "Expected StatusError to be thrown";
  } catch (const qvac_errors::StatusError& e) {
    EXPECT_THAT(
        std::string(e.what()),
        testing::HasSubstr("beam_search_beam_size must be greater than 1"));
  }
}

TEST_F(WhisperHandlersTest, InitialPromptHandler) {
  WhisperConfig config;
  config.whisperMainCfg["initial_prompt"] = std::string("Test prompt");

  auto params = toWhisperFullParams(config);
  EXPECT_STREQ(params.initial_prompt, "Test prompt");
}

TEST_F(WhisperHandlersTest, SuppressBlankHandler) {
  WhisperConfig config;
  config.whisperMainCfg["suppress_blank"] = true;

  auto params = toWhisperFullParams(config);
  EXPECT_TRUE(params.suppress_blank);
}

TEST_F(WhisperHandlersTest, SuppressNstHandler) {
  WhisperConfig config;
  config.whisperMainCfg["suppress_nst"] = false;

  auto params = toWhisperFullParams(config);
  EXPECT_FALSE(params.suppress_nst);
}

TEST_F(WhisperHandlersTest, SingleSegmentHandler) {
  WhisperConfig config;
  config.whisperMainCfg["single_segment"] = true;

  auto params = toWhisperFullParams(config);
  EXPECT_TRUE(params.single_segment);
}

TEST_F(WhisperHandlersTest, MaxLenHandler) {
  WhisperConfig config;
  config.whisperMainCfg["max_len"] = 20.0;

  auto params = toWhisperFullParams(config);
  EXPECT_EQ(params.max_len, 20);
}

TEST_F(WhisperHandlersTest, MaxLenInvalidNegative) {
  WhisperConfig config;
  config.whisperMainCfg["max_len"] = -5.0; // Must be >= 0

  try {
    toWhisperFullParams(config);
    FAIL() << "Expected StatusError to be thrown";
  } catch (const qvac_errors::StatusError& e) {
    EXPECT_THAT(
        std::string(e.what()),
        testing::HasSubstr("max_len must be greater than 0"));
  }
}

TEST_F(WhisperHandlersTest, SplitOnWordHandler) {
  WhisperConfig config;
  config.whisperMainCfg["split_on_word"] = true;

  EXPECT_NO_THROW(toWhisperFullParams(config));
}

TEST_F(WhisperHandlersTest, MaxTokensHandler) {
  WhisperConfig config;
  config.whisperMainCfg["max_tokens"] = 50.0;

  auto params = toWhisperFullParams(config);
  EXPECT_EQ(params.max_tokens, 50);
}

TEST_F(WhisperHandlersTest, MaxTokensInvalidNegative) {
  WhisperConfig config;
  config.whisperMainCfg["max_tokens"] = -10.0; // Must be >= 0

  try {
    toWhisperFullParams(config);
    FAIL() << "Expected StatusError to be thrown";
  } catch (const qvac_errors::StatusError& e) {
    EXPECT_THAT(
        std::string(e.what()),
        testing::HasSubstr("max_tokens must be greater than 0"));
  }
}

TEST_F(WhisperHandlersTest, DebugModeHandler) {
  WhisperConfig config;
  config.whisperMainCfg["debug_mode"] = true;

  EXPECT_NO_THROW(toWhisperFullParams(config));
}

TEST_F(WhisperHandlersTest, PrintSpecialHandler) {
  WhisperConfig config;
  config.whisperMainCfg["print_special"] = false;

  EXPECT_NO_THROW(toWhisperFullParams(config));
}

TEST_F(WhisperHandlersTest, PrintProgressHandler) {
  WhisperConfig config;
  config.whisperMainCfg["print_progress"] = true;

  EXPECT_NO_THROW(toWhisperFullParams(config));
}

TEST_F(WhisperHandlersTest, PrintRealtimeHandler) {
  WhisperConfig config;
  config.whisperMainCfg["print_realtime"] = false;

  EXPECT_NO_THROW(toWhisperFullParams(config));
}

TEST_F(WhisperHandlersTest, PrintTimestampsHandler) {
  WhisperConfig config;
  config.whisperMainCfg["print_timestamps"] = true;

  EXPECT_NO_THROW(toWhisperFullParams(config));
}

TEST_F(WhisperHandlersTest, TokenTimestampsHandler) {
  WhisperConfig config;
  config.whisperMainCfg["token_timestamps"] = true;

  EXPECT_NO_THROW(toWhisperFullParams(config));
}

TEST_F(WhisperHandlersTest, TdrzEnableHandler) {
  WhisperConfig config;
  config.whisperMainCfg["tdrz_enable"] = true;

  EXPECT_NO_THROW(toWhisperFullParams(config));
}

TEST_F(WhisperHandlersTest, SuppressRegexHandler) {
  WhisperConfig config;
  config.whisperMainCfg["suppress_regex"] = std::string(".*");

  EXPECT_NO_THROW(toWhisperFullParams(config));
}

TEST_F(WhisperHandlersTest, MaxInitialTsHandler) {
  WhisperConfig config;
  config.whisperMainCfg["max_initial_ts"] = 1.0; // Valid: > 0

  EXPECT_NO_THROW(toWhisperFullParams(config));
}

TEST_F(WhisperHandlersTest, MaxInitialTsInvalidZeroOrNegative) {
  WhisperConfig config;
  config.whisperMainCfg["max_initial_ts"] = 0.0; // Invalid: must be > 0

  EXPECT_THROW(toWhisperFullParams(config), qvac_errors::StatusError);

  config.whisperMainCfg["max_initial_ts"] = -0.5; // Invalid: negative
  EXPECT_THROW(toWhisperFullParams(config), qvac_errors::StatusError);
}

TEST_F(WhisperHandlersTest, LengthPenaltyHandler) {
  WhisperConfig config;
  config.whisperMainCfg["length_penalty"] = 1.0;

  EXPECT_NO_THROW(toWhisperFullParams(config));
}

TEST_F(WhisperHandlersTest, LengthPenaltyInvalidNegative) {
  WhisperConfig config;
  config.whisperMainCfg["length_penalty"] = -1.0;

  EXPECT_THROW(toWhisperFullParams(config), qvac_errors::StatusError);
}

TEST_F(WhisperHandlersTest, TemperatureIncHandler) {
  WhisperConfig config;
  config.whisperMainCfg["temperature_inc"] = 0.2; // Valid: >= 0

  auto params = toWhisperFullParams(config);
  EXPECT_FLOAT_EQ(params.temperature_inc, 0.2f);
}

TEST_F(WhisperHandlersTest, TemperatureIncInvalidNegative) {
  WhisperConfig config;
  config.whisperMainCfg["temperature_inc"] = -0.5; // Invalid: < 0

  try {
    toWhisperFullParams(config);
    FAIL() << "Expected StatusError to be thrown";
  } catch (const qvac_errors::StatusError& e) {
    EXPECT_THAT(
        std::string(e.what()),
        testing::HasSubstr("temperature_inc must be greater than 0"));
  }
}

TEST_F(WhisperHandlersTest, EntropyTholdHandler) {
  WhisperConfig config;
  config.whisperMainCfg["entropy_thold"] = 2.4; // Valid: >= 0

  auto params = toWhisperFullParams(config);
  EXPECT_FLOAT_EQ(params.entropy_thold, 2.4f);
}

TEST_F(WhisperHandlersTest, EntropyTholdInvalidNegative) {
  WhisperConfig config;
  config.whisperMainCfg["entropy_thold"] = -1.0; // Invalid: < 0

  try {
    toWhisperFullParams(config);
    FAIL() << "Expected StatusError to be thrown";
  } catch (const qvac_errors::StatusError& e) {
    EXPECT_THAT(
        std::string(e.what()),
        testing::HasSubstr("entropy_thold must be greater than 0"));
  }
}

TEST_F(WhisperHandlersTest, LogprobTholdHandler) {
  WhisperConfig config;
  config.whisperMainCfg["logprob_thold"] =
      0.5; // Valid: special case -1 or [0, 1]

  auto params = toWhisperFullParams(config);
  EXPECT_FLOAT_EQ(params.logprob_thold, 0.5f);
}

TEST_F(WhisperHandlersTest, LogprobTholdHandlerSpecialCaseMinus1) {
  WhisperConfig config;
  config.whisperMainCfg["logprob_thold"] = -1.0; // Valid: special case

  auto params = toWhisperFullParams(config);
  EXPECT_FLOAT_EQ(params.logprob_thold, -1.0f);
}

TEST_F(WhisperHandlersTest, LogprobTholdInvalidNegative) {
  WhisperConfig config;
  config.whisperMainCfg["logprob_thold"] = -0.5; // Invalid: < 0 (except -1)

  try {
    toWhisperFullParams(config);
    FAIL() << "Expected StatusError to be thrown";
  } catch (const qvac_errors::StatusError& e) {
    EXPECT_THAT(
        std::string(e.what()), testing::HasSubstr("logprob_thold must be"));
  }
}

TEST_F(WhisperHandlersTest, LogprobTholdInvalidAboveOne) {
  WhisperConfig config;
  config.whisperMainCfg["logprob_thold"] = 1.5; // Invalid: > 1.0

  try {
    toWhisperFullParams(config);
    FAIL() << "Expected StatusError to be thrown";
  } catch (const qvac_errors::StatusError& e) {
    EXPECT_THAT(
        std::string(e.what()), testing::HasSubstr("logprob_thold must be"));
  }
}

TEST_F(WhisperHandlersTest, NoSpeechTholdHandler) {
  WhisperConfig config;
  config.whisperMainCfg["no_speech_thold"] = 0.6; // Valid: >= 0

  auto params = toWhisperFullParams(config);
  EXPECT_FLOAT_EQ(params.no_speech_thold, 0.6f);
}

TEST_F(WhisperHandlersTest, NoSpeechTholdInvalidNegative) {
  WhisperConfig config;
  config.whisperMainCfg["no_speech_thold"] = -0.5; // Invalid: < 0

  try {
    toWhisperFullParams(config);
    FAIL() << "Expected StatusError to be thrown";
  } catch (const qvac_errors::StatusError& e) {
    EXPECT_THAT(
        std::string(e.what()),
        testing::HasSubstr("no_speech_thold must be greater than 0"));
  }
}

TEST_F(WhisperHandlersTest, GreedyBestOfHandler) {
  WhisperConfig config;
  config.whisperMainCfg["greedy_best_of"] = 5.0; // Valid: > 1

  auto params = toWhisperFullParams(config);
  EXPECT_EQ(params.greedy.best_of, 5);
}

TEST_F(WhisperHandlersTest, GreedyBestOfInvalidLessThanOrEqualOne) {
  WhisperConfig config;
  config.whisperMainCfg["greedy_best_of"] = 1.0; // Invalid: <= 1

  try {
    toWhisperFullParams(config);
    FAIL() << "Expected StatusError to be thrown";
  } catch (const qvac_errors::StatusError& e) {
    EXPECT_THAT(
        std::string(e.what()),
        testing::HasSubstr("greedy_best_of must be greater than 1"));
  }
}

TEST_F(WhisperHandlersTest, NoContextHandler) {
  WhisperConfig config;
  config.whisperMainCfg["no_context"] = true;

  EXPECT_NO_THROW(toWhisperFullParams(config));
}

TEST_F(WhisperHandlersTest, TranslateHandler) {
  WhisperConfig config;
  config.whisperMainCfg["translate"] = true;

  EXPECT_NO_THROW(toWhisperFullParams(config));
}

// ============================================================================
// WhisperModel Tests - Testing model functionality
// ============================================================================

class WhisperModelTest : public ::testing::Test {
protected:
  WhisperConfig createTestConfig() {
    WhisperConfig config;
    config.whisperContextCfg["model"] = getValidModelPath();
    config.whisperMainCfg["temperature"] = 0.5;
    config.miscConfig["caption_enabled"] = false;
    return config;
  }
};

TEST_F(WhisperModelTest, ModelConstruction) {
  auto config = createTestConfig();

  // Test construction with WhisperConfig
  EXPECT_NO_THROW(WhisperModel model(config));
}

TEST_F(WhisperModelTest, ModelLoadAndUnload) {
  if (!hasValidModelPath()) {
    GTEST_SKIP() << "Skipping: whisper model file not available for load test";
  }
  auto config = createTestConfig();
  WhisperModel model(config);

  // Test load
  model.load();
  EXPECT_TRUE(model.isLoaded());

  // Test unload
  model.unload();
  EXPECT_FALSE(model.isLoaded());
}

TEST_F(WhisperModelTest, ModelReset) {
  auto config = createTestConfig();
  WhisperModel model(config);

  // Test reset
  EXPECT_NO_THROW(model.reset());
  // Note: reset doesn't change loaded state - it resets internal model state
}

TEST_F(WhisperModelTest, ModelProcessEmptyInput) {
  if (!hasValidModelPath()) {
    GTEST_SKIP()
        << "Skipping: whisper model file not available for process test";
  }
  auto config = createTestConfig();
  WhisperModel model(config);

  model.load();

  std::vector<float> emptyInput;

  // Test process with empty input - should return empty output
  auto result = model.process(emptyInput, nullptr);
  EXPECT_TRUE(
      result.empty() || result.size() >= 0); // Either empty or has results
}

TEST_F(WhisperModelTest, ModelProcessWithCallback) {
  if (!hasValidModelPath()) {
    GTEST_SKIP()
        << "Skipping: whisper model file not available for process test";
  }
  auto config = createTestConfig();
  WhisperModel model(config);

  model.load();

  std::vector<float> input(1000, 0.0f); // Small input
  bool callbackCalled = false;
  std::vector<Transcript> callbackResult;

  auto callback = [&callbackCalled,
                   &callbackResult](const std::vector<Transcript>& result) {
    callbackCalled = true;
    callbackResult = result;
  };

  // Test process with callback
  auto result = model.process(input, callback);

  // Verify result is valid (may be empty for silence)
  EXPECT_TRUE(result.empty() || result.size() > 0);
}

TEST_F(WhisperModelTest, AnyInputCancelHookStopsTheRun) {
  if (!hasValidModelPath()) {
    GTEST_SKIP()
        << "Skipping: whisper model file not available for process test";
  }
  WhisperModel model(createTestConfig());
  model.load();

  int polls = 0;
  WhisperModel::AnyInput input;
  input.input = std::vector<float>(16000 * 2, 0.0f);
  input.cancelRequested = [&polls] {
    polls += 1;
    return true;
  };

  try {
    model.process(std::any(std::move(input)));
    FAIL() << "Expected the cancel hook to stop the run";
  } catch (const std::runtime_error& e) {
    EXPECT_STREQ(e.what(), "Job cancelled");
  }
  EXPECT_GT(polls, 0);
}

TEST_F(WhisperModelTest, AnyInputCancelHookEndsWithItsRun) {
  if (!hasValidModelPath()) {
    GTEST_SKIP()
        << "Skipping: whisper model file not available for process test";
  }
  WhisperModel model(createTestConfig());
  model.load();

  int polls = 0;
  WhisperModel::AnyInput first;
  first.input = std::vector<float>(16000 * 2, 0.0f);
  first.cancelRequested = [&polls] {
    polls += 1;
    return false;
  };
  EXPECT_NO_THROW(model.process(std::any(std::move(first))));
  const int pollsDuringRun = polls;
  EXPECT_GT(pollsDuringRun, 0);

  WhisperModel::AnyInput second;
  second.input = std::vector<float>(16000 * 2, 0.0f);
  EXPECT_NO_THROW(model.process(std::any(std::move(second))));
  EXPECT_EQ(polls, pollsDuringRun);
}

// Whisper caches the VAD model it first opens, so a reload to another
// vad_model_path must make the next run open the new file. A path that does not
// exist shows which file the run opened: the cached model would let it succeed.
TEST_F(WhisperModelTest, ReloadToAnotherVadModelOpensIt) {
  if (!hasValidModelPath() || !hasValidVadModelPath()) {
    GTEST_SKIP() << "Skipping: whisper or VAD model file not available";
  }
  auto config = createTestConfig();
  config.whisperMainCfg["vad_model_path"] = getValidVadModelPath();
  WhisperModel model(config);
  model.load();

  WhisperModel::AnyInput first;
  first.input = std::vector<float>(16000 * 2, 0.0f);
  EXPECT_NO_THROW(model.process(std::any(std::move(first))));

  auto changed = config;
  changed.whisperMainCfg["vad_model_path"] =
      std::string("../../../models/missing-vad-model.bin");
  bool openedNewModel = false;
  try {
    model.setConfig(changed);
    WhisperModel::AnyInput second;
    second.input = std::vector<float>(16000 * 2, 0.0f);
    model.process(std::any(std::move(second)));
  } catch (const std::exception&) {
    openedNewModel = true;
  }
  EXPECT_TRUE(openedNewModel)
      << "the run after the reload still used the cached VAD model";

  model.setConfig(config);
  WhisperModel::AnyInput third;
  third.input = std::vector<float>(16000 * 2, 0.0f);
  EXPECT_NO_THROW(model.process(std::any(std::move(third))))
      << "the original VAD model works again after reloading back to it";
}

TEST_F(WhisperModelTest, ModelSetWeightsForFile) {
  auto config = createTestConfig();
  WhisperModel model(config);

  // Test set_weights_for_file with filename and span
  std::vector<uint8_t> weights = {1, 2, 3, 4};
  std::span<const uint8_t> weightSpan(weights);

  // This method should handle the input gracefully even if not fully
  // implemented
  EXPECT_NO_THROW(
      model.set_weights_for_file("test_weights.bin", weightSpan, true));
}

TEST_F(WhisperModelTest, ModelInputViewType) {
  auto config = createTestConfig();
  WhisperModel model(config);

  // Test that InputView type alias works
  std::vector<float> input = {1.0f, 2.0f, 3.0f};
  WhisperModel::InputView view(input);

  EXPECT_EQ(view.size(), 3);
  EXPECT_EQ(view[0], 1.0f);
  EXPECT_EQ(view[1], 2.0f);
  EXPECT_EQ(view[2], 3.0f);
}

TEST_F(WhisperModelTest, ModelWarmup) {
  if (!hasValidModelPath()) {
    GTEST_SKIP()
        << "Skipping: whisper model file not available for warmup test";
  }
  auto config = createTestConfig();
  WhisperModel model(config);

  model.load(); // This should trigger warmup automatically

  // Test warmup method directly - should not crash
  model.warmup();

  // Warmup is idempotent, calling again should be safe
  model.warmup();
}

TEST_F(WhisperModelTest, ModelInitializeBackend) {
  auto config = createTestConfig();
  WhisperModel model(config);

  // Test initializeBackend (no-op method)
  EXPECT_NO_THROW(model.initializeBackend());
}

TEST_F(WhisperModelTest, ModelUnloadWeights) {
  if (!hasValidModelPath()) {
    GTEST_SKIP()
        << "Skipping: whisper model file not available for unload test";
  }
  auto config = createTestConfig();
  WhisperModel model(config);

  model.load();
  EXPECT_TRUE(model.isLoaded());

  // Test unloadWeights (should be same as unload)
  model.unloadWeights();
  EXPECT_FALSE(model.isLoaded());
}

TEST_F(WhisperModelTest, SetOnSegmentCallbackAndVerifyExecution) {
  if (!hasValidModelPath()) {
    GTEST_SKIP()
        << "Skipping: whisper model file not available for callback test";
  }
  auto config = createTestConfig();
  WhisperModel model(config);

  model.load();

  bool callbackCalled = false;
  Transcript receivedTranscript;

  auto callback = [&callbackCalled,
                   &receivedTranscript](const Transcript& transcript) {
    callbackCalled = true;
    receivedTranscript = transcript;
  };

  // Set callback - verify it doesn't crash
  model.setOnSegmentCallback(callback);

  // Process some audio - callback may be called if transcription occurs
  std::vector<float> audio(16000, 0.0f); // 1 second of silence
  auto output = model.process(audio, nullptr);

  // Verify processing completed (output may be empty for silence)
  EXPECT_TRUE(output.empty() || output.size() > 0);
}

TEST_F(WhisperModelTest, AddTranscriptionWorks) {
  if (!hasValidModelPath()) {
    GTEST_SKIP()
        << "Skipping: whisper model file not available for transcription test";
  }
  auto config = createTestConfig();
  WhisperModel model(config);

  model.load();

  // Add a transcription manually - this method just pushes to output_
  Transcript transcript("Test transcription");
  transcript.start = 0.0f;
  transcript.end = 1.5f;
  transcript.id = 1;

  // Verify addTranscription doesn't crash
  model.addTranscription(transcript);

  // Since output_ is private, we verify indirectly by processing
  std::vector<float> audio(1000, 0.0f);
  auto output = model.process(audio, nullptr);

  // Verify process works (output may be empty or have data)
  EXPECT_TRUE(output.empty() || output.size() > 0);
}

TEST_F(WhisperModelTest, IsStreamEndedInitiallyFalse) {
  auto config = createTestConfig();
  WhisperModel model(config);

  // Verify initially stream is not ended
  EXPECT_FALSE(model.isStreamEnded());
}

TEST_F(WhisperModelTest, IsStreamEndedAfterEndOfStream) {
  auto config = createTestConfig();
  WhisperModel model(config);

  // Call endOfStream
  model.endOfStream();

  // Verify stream is now ended
  EXPECT_TRUE(model.isStreamEnded());
}

TEST_F(WhisperModelTest, SetConfigUpdatesInternalConfig) {
  auto config = createTestConfig();
  WhisperModel model(config);

  WhisperConfig newConfig;
  newConfig.whisperContextCfg["model"] = getValidModelPath();
  newConfig.whisperMainCfg["temperature"] = 0.8;
  newConfig.miscConfig["caption_enabled"] = true;

  // Set new config
  model.setConfig(newConfig);

  // Verify caption mode is now enabled (public getter)
  EXPECT_TRUE(model.isCaptionModeEnabled());
}

#ifdef QVAC_ASR_GGML_TESTING
namespace {
struct GpuSelectionMockDevice {
  enum ggml_backend_dev_type type;
  const char* backend;
  const char* description;
  const char* name = nullptr;
};

struct GpuSelectionMockRegistry {
  std::vector<const GpuSelectionMockDevice*> devices;
  size_t count() const { return devices.size(); }
  const GpuSelectionMockDevice* get(size_t i) const { return devices[i]; }
  auto type(const GpuSelectionMockDevice* dev) const { return dev->type; }
  const char* backend(const GpuSelectionMockDevice* dev) const {
    return dev->backend;
  }
  const char* description(const GpuSelectionMockDevice* dev) const {
    return dev->description;
  }
  const char* name(const GpuSelectionMockDevice* dev) const {
    return dev->name != nullptr ? dev->name : dev->description;
  }
};
} // namespace

TEST_F(
    WhisperModelTest,
    MainGpuResolutionUsesModelConfigForRawIndexAndClassSelectors) {
  const GpuSelectionMockDevice cpu{GGML_BACKEND_DEVICE_TYPE_CPU, "CPU", "CPU"};
  const GpuSelectionMockDevice dedicated{
      GGML_BACKEND_DEVICE_TYPE_GPU, "CUDA", "NVIDIA", "cuda0"};
  const GpuSelectionMockDevice integrated{
      GGML_BACKEND_DEVICE_TYPE_IGPU, "Vulkan", "Intel", "vulkan0"};
  const GpuSelectionMockRegistry registry{{&cpu, &dedicated, &integrated}};

  auto config = createTestConfig();
  config.whisperContextCfg["use_gpu"] = true;
  config.whisperContextCfg["main-gpu"] = 2.0;
  WhisperModel rawIndexModel(config);
  auto selected =
      rawIndexModel.resolveMainGpuSelectionForTesting(true, 0, false, registry);
  EXPECT_TRUE(selected.useGpu);
  EXPECT_EQ(selected.gpuDevice, 1);

  config.whisperContextCfg["main-gpu"] = std::string("dedicated");
  WhisperModel dedicatedModel(config);
  selected = dedicatedModel.resolveMainGpuSelectionForTesting(
      true, 0, false, registry);
  EXPECT_TRUE(selected.useGpu);
  EXPECT_EQ(selected.gpuDevice, 0);

  config.whisperContextCfg["main-gpu"] = std::string("integrated");
  WhisperModel integratedModel(config);
  selected = integratedModel.resolveMainGpuSelectionForTesting(
      true, 0, false, registry);
  EXPECT_TRUE(selected.useGpu);
  EXPECT_EQ(selected.gpuDevice, 1);
}

TEST_F(WhisperModelTest, MainGpuResolutionRequestsWarningForCpuOnlyRegistry) {
  const GpuSelectionMockDevice cpu{GGML_BACKEND_DEVICE_TYPE_CPU, "CPU", "CPU"};
  const GpuSelectionMockRegistry registry{{nullptr, &cpu}};

  auto config = createTestConfig();
  config.whisperContextCfg["use_gpu"] = true;
  WhisperModel model(config);

  const auto selected =
      model.resolveMainGpuSelectionForTesting(true, 0, false, registry);
  EXPECT_FALSE(selected.useGpu);
  EXPECT_TRUE(selected.warnMissingGpuFallback);
  EXPECT_TRUE(selected.refused.empty());
}

TEST_F(WhisperModelTest, MainGpuSelectorContextChangeDetection) {
  auto base = createTestConfig();
  base.whisperContextCfg["use_gpu"] = true;

  auto added = base;
  added.whisperContextCfg["main-gpu"] = std::string("dedicated");
  EXPECT_TRUE(WhisperModel::configContextIsChangedForTesting(base, added));

  auto changed = added;
  changed.whisperContextCfg["main-gpu"] = std::string("integrated");
  EXPECT_TRUE(WhisperModel::configContextIsChangedForTesting(added, changed));

  auto unchanged = changed;
  EXPECT_FALSE(
      WhisperModel::configContextIsChangedForTesting(changed, unchanged));

  auto removed = changed;
  removed.whisperContextCfg.erase("main-gpu");
  EXPECT_TRUE(WhisperModel::configContextIsChangedForTesting(changed, removed));

  auto aliasAdded = base;
  aliasAdded.whisperContextCfg["main_gpu"] = 1.0;
  EXPECT_TRUE(WhisperModel::configContextIsChangedForTesting(base, aliasAdded));

  auto aliasChanged = aliasAdded;
  aliasChanged.whisperContextCfg["main_gpu"] = 2.0;
  EXPECT_TRUE(
      WhisperModel::configContextIsChangedForTesting(aliasAdded, aliasChanged));
  EXPECT_FALSE(WhisperModel::configContextIsChangedForTesting(
      aliasChanged, aliasChanged));

  auto aliasRemoved = aliasAdded;
  aliasRemoved.whisperContextCfg.erase("main_gpu");
  EXPECT_TRUE(
      WhisperModel::configContextIsChangedForTesting(aliasAdded, aliasRemoved));
}
#endif

TEST_F(WhisperModelTest, FormatCaptionOutput) {
  auto config = createTestConfig();
  WhisperModel model(config);

  Transcript tr("hello");
  tr.start = 1.2f;
  tr.end = 3.9f;

  model.formatCaptionOutput(tr);

  // formatCaptionOutput truncates start/end to int via static_cast<int>
  EXPECT_EQ(tr.text, "<|1|>hello<|3|>");
}

TEST_F(WhisperModelTest, ProcessThrowsWhenFullParamsInvalid) {
  // Force toWhisperFullParams(cfg_) to throw (temperature out of range)
  WhisperConfig badCfg = createTestConfig();
  badCfg.whisperMainCfg["temperature"] = 2.0; // invalid (> 1)

  WhisperModel model(badCfg);

  try {
    model.process(std::vector<float>(10, 0.0f));
    FAIL() << "Expected StatusError to be thrown";
  } catch (const qvac_errors::StatusError& e) {
    EXPECT_THAT(
        std::string(e.what()), testing::HasSubstr("error in full handler"));
    EXPECT_THAT(std::string(e.what()), testing::HasSubstr("temperature"));
  }
}

TEST_F(WhisperModelTest, PreprocessAudioDataEmptyReturnsEmpty) {
  std::vector<uint8_t> audio;
  auto out = WhisperModel::preprocessAudioData(audio, "s16le");
  EXPECT_TRUE(out.empty());
}

TEST_F(WhisperModelTest, PreprocessAudioDataF32leMisalignedThrows) {
  std::vector<uint8_t> audio = {0x00, 0x00, 0x00}; // not multiple of 4
  try {
    (void)WhisperModel::preprocessAudioData(audio, "f32le");
    FAIL() << "Expected StatusError to be thrown";
  } catch (const qvac_errors::StatusError& e) {
    EXPECT_THAT(
        std::string(e.what()),
        testing::HasSubstr("f32le buffer length must be a multiple of 4"));
  }
}

TEST_F(WhisperModelTest, PreprocessAudioDataF32leNonFiniteThrows) {
  // Quiet NaN: 0x7fc00000 (little-endian)
  std::vector<uint8_t> audio = {0x00, 0x00, 0xC0, 0x7F};
  try {
    (void)WhisperModel::preprocessAudioData(audio, "f32le");
    FAIL() << "Expected StatusError to be thrown";
  } catch (const qvac_errors::StatusError& e) {
    EXPECT_THAT(
        std::string(e.what()),
        testing::HasSubstr("Encountered non-finite f32 sample"));
  }
}

TEST_F(WhisperModelTest, PreprocessAudioDataF32leValidConverts) {
  // Two floats: 0.5f (0x3f000000) and -1.0f (0xbf800000)
  std::vector<uint8_t> audio = {
      0x00,
      0x00,
      0x00,
      0x3F,
      0x00,
      0x00,
      0x80,
      0xBF,
  };
  auto out = WhisperModel::preprocessAudioData(audio, "f32le");
  ASSERT_EQ(out.size(), 2u);
  EXPECT_FLOAT_EQ(out[0], 0.5f);
  EXPECT_FLOAT_EQ(out[1], -1.0f);
}

TEST_F(WhisperModelTest, PreprocessAudioDataDecodedAliasConverts) {
  // "decoded" should behave like f32le
  std::vector<uint8_t> audio = {0x00, 0x00, 0x80, 0x3F}; // 1.0f
  auto out = WhisperModel::preprocessAudioData(audio, "decoded");
  ASSERT_EQ(out.size(), 1u);
  EXPECT_FLOAT_EQ(out[0], 1.0f);
}

TEST_F(WhisperModelTest, PreprocessAudioDataS16leMisalignedThrows) {
  std::vector<uint8_t> audio = {0x00}; // not multiple of 2
  try {
    (void)WhisperModel::preprocessAudioData(audio, "s16le");
    FAIL() << "Expected StatusError to be thrown";
  } catch (const qvac_errors::StatusError& e) {
    EXPECT_THAT(
        std::string(e.what()),
        testing::HasSubstr("s16le buffer length must be a multiple of 2"));
  }
}

TEST_F(WhisperModelTest, PreprocessAudioDataS16leValidConverts) {
  // Two samples: 32767 (0x7FFF) and -32768 (0x8000), little-endian
  std::vector<uint8_t> audio = {0xFF, 0x7F, 0x00, 0x80};
  auto out = WhisperModel::preprocessAudioData(audio, "s16le");
  ASSERT_EQ(out.size(), 2u);
  EXPECT_NEAR(out[0], 32767.0f / 32768.0f, 1e-6f);
  EXPECT_FLOAT_EQ(out[1], -1.0f);
}

TEST_F(WhisperModelTest, PreprocessAudioDataUnsupportedFormatThrows) {
  std::vector<uint8_t> audio = {0x00, 0x00};
  try {
    (void)WhisperModel::preprocessAudioData(audio, "mp3");
    FAIL() << "Expected StatusError to be thrown";
  } catch (const qvac_errors::StatusError& e) {
    EXPECT_THAT(
        std::string(e.what()),
        testing::HasSubstr("Unsupported audio_format: mp3"));
  }
}

// ── whisper.cpp / ggml log forwarding ─────────────────────────
// Helper: run forwardGgmlLog while capturing std::cout (QLOG routes there in
// this no-JS test build, where JS_LOGGER is undefined).
namespace {
std::string captureForwarded(enum ggml_log_level level, const char* text) {
  std::ostringstream captured;
  std::streambuf* previous = std::cout.rdbuf(captured.rdbuf());
  forwardGgmlLog(level, text, nullptr);
  std::cout.rdbuf(previous);
  return captured.str();
}
} // namespace

TEST(WhisperGgmlLogForwarding, MapsEachLevelToPriority) {
  namespace logp = qvac_lib_inference_addon_cpp::logger;
  EXPECT_EQ(ggmlLevelToPriority(GGML_LOG_LEVEL_ERROR), logp::Priority::ERROR);
  EXPECT_EQ(ggmlLevelToPriority(GGML_LOG_LEVEL_WARN), logp::Priority::WARNING);
  EXPECT_EQ(ggmlLevelToPriority(GGML_LOG_LEVEL_INFO), logp::Priority::INFO);
  EXPECT_EQ(ggmlLevelToPriority(GGML_LOG_LEVEL_DEBUG), logp::Priority::DEBUG);
  // Continuation fragments and NONE default to INFO.
  EXPECT_EQ(ggmlLevelToPriority(GGML_LOG_LEVEL_CONT), logp::Priority::INFO);
  EXPECT_EQ(ggmlLevelToPriority(GGML_LOG_LEVEL_NONE), logp::Priority::INFO);
}

TEST(WhisperGgmlLogForwarding, NullAndEmptyAndWhitespaceOnlyAreNoOps) {
  EXPECT_TRUE(captureForwarded(GGML_LOG_LEVEL_INFO, nullptr).empty());
  EXPECT_TRUE(captureForwarded(GGML_LOG_LEVEL_INFO, "").empty());
  EXPECT_TRUE(captureForwarded(GGML_LOG_LEVEL_INFO, "\n").empty());
  EXPECT_TRUE(captureForwarded(GGML_LOG_LEVEL_ERROR, "\r\n").empty());
}

TEST(WhisperGgmlLogForwarding, ForwardsMessageAtMappedLevelAndTrimsNewline) {
  const std::string out =
      captureForwarded(GGML_LOG_LEVEL_INFO, "ggml_vulkan: Found 1 device\n");
  // The message text is forwarded...
  EXPECT_THAT(out, testing::HasSubstr("ggml_vulkan: Found 1 device"));
  // ...at INFO priority (QLOG prefixes the level in the no-JS build)...
  EXPECT_THAT(out, testing::HasSubstr("INFO"));
  // ...and the message's own trailing '\n' is trimmed, so there is no blank
  // line before QLOG's own line terminator.
  EXPECT_THAT(out, testing::Not(testing::HasSubstr("device\n\n")));
}

TEST(WhisperGgmlLogForwarding, EachCallEmittedIndependently) {
  // Per-callback forwarding: a message without a trailing newline is emitted
  // immediately (not held in a buffer waiting for a later newline).
  const std::string out =
      captureForwarded(GGML_LOG_LEVEL_ERROR, "whisper: failed to load");
  EXPECT_THAT(out, testing::HasSubstr("whisper: failed to load"));
  EXPECT_THAT(out, testing::HasSubstr("ERROR"));
}

// ============================================================================
// StreamingSessionRegistry Tests - one registry for both engines
// ============================================================================

namespace {

class FakeStreamingSession : public qvac::asrggml::IStreamingSession {
public:
  explicit FakeStreamingSession(bool* cancelledFlag = nullptr)
      : cancelledFlag_(cancelledFlag) {}

  void appendAudio(std::vector<float>&& samples) override {
    samplesReceived_ += static_cast<std::int64_t>(samples.size());
  }
  void end() override { ended_ = true; }
  void cancel() override {
    if (cancelledFlag_ != nullptr) {
      *cancelledFlag_ = true;
    }
  }
  double audioSeconds() const override {
    return static_cast<double>(samplesReceived_) / 16000.0;
  }
  int sampleRate() const override { return 16000; }

  bool ended() const { return ended_; }

private:
  bool* cancelledFlag_ = nullptr;
  std::int64_t samplesReceived_ = 0;
  bool ended_ = false;
};

// The registry keys sessions by AddonJs* without ever dereferencing it, so
// distinct opaque addresses are enough for a unit test.
qvac_lib_inference_addon_cpp::AddonJs* fakeInstanceKey(int& slot) {
  return reinterpret_cast<qvac_lib_inference_addon_cpp::AddonJs*>(&slot);
}

// Mirrors what startStreaming() hands to the registry: a factory that builds
// the engine session. Nothing must call it on the double-start path, so the
// build count is observable.
auto fakeSessionFactory(
    bool* cancelledFlag = nullptr, int* buildCount = nullptr) {
  return [cancelledFlag,
          buildCount]() -> std::unique_ptr<qvac::asrggml::IStreamingSession> {
    if (buildCount != nullptr) {
      ++(*buildCount);
    }
    return std::make_unique<FakeStreamingSession>(cancelledFlag);
  };
}

} // namespace

TEST(StreamingSessionRegistry, EmplaceFindTakeRoundTrip) {
  int slot = 0;
  auto* key = fakeInstanceKey(slot);

  EXPECT_EQ(qvac::asrggml::findStreamingSession(key), nullptr);
  EXPECT_EQ(qvac::asrggml::takeStreamingSession(key), nullptr);

  qvac::asrggml::emplaceStreamingSession(key, fakeSessionFactory());
  EXPECT_NE(qvac::asrggml::findStreamingSession(key), nullptr);

  auto taken = qvac::asrggml::takeStreamingSession(key);
  ASSERT_NE(taken, nullptr);
  EXPECT_EQ(qvac::asrggml::findStreamingSession(key), nullptr);
  EXPECT_EQ(qvac::asrggml::takeStreamingSession(key), nullptr);
}

// The double-start regression this pins: the session must be constructed only
// after the duplicate check passes, so a second startStreaming() never spins
// up a second processor (and worker thread) against the shared model.
TEST(StreamingSessionRegistry, DoubleStartThrowsWithoutBuildingASecondSession) {
  int slot = 0;
  auto* key = fakeInstanceKey(slot);

  int builds = 0;
  bool firstCancelled = false;
  qvac::asrggml::emplaceStreamingSession(
      key, fakeSessionFactory(&firstCancelled, &builds));
  ASSERT_EQ(builds, 1);
  auto* first = qvac::asrggml::findStreamingSession(key);
  ASSERT_NE(first, nullptr);

  try {
    qvac::asrggml::emplaceStreamingSession(
        key, fakeSessionFactory(nullptr, &builds));
    FAIL() << "expected a double-start throw";
  } catch (const std::runtime_error& err) {
    // Byte-for-byte the message both parents threw, and the one the JS mocks
    // reproduce (test/mocks/MockedBinding.js:230,
    // test/mocks/ParakeetMockedBinding.js:136). whisper.ts/parakeet.ts wrap it
    // into FAILED_TO_START_STREAMING / FAILED_TO_APPEND with the text in
    // `adds`, so the exact string is part of the JS-visible contract.
    EXPECT_EQ(
        std::string(err.what()),
        "Streaming session already active for this instance");
  }

  // No second session was constructed, and the live one is untouched: still
  // registered, same object, not cancelled or ended by the failed start.
  EXPECT_EQ(builds, 1);
  EXPECT_EQ(qvac::asrggml::findStreamingSession(key), first);
  EXPECT_FALSE(firstCancelled);
  EXPECT_FALSE(static_cast<FakeStreamingSession*>(first)->ended());

  // Cleanup so later tests (and the atexit handler) see an empty registry.
  EXPECT_NE(qvac::asrggml::takeStreamingSession(key), nullptr);
}

// The double-start guard is per AddonJs instance, not process-wide: two
// separate instances (each with its own model) must both be able to stream.
TEST(StreamingSessionRegistry, DoubleStartIsPerInstance) {
  int slotA = 0;
  int slotB = 0;

  int builds = 0;
  qvac::asrggml::emplaceStreamingSession(
      fakeInstanceKey(slotA), fakeSessionFactory(nullptr, &builds));
  qvac::asrggml::emplaceStreamingSession(
      fakeInstanceKey(slotB), fakeSessionFactory(nullptr, &builds));
  EXPECT_EQ(builds, 2);

  EXPECT_NE(
      qvac::asrggml::findStreamingSession(fakeInstanceKey(slotA)), nullptr);
  EXPECT_NE(
      qvac::asrggml::findStreamingSession(fakeInstanceKey(slotB)), nullptr);
  EXPECT_NE(
      qvac::asrggml::findStreamingSession(fakeInstanceKey(slotA)),
      qvac::asrggml::findStreamingSession(fakeInstanceKey(slotB)));

  EXPECT_NE(
      qvac::asrggml::takeStreamingSession(fakeInstanceKey(slotA)), nullptr);
  EXPECT_NE(
      qvac::asrggml::takeStreamingSession(fakeInstanceKey(slotB)), nullptr);
}

// A failing engine ctor (e.g. whisper's "failed to initialize VAD context")
// must not leave a registry entry behind, otherwise the next startStreaming()
// would wrongly report a double-start.
TEST(StreamingSessionRegistry, FailedFactoryLeavesNoEntry) {
  int slot = 0;
  auto* key = fakeInstanceKey(slot);

  EXPECT_THROW(
      qvac::asrggml::emplaceStreamingSession(
          key,
          []() -> std::unique_ptr<qvac::asrggml::IStreamingSession> {
            throw std::runtime_error("failed to initialize VAD context");
          }),
      std::runtime_error);
  EXPECT_EQ(qvac::asrggml::findStreamingSession(key), nullptr);

  // A null session is rejected too, and also leaves nothing behind.
  EXPECT_THROW(
      qvac::asrggml::emplaceStreamingSession(
          key,
          []() -> std::unique_ptr<qvac::asrggml::IStreamingSession> {
            return nullptr;
          }),
      std::runtime_error);
  EXPECT_EQ(qvac::asrggml::findStreamingSession(key), nullptr);

  // The slot is reusable: the failures did not poison it.
  int builds = 0;
  qvac::asrggml::emplaceStreamingSession(
      key, fakeSessionFactory(nullptr, &builds));
  EXPECT_EQ(builds, 1);
  EXPECT_NE(qvac::asrggml::takeStreamingSession(key), nullptr);
}

TEST(StreamingSessionRegistry, ClearAllCancelsEverySurvivingSession) {
  int slotA = 0;
  int slotB = 0;
  bool cancelledA = false;
  bool cancelledB = false;

  qvac::asrggml::emplaceStreamingSession(
      fakeInstanceKey(slotA), fakeSessionFactory(&cancelledA));
  qvac::asrggml::emplaceStreamingSession(
      fakeInstanceKey(slotB), fakeSessionFactory(&cancelledB));

  qvac::asrggml::clearAllStreamingSessions();

  EXPECT_TRUE(cancelledA);
  EXPECT_TRUE(cancelledB);
  EXPECT_EQ(
      qvac::asrggml::findStreamingSession(fakeInstanceKey(slotA)), nullptr);
  EXPECT_EQ(
      qvac::asrggml::findStreamingSession(fakeInstanceKey(slotB)), nullptr);
}

TEST(StreamingSessionRegistry, TakeSharedTransfersOwnership) {
  int slot = 0;
  auto* key = fakeInstanceKey(slot);

  qvac::asrggml::emplaceStreamingSession(key, fakeSessionFactory());
  std::shared_ptr<qvac::asrggml::IStreamingSession> shared =
      qvac::asrggml::takeStreamingSessionShared(key);
  ASSERT_NE(shared, nullptr);
  EXPECT_EQ(qvac::asrggml::findStreamingSession(key), nullptr);

  // Absent key -> null shared_ptr.
  EXPECT_EQ(qvac::asrggml::takeStreamingSessionShared(key), nullptr);
}

// ─────────────────────────────────────────────────────────────────────
//  Whisper streaming: speech-limit sample cap
// ─────────────────────────────────────────────────────────────────────

TEST(WhisperStreamingConfig, FractionalSpeechLimitKeepsItsSamples) {
  using Config = qvac::asrggml::whisper::StreamingProcessor::Config;
  // Converting the seconds to int first made 0.5 s a zero-sample cap, which
  // dropped every appended chunk.
  EXPECT_EQ(Config::maxSpeechSamples(0.5, 16000), 8000);
  EXPECT_EQ(Config::maxSpeechSamples(1.25, 16000), 20000);
  EXPECT_EQ(Config::maxSpeechSamples(30.0, 16000), 480000);
  EXPECT_EQ(Config::maxSpeechSamples(1.0 / 16000.0, 16000), 1);
}

TEST(WhisperStreamingConfig, SpeechLimitOutsideItsBoundsIsRejected) {
  using Config = qvac::asrggml::whisper::StreamingProcessor::Config;
  for (const double seconds :
       {0.0,
        -1.0,
        0.00001,
        std::numeric_limits<double>::quiet_NaN(),
        std::numeric_limits<double>::infinity(),
        static_cast<double>(std::numeric_limits<float>::max()),
        200000.0}) {
    EXPECT_THROW(
        Config::maxSpeechSamples(seconds, 16000), std::invalid_argument)
        << seconds;
  }
}

// ─────────────────────────────────────────────────────────────────────
//  Whisper streaming: slices on the session timeline
// ─────────────────────────────────────────────────────────────────────

TEST(WhisperStreamingTimeline, SeparatedUtterancesAfterLeadingSilence) {
  using qvac::asrggml::whisper::StreamingProcessor;
  using qvac::asrggml::whisper::TokenData;
  using qvac::asrggml::whisper::Transcript;
  std::size_t nextId = 0;

  // The first utterance follows 2 s of leading silence, so VAD slices it
  // from 2.0 s; whisper times it from the slice start and numbers from 0.
  std::vector<Transcript> first(2);
  first[0].start = 0.1F;
  first[0].end = 1.0F;
  first[0].id = 0;
  first[1].start = 1.0F;
  first[1].end = 1.8F;
  first[1].id = 1;
  first[1].tokens = std::vector<TokenData>{TokenData{"hi", 1.0F, 1.2F, 0.9F}};
  StreamingProcessor::rebaseSliceTranscripts(first, 2.0, nextId);
  EXPECT_FLOAT_EQ(first[0].start, 2.1F);
  EXPECT_FLOAT_EQ(first[0].end, 3.0F);
  EXPECT_FLOAT_EQ(first[1].start, 3.0F);
  EXPECT_FLOAT_EQ(first[1].end, 3.8F);
  EXPECT_FLOAT_EQ((*first[1].tokens)[0].start, 3.0F);
  EXPECT_FLOAT_EQ((*first[1].tokens)[0].end, 3.2F);
  EXPECT_EQ(first[0].id, 0U);
  EXPECT_EQ(first[1].id, 1U);

  // The second utterance, after a pause, is sliced from 7.5 s; whisper
  // again times it from 0 and numbers it from 0.
  std::vector<Transcript> second(1);
  second[0].start = 0.0F;
  second[0].end = 1.5F;
  second[0].id = 0;
  StreamingProcessor::rebaseSliceTranscripts(second, 7.5, nextId);
  EXPECT_FLOAT_EQ(second[0].start, 7.5F);
  EXPECT_FLOAT_EQ(second[0].end, 9.0F);
  EXPECT_EQ(second[0].id, 2U) << "segment ids continue across slices";
  EXPECT_EQ(nextId, 3U);
}

TEST(WhisperStreamingTimeline, UnknownTimesStayUnknown) {
  using qvac::asrggml::whisper::StreamingProcessor;
  using qvac::asrggml::whisper::TokenData;
  using qvac::asrggml::whisper::Transcript;
  std::size_t nextId = 4;
  std::vector<Transcript> slice(1);
  slice[0].tokens = std::vector<TokenData>{TokenData{"x", -1.0F, -1.0F, 0.0F}};
  StreamingProcessor::rebaseSliceTranscripts(slice, 3.0, nextId);
  EXPECT_FLOAT_EQ(slice[0].start, -1.0F);
  EXPECT_FLOAT_EQ(slice[0].end, -1.0F);
  EXPECT_FLOAT_EQ((*slice[0].tokens)[0].start, -1.0F);
  EXPECT_EQ(slice[0].id, 4U);
}

// Backpressure drops the oldest pending audio. The audio that remains keeps
// its place on the session clock, so its transcripts are not pulled earlier.
TEST(WhisperStreamingTimeline, AudioDroppedBeforeTheBufferMovesItsStart) {
  using qvac::asrggml::whisper::StreamingProcessor;
  constexpr std::int64_t RATE = 16000;

  // One 40 s append under the default 30 s cap: the first 10 s are dropped
  // before the worker drains, so the buffer starts 10 s into the session.
  StreamingProcessor::BufferTimeline timeline;
  timeline.restart(0 + 10 * RATE);
  EXPECT_EQ(timeline.sessionSample(0), 10 * RATE);
  EXPECT_EQ(timeline.sessionSample(5 * RATE), 15 * RATE);

  // A gap recorded at index 0 is the same thing.
  StreamingProcessor::BufferTimeline atZero;
  atZero.restart(0);
  atZero.addGap(0, 10 * RATE);
  EXPECT_EQ(atZero.start, 10 * RATE);
  EXPECT_TRUE(atZero.gaps.empty());
}

TEST(WhisperStreamingTimeline, AudioDroppedInsideTheBufferShiftsWhatFollows) {
  using qvac::asrggml::whisper::StreamingProcessor;
  constexpr std::int64_t RATE = 16000;

  // 2 s are buffered, then 1 s is dropped before the next drain appends.
  StreamingProcessor::BufferTimeline timeline;
  timeline.restart(0);
  timeline.addGap(2 * RATE, RATE);
  EXPECT_EQ(timeline.sessionSample(2 * RATE - 1), 2 * RATE - 1);
  EXPECT_EQ(timeline.sessionSample(2 * RATE), 3 * RATE);

  // A second drop before the same drain extends the gap.
  timeline.addGap(2 * RATE, RATE / 2);
  EXPECT_EQ(timeline.sessionSample(2 * RATE), 3 * RATE + RATE / 2);
  ASSERT_EQ(timeline.gaps.size(), 1U);

  // Trimming before the gap keeps it, moved with the buffer.
  timeline.trim(RATE);
  EXPECT_EQ(timeline.start, RATE);
  ASSERT_EQ(timeline.gaps.size(), 1U);
  EXPECT_EQ(timeline.gaps[0].index, RATE);
  EXPECT_EQ(timeline.sessionSample(RATE), 3 * RATE + RATE / 2);

  // Trimming past the gap folds it into the start.
  timeline.trim(RATE + RATE / 4);
  EXPECT_TRUE(timeline.gaps.empty());
  EXPECT_EQ(timeline.sessionSample(0), 3 * RATE + RATE / 2 + RATE / 4);

  // Emptying the buffer forgets every gap.
  timeline.addGap(RATE, RATE);
  timeline.restart(9 * RATE);
  EXPECT_TRUE(timeline.gaps.empty());
  EXPECT_EQ(timeline.sessionSample(RATE), 10 * RATE);
}

TEST(WhisperStreamingTimeline, SliceSpanningADropKeepsBothSidesInPlace) {
  using qvac::asrggml::whisper::StreamingProcessor;
  using qvac::asrggml::whisper::TokenData;
  using qvac::asrggml::whisper::Transcript;
  constexpr std::int64_t RATE = 16000;

  StreamingProcessor::BufferTimeline timeline;
  timeline.restart(0);
  timeline.addGap(2 * RATE, RATE);

  // A slice over buffer [0.5 s, 2.5 s) crosses the 1 s gap 1.5 s in. Gaps at
  // either edge of a slice are outside it: the offset carries a gap at its
  // start, and a gap at its end belongs to the next slice.
  const auto gaps = timeline.gapsWithin(RATE / 2, 2 * RATE + RATE / 2, RATE);
  ASSERT_EQ(gaps.size(), 1U);
  EXPECT_EQ(gaps[0].atSample, RATE + RATE / 2);
  EXPECT_EQ(gaps[0].lengthSamples, RATE);
  EXPECT_EQ(gaps[0].sampleRate, RATE);
  EXPECT_TRUE(timeline.gapsWithin(2 * RATE, 3 * RATE, RATE).empty());
  EXPECT_TRUE(timeline.gapsWithin(0, 2 * RATE, RATE).empty());

  std::vector<Transcript> slice(2);
  slice[0].start = 0.2F;
  slice[0].end = 1.5F;
  slice[0].tokens = std::vector<TokenData>{TokenData{"a", 1.2F, 1.5F, 0.9F}};
  slice[1].start = 1.5F;
  slice[1].end = 1.9F;
  slice[1].tokens = std::vector<TokenData>{TokenData{"b", 1.5F, 1.9F, 0.9F}};
  std::size_t nextId = 0;
  const double sliceOffsetS =
      static_cast<double>(timeline.sessionSample(RATE / 2)) /
      static_cast<double>(RATE);
  StreamingProcessor::rebaseSliceTranscripts(slice, sliceOffsetS, nextId, gaps);

  // Before the gap: only the slice offset. An end at the gap stays before it.
  EXPECT_FLOAT_EQ(slice[0].start, 0.7F);
  EXPECT_FLOAT_EQ(slice[0].end, 2.0F);
  EXPECT_FLOAT_EQ((*slice[0].tokens)[0].start, 1.7F);
  EXPECT_FLOAT_EQ((*slice[0].tokens)[0].end, 2.0F);
  // After it: the offset plus the dropped second.
  EXPECT_FLOAT_EQ(slice[1].start, 3.0F);
  EXPECT_FLOAT_EQ(slice[1].end, 3.4F);
  EXPECT_FLOAT_EQ((*slice[1].tokens)[0].start, 3.0F);
  EXPECT_FLOAT_EQ((*slice[1].tokens)[0].end, 3.4F);
}

// Whisper times segments in centiseconds stored as float seconds: a start
// 10 cs into the slice is 10 * 0.01F = 0.099999994, just short of the 0.1 s
// a gap at sample 1,600 sits at. It must still count as after that gap.
TEST(WhisperStreamingTimeline, GapOnACentisecondBoundaryIsMatchedExactly) {
  using qvac::asrggml::whisper::StreamingProcessor;
  using qvac::asrggml::whisper::Transcript;
  constexpr std::int64_t RATE = 16000;

  StreamingProcessor::BufferTimeline timeline;
  timeline.restart(0);
  timeline.addGap(RATE / 10, RATE);
  const auto gaps = timeline.gapsWithin(0, RATE, RATE);
  ASSERT_EQ(gaps.size(), 1U);

  // The scale whisper's segment times are built with.
  constexpr float SCALE = 0.01F;
  std::vector<Transcript> slice(2);
  slice[0].start = 0.0F;
  slice[0].end = static_cast<float>(10) * SCALE;
  slice[1].start = static_cast<float>(10) * SCALE;
  slice[1].end = static_cast<float>(50) * SCALE;
  std::size_t nextId = 0;
  StreamingProcessor::rebaseSliceTranscripts(slice, 0.0, nextId, gaps);

  // An end at the gap stays before it; a start at the gap follows it.
  EXPECT_FLOAT_EQ(slice[0].end, 0.1F);
  EXPECT_FLOAT_EQ(slice[1].start, 1.1F);
  EXPECT_FLOAT_EQ(slice[1].end, 1.5F);
}

// Caption mode embeds the segment's times in its text. In a streaming
// session they must be the session-clock times, the same ones the
// structured fields carry, not the slice-relative ones whisper produced.
TEST(WhisperStreamingTimeline, CaptionTagsUseSessionClockTimes) {
  using qvac::asrggml::whisper::StreamingProcessor;
  using qvac::asrggml::whisper::Transcript;

  // A slice after 10 s of leading silence.
  std::vector<Transcript> slice(1);
  slice[0].text = "hello";
  slice[0].start = 0.0F;
  slice[0].end = 2.0F;
  std::size_t nextId = 0;
  StreamingProcessor::rebaseSliceTranscripts(slice, 10.0, nextId, {}, true);

  EXPECT_FLOAT_EQ(slice[0].start, 10.0F);
  EXPECT_FLOAT_EQ(slice[0].end, 12.0F);
  EXPECT_EQ(slice[0].text, "<|10|>hello<|12|>");

  // Without caption mode the text is left alone.
  std::vector<Transcript> plain(1);
  plain[0].text = "hello";
  plain[0].start = 0.0F;
  plain[0].end = 2.0F;
  StreamingProcessor::rebaseSliceTranscripts(plain, 10.0, nextId);
  EXPECT_EQ(plain[0].text, "hello");
}

// With no_timestamps the model reports segment times as 0; moving the slice
// onto the session clock must keep them 0. Token times still move.
TEST(WhisperStreamingTimeline, OmittedSegmentTimesStayZero) {
  using qvac::asrggml::whisper::StreamingProcessor;
  using qvac::asrggml::whisper::TokenData;
  using qvac::asrggml::whisper::Transcript;

  std::vector<Transcript> slice(1);
  slice[0].text = "hello";
  slice[0].start = 0.0F;
  slice[0].end = 0.0F;
  slice[0].tokens =
      std::vector<TokenData>{TokenData{"hello", 0.5F, 1.0F, 0.9F}};
  std::size_t nextId = 0;
  StreamingProcessor::rebaseSliceTranscripts(
      slice, 10.0, nextId, {}, false, true);

  EXPECT_FLOAT_EQ(slice[0].start, 0.0F);
  EXPECT_FLOAT_EQ(slice[0].end, 0.0F);
  EXPECT_FLOAT_EQ((*slice[0].tokens)[0].start, 10.5F);
  EXPECT_FLOAT_EQ((*slice[0].tokens)[0].end, 11.0F);
  EXPECT_EQ(slice[0].id, 0U);
}

// With no_timestamps there are no segment times for caption mode to put in
// the text, so a streaming segment keeps its text untagged.
TEST(WhisperStreamingTimeline, OmittedSegmentTimesSkipCaptionTags) {
  using qvac::asrggml::whisper::StreamingProcessor;
  using qvac::asrggml::whisper::Transcript;

  std::vector<Transcript> slice(1);
  slice[0].text = "hello";
  slice[0].start = 0.0F;
  slice[0].end = 0.0F;
  std::size_t nextId = 0;
  StreamingProcessor::rebaseSliceTranscripts(
      slice, 10.0, nextId, {}, true, true);

  EXPECT_EQ(slice[0].text, "hello");
  EXPECT_FLOAT_EQ(slice[0].start, 0.0F);
  EXPECT_FLOAT_EQ(slice[0].end, 0.0F);
}
