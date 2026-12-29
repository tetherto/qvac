// C++ unit tests for the pure-ggml ParakeetModel.

// Tests that require an actual GGUF on disk are guarded with a
// `QVAC_TEST_GGUF` env-var fallback so the suite can run as part of CI
// even when no model is present (skipping the few "load + transcribe"
// scenarios that genuinely need it).

#include <any>
#include <atomic>
#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <future>
#include <memory>
#include <span>
#include <sstream>
#include <streambuf>
#include <string>
#include <thread>
#include <vector>

#include <gtest/gtest.h>
#include <parakeet/engine.h>

#include "addon/AsrErrors.hpp"
#include "model-interface/ParakeetTypes.hpp"
#include "model-interface/parakeet/ParakeetConfig.hpp"
#include "model-interface/parakeet/ParakeetModel.hpp"

using namespace qvac::asrggml::parakeet;

// ─────────────────────────────────────────────────────────────────────
//  Helpers
// ─────────────────────────────────────────────────────────────────────

namespace {

std::string findStatStr(
    const qvac_lib_inference_addon_cpp::RuntimeStats& stats,
    const std::string& key) {
  for (const auto& [k, v] : stats) {
    if (k != key)
      continue;
    if (const auto* text = std::get_if<std::string>(&v))
      return *text;
    if (std::holds_alternative<int64_t>(v))
      return std::to_string(std::get<int64_t>(v));
    return std::to_string(std::get<double>(v));
  }
  return "";
}

int64_t findStatInt(
    const qvac_lib_inference_addon_cpp::RuntimeStats& stats,
    const std::string& key) {
  for (const auto& [k, v] : stats) {
    if (k != key)
      continue;
    if (std::holds_alternative<int64_t>(v))
      return std::get<int64_t>(v);
    return static_cast<int64_t>(std::get<double>(v));
  }
  return 0;
}

bool hasStatKey(
    const qvac_lib_inference_addon_cpp::RuntimeStats& stats,
    const std::string& key) {
  for (const auto& [k, v] : stats)
    if (k == key)
      return true;
  return false;
}

// Path to a GGUF that is "small enough" for unit tests (any of the
// shipping CTC / TDT / RNN-T / EOU / Sortformer GGUFs is fine; the tests don't
// care which engine is loaded). Falls back to an empty string so the
// guarded tests can skip cleanly when no model is available.
std::string ggufTestPath() {
  if (const char* env = std::getenv("QVAC_TEST_GGUF"))
    return env;
  return "";
}

// Read a file into a vector<uint8_t>. Used to exercise the
// setWeightsForFile() byte-buffer path with real GGUF bytes.
std::vector<uint8_t> readFileBytes(const std::filesystem::path& p) {
  std::ifstream f(p, std::ios::binary);
  if (!f)
    return {};
  f.seekg(0, std::ios::end);
  const auto n = static_cast<std::streamoff>(f.tellg());
  f.seekg(0, std::ios::beg);
  std::vector<uint8_t> out(n > 0 ? static_cast<size_t>(n) : 0);
  if (n > 0)
    f.read(reinterpret_cast<char*>(out.data()), n);
  return out;
}

class TestStreamBuf : public std::basic_streambuf<char> {
public:
  explicit TestStreamBuf(std::vector<uint8_t> buf) : buf_(std::move(buf)) {
    char* b = reinterpret_cast<char*>(buf_.data());
    setg(b, b, b + buf_.size());
  }

private:
  std::vector<uint8_t> buf_;
};

pkt::EngineResult makeEngineResult(bool usedCoreml) {
  pkt::EngineResult result;
  result.encoder_used_coreml = usedCoreml;
  return result;
}

pkt::EngineResult makeDecodedResult(bool decoderUsedCoreml) {
  pkt::EngineResult result;
  result.decoder_used_coreml = decoderUsedCoreml;
  return result;
}

pkt::DiarizationResult makeDiarizationResult(bool usedCoreml) {
  pkt::DiarizationResult result;
  result.encoder_used_coreml = usedCoreml;
  return result;
}

pkt::EngineResult
makeLabelledResult(const std::string& backend, bool pending = false) {
  pkt::EngineResult result;
  result.encoder_backend = backend;
  result.coreml_pending = pending;
  return result;
}

pkt::DiarizationResult
makeLabelledDiarization(const std::string& backend, bool pending = false) {
  pkt::DiarizationResult result;
  result.encoder_backend = backend;
  result.coreml_pending = pending;
  return result;
}

class ParakeetModelTest : public ::testing::Test {
protected:
  void SetUp() override {
    cfg.modelType = ModelType::TDT;
    cfg.maxThreads = 2;
    cfg.useGPU = false;
    cfg.sampleRate = 16000;
    cfg.channels = 1;
  }
  ParakeetConfig cfg;
};

} // namespace

// ─────────────────────────────────────────────────────────────────────
//  Construction + config
// ─────────────────────────────────────────────────────────────────────

TEST_F(ParakeetModelTest, ConstructorDoesNotThrow) {
  EXPECT_NO_THROW({ ParakeetModel m(cfg); });
}

TEST_F(ParakeetModelTest, GetNameMentionsGgmlBackend) {
  ParakeetModel m(cfg);
  const std::string name = m.getName();
  EXPECT_NE(name.find("parakeet"), std::string::npos);
  EXPECT_NE(name.find("ggml"), std::string::npos);
}

