#include <any>
#include <atomic>
#include <cstdint>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <initializer_list>
#include <random>
#include <string>
#include <system_error>
#include <vector>

#include <gtest/gtest.h>
#include <tts-cpp/qwen3tts/engine.h>

#include "inference-addon-cpp/Errors.hpp"
#include "model-interface/qwen3tts/Qwen3TtsConfig.hpp"
#include "model-interface/qwen3tts/Qwen3TtsModel.hpp"

using qvac::ttsggml::qwen3tts::QWEN3_TTS_NATIVE_SAMPLE_RATE;
using qvac::ttsggml::qwen3tts::Qwen3TtsCapabilities;
using qvac::ttsggml::qwen3tts::Qwen3TtsConfig;
using qvac::ttsggml::qwen3tts::Qwen3TtsModel;
using qvac::ttsggml::qwen3tts::Qwen3TtsVoice;
using qvac_errors::StatusError;
using CoreMLStatus = tts_cpp::qwen3tts::CoreMLStatus;

namespace {

constexpr char QWEN3_TTS_MODEL_ENV[] = "QVAC_TEST_QWEN3_TTS_GGUF";
constexpr char QWEN3_TTS_CODEC_ENV[] = "QVAC_TEST_QWEN3_TTS_CODEC_GGUF";
constexpr char QWEN3_TTS_GPU_ENV[] = "QVAC_TEST_QWEN3_TTS_GPU";
constexpr const char* STUB_DIR_PREFIX = "qvac-tts-ggml-qwen3tts-tests-";
constexpr const char* STUB_CONTENTS = "stub";
constexpr const char* SPOKEN_TEXT = "The morning train has arrived.";
constexpr int CONFIGURED_THREADS = 3;
constexpr int CONFIGURED_CONTEXT = 2048;
constexpr int CONFIGURED_SEED = 7;
constexpr int CONFIGURED_FRAMES = 96;
constexpr int CONFIGURED_TOP_K = 20;
constexpr int CONFIGURED_REFERENCE_SECONDS = 12;
constexpr float CONFIGURED_TEMPERATURE = 0.6f;
constexpr float CONFIGURED_TOP_P = 0.8f;
constexpr float CONFIGURED_PENALTY = 1.2f;
constexpr int FOREIGN_SAMPLE_RATE = 44100;
constexpr int REAL_GGUF_MAX_FRAMES = 24;
constexpr int SAMPLES_PER_FRAME = 1920;

std::filesystem::path createStubDir() {
  std::random_device entropy;
  auto dir = std::filesystem::temp_directory_path() /
             (std::string(STUB_DIR_PREFIX) + std::to_string(entropy()));
  std::filesystem::create_directories(dir);
  return dir;
}

class StubDir {
public:
  StubDir() : path_(createStubDir()) {}
  ~StubDir() {
    std::error_code ignored;
    std::filesystem::remove_all(path_, ignored);
  }
  StubDir(const StubDir&) = delete;
  StubDir& operator=(const StubDir&) = delete;

  const std::filesystem::path& path() const { return path_; }

private:
  std::filesystem::path path_;
};

std::string stubFile(const std::string& name) {
  static const StubDir dir;
  const auto path = dir.path() / name;
  std::ofstream out(path, std::ios::binary);
  out << STUB_CONTENTS;
  return path.string();
}

std::string envOrEmpty(const char* name) {
  if (const char* v = std::getenv(name))
    return v;
  return "";
}

Qwen3TtsConfig stubConfig() {
  Qwen3TtsConfig cfg;
  cfg.modelPath = stubFile("qwen3-tts-stub.gguf");
  cfg.codecPath = stubFile("qwen3-tts-codec-stub.gguf");
  return cfg;
}

Qwen3TtsVoice cloneVoice(const std::string& name, const std::string& text) {
  Qwen3TtsVoice voice;
  voice.referenceAudio = stubFile(name);
  voice.referenceText = text;
  return voice;
}

Qwen3TtsCapabilities customVoiceCapabilities() {
  return {true, false, {"vivian", "ryan"}};
}

void expectRejected(const Qwen3TtsConfig& cfg) {
  EXPECT_THROW(Qwen3TtsModel::validateConfig(cfg), StatusError);
}

bool statPresent(const Qwen3TtsModel& model, const std::string& key) {
  for (const auto& entry : model.runtimeStats()) {
    if (entry.first == key)
      return true;
  }
  return false;
}

} // namespace

