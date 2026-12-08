#pragma once

#include <any>
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "inference-addon-cpp/ModelInterfaces.hpp"
#include "inference-addon-cpp/RuntimeStats.hpp"
#include "model-interface/CoremlSupport.hpp"
#include "model-interface/chatterbox/ChatterboxConfig.hpp"

namespace tts_cpp::chatterbox {
class Engine;
struct EngineOptions;
} // namespace tts_cpp::chatterbox
namespace tts_cpp::lavasr {
class Enhancer;
class Denoiser;
}

namespace qvac::ttsggml::chatterbox {

/**
 * Test-only view of the ChatterboxConfig -> tts_cpp EngineOptions mapping
 * (defaulted n_ctx cap, useGPU -> n_gpu_layers translation, ...).  The
 * mapping itself lives in an anonymous namespace inside
 * ChatterboxModel.cpp; production callers go through ChatterboxModel.
 */
tts_cpp::chatterbox::EngineOptions engineOptionsForTests(
    const ChatterboxConfig& cfg);

/**
 * IModel implementation that wraps the tts-cpp::tts-cpp static library
 * (Chatterbox English GGUF).  Holds a persistent
 * `tts_cpp::chatterbox::Engine` so that each {@link process} call pays only
 * the T3 autoregressive decode + S3Gen + HiFT synthesis cost.  The T3 GGUF,
 * S3Gen GGUF, and voice-conditioning tensors are loaded once in {@link load}
 * and reused until {@link unload} / destruction.
 *
 * Constructor only validates the config + records the deferred load
 * closure; the actual GGUF parse runs lazily on the first
 * {@link waitForLoadInitialization} or {@link load} call.  The JS
 * binding wraps `addon.activate()` (which calls
 * `waitForLoadInitialization`) inside `JsAsyncTask::run` so the
 * multi-hundred-MB ggml parse happens on a worker thread instead of
 * stalling the JS event loop.
 */
class ChatterboxModel
    : public qvac_lib_inference_addon_cpp::model::IModel,
      public qvac_lib_inference_addon_cpp::model::IModelCancel,
      public qvac_lib_inference_addon_cpp::model::IModelAsyncLoad,
      public ICoremlModel {
public:
  using Input = std::string;
  using InputView = std::string_view;
  using Output = std::vector<int16_t>;

  /**
   * Per-chunk callback used when native streaming is enabled.  Receives
   * each chunk's PCM (already converted to 16-bit) plus its 0-based index
   * and an `isLast` flag.  Wired from the JS binding onto
   * addonCpp->outputQueue so every chunk materialises as an onUpdate
   * event on the JS side (same pattern as llm-llamacpp's
   * per-token outputCallback).
   */
  using ChunkCallback = std::function<
      void(std::vector<int16_t>&& pcm, int chunkIndex, bool isLast)>;

  struct AnyInput {
    std::string text;
    /** Non-empty = native streaming; empty = batch.  The engine also needs `streamChunkTokens > 0` in its construction config. */
    ChunkCallback chunkCallback;
  };

  explicit ChatterboxModel(ChatterboxConfig config);
  ~ChatterboxModel() noexcept override;

  // IModel
  std::string getName() const override { return "ChatterboxModel"; }
  std::any process(const std::any& input) override;
  qvac_lib_inference_addon_cpp::RuntimeStats runtimeStats() const override;

  // IModelCancel — flips a cancellation flag on the underlying engine; the
  // T3 decode loop checks it per token and throws out of synthesize() on
  // the next iteration.  S3Gen + HiFT is not yet cancellable mid-chunk;
  // that lands with the streaming milestone.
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

  // IModelAsyncLoad — invoked by AddonCpp::activate() (which the JS
  // binding wraps in JsAsyncTask::run, see addon_js::activate in
  // AddonJs.hpp).  Calls load() lazily on the worker thread; idempotent
  // because loadLocked() returns early if engine_ is already set.
  void waitForLoadInitialization() override { load(); }
  // Not supported: tts-ggml loads GGUFs from on-disk paths configured at
  // construction time, not from incremental byte streams.
  void setWeightsForFile(
      const std::string&,
      std::unique_ptr<std::basic_streambuf<char>>&&) override {}

  void setConfig(ChatterboxConfig config) { cfg_ = std::move(config); }
  const ChatterboxConfig& config() const { return cfg_; }

private:
  struct SynthesizeResult {
    Output pcm;
    /** True iff synthesize() routed through the chunk-streaming path
     *  (chunks already published via chunkCallback / OutputQueue).
     *  Captured under the engine lock so process() doesn't have to
     *  re-read engine_ state outside the lock to make the streaming
     *  decision. */
    bool wasStreaming = false;
  };
  SynthesizeResult synthesize(const std::string& text,
                              const ChunkCallback& chunkCallback);
  void recordSynthesisStats(std::size_t outSamples, double elapsedSec,
                            int emittedRate, std::size_t textLength);
  static void validateConfig(const ChatterboxConfig& cfg);

  // Called under `engineMu_`.
  void loadLocked();
  void unloadLocked();

  ChatterboxConfig cfg_;

  // `engine_` is read by `cancel()` (which can be invoked from any
  // thread) while `load()` / `unload()` / `reload()` mutate it from the
  // job thread — guard both reads and writes with this mutex.  We keep a
  // `shared_ptr` so `cancel()` (and the long-running `synthesize()`) can
  // take a cheap local copy under the lock and then work outside it.
  mutable std::mutex engineMu_;
  std::shared_ptr<tts_cpp::chatterbox::Engine> engine_;
  // LavaSR enhancer: loaded alongside the engine when
  // cfg_.enhancerGgufPath is set; null disables enhancement.
  std::shared_ptr<tts_cpp::lavasr::Enhancer> enhancer_;
  // LavaSR denoiser (follow-up): runs before the enhancer
  // (rate-preserving); loaded when cfg_.denoiserGgufPath is set; null disables
  // it. The tts-cpp UL-UNAS forward is implemented in qvac-fabric-speech.cpp
  // PR #78; denoiser + native chunk streaming is rejected in validateConfig
  // (batch only — a stateful streaming denoiser is the follow-up).
  std::shared_ptr<tts_cpp::lavasr::Denoiser> denoiser_;

  // Rejects concurrent `process()` invocations; the outer JobRunner also
  // serializes jobs, but belt-and-suspenders enforcement here keeps
  // direct C++ callers honest too.
  std::atomic_bool jobInProgress_{false};

  double totalTime_ = 0.0;
  double audioDurationMs_ = 0.0;
  int64_t totalSamples_ = 0;
  double realTimeFactor_ = 0.0;
  double tokensPerSecond_ = 0.0;
  size_t textLength_ = 0;
  // Engine stage stats of the last synthesis (SynthesisResult t3_ms /
  // s3gen_ms / t3_tokens): T3 decode and S3Gen+HiFT wall time, and the speech
  // tokens T3 emitted.
  double t3Ms_ = 0.0;
  double s3genMs_ = 0.0;
  int64_t t3Tokens_ = 0;
  // Where the last synthesis ran S3Gen (encoder, CFM, HiFT): "ggml", a Core
  // ML label or "mixed" (SynthesisResult::s3gen_backend).
  std::string s3genBackend_ = "ggml";
  bool coremlPending_ = false;

  int backendDevice_ = 0;
  int backendId_ = 0;
  bool gpuUnsupported_ = false;
  std::string backendName_ = "CPU";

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

  mutable std::atomic_bool cancelRequested_{false};
};

} // namespace qvac::ttsggml::chatterbox