TEST_F(ParakeetModelTest, GetDisplayNameEqualsGetName) {
  ParakeetModel m(cfg);
  EXPECT_EQ(m.getDisplayName(), m.getName());
}

TEST_F(ParakeetModelTest, EncoderBackendMirrorsBackendNamePreLoad) {
  ParakeetModel m(cfg);
  // Pre-load: the Core ML encoder sidecar never activates, so the encoder
  // backend mirrors the ggml backend name and encoderOnCoreml stays 0.
  EXPECT_EQ(m.getEncoderBackend(), m.getBackendName());
  EXPECT_EQ(m.getEncoderBackend(), "CPU");
  EXPECT_EQ(m.getEncoderOnCoreml(), 0);
}

TEST_F(ParakeetModelTest, ConfigEquality) {
  ParakeetConfig a;
  ParakeetConfig b;
  EXPECT_EQ(a, b);

  b.modelPath = "x.gguf";
  EXPECT_NE(a, b);
}

TEST_F(ParakeetModelTest, SetConfigUpdatesConfiguration) {
  ParakeetModel m(cfg);
  ParakeetConfig newCfg = cfg;
  newCfg.modelType = ModelType::EOU;
  newCfg.maxThreads = 4;
  EXPECT_NO_THROW(m.setConfig(newCfg));
}

TEST_F(ParakeetModelTest, RnntMetadataSelectsNormalAsrModel) {
  const ModelType detected =
      ParakeetModel::modelTypeFromMetadata("rnnt", ModelType::TDT);
  EXPECT_EQ(detected, ModelType::RNNT);
  EXPECT_NE(detected, ModelType::TDT);
  EXPECT_NE(detected, ModelType::EOU);
  EXPECT_NE(detected, ModelType::SORTFORMER);
}

TEST_F(ParakeetModelTest, NemotronMetadataSelectsNormalAsrModel) {
  const ModelType detected =
      ParakeetModel::modelTypeFromMetadata("nemotron", ModelType::TDT);
  EXPECT_EQ(detected, ModelType::NEMOTRON);
  EXPECT_NE(detected, ModelType::TDT);
  EXPECT_NE(detected, ModelType::EOU);
  EXPECT_NE(detected, ModelType::SORTFORMER);
}

TEST_F(ParakeetModelTest, NemotronDiarizationMetadataSelectsDiarization) {
  const ModelType detected = ParakeetModel::modelTypeFromMetadata(
      "nemotron-diarization", ModelType::TDT);
  EXPECT_EQ(detected, ModelType::NemotronDiarization);
  ParakeetConfig diarConfig = cfg;
  diarConfig.modelType = detected;
  ParakeetModel model(diarConfig);
  EXPECT_TRUE(model.isDiarization());
  EXPECT_FALSE(model.isSortformer());
  EXPECT_FLOAT_EQ(
      model.getDiarizationThreshold(),
      ParakeetConfig::DEFAULT_NEMOTRON_DIARIZATION_THRESHOLD);
  EXPECT_EQ(
      model.getDiarizationMinSegmentMs(),
      ParakeetConfig::DEFAULT_NEMOTRON_DIARIZATION_MIN_SEGMENT_MS);
}

TEST_F(ParakeetModelTest, UnknownMetadataPreservesModelTypeFallback) {
  EXPECT_EQ(
      ParakeetModel::modelTypeFromMetadata("unknown", ModelType::EOU),
      ModelType::EOU);
}

TEST_F(ParakeetModelTest, SaveLoadParamsAcceptsConfigButIgnoresOthers) {
  ParakeetModel m(cfg);
  m.saveLoadParams(cfg);
  m.saveLoadParams(42);            // template overload, no-op
  m.saveLoadParams(std::string{}); // template overload, no-op
}

// ─────────────────────────────────────────────────────────────────────
//  Lifecycle without a real GGUF on disk
// ─────────────────────────────────────────────────────────────────────

TEST_F(ParakeetModelTest, IsLoadedStartsFalse) {
  ParakeetModel m(cfg);
  EXPECT_FALSE(m.isLoaded());
}

TEST_F(ParakeetModelTest, EndOfStreamFlagsState) {
  ParakeetModel m(cfg);
  EXPECT_FALSE(m.isStreamEnded());
  m.endOfStream();
  EXPECT_TRUE(m.isStreamEnded());
}

TEST_F(ParakeetModelTest, ResetClearsStreamEndedAndDoesNotThrow) {
  ParakeetModel m(cfg);
  m.endOfStream();
  EXPECT_TRUE(m.isStreamEnded());
  EXPECT_NO_THROW(m.reset());
  EXPECT_FALSE(m.isStreamEnded());
}

TEST_F(ParakeetModelTest, UnloadOnUnloadedModelIsHarmless) {
  ParakeetModel m(cfg);
  EXPECT_NO_THROW(m.unload());
  EXPECT_NO_THROW(m.unloadWeights());
  EXPECT_FALSE(m.isLoaded());
}

TEST_F(ParakeetModelTest, InitializeBackendDoesNotThrow) {
  ParakeetModel m(cfg);
  EXPECT_NO_THROW(m.initializeBackend());
}