TEST(Qwen3TtsValidate, StubConfigAccepted) {
  EXPECT_NO_THROW(Qwen3TtsModel::validateConfig(stubConfig()));
}

TEST(Qwen3TtsValidate, EmptyPathsRejected) {
  expectRejected(Qwen3TtsConfig{});
  auto cfg = stubConfig();
  cfg.codecPath.clear();
  expectRejected(cfg);
}

TEST(Qwen3TtsValidate, MissingFilesRejected) {
  auto cfg = stubConfig();
  cfg.modelPath = cfg.modelPath + ".missing";
  expectRejected(cfg);
  cfg = stubConfig();
  cfg.coremlModelPath = cfg.codecPath + ".mlmodelc";
  expectRejected(cfg);
}

TEST(Qwen3TtsValidate, CoremlStrictNeedsAPredictor) {
  auto cfg = stubConfig();
  cfg.coremlStrict = true;
  expectRejected(cfg);
  cfg.coremlModelPath = stubFile("qwen3-tts-predictor.mlmodelc");
  EXPECT_NO_THROW(Qwen3TtsModel::validateConfig(cfg));
}

TEST(Qwen3TtsValidate, LanguagesFollowTheEngine) {
  auto cfg = stubConfig();
  for (const char* language : {"auto", "en", "English", "ZH", "russian"}) {
    cfg.language = language;
    EXPECT_NO_THROW(Qwen3TtsModel::validateConfig(cfg)) << language;
  }
  cfg.language = "klingon";
  expectRejected(cfg);
}

TEST(Qwen3TtsValidate, SamplingRangesFollowTheEngine) {
  const auto check = [](auto apply) {
    auto cfg = stubConfig();
    apply(cfg);
    expectRejected(cfg);
  };
  check([](Qwen3TtsConfig& c) { c.temperature = -0.1f; });
  check([](Qwen3TtsConfig& c) { c.topK = 0; });
  check([](Qwen3TtsConfig& c) { c.topP = 0.0f; });
  check([](Qwen3TtsConfig& c) { c.topP = 1.5f; });
  check([](Qwen3TtsConfig& c) { c.repeatPenalty = 0.9f; });
  check([](Qwen3TtsConfig& c) { c.maxFrames = -1; });
  check([](Qwen3TtsConfig& c) { c.maxReferenceSeconds = 0; });
  check([](Qwen3TtsConfig& c) { c.seed = -1; });
  check([](Qwen3TtsConfig& c) { c.threads = 0; });
  check([](Qwen3TtsConfig& c) { c.nCtx = 0; });
}

TEST(Qwen3TtsValidate, ZeroTemperatureMeansGreedy) {
  auto cfg = stubConfig();
  cfg.temperature = 0.0f;
  EXPECT_NO_THROW(Qwen3TtsModel::validateConfig(cfg));
}

TEST(Qwen3TtsValidate, OnlyTheNativeOutputRate) {
  auto cfg = stubConfig();
  cfg.outputSampleRate = QWEN3_TTS_NATIVE_SAMPLE_RATE;
  EXPECT_NO_THROW(Qwen3TtsModel::validateConfig(cfg));
  cfg.outputSampleRate = FOREIGN_SAMPLE_RATE;
  expectRejected(cfg);
}

TEST(Qwen3TtsValidate, UseGpuNGpuLayersConflictRejected) {
  auto cfg = stubConfig();
  cfg.useGpu = true;
  cfg.nGpuLayers = 0;
  expectRejected(cfg);
}

