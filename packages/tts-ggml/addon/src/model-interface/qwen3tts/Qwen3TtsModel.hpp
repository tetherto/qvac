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

#include <tts-cpp/qwen3tts/engine.h>

#include "inference-addon-cpp/ModelInterfaces.hpp"
#include "inference-addon-cpp/RuntimeStats.hpp"
#include "model-interface/qwen3tts/CancelRelay.hpp"
#include "model-interface/qwen3tts/Qwen3TtsConfig.hpp"

namespace qvac::ttsggml::qwen3tts {

/** What a loaded checkpoint accepts, as the engine reports it. */
struct Qwen3TtsCapabilities {
  bool instructions = false;
  bool referenceTranscript = false;
  std::vector<std::string> voices;
};

class Qwen3TtsModel
    : public qvac_lib_inference_addon_cpp::model::IModel,
      public qvac_lib_inference_addon_cpp::model::IModelCancel,
      public qvac_lib_inference_addon_cpp::model::IModelAsyncLoad {
public:
  using Output = std::vector<int16_t>;
  using ChunkCallback = std::function<void(Output&&, int, bool)>;

  struct AnyInput {
    std::string text;
    /** Per-call overrides; empty fields keep the configured values. */
    Qwen3TtsVoice voice;
    /** Set for incremental PCM delivery; batch synthesis otherwise. */
    ChunkCallback chunkCallback;
    /**
     * cancelMark() taken when the job was admitted. A cancel requested after
     * it applies to this job, even one that lands before processing starts;
     * an earlier one does not. Unset takes the mark when processing starts.
     */
    std::optional<uint64_t> cancelMark;
  };

  explicit Qwen3TtsModel(Qwen3TtsConfig config);
  ~Qwen3TtsModel() noexcept override;

  std::string getName() const override { return "Qwen3TtsModel"; }
  std::any process(const std::any& input) override;
  qvac_lib_inference_addon_cpp::RuntimeStats runtimeStats() const override;

  void cancel() const override;
  /** The mark a job takes at admission; see AnyInput::cancelMark. */
  uint64_t cancelMark() const { return cancelRelay_.mark(); }

  void load();
  void unload();
  bool isLoaded() const {
    std::lock_guard lk(engineMu_);
    return static_cast<bool>(engine_);
  }

  void waitForLoadInitialization() override { load(); }
  void setWeightsForFile(
      const std::string&,
      std::unique_ptr<std::basic_streambuf<char>>&&) override {}

  // Swaps the configuration and rebuilds the engine under one lock.
  void reloadWith(Qwen3TtsConfig config);
  Qwen3TtsConfig config() const {
    std::lock_guard lk(engineMu_);
    return cfg_;
  }

  int sampleRate() const { return QWEN3_TTS_NATIVE_SAMPLE_RATE; }

  static void validateConfig(const Qwen3TtsConfig& cfg);
  // Static, so the merge and its checks are testable without a model: a
  // per-call speaker source (voice or referenceAudio) replaces the configured
  // one with its transcript, a per-call referenceText alone corrects the
  // configured transcript, and a per-call instruct replaces the configured one.
  static Qwen3TtsVoice
  mergeVoice(const Qwen3TtsConfig& cfg, const Qwen3TtsVoice& perCall);
  // The engine reports an unsupported field only as "failed to prepare the
  // input", so the addon names the field and the checkpoints that take it.
  static void requireSupported(
      const Qwen3TtsCapabilities& capabilities, const Qwen3TtsVoice& voice);
  static tts_cpp::qwen3tts::EngineOptions
  toEngineOptions(const Qwen3TtsConfig& cfg);
  static tts_cpp::qwen3tts::SynthesisOptions
  toSynthesisOptions(const Qwen3TtsConfig& cfg, const Qwen3TtsVoice& voice);
  static int coremlStatusCode(tts_cpp::qwen3tts::CoreMLStatus status);

private:
  struct EngineSnapshot {
    std::shared_ptr<tts_cpp::qwen3tts::Engine> engine;
    Qwen3TtsConfig cfg;
    Qwen3TtsCapabilities capabilities;
  };

  struct StreamProgress {
    int64_t samples = 0;
    int chunks = 0;
  };

  static const AnyInput& requireAnyInput(const std::any& input);
  void claimJob();
  EngineSnapshot snapshot() const;
  bool jobCancelled() const;
  void requireNotCancelled() const;
  void requireCompleted(const tts_cpp::qwen3tts::SynthesisResult& result) const;
  tts_cpp::qwen3tts::SynthesisResult runEngine(
      tts_cpp::qwen3tts::Engine& engine, const AnyInput& input,
      const tts_cpp::qwen3tts::SynthesisOptions& options,
      StreamProgress& progress);
  Output synthesize(const AnyInput& input);
  void recordStats(
      const std::shared_ptr<tts_cpp::qwen3tts::Engine>& engine,
      const tts_cpp::qwen3tts::SynthesisResult& result, double seconds,
      int64_t samples);

  void loadLocked();
  void unloadLocked();

  Qwen3TtsConfig cfg_;

  mutable std::mutex engineMu_;
  std::shared_ptr<tts_cpp::qwen3tts::Engine> engine_;
  Qwen3TtsCapabilities capabilities_;

  std::atomic_bool jobInProgress_{false};
  mutable CancelRelay cancelRelay_;
  // The running job's admission mark; read and written on the job thread.
  uint64_t jobCancelMark_ = 0;

  double totalTime_ = 0.0;
  double audioDurationMs_ = 0.0;
  int64_t totalSamples_ = 0;
  double realTimeFactor_ = 0.0;
  // Codec frames per second (12.5 frames are one second of audio).
  double tokensPerSecond_ = 0.0;
  int generatedFrames_ = 0;
  double firstAudioMs_ = 0.0;
  int backendDevice_ = 0;
  int backendId_ = 0;
  int coremlStatus_ = 0;
};

} // namespace qvac::ttsggml::qwen3tts