TEST_F(ParakeetModelTest, LoadWithoutWeightsThrows) {
  ParakeetModel m(cfg);
  EXPECT_THROW(m.load(), std::exception);
  EXPECT_FALSE(m.isLoaded());
}

// ─────────────────────────────────────────────────────────────────────
//  Weight loading -- byte-stream paths
// ─────────────────────────────────────────────────────────────────────

TEST_F(ParakeetModelTest, SetWeightsForFileIgnoresNonGgufFilename) {
  ParakeetModel m(cfg);
  const std::vector<uint8_t> bogus(1024, 0xAB);
  m.set_weights_for_file(
      "vocab.txt",
      std::span<const uint8_t>(bogus.data(), bogus.size()),
      /*completed=*/true);
  // Loading still throws because no GGUF was provided.
  EXPECT_THROW(m.load(), std::exception);
}

TEST_F(ParakeetModelTest, SetWeightsForFileIgnoresIncompleteFlag) {
  ParakeetModel m(cfg);
  const std::vector<uint8_t> bogus(64, 0x42);
  m.set_weights_for_file(
      "model.gguf",
      std::span<const uint8_t>(bogus.data(), bogus.size()),
      /*completed=*/false);
  // No `completed=true` means no load attempt yet -- load() should
  // throw because the GGUF buffer is "in flight".
  EXPECT_THROW(m.load(), std::exception);
}

TEST_F(ParakeetModelTest, SetWeightsForFileWithEmptyChunk) {
  ParakeetModel m(cfg);
  m.set_weights_for_file(
      "model.gguf",
      std::span<const uint8_t>(),
      /*completed=*/true);
  // Even with `completed=true`, an empty buffer is invalid GGUF.
  EXPECT_THROW(m.load(), std::exception);
}

TEST_F(ParakeetModelTest, SetWeightsForFileTemplateOverloadIsHarmless) {
  ParakeetModel m(cfg);
  EXPECT_NO_THROW(m.set_weights_for_file("model.gguf", 1234));
  EXPECT_NO_THROW(m.set_weights_for_file("model.gguf", std::string{"abc"}));
}

// ─────────────────────────────────────────────────────────────────────
//  process() and process(any) dispatching
// ─────────────────────────────────────────────────────────────────────

TEST_F(ParakeetModelTest, ProcessEmptyAudioDoesNotCrashOrEmitOutput) {
  ParakeetModel m(cfg);
  ParakeetModel::Input empty;
  EXPECT_NO_THROW(m.process(empty));
}

TEST_F(ParakeetModelTest, ProcessAnyAcceptsAudioInput) {
  ParakeetModel m(cfg);
  ParakeetModel::Input audio(16000, 0.0f);
  auto result = m.process(std::any(audio));
  ASSERT_TRUE(result.has_value());
  auto out = std::any_cast<ParakeetModel::Output>(result);
  // Without a loaded GGUF the model emits a "[Model not loaded]"
  // sentinel transcript -- still a valid Output.
  ASSERT_FALSE(out.empty());
  EXPECT_FALSE(out.front().text.empty());
}

TEST_F(ParakeetModelTest, ProcessAnyAcceptsAnyInputWrapper) {
  ParakeetModel m(cfg);
  ParakeetModel::AnyInput wrap{ParakeetModel::Input(8000, 0.0f)};
  EXPECT_NO_THROW(m.process(std::any(wrap)));
}

TEST_F(ParakeetModelTest, ProcessAnyRejectsUnsupportedInputType) {
  ParakeetModel m(cfg);
  EXPECT_THROW(
      m.process(std::any(std::string("not audio"))), std::invalid_argument);
}

TEST_F(ParakeetModelTest, ProcessWithCallbackReturnsOutput) {
  ParakeetModel m(cfg);
  ParakeetModel::Input audio(8000, 0.0f);
  bool called = false;
  auto out = m.process(audio, [&](const ParakeetModel::Output& o) {
    called = true;
    EXPECT_FALSE(o.empty());
  });
  EXPECT_TRUE(called);
  EXPECT_FALSE(out.empty());
}

TEST_F(ParakeetModelTest, SetOnSegmentCallbackFiresPerProcessCall) {
  ParakeetModel m(cfg);
  int hits = 0;
  m.setOnSegmentCallback([&](const Transcript&) { ++hits; });
  m.process(ParakeetModel::Input(4000, 0.0f));
  EXPECT_EQ(hits, 1);
  m.process(ParakeetModel::Input(4000, 0.0f));
  EXPECT_EQ(hits, 2);
}

TEST_F(ParakeetModelTest, AddTranscriptionAppendsToOutput) {
  ParakeetModel m(cfg);
  Transcript t;
  t.text = "hello";
  m.addTranscription(t);
  auto out = m.process(
      ParakeetModel::Input(1000, 0.0f), [](const ParakeetModel::Output&) {});
  // The custom transcription survives + the new one is appended.
  ASSERT_GE(out.size(), 2u);
  EXPECT_EQ(out.front().text, "hello");
}

// ─────────────────────────────────────────────────────────────────────
//  Cancellation
// ─────────────────────────────────────────────────────────────────────

TEST_F(ParakeetModelTest, CancelBeforeProcessDoesNotPoisonNextRun) {
  ParakeetModel m(cfg);
  m.cancel(); // generation 0 cancel
  EXPECT_NO_THROW(m.process(ParakeetModel::Input(4000, 0.0f)));
}