TEST(Qwen3TtsValidate, OneSpeakerSourceAtATime) {
  auto cfg = stubConfig();
  cfg.voice = cloneVoice("speaker.wav", "");
  cfg.voice.voice = "vivian";
  expectRejected(cfg);
}

TEST(Qwen3TtsValidate, ReferenceTextNeedsReferenceAudio) {
  auto cfg = stubConfig();
  cfg.voice.referenceText = SPOKEN_TEXT;
  expectRejected(cfg);
}

TEST(Qwen3TtsVoiceMerge, EmptyCallKeepsTheConfiguredVoice) {
  auto cfg = stubConfig();
  cfg.voice = cloneVoice("configured.wav", "configured words");
  cfg.voice.instruct = "calm";
  const auto voice = Qwen3TtsModel::mergeVoice(cfg, {});
  EXPECT_EQ(voice.referenceAudio, cfg.voice.referenceAudio);
  EXPECT_EQ(voice.referenceText, "configured words");
  EXPECT_EQ(voice.instruct, "calm");
}

TEST(Qwen3TtsVoiceMerge, CallSpeakerReplacesTheConfiguredOne) {
  auto cfg = stubConfig();
  cfg.voice = cloneVoice("configured.wav", "configured words");
  Qwen3TtsVoice call;
  call.voice = "ryan";
  const auto voice = Qwen3TtsModel::mergeVoice(cfg, call);
  EXPECT_EQ(voice.voice, "ryan");
  EXPECT_TRUE(voice.referenceAudio.empty());
  EXPECT_TRUE(voice.referenceText.empty());
}

TEST(Qwen3TtsVoiceMerge, CallRecordingDropsTheConfiguredTranscript) {
  auto cfg = stubConfig();
  cfg.voice = cloneVoice("configured.wav", "configured words");
  const auto call = cloneVoice("call.wav", "");
  const auto voice = Qwen3TtsModel::mergeVoice(cfg, call);
  EXPECT_EQ(voice.referenceAudio, call.referenceAudio);
  EXPECT_TRUE(voice.referenceText.empty());
}

TEST(Qwen3TtsVoiceMerge, CallTranscriptCorrectsTheConfiguredOne) {
  auto cfg = stubConfig();
  cfg.voice = cloneVoice("configured.wav", "configured words");
  Qwen3TtsVoice call;
  call.referenceText = "corrected words";
  const auto voice = Qwen3TtsModel::mergeVoice(cfg, call);
  EXPECT_EQ(voice.referenceAudio, cfg.voice.referenceAudio);
  EXPECT_EQ(voice.referenceText, "corrected words");
}

TEST(Qwen3TtsVoiceMerge, CallInstructReplacesTheConfiguredOne) {
  auto cfg = stubConfig();
  cfg.voice.instruct = "calm";
  Qwen3TtsVoice call;
  call.instruct = "excited";
  EXPECT_EQ(Qwen3TtsModel::mergeVoice(cfg, call).instruct, "excited");
}

TEST(Qwen3TtsVoiceMerge, TranscriptWithoutAnyRecordingRejected) {
  Qwen3TtsVoice call;
  call.referenceText = "orphan words";
  EXPECT_THROW(Qwen3TtsModel::mergeVoice(stubConfig(), call), StatusError);
}

TEST(Qwen3TtsCapabilityCheck, PresetVoiceMustExist) {
  Qwen3TtsVoice voice;
  voice.voice = "vivian";
  EXPECT_NO_THROW(
      Qwen3TtsModel::requireSupported(customVoiceCapabilities(), voice));
  voice.voice = "nobody";
  EXPECT_THROW(
      Qwen3TtsModel::requireSupported(customVoiceCapabilities(), voice),
      StatusError);
}

TEST(Qwen3TtsCapabilityCheck, BaseCheckpointHasNoPresets) {
  Qwen3TtsVoice voice;
  voice.voice = "vivian";
  EXPECT_THROW(
      Qwen3TtsModel::requireSupported(Qwen3TtsCapabilities{}, voice),
      StatusError);
}

