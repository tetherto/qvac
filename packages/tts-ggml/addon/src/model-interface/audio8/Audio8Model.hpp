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

#include <tts-cpp/audio8/engine.h>

#include "inference-addon-cpp/ModelInterfaces.hpp"
#include "inference-addon-cpp/RuntimeStats.hpp"
#include "model-interface/CoremlSupport.hpp"
#include "model-interface/audio8/Audio8Config.hpp"

namespace qvac::ttsggml::audio8 {

inline constexpr int AUDIO8_NATIVE_SAMPLE_RATE = 44100;

// The rate audio actually leaves the addon at: the engine resamples when
// outputSampleRate is set, otherwise it emits its native rate.
inline int emittedSampleRate(const Audio8Config& cfg, int nativeRate) {
  const int configured = cfg.outputSampleRate.value_or(0);
  return configured > 0 ? configured : nativeRate;
}

class Audio8Model : public qvac_lib_inference_addon_cpp::model::IModel,
                    public qvac_lib_inference_addon_cpp::model::IModelCancel,
                    public qvac_lib_inference_addon_cpp::model::IModelAsyncLoad,
                    public ICoremlModel {
public:
  using Input = std::string;
  using Output = std::vector<int16_t>;
  using ChunkCallback = std::function<void(Output&&, int, bool)>;

  // Per-call overrides of the constructor's reference recording. Empty means
  // "keep the configured voice"; an audio path with no text is rejected.
  struct VoiceOverride {
    std::string referenceAudio;
    std::string referenceText;
  };

  struct AnyInput {
    std::string text;
    VoiceOverride voice;
    ChunkCallback chunkCallback;
  };

  explicit Audio8Model(Audio8Config config);
  ~Audio8Model() noexcept override;

  std::string getName() const override { return "Audio8Model"; }
  std::any process(const std::any& input) override;
  qvac_lib_inference_addon_cpp::RuntimeStats runtimeStats() const override;

  static constexpr const char* COREML_BACKEND_PREFIX = "coreml";
  static bool codecBackendIsCoreml(const std::string& backend);

  void recordSynthesisResult(
      const tts_cpp::audio8::SynthesisResult& result, double totalSeconds);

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

  void setConfig(Audio8Config config);
  // Swaps the configuration and rebuilds the engine under one lock, so no
  // synthesis can pick up the new voice with the engine it replaces.
  void reloadWith(Audio8Config config);
  Audio8Config config() const {
    std::lock_guard lk(engineMu_);
    return cfg_;
  }

  int sampleRate() const { return sampleRate_; }

  static void validateConfig(const Audio8Config& cfg);
  // Shared by validateConfig and the per-call path, which can name a
  // different recording. An encoder GGUF and a transcript are both required
  // as soon as either voice field is set.
  static void validateVoice(
      const std::string& audio, const std::string& text,
      const std::string& encoderPath);
  // The voice a call synthesizes with, merging the per-call override over a
  // configuration. Static so synthesis can apply it to the snapshot it took
  // alongside the engine, and so the merge rule is directly testable.
  static VoiceOverride
  mergeVoice(const Audio8Config& cfg, const VoiceOverride& perCall);
  VoiceOverride resolveVoice(const VoiceOverride& perCall) const;
  // createInstance bakes the emitted rate into the JS output handlers and
  // there is no way to re-point them afterwards, so an in-place reload that
  // moved the rate would mislabel every later chunk.
  static void requireSameEmittedRate(
      const Audio8Config& current, const Audio8Config& next, int nativeRate);

private:
  friend struct Audio8ModelTestPeer;

  void completeSynthesis(
      const std::shared_ptr<tts_cpp::audio8::Engine>& engine,
      const tts_cpp::audio8::SynthesisResult& result, double totalSeconds,
      bool sidecarLoaded);
  void recordSynthesisResultLocked(
      const tts_cpp::audio8::SynthesisResult& result, double totalSeconds);

  Output synthesize(const AnyInput& input);
  tts_cpp::audio8::SynthesisResult runEngine(
      tts_cpp::audio8::Engine& engine, const AnyInput& input,
      const VoiceOverride& voice) const;

  void loadLocked();
  void unloadLocked();

  Audio8Config cfg_;

  mutable std::mutex engineMu_;
  std::shared_ptr<tts_cpp::audio8::Engine> engine_;

  std::atomic_bool jobInProgress_{false};

  // Mirrors SupertonicModel::cancelRequested_ (see that header).
  mutable std::atomic_bool cancelRequested_{false};

  double totalTime_ = 0.0;
  double audioDurationMs_ = 0.0;
  int64_t totalSamples_ = 0;
  double realTimeFactor_ = 0.0;
  // Frames per second, not characters per second as on the text-paced
  // engines: Audio8 generates on a fixed 46 ms codec frame grid.
  double tokensPerSecond_ = 0.0;
  int generatedFrames_ = 0;
  int sampleRate_ = AUDIO8_NATIVE_SAMPLE_RATE;
  // Engine per-stage wall clock of the last synthesis.
  tts_cpp::audio8::StageTimings timings_{};

  int backendDevice_ = 0;
  int backendId_ = 0;
  std::string backendName_ = "CPU";
  bool gpuUnsupported_ = false;
  bool codecSidecarLoaded_ = false;
  bool codecOnCoreml_ = false;
  // Where the last synthesis ran the codec's synthesis stack: "ggml", a Core
  // ML label or "mixed" (SynthesisResult::codec_synthesis_backend).
  std::string codecBackend_ = "ggml";
  bool coremlPending_ = false;
};

} // namespace qvac::ttsggml::audio8