TEST_F(ParakeetModelTest, CancelBeforeProcessAnyDoesNotPoisonNextRun) {
  ParakeetModel m(cfg);
  m.cancel();
  auto result = m.process(std::any(ParakeetModel::Input(4000, 0.0f)));
  EXPECT_TRUE(result.has_value());
}

// ─────────────────────────────────────────────────────────────────────
//  RuntimeStats shape + accumulation
// ─────────────────────────────────────────────────────────────────────

TEST_F(ParakeetModelTest, RuntimeStatsExposeExpectedKeys) {
  ParakeetModel m(cfg);
  auto stats = m.runtimeStats();
  EXPECT_TRUE(hasStatKey(stats, "processCalls"));
  EXPECT_TRUE(hasStatKey(stats, "totalSamples"));
  EXPECT_TRUE(hasStatKey(stats, "totalTokens"));
  EXPECT_TRUE(hasStatKey(stats, "totalTranscriptions"));
  EXPECT_TRUE(hasStatKey(stats, "totalWallMs"));
  EXPECT_TRUE(hasStatKey(stats, "modelLoadMs"));
  EXPECT_TRUE(hasStatKey(stats, "backendDevice"));
  EXPECT_TRUE(hasStatKey(stats, "backendId"));
  EXPECT_TRUE(hasStatKey(stats, "encoderOnCoreml"));
  // Pre-load defaults: model never opened the engine -> CPU / id=0, and the
  // Core ML encoder sidecar is inactive (0), so the encoder stays on ggml.
  EXPECT_EQ(findStatInt(stats, "backendDevice"), 0);
  EXPECT_EQ(findStatInt(stats, "backendId"), 0);
  EXPECT_EQ(findStatInt(stats, "encoderOnCoreml"), 0);
}

TEST_F(ParakeetModelTest, RuntimeStatsAccumulateAcrossCalls) {
  ParakeetModel m(cfg);
  EXPECT_EQ(findStatInt(m.runtimeStats(), "processCalls"), 0);

  m.process(ParakeetModel::Input(8000, 0.0f));
  EXPECT_EQ(findStatInt(m.runtimeStats(), "processCalls"), 1);
  EXPECT_EQ(findStatInt(m.runtimeStats(), "totalSamples"), 8000);

  m.process(ParakeetModel::Input(8000, 0.0f));
  EXPECT_EQ(findStatInt(m.runtimeStats(), "processCalls"), 2);
  EXPECT_EQ(findStatInt(m.runtimeStats(), "totalSamples"), 16000);
}

TEST_F(ParakeetModelTest, RecordTranscriptionResultAccumulatesStageStats) {
  ParakeetModel m(cfg);
  pkt::EngineResult result;
  result.encoder_ms = 12.0;
  result.decode_ms = 3.0;
  result.preprocess_ms = 2.0;
  result.encoder_frames = 50;
  result.token_ids = {1, 2, 3};

  m.recordTranscriptionResult(result);
  m.recordTranscriptionResult(result);

  const auto stats = m.runtimeStats();
  EXPECT_EQ(findStatInt(stats, "encoderMs"), 24);
  EXPECT_EQ(findStatInt(stats, "decoderMs"), 6);
  EXPECT_EQ(findStatInt(stats, "melSpecMs"), 4);
  EXPECT_EQ(findStatInt(stats, "totalEncodedFrames"), 100);
  EXPECT_EQ(findStatInt(stats, "totalTokens"), 6);
}

TEST_F(ParakeetModelTest, RecordDiarizationResultAccumulatesStageStats) {
  ParakeetModel m(cfg);
  pkt::DiarizationResult result;
  result.encoder_ms = 12.0;
  result.decode_ms = 3.0;
  result.preprocess_ms = 2.0;
  result.n_frames = 50;

  m.recordDiarizationResult(result);
  m.recordDiarizationResult(result);

  const auto stats = m.runtimeStats();
  EXPECT_EQ(findStatInt(stats, "encoderMs"), 24);
  EXPECT_EQ(findStatInt(stats, "decoderMs"), 6);
  EXPECT_EQ(findStatInt(stats, "melSpecMs"), 4);
  EXPECT_EQ(findStatInt(stats, "totalEncodedFrames"), 100);
}

TEST_F(ParakeetModelTest, EncoderUsedCoremlAbsentWithoutOfflineTranscription) {
  ParakeetModel m(cfg);
  EXPECT_FALSE(hasStatKey(m.runtimeStats(), "encoderUsedCoreml"));
}

TEST_F(ParakeetModelTest, EncoderUsedCoremlSetWhenDiarizationRanOnCoreml) {
  ParakeetModel m(cfg);
  m.recordDiarizationResult(makeDiarizationResult(true));

  const auto stats = m.runtimeStats();
  ASSERT_TRUE(hasStatKey(stats, "encoderUsedCoreml"));
  EXPECT_EQ(findStatInt(stats, "encoderUsedCoreml"), 1);
}

TEST_F(ParakeetModelTest, EncoderUsedCoremlZeroWhenDiarizationRanOnGgml) {
  ParakeetModel m(cfg);
  m.recordDiarizationResult(makeDiarizationResult(false));

  const auto stats = m.runtimeStats();
  ASSERT_TRUE(hasStatKey(stats, "encoderUsedCoreml"));
  EXPECT_EQ(findStatInt(stats, "encoderUsedCoreml"), 0);
}