TEST(Qwen3TtsCapabilityCheck, InstructNeedsACheckpointThatTakesIt) {
  Qwen3TtsVoice voice;
  voice.instruct = "whisper it";
  EXPECT_NO_THROW(
      Qwen3TtsModel::requireSupported(customVoiceCapabilities(), voice));
  EXPECT_THROW(
      Qwen3TtsModel::requireSupported(Qwen3TtsCapabilities{}, voice),
      StatusError);
}

TEST(Qwen3TtsCapabilityCheck, TranscriptCloningNeedsTheReferenceTokenizer) {
  const auto voice = cloneVoice("speaker.wav", SPOKEN_TEXT);
  EXPECT_THROW(
      Qwen3TtsModel::requireSupported(customVoiceCapabilities(), voice),
      StatusError);
  EXPECT_NO_THROW(
      Qwen3TtsModel::requireSupported(
          Qwen3TtsCapabilities{false, true, {}}, voice));
}

TEST(Qwen3TtsEngineOptions, MapsPathsThreadsContextAndCoreml) {
  auto cfg = stubConfig();
  cfg.threads = CONFIGURED_THREADS;
  cfg.nCtx = CONFIGURED_CONTEXT;
  cfg.coremlModelPath = stubFile("qwen3-tts-predictor.mlmodelc");
  cfg.coremlStrict = true;
  cfg.backend = "MTL0";
  const auto options = Qwen3TtsModel::toEngineOptions(cfg);
  EXPECT_EQ(options.model_path, cfg.modelPath);
  EXPECT_EQ(options.codec_path, cfg.codecPath);
  EXPECT_EQ(options.n_threads, CONFIGURED_THREADS);
  EXPECT_EQ(options.context, static_cast<uint32_t>(CONFIGURED_CONTEXT));
  EXPECT_EQ(options.coreml_model_path, cfg.coremlModelPath);
  EXPECT_TRUE(options.coreml_required);
  EXPECT_EQ(options.backend, "MTL0");
  EXPECT_FALSE(options.use_gpu);
}

TEST(Qwen3TtsEngineOptions, NGpuLayersDecidesGpuUse) {
  auto cfg = stubConfig();
  cfg.useGpu = true;
  EXPECT_TRUE(Qwen3TtsModel::toEngineOptions(cfg).use_gpu);
  cfg.useGpu.reset();
  cfg.nGpuLayers = 0;
  EXPECT_FALSE(Qwen3TtsModel::toEngineOptions(cfg).use_gpu);
}

TEST(Qwen3TtsSynthesisOptions, UnsetKnobsKeepTheEngineDefaults) {
  const tts_cpp::qwen3tts::SynthesisOptions defaults;
  const auto options =
      Qwen3TtsModel::toSynthesisOptions(stubConfig(), Qwen3TtsVoice{});
  EXPECT_EQ(options.language, defaults.language);
  EXPECT_EQ(options.max_frames, defaults.max_frames);
  EXPECT_EQ(options.seed, defaults.seed);
  EXPECT_FLOAT_EQ(options.temperature, defaults.temperature);
  EXPECT_EQ(options.top_k, defaults.top_k);
  EXPECT_FLOAT_EQ(options.top_p, defaults.top_p);
  EXPECT_FLOAT_EQ(options.repetition_penalty, defaults.repetition_penalty);
  EXPECT_EQ(options.max_reference_seconds, defaults.max_reference_seconds);
  EXPECT_FALSE(options.interleave_text);
}

