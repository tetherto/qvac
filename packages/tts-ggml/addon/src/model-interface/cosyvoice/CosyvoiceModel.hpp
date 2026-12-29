#pragma once

#include <any>
#include <atomic>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

#include "inference-addon-cpp/ModelInterfaces.hpp"
#include "inference-addon-cpp/RuntimeStats.hpp"
#include "model-interface/CoremlSupport.hpp"
#include "model-interface/cosyvoice/CosyvoiceConfig.hpp"

// Included rather than forward-declared: AnyInput holds a VoiceControls by
// value, which needs the complete type.
#include <tts-cpp/cosyvoice/engine.h>

namespace tts_cpp::lavasr {
class Enhancer;
class Denoiser;
} // namespace tts_cpp::lavasr

namespace qvac::ttsggml::cosyvoice {

struct CosyvoiceReply {
  std::vector<int16_t> pcm;
  std::vector<int> speechTokenIds;
};

class CosyvoiceModel
    : public qvac_lib_inference_addon_cpp::model::IModel,
      public qvac_lib_inference_addon_cpp::model::IModelCancel,
      public qvac_lib_inference_addon_cpp::model::IModelAsyncLoad,
      public ICoremlModel {
public:
  using Output = std::vector<int16_t>;

  // Streaming chunk sink: called per token2wav hop with 16-bit PCM. Mirrors
  // ChatterboxModel's chunkCallback so the native chunk-streaming path flows
  // through the same JS output handler.
  using ChunkCallback =
      std::function<void(std::vector<int16_t>&&, int chunkIndex, bool isLast)>;

  struct AnyInput {
    std::string text;
    // Per-call conditioning; all-empty means "use the constructor config".
    // Parity with ParlerModel::AnyInput::desc.
    tts_cpp::cosyvoice::VoiceControls controls;
    bool hasControls = false;
    ChunkCallback chunkCallback;
    bool returnSpeechTokens = false;
  };

  explicit CosyvoiceModel(CosyvoiceConfig config);
  ~CosyvoiceModel() noexcept override;

  std::string getName() const override { return "CosyvoiceModel"; }
  std::any process(const std::any& input) override;
  qvac_lib_inference_addon_cpp::RuntimeStats runtimeStats() const override;

  void cancel() const override;

  std::optional<std::string> coremlStatusJson() const override;
  std::optional<std::string>
  coremlPrewarmJson(tts_cpp::CoremlOptions::Prewarm scope, bool wait) override;

  void load();
  void unload();
  void reload();
  bool isLoaded() const {
    std::lock_guard lk(engineMu_);
    return static_cast<bool>(engine_);
  }

  // IModelAsyncLoad — the deferred load() runs on a worker thread via
  // AddonCpp::activate(); load() is idempotent.
  void waitForLoadInitialization() override { load(); }
  void setWeightsForFile(
      const std::string&,
      std::unique_ptr<std::basic_streambuf<char>>&&) override {}

  void setConfig(CosyvoiceConfig config);
  const CosyvoiceConfig& config() const { return cfg_; }

  int sampleRate() const { return sampleRate_; }

private:
  // Mirrors ParlerModel::SynthResult: on streaming, chunks are emitted via
  // onChunk and `pcm` is empty / `wasStreaming` true so process() returns an
  // empty std::any instead of a duplicated final buffer.
  struct SynthResult {
    Output pcm;
    bool wasStreaming = false;
    std::vector<int> speechTokenIds;
  };
  SynthResult synthesize(
      const std::string& text,
      const tts_cpp::cosyvoice::VoiceControls& controls,
      const ChunkCallback& onChunk);
  // Takes what actually reached the caller (see resolveEmittedAudio), not the
  // engine's native-rate SynthesisResult.
  void recordSynthesisStats(
      std::size_t outSamples, int emittedRate, float durationS,
      std::chrono::steady_clock::time_point t0,
      std::chrono::steady_clock::time_point t1);
  static void validateConfig(const CosyvoiceConfig& cfg);

  void loadLocked();
  void loadPostProcessingLocked();
  void unloadLocked();

  CosyvoiceConfig cfg_;

  mutable std::mutex engineMu_;
  std::shared_ptr<tts_cpp::cosyvoice::Engine> engine_;
  // Holds only const weights, so it is safe to share across concurrent
  // enhance() calls.
  std::shared_ptr<tts_cpp::lavasr::Enhancer> enhancer_;
  std::shared_ptr<tts_cpp::lavasr::Denoiser> denoiser_;

  std::atomic_bool jobInProgress_{false};
  mutable std::atomic_bool cancelRequested_{false};

  double totalTime_ = 0.0;
  double audioDurationMs_ = 0.0;
  int64_t totalSamples_ = 0;
  double realTimeFactor_ = 0.0;
  double tokensPerSecond_ = 0.0;
  size_t textLength_ = 0;
  int sampleRate_ = 24000;

  int backendDevice_ = 0;
  int backendId_ = 0;
  bool gpuUnsupported_ = false;
  std::string backendName_ = "CPU";

  // Device: -1 = no enhancer loaded, 0 = CPU, 1 = GPU. The id uses the same map
  // as backendIdFromName() in BackendUtils.hpp.
  int enhancerBackendDevice_ = -1;
  int enhancerBackendId_ = -1;
  // LavaSR denoiser backend, same codes and sentinels as the enhancer's.
  int denoiserBackendDevice_ = -1;
  int denoiserBackendId_ = -1;

  // Engine per-stage timings and work counters of the last synthesis.
  tts_cpp::cosyvoice::StageTimings timings_{};

  // Where the last synthesis ran the flow front-end, the HiFT F0 predictor
  // and the HiFT decoder: "ggml" or a Core ML label
  // (SynthesisResult::frontend_backend / f0_backend / hift_backend).
  std::string frontendBackend_ = "ggml";
  std::string f0Backend_ = "ggml";
  std::string hiftBackend_ = "ggml";
  bool coremlPending_ = false;
};

// Streaming is requested when the config asks for chunked output and the job
// provides a chunk sink. Free function so the contract is unit-testable without
// weights (see test_cosyvoice_config.cpp).
bool streamingRequested(const CosyvoiceConfig& cfg, bool hasChunkCallback);

// Config -> engine conditioning. Exposed for tests so the mapping cannot
// silently drop a channel; the values themselves are validated by tts-cpp.
tts_cpp::cosyvoice::VoiceControls toVoiceControls(const CosyvoiceConfig& cfg);

// Batch-only output-rate conversion. The tts-cpp CosyVoice engine ignores
// output_sample_rate, so the addon resamples the batch output itself. No-op
// unless a non-native outputSampleRate was requested. Free function so it is
// unit-testable without weights (see test_cosyvoice_config.cpp).
void resampleBatchOutput(
    const CosyvoiceConfig& cfg, tts_cpp::cosyvoice::SynthesisResult& result);

// What actually reached the caller, which is not always what the engine's
// SynthesisResult describes: while streaming with the enhancer, chunks are
// emitted at the enhancer's final rate but the result stays at the native rate.
struct EmittedAudio {
  std::size_t samples = 0;
  int sampleRate = 0;
};

EmittedAudio resolveEmittedAudio(
    bool streaming, bool enhanced, int streamFinalRate,
    std::size_t streamedSamples, std::size_t batchSamples, int batchRate);

// Maps the addon config onto tts-cpp's EngineOptions. Free function so the
// option forwarding (GPU intent, OpenCL cache dir, streaming, backends dir) is
// unit-testable without weights (see test_cosyvoice_config.cpp).
tts_cpp::cosyvoice::EngineOptions toEngineOptions(const CosyvoiceConfig& cfg);

} // namespace qvac::ttsggml::cosyvoice