TEST_F(ParakeetModelTest, EncoderUsedCoremlSetWhenEveryCallRanOnCoreml) {
  ParakeetModel m(cfg);
  m.recordTranscriptionResult(makeEngineResult(true));
  m.recordTranscriptionResult(makeEngineResult(true));

  const auto stats = m.runtimeStats();
  ASSERT_TRUE(hasStatKey(stats, "encoderUsedCoreml"));
  EXPECT_EQ(findStatInt(stats, "encoderUsedCoreml"), 1);
}

TEST_F(ParakeetModelTest, EncoderUsedCoremlZeroWhenEncoderRanOnGgml) {
  ParakeetModel m(cfg);
  m.recordTranscriptionResult(makeEngineResult(false));

  const auto stats = m.runtimeStats();
  ASSERT_TRUE(hasStatKey(stats, "encoderUsedCoreml"));
  EXPECT_EQ(findStatInt(stats, "encoderUsedCoreml"), 0);
}

TEST_F(ParakeetModelTest, EncoderUsedCoremlZeroWhenOneCallFellBackToGgml) {
  ParakeetModel m(cfg);
  m.recordTranscriptionResult(makeEngineResult(true));
  m.recordTranscriptionResult(makeEngineResult(false));
  m.recordTranscriptionResult(makeEngineResult(true));

  EXPECT_EQ(findStatInt(m.runtimeStats(), "encoderUsedCoreml"), 0);
}

TEST_F(ParakeetModelTest, EncoderUsedCoremlStartsOverForEachJob) {
  ParakeetModel m(cfg);
  m.recordTranscriptionResult(makeEngineResult(false));
  ASSERT_TRUE(hasStatKey(m.runtimeStats(), "encoderUsedCoreml"));

  m.process(std::any(ParakeetModel::Input(4000, 0.0f)));

  EXPECT_FALSE(hasStatKey(m.runtimeStats(), "encoderUsedCoreml"));
}

TEST_F(ParakeetModelTest, BackendLabelsAbsentBeforeAnyCall) {
  ParakeetModel m(cfg);
  const auto stats = m.runtimeStats();
  EXPECT_FALSE(hasStatKey(stats, "encoderBackend"));
  EXPECT_FALSE(hasStatKey(stats, "diarizerBackend"));
  EXPECT_FALSE(hasStatKey(stats, "coremlPending"));
}

TEST_F(ParakeetModelTest, EncoderBackendReportsTheLabelEveryCallShared) {
  ParakeetModel m(cfg);
  m.recordTranscriptionResult(makeLabelledResult("coreml-ane"));
  m.recordTranscriptionResult(makeLabelledResult("coreml-ane"));

  const auto stats = m.runtimeStats();
  EXPECT_EQ(findStatStr(stats, "encoderBackend"), "coreml-ane");
  EXPECT_FALSE(hasStatKey(stats, "diarizerBackend"));
  ASSERT_TRUE(hasStatKey(stats, "coremlPending"));
  EXPECT_EQ(findStatInt(stats, "coremlPending"), 0);
}

TEST_F(ParakeetModelTest, EncoderBackendIsMixedWhenASidecarWasPending) {
  ParakeetModel m(cfg);
  m.recordTranscriptionResult(makeLabelledResult("ggml", true));
  m.recordTranscriptionResult(makeLabelledResult("coreml-ane"));

  const auto stats = m.runtimeStats();
  EXPECT_EQ(findStatStr(stats, "encoderBackend"), "mixed");
  EXPECT_EQ(findStatInt(stats, "coremlPending"), 1);
}

TEST_F(ParakeetModelTest, DiarizerBackendIsReportedApartFromTheEncoder) {
  ParakeetModel m(cfg);
  m.recordDiarizationResult(makeLabelledDiarization("coreml-all"));
  m.recordTranscriptionResult(makeLabelledResult("ggml"));

  const auto stats = m.runtimeStats();
  EXPECT_EQ(findStatStr(stats, "diarizerBackend"), "coreml-all");
  EXPECT_EQ(findStatStr(stats, "encoderBackend"), "ggml");
  EXPECT_EQ(findStatInt(stats, "coremlPending"), 0);
}

TEST_F(ParakeetModelTest, CoremlPendingReportedForDiarizationAlone) {
  ParakeetModel m(cfg);
  m.recordDiarizationResult(makeLabelledDiarization("ggml", true));

  const auto stats = m.runtimeStats();
  EXPECT_EQ(findStatStr(stats, "diarizerBackend"), "ggml");
  EXPECT_FALSE(hasStatKey(stats, "encoderBackend"));
  EXPECT_EQ(findStatInt(stats, "coremlPending"), 1);
}

TEST_F(ParakeetModelTest, BackendLabelsStartOverForEachJob) {
  ParakeetModel m(cfg);
  m.recordDiarizationResult(makeLabelledDiarization("ggml", true));
  m.recordTranscriptionResult(makeLabelledResult("ggml", true));
  ASSERT_TRUE(hasStatKey(m.runtimeStats(), "coremlPending"));

  m.process(std::any(ParakeetModel::Input(4000, 0.0f)));

  const auto stats = m.runtimeStats();
  EXPECT_FALSE(hasStatKey(stats, "encoderBackend"));
  EXPECT_FALSE(hasStatKey(stats, "diarizerBackend"));
  EXPECT_FALSE(hasStatKey(stats, "coremlPending"));
}