TEST(Qwen3TtsSynthesisOptions, ConfiguredKnobsAndVoiceAreForwarded) {
  auto cfg = stubConfig();
  cfg.language = "EN";
  cfg.interleaveText = true;
  cfg.maxFrames = CONFIGURED_FRAMES;
  cfg.seed = CONFIGURED_SEED;
  cfg.temperature = CONFIGURED_TEMPERATURE;
  cfg.topK = CONFIGURED_TOP_K;
  cfg.topP = CONFIGURED_TOP_P;
  cfg.repeatPenalty = CONFIGURED_PENALTY;
  cfg.maxReferenceSeconds = CONFIGURED_REFERENCE_SECONDS;
  auto voice = cloneVoice("speaker.wav", SPOKEN_TEXT);
  voice.instruct = "slowly";
  const auto options = Qwen3TtsModel::toSynthesisOptions(cfg, voice);
  EXPECT_EQ(options.language, "en");
  EXPECT_TRUE(options.interleave_text);
  EXPECT_EQ(options.max_frames, CONFIGURED_FRAMES);
  EXPECT_EQ(options.seed, static_cast<uint32_t>(CONFIGURED_SEED));
  EXPECT_FLOAT_EQ(options.temperature, CONFIGURED_TEMPERATURE);
  EXPECT_EQ(options.top_k, CONFIGURED_TOP_K);
  EXPECT_FLOAT_EQ(options.top_p, CONFIGURED_TOP_P);
  EXPECT_FLOAT_EQ(options.repetition_penalty, CONFIGURED_PENALTY);
  EXPECT_EQ(
      options.max_reference_seconds,
      static_cast<uint32_t>(CONFIGURED_REFERENCE_SECONDS));
  EXPECT_EQ(options.reference_audio_path, voice.referenceAudio);
  EXPECT_EQ(options.reference_transcript, SPOKEN_TEXT);
  EXPECT_EQ(options.instructions, "slowly");
}

TEST(Qwen3TtsSynthesisOptions, ZeroMaxFramesKeepsTheEngineDefault) {
  auto cfg = stubConfig();
  cfg.maxFrames = 0;
  EXPECT_EQ(
      Qwen3TtsModel::toSynthesisOptions(cfg, {}).max_frames,
      tts_cpp::qwen3tts::SynthesisOptions{}.max_frames);
}

TEST(Qwen3TtsCoreml, StatusCodes) {
  EXPECT_EQ(Qwen3TtsModel::coremlStatusCode(CoreMLStatus::off), 0);
  EXPECT_EQ(Qwen3TtsModel::coremlStatusCode(CoreMLStatus::ready), 1);
  EXPECT_EQ(Qwen3TtsModel::coremlStatusCode(CoreMLStatus::active), 2);
  EXPECT_EQ(Qwen3TtsModel::coremlStatusCode(CoreMLStatus::fallback), 3);
}

TEST(Qwen3TtsModelTest, ReportsTheNativeSampleRate) {
  Qwen3TtsModel model{stubConfig()};
  EXPECT_EQ(model.sampleRate(), QWEN3_TTS_NATIVE_SAMPLE_RATE);
}

TEST(Qwen3TtsModelTest, NotLoadedUntilActivated) {
  Qwen3TtsModel model{stubConfig()};
  EXPECT_FALSE(model.isLoaded());
}

TEST(Qwen3TtsModelTest, InvalidGgufFailsToLoadWithoutCrashing) {
  Qwen3TtsModel model{stubConfig()};
  EXPECT_ANY_THROW(model.load());
  EXPECT_FALSE(model.isLoaded());
}

TEST(Qwen3TtsModelTest, ProcessBeforeLoadThrows) {
  Qwen3TtsModel model{stubConfig()};
  EXPECT_ANY_THROW(
      model.process(std::any(Qwen3TtsModel::AnyInput{SPOKEN_TEXT, {}, {}})));
}

TEST(Qwen3TtsModelTest, ProcessRejectsForeignInput) {
  Qwen3TtsModel model{stubConfig()};
  EXPECT_THROW(model.process(std::any(std::string(SPOKEN_TEXT))), StatusError);
}

TEST(Qwen3TtsModelTest, RuntimeStatsCarryTheQwenKeys) {
  Qwen3TtsModel model{stubConfig()};
  for (const char* key :
       {"totalTime",
        "tokensPerSecond",
        "realTimeFactor",
        "audioDurationMs",
        "totalSamples",
        "generatedFrames",
        "firstAudioMs",
        "backendDevice",
        "backendId",
        "gpuUnsupported",
        "coremlStatus"}) {
    EXPECT_TRUE(statPresent(model, key)) << key;
  }
}

