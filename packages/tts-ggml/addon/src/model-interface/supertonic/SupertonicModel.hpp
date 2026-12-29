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
#include "model-interface/CoremlSupport.hpp"
#include "model-interface/supertonic/SupertonicConfig.hpp"

namespace tts_cpp::supertonic {
class Engine;
}
namespace tts_cpp::lavasr {
class Enhancer;
class Denoiser;
}

namespace qvac::ttsggml::supertonic {

class SupertonicModel
    : public qvac_lib_inference_addon_cpp::model::IModel,
      public qvac_lib_inference_addon_cpp::model::IModelCancel,
      public qvac_lib_inference_addon_cpp::model::IModelAsyncLoad,
      public ICoremlModel {
public:
  using Input = std::string;
  using Output = std::vector<int16_t>;
  using ChunkCallback = std::function<void(
      std::vector<int16_t>&& pcm, int chunkIndex, bool isLast)>;

  struct AnyInput {
    std::string text;
    /** Non-empty = native streaming when the config sets streamChunkTokens > 0;
     * empty = batch. */
    ChunkCallback chunkCallback;
    bool warmUp = false;
  };

  explicit SupertonicModel(SupertonicConfig config);
  ~SupertonicModel() noexcept override;

  std::string getName() const override { return "SupertonicModel"; }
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
  // AddonCpp::activate() (wrapped in JsAsyncTask::run by
  // addon_js::activate) calls this on a worker thread; load() is
  // idempotent.
  void waitForLoadInitialization() override { load(); }
  void setWeightsForFile(
      const std::string&,
      std::unique_ptr<std::basic_streambuf<char>>&&) override {}

  void setConfig(SupertonicConfig config) { cfg_ = std::move(config); }
  const SupertonicConfig& config() const { return cfg_; }

  int sampleRate() const { return sampleRate_; }

private:
  struct SynthesizeResult {
    Output pcm;
    /** True when the chunks were already published through the callback. */
    bool wasStreaming = false;
  };
  SynthesizeResult
  synthesize(const std::string& text, const ChunkCallback& chunkCallback);
  static void validateConfig(const SupertonicConfig& cfg);

  void loadLocked();
  void unloadLocked();

  SupertonicConfig cfg_;

  mutable std::mutex engineMu_;
  std::shared_ptr<tts_cpp::supertonic::Engine> engine_;
  // LavaSR enhancer: loaded alongside the engine when
  // cfg_.enhancerGgufPath is set; null disables enhancement. Holds only
  // const weights, so it is safe to share across concurrent enhance() calls.
  std::shared_ptr<tts_cpp::lavasr::Enhancer> enhancer_;
  // LavaSR denoiser (runs before the enhancer, rate-preserving): loaded when
  // cfg_.denoiserGgufPath is set; null disables denoising. The tts-cpp UL-UNAS
  // forward is implemented in qvac-fabric-speech.cpp PR #78. Holds only const
  // weights, safe to share across concurrent denoise() calls.
  std::shared_ptr<tts_cpp::lavasr::Denoiser> denoiser_;

  std::atomic_bool jobInProgress_{false};

  // Mirrors ChatterboxModel::cancelRequested_: a JS-side cancel issued
  // between two run() calls (or before the first one) sets this flag;
  // process() consumes it on entry so a stale cancel doesn't poison the
  // next synthesis.  cancel() also forwards to the underlying engine,
  // but the per-process reset here is defence-in-depth against
  // tts_cpp::supertonic::Engine ever growing a sticky cancel flag.
  mutable std::atomic_bool cancelRequested_{false};

  double totalTime_ = 0.0;
  double audioDurationMs_ = 0.0;
  int64_t totalSamples_ = 0;
  double realTimeFactor_ = 0.0;
  double tokensPerSecond_ = 0.0;
  size_t textLength_ = 0;
  int sampleRate_ = 44100;

  int backendDevice_ = 0;
  int backendId_ = 0;
  bool gpuUnsupported_ = false;
  std::string backendName_ = "CPU";
  // Where the last synthesis ran the vocoder: "ggml", a Core ML label or
  // "mixed" (SynthesisResult::vocoder_synthesis_backend).
  std::string vocoderBackend_ = "ggml";
  bool coremlPending_ = false;

  // LavaSR enhancer backend, surfaced in runtimeStats so a host / GPU smoke
  // test can confirm the enhancer network actually engaged the GPU (it uses the
  // same useGPU/nGpuLayers switch as the engine).  Device: -1 = no enhancer
  // loaded, 0 = CPU, 1 = GPU.  The id mirrors backendId_ and uses the same map
  // as backendIdFromName() in BackendUtils.hpp (-1 = no enhancer loaded).
  int enhancerBackendDevice_ = -1;
  int enhancerBackendId_ = -1;
  // LavaSR denoiser backend, same codes and sentinels as the enhancer's.
  int denoiserBackendDevice_ = -1;
  int denoiserBackendId_ = -1;
};
}