TEST_F(ParakeetModelTest, CoremlStatusIsEmptyBeforeLoad) {
  ParakeetModel m(cfg);
  EXPECT_FALSE(m.coremlStatus().has_value());
  EXPECT_ANY_THROW(
      (void)m.coremlPrewarm(pkt::CoremlOptions::Prewarm::all, false));
}

TEST_F(ParakeetModelTest, EncoderOnCoremlKeepsReportingLoadStatus) {
  ParakeetModel m(cfg);
  m.recordTranscriptionResult(makeEngineResult(true));

  const auto stats = m.runtimeStats();
  EXPECT_EQ(findStatInt(stats, "encoderOnCoreml"), 0);
  EXPECT_EQ(findStatInt(stats, "encoderUsedCoreml"), 1);
}

TEST_F(ParakeetModelTest, DecoderUsedCoremlAbsentWithoutOfflineTranscription) {
  ParakeetModel m(cfg);
  EXPECT_FALSE(hasStatKey(m.runtimeStats(), "decoderUsedCoreml"));
}

TEST_F(ParakeetModelTest, DecoderUsedCoremlAbsentAfterDiarizationOnly) {
  ParakeetModel m(cfg);
  m.recordDiarizationResult(makeDiarizationResult(true));

  const auto stats = m.runtimeStats();
  EXPECT_TRUE(hasStatKey(stats, "encoderUsedCoreml"));
  EXPECT_FALSE(hasStatKey(stats, "decoderUsedCoreml"));
}

TEST_F(ParakeetModelTest, DecoderUsedCoremlSetWhenEveryCallDecodedOnCoreml) {
  ParakeetModel m(cfg);
  m.recordTranscriptionResult(makeDecodedResult(true));
  m.recordTranscriptionResult(makeDecodedResult(true));

  const auto stats = m.runtimeStats();
  ASSERT_TRUE(hasStatKey(stats, "decoderUsedCoreml"));
  EXPECT_EQ(findStatInt(stats, "decoderUsedCoreml"), 1);
}

TEST_F(ParakeetModelTest, DecoderUsedCoremlZeroWhenOneCallDecodedNatively) {
  ParakeetModel m(cfg);
  m.recordTranscriptionResult(makeDecodedResult(true));
  m.recordTranscriptionResult(makeDecodedResult(false));

  const auto stats = m.runtimeStats();
  ASSERT_TRUE(hasStatKey(stats, "decoderUsedCoreml"));
  EXPECT_EQ(findStatInt(stats, "decoderUsedCoreml"), 0);
}

TEST_F(ParakeetModelTest, DecoderUsedCoremlIsIndependentOfTheEncoderRoute) {
  ParakeetModel m(cfg);
  m.recordTranscriptionResult(makeEngineResult(true));

  const auto stats = m.runtimeStats();
  EXPECT_EQ(findStatInt(stats, "encoderUsedCoreml"), 1);
  EXPECT_EQ(findStatInt(stats, "decoderUsedCoreml"), 0);
}

TEST_F(ParakeetModelTest, DecoderUsedCoremlStartsOverForEachJob) {
  ParakeetModel m(cfg);
  m.recordTranscriptionResult(makeDecodedResult(true));
  ASSERT_TRUE(hasStatKey(m.runtimeStats(), "decoderUsedCoreml"));

  m.process(std::any(ParakeetModel::Input(4000, 0.0f)));

  EXPECT_FALSE(hasStatKey(m.runtimeStats(), "decoderUsedCoreml"));
}

// ─────────────────────────────────────────────────────────────────────
//  Static helpers
// ─────────────────────────────────────────────────────────────────────

TEST(ParakeetStaticHelpers, PreprocessAudioDataS16LeNormalises) {
  // Two int16_t samples: 16384 → 0.5, -16384 → -0.5
  std::vector<uint8_t> raw = {0x00, 0x40, 0x00, 0xC0};
  auto out = ParakeetModel::preprocessAudioData(raw, "s16le");
  ASSERT_EQ(out.size(), 2u);
  EXPECT_NEAR(out[0], 0.5f, 1e-6f);
  EXPECT_NEAR(out[1], -0.5f, 1e-6f);
}

TEST(ParakeetStaticHelpers, PreprocessAudioDataRejectsUnknownFormat) {
  std::vector<uint8_t> raw(8, 0);
  EXPECT_THROW(
      ParakeetModel::preprocessAudioData(raw, "f32le"), std::exception);
}

// ─────────────────────────────────────────────────────────────────────
//  GGUF-on-disk smoke: only run when QVAC_TEST_GGUF points at a real
//  file. Covers the happy-path setWeightsForFile + load + process loop
//  end-to-end.
// ─────────────────────────────────────────────────────────────────────