TEST(Qwen3TtsReload, InvalidConfigKeepsThePreviousOne) {
  Qwen3TtsModel model{stubConfig()};
  const std::string previous = model.config().modelPath;
  EXPECT_THROW(model.reloadWith(Qwen3TtsConfig{}), StatusError);
  EXPECT_EQ(model.config().modelPath, previous);
}

namespace {

Qwen3TtsConfig realConfig() {
  Qwen3TtsConfig cfg;
  cfg.modelPath = envOrEmpty(QWEN3_TTS_MODEL_ENV);
  cfg.codecPath = envOrEmpty(QWEN3_TTS_CODEC_ENV);
  cfg.useGpu = !envOrEmpty(QWEN3_TTS_GPU_ENV).empty();
  cfg.language = "en";
  cfg.seed = CONFIGURED_SEED;
  cfg.maxFrames = REAL_GGUF_MAX_FRAMES;
  return cfg;
}

bool realModelsStaged() {
  return !envOrEmpty(QWEN3_TTS_MODEL_ENV).empty() &&
         !envOrEmpty(QWEN3_TTS_CODEC_ENV).empty();
}

} // namespace

TEST(Qwen3TtsRealGguf, SynthesizesAndStreamsTheSameLength) {
  if (!realModelsStaged()) {
    GTEST_SKIP() << "set QVAC_TEST_QWEN3_TTS_GGUF and "
                    "QVAC_TEST_QWEN3_TTS_CODEC_GGUF to run this";
  }
  Qwen3TtsModel model{realConfig()};
  model.load();
  ASSERT_TRUE(model.isLoaded());

  const auto batch = std::any_cast<Qwen3TtsModel::Output>(
      model.process(std::any(Qwen3TtsModel::AnyInput{SPOKEN_TEXT, {}, {}})));
  ASSERT_FALSE(batch.empty());
  EXPECT_LE(
      batch.size(),
      static_cast<size_t>(REAL_GGUF_MAX_FRAMES) * SAMPLES_PER_FRAME);

  size_t streamed = 0;
  int nextIndex = 0;
  bool sawLast = false;
  Qwen3TtsModel::AnyInput input{SPOKEN_TEXT, {}, {}};
  input.chunkCallback = [&](Qwen3TtsModel::Output&& pcm, int index, bool last) {
    EXPECT_FALSE(sawLast);
    // Chunks count up from 0; the empty isLast marker carries the count.
    EXPECT_EQ(index, nextIndex);
    if (last) {
      EXPECT_TRUE(pcm.empty());
      sawLast = true;
      return;
    }
    ++nextIndex;
    streamed += pcm.size();
  };
  EXPECT_FALSE(model.process(std::any(std::move(input))).has_value());
  EXPECT_TRUE(sawLast);
  EXPECT_GT(nextIndex, 1);
  EXPECT_GT(streamed, 0u);
  EXPECT_LE(
      streamed, static_cast<size_t>(REAL_GGUF_MAX_FRAMES) * SAMPLES_PER_FRAME);
}

TEST(Qwen3TtsRealGguf, CancelStopsTheStreamAndTheEngineServesTheNextCall) {
  if (!realModelsStaged()) {
    GTEST_SKIP() << "set QVAC_TEST_QWEN3_TTS_GGUF and "
                    "QVAC_TEST_QWEN3_TTS_CODEC_GGUF to run this";
  }
  Qwen3TtsModel model{realConfig()};
  model.load();

  Qwen3TtsModel::AnyInput input{SPOKEN_TEXT, {}, {}};
  input.chunkCallback = [&](Qwen3TtsModel::Output&&, int, bool last) {
    if (!last)
      model.cancel();
  };
  EXPECT_THROW(model.process(std::any(std::move(input))), StatusError);

  const auto again = std::any_cast<Qwen3TtsModel::Output>(
      model.process(std::any(Qwen3TtsModel::AnyInput{SPOKEN_TEXT, {}, {}})));
  EXPECT_FALSE(again.empty());
}
