#pragma once

#include <any>
#include <atomic>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

#include "inference-addon-cpp/ModelInterfaces.hpp"
#include "inference-addon-cpp/RuntimeStats.hpp"
#include "model-interface/BackendUtils.hpp"
#include "model-interface/CoremlSupport.hpp"
#include "model-interface/parler/ParlerConfig.hpp"

namespace tts_cpp::parler {
class Engine;
struct EngineOptions;
struct SynthesisResult;
}

namespace tts_cpp::lavasr {
class Enhancer;
class Denoiser;
} // namespace tts_cpp::lavasr

namespace qvac::ttsggml::parler {

class ParlerModel : public qvac_lib_inference_addon_cpp::model::IModel,
                    public qvac_lib_inference_addon_cpp::model::IModelCancel,
                    public qvac_lib_inference_addon_cpp::model::IModelAsyncLoad,
                    public ICoremlModel {
public:
  using Input = std::string;
  using Output = std::vector<int16_t>;

  // Per-chunk callback for native streaming; wired onto addonCpp->outputQueue
  // by the JS binding. Non-empty + streamChunkTokens>0 in the config =
  // streaming.
  using ChunkCallback = std::function<void(
      std::vector<int16_t>&& pcm, int chunkIndex, bool isLast)>;

  struct AnyInput {
    std::string text;
    // Per-call description overrides (all-empty = use the constructor
    // config); merge/conflict rules in ParlerModel::synthesize.
    ParlerDescriptionFields desc;
    ChunkCallback chunkCallback;
  };

  explicit ParlerModel(ParlerConfig config);
  ~ParlerModel() noexcept override;

  std::string getName() const override { return "ParlerModel"; }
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

  // IModelAsyncLoad — see the equivalent comment on ChatterboxModel.
  void waitForLoadInitialization() override { load(); }
  void setWeightsForFile(
      const std::string&,
      std::unique_ptr<std::basic_streambuf<char>>&&) override {}

  void setConfig(ParlerConfig config);
  const ParlerConfig& config() const { return cfg_; }

  int sampleRate() const { return sampleRate_; }

  static void validateConfig(const ParlerConfig& cfg);
  static tts_cpp::parler::EngineOptions
  toEngineOptions(const ParlerConfig& cfg);
  // The description a config resolves to (explicit text, or the rendered
  // template; all-defaults renders the models' fallback caption). Throws
  // on invalid template values or same-level description conflicts.
  static std::string resolveDescription(const ParlerDescriptionFields& desc);

private:
  friend struct ParlerModelTestPeer;

  // Commit completion only if the captured engine is still installed. An old
  // call finishing after reload must not overwrite the replacement's state.
  void completeSynthesis(
      const std::shared_ptr<tts_cpp::parler::Engine>& engine,
      const tts_cpp::parler::SynthesisResult& result, double totalSeconds,
      int sampleRate, int64_t samples, size_t textLength,
      bool decoderSidecarLoaded, bool dacSidecarLoaded);

  // Caller holds engineMu_; stale captured engines cannot alter live flags.
  void recordSynthesisFailureLocked(
      const std::shared_ptr<tts_cpp::parler::Engine>& engine,
      bool decoderSidecarLoaded, bool dacSidecarLoaded);

  struct SynthResult {
    Output pcm;
    bool wasStreaming = false;
  };
  SynthResult synthesize(const AnyInput& input);

  void loadLocked();
  void unloadLocked();
  void resetCoremlLabelsLocked();

  ParlerConfig cfg_;
  ParlerConfig activeConfig_; // immutable settings of the installed engine

  mutable std::mutex engineMu_;
  std::shared_ptr<tts_cpp::parler::Engine> engine_;

  // LavaSR enhancer: loaded alongside the engine when cfg_.enhancerGgufPath is
  // set; null disables enhancement. Held by shared_ptr so an in-flight
  // synthesize() keeps its instance alive across a concurrent reload().
  std::shared_ptr<tts_cpp::lavasr::Enhancer> enhancer_;
  // LavaSR denoiser (runs before the enhancer, rate-preserving): loaded when
  // cfg_.denoiserGgufPath is set; null disables denoising.
  std::shared_ptr<tts_cpp::lavasr::Denoiser> denoiser_;

  std::atomic_bool jobInProgress_{false};

  // Mirrors SupertonicModel::cancelRequested_ (see that header).
  mutable std::atomic_bool cancelRequested_{false};

  double totalTime_ = 0.0;
  double audioDurationMs_ = 0.0;
  int64_t totalSamples_ = 0;
  double realTimeFactor_ = 0.0;
  double tokensPerSecond_ = 0.0;
  int sampleRate_ = kParlerNativeSampleRate;

  int backendDevice_ = 0;
  int backendId_ = 0;
  std::string backendName_ = "CPU";
  bool gpuUnsupported_ = false;
  bool decoderSidecarLoaded_ = false;
  bool dacSidecarLoaded_ = false;
  bool decoderOnCoreml_ = false;
  bool dacOnCoreml_ = false;
  // Where the last synthesis ran each stage: "ggml", a Core ML label or
  // "mixed" (SynthesisResult::dac_backend / decoder_backend).
  std::string dacBackend_ = "ggml";
  std::string decoderBackend_ = "ggml";
  bool coremlPending_ = false;

  // LavaSR enhancer backend, surfaced in runtimeStats so a host / GPU smoke
  // test can tell which device actually ran the enhancement.
  int enhancerBackendDevice_ = kBackendDeviceNone;
  int enhancerBackendId_ = kBackendIdNone;
  // LavaSR denoiser backend, same codes and sentinels as the enhancer's.
  int denoiserBackendDevice_ = kBackendDeviceNone;
  int denoiserBackendId_ = kBackendIdNone;
};

} // namespace qvac::ttsggml::parler