TEST_F(ParakeetModelTest, GgufLoadAndProcessRealAudioIfAvailable) {
  const auto path = ggufTestPath();
  if (path.empty() || !std::filesystem::exists(path)) {
    GTEST_SKIP() << "Set QVAC_TEST_GGUF to a parakeet GGUF to enable.";
  }
  ParakeetModel m(cfg);
  auto bytes = readFileBytes(path);
  ASSERT_FALSE(bytes.empty());

  m.set_weights_for_file(
      "model.gguf",
      std::span<const uint8_t>(bytes.data(), bytes.size()),
      /*completed=*/true);
  EXPECT_NO_THROW(m.load());
  EXPECT_TRUE(m.isLoaded());
  EXPECT_GT(findStatInt(m.runtimeStats(), "modelLoadMs"), 0);

  // Silent input still produces an Output; we just want a no-crash.
  auto out = m.process(
      ParakeetModel::Input(16000, 0.0f), [](const ParakeetModel::Output&) {});
  EXPECT_FALSE(out.empty());
  EXPECT_NO_THROW(m.unload());
  EXPECT_FALSE(m.isLoaded());
}

TEST_F(ParakeetModelTest, GgufStreambufOverloadIfAvailable) {
  const auto path = ggufTestPath();
  if (path.empty() || !std::filesystem::exists(path)) {
    GTEST_SKIP() << "Set QVAC_TEST_GGUF to a parakeet GGUF to enable.";
  }
  ParakeetModel m(cfg);
  auto bytes = readFileBytes(path);
  ASSERT_FALSE(bytes.empty());

  auto sb = std::make_unique<TestStreamBuf>(std::move(bytes));
  m.setWeightsForFile("model.gguf", std::move(sb));
  EXPECT_NO_THROW(m.load());
  EXPECT_TRUE(m.isLoaded());
}

// cancel() runs on the caller's thread while the processing thread opens
// and destroys streaming sessions: load() opens one, unload() destroys it,
// and each framework run closes and reopens it. cancel() must never call
// into a session the other thread has already destroyed. Under the
// sanitizer build cpp:tests uses, that is a heap-use-after-free; any GGUF
// works, since every model type opens a streaming session.
TEST_F(ParakeetModelTest, GgufCancelRacesStreamingSessionLifecycleIfAvailable) {
  const auto path = ggufTestPath();
  if (path.empty() || !std::filesystem::exists(path)) {
    GTEST_SKIP() << "Set QVAC_TEST_GGUF to a parakeet GGUF to enable.";
  }
  cfg.modelPath = path;
  cfg.streaming = true;
  ParakeetModel m(cfg);

  std::atomic<bool> stop{false};
  std::atomic<int64_t> cancels{0};
  std::thread canceller([&] {
    while (!stop.load(std::memory_order_relaxed)) {
      m.cancel();
      cancels.fetch_add(1, std::memory_order_relaxed);
      std::this_thread::yield();
    }
  });

  constexpr int kCycles = 8;
  const ParakeetModel::Input chunk(8000, 0.01f);
  for (int i = 0; i < kCycles; ++i) {
    EXPECT_NO_THROW(m.load());
    // A run the canceller stops is a valid outcome: only memory safety is
    // under test here.
    try {
      m.process(chunk);
    } catch (const std::exception&) {
    }
    EXPECT_NO_THROW(m.unload());
  }
  stop.store(true, std::memory_order_relaxed);
  canceller.join();
  EXPECT_GT(cancels.load(), 0);
}

// getBackendInfo() runs on the JS thread while activate() runs load() on a
// worker, and load() writes the backend fields it reports. The reads must
// not race those writes; a ThreadSanitizer build reports any that do.
TEST_F(ParakeetModelTest, GgufBackendReadsDuringLoadIfAvailable) {
  const auto path = ggufTestPath();
  if (path.empty() || !std::filesystem::exists(path)) {
    GTEST_SKIP() << "Set QVAC_TEST_GGUF to a parakeet GGUF to enable.";
  }
  cfg.modelPath = path;

  constexpr int kLoads = 3;
  int64_t reads = 0;
  size_t sink = 0;
  for (int i = 0; i < kLoads; ++i) {
    ParakeetModel m(cfg);
    std::atomic<bool> loaded{false};
    std::thread loader([&] {
      EXPECT_NO_THROW(m.load());
      loaded.store(true, std::memory_order_release);
    });
    // Reads sizes rather than copies, which ThreadSanitizer does not reliably
    // flag.
    while (!loaded.load(std::memory_order_acquire)) {
      sink += m.getBackendName().size() + m.getBackendDescription().size() +
              m.getEncoderBackend().size() + m.getModelTypeName().size();
      sink += static_cast<size_t>(
          m.getBackendDeviceClass() + m.getBackendId() +
          m.getEncoderOnCoreml() + (m.supportsCacheAwareStreaming() ? 1 : 0));
      ++reads;
    }
    loader.join();
    EXPECT_FALSE(m.getModelTypeName().empty());
  }
  EXPECT_GT(reads, 0);
  EXPECT_GT(sink, 0U);
}

// An engine failure leaves process() as InferenceFailed, which the
// scheduler reports on the job's error channel, and the model stays usable.
TEST_F(ParakeetModelTest, GgufEngineFailureThrowsInferenceFailedIfAvailable) {
  const auto path = ggufTestPath();
  if (path.empty() || !std::filesystem::exists(path)) {
    GTEST_SKIP() << "Set QVAC_TEST_GGUF to a parakeet GGUF to enable.";
  }
  cfg.modelPath = path;
  ParakeetModel m(cfg);
  ASSERT_NO_THROW(m.load());
  const ParakeetModel::Input input(16000, 0.0f);

  m.setInferenceHookForTesting(
      [] { throw std::runtime_error("engine exploded"); });
  try {
    m.process(std::any(input));
    FAIL() << "an engine failure must not complete the run";
  } catch (const qvac_errors::StatusError& e) {
    EXPECT_EQ(
        e.codeString(),
        qvac::asrggml::errors::parakeet::makeStatus(
            qvac::asrggml::errors::parakeet::Code::InferenceFailed, "")
            .codeString());
    EXPECT_NE(std::string(e.what()).find("engine exploded"), std::string::npos)
        << e.what();
  }

  m.setInferenceHookForTesting(nullptr);
  EXPECT_NO_THROW(m.process(std::any(input)));
}

// A framework-path streaming run fails when decoding its final window
// fails, instead of completing with partial output, and the next run gets a
// fresh session.
TEST_F(ParakeetModelTest, GgufStreamingTailDecodeFailureFailsRunIfAvailable) {
  const auto path = ggufTestPath();
  if (path.empty() || !std::filesystem::exists(path)) {
    GTEST_SKIP() << "Set QVAC_TEST_GGUF to a parakeet GGUF to enable.";
  }
  cfg.modelPath = path;
  cfg.streaming = true;
  ParakeetModel m(cfg);
  ASSERT_NO_THROW(m.load());
  const ParakeetModel::Input input(16000, 0.0f);

  m.setStreamingFinalizeHookForTesting(
      [] { throw std::runtime_error("tail decode failed"); });
  try {
    m.process(std::any(input));
    FAIL() << "a failed tail decode must not complete the run";
  } catch (const qvac_errors::StatusError& e) {
    EXPECT_EQ(
        e.codeString(),
        qvac::asrggml::errors::parakeet::makeStatus(
            qvac::asrggml::errors::parakeet::Code::InferenceFailed, "")
            .codeString());
    EXPECT_NE(
        std::string(e.what()).find("tail decode failed"), std::string::npos)
        << e.what();
  }

  m.setStreamingFinalizeHookForTesting(nullptr);
  std::any result;
  ASSERT_NO_THROW(result = m.process(std::any(input)));
  EXPECT_FALSE(std::any_cast<ParakeetModel::Output>(result).empty())
      << "the next run on a fresh session reports its result";
}

// The deterministic half of the race above: hold cancel() inside the
// session call while another thread unloads. unload() destroys the session,
// so it must wait until cancel() is done with it.
TEST_F(ParakeetModelTest, GgufUnloadWaitsForInFlightSessionCancelIfAvailable) {
  const auto path = ggufTestPath();
  if (path.empty() || !std::filesystem::exists(path)) {
    GTEST_SKIP() << "Set QVAC_TEST_GGUF to a parakeet GGUF to enable.";
  }
  cfg.modelPath = path;
  cfg.streaming = true;
  ParakeetModel m(cfg);
  ASSERT_NO_THROW(m.load());

  std::promise<void> entered;
  std::promise<void> release;
  std::shared_future<void> released = release.get_future().share();
  std::atomic<int> hookCalls{0};
  m.setSessionCancelHookForTesting([&] {
    if (hookCalls.fetch_add(1) != 0)
      return;
    entered.set_value();
    released.wait();
  });

  std::thread canceller([&] { m.cancel(); });
  const auto reached = entered.get_future().wait_for(std::chrono::seconds(10));
  if (reached != std::future_status::ready) {
    // The hook may still enter after the wait gave up; release it first so
    // the join below cannot hang on it.
    release.set_value();
    canceller.join();
    FAIL() << "cancel() did not reach the open streaming session";
  }

  std::atomic<bool> unloaded{false};
  std::thread unloader([&] {
    m.unload();
    unloaded.store(true);
  });
  // Ample time for unload() to destroy the session if nothing stops it.
  std::this_thread::sleep_for(std::chrono::milliseconds(200));
  EXPECT_FALSE(unloaded.load())
      << "unload() destroyed the session while cancel() was still in it";

  release.set_value();
  canceller.join();
  unloader.join();
  EXPECT_TRUE(unloaded.load());
  EXPECT_FALSE(m.isLoaded());
}

// ─────────────────────────────────────────────────────────────────────
//  Merged error table (AsrErrors.hpp)
// ─────────────────────────────────────────────────────────────────────

TEST(ParakeetErrors, ReloadNotSupportedStatus) {
  using namespace qvac::asrggml::errors::parakeet;
  auto status = makeStatus(
      Code::ReloadNotSupported,
      "reload is not supported for the parakeet engine");
  EXPECT_EQ(status.codeString(), "[ Parakeet :: ReloadNotSupported ]");
  EXPECT_EQ(
      std::string(status.what()),
      "reload is not supported for the parakeet engine");
}

TEST(ParakeetErrors, ToStringCoversEveryCode) {
  using namespace qvac::asrggml::errors::parakeet;
  EXPECT_EQ(toString(Code::EncoderNotLoaded), "EncoderNotLoaded");
  EXPECT_EQ(toString(Code::InferenceFailed), "InferenceFailed");
  EXPECT_EQ(toString(Code::ModelNotReady), "ModelNotReady");
  EXPECT_EQ(toString(Code::ReloadNotSupported), "ReloadNotSupported");
  EXPECT_EQ(toString(static_cast<Code>(255)), "UnknownError");
}
