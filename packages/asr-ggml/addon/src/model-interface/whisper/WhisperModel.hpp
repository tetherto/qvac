#pragma once

#include <any>
#include <atomic>
#include <functional>
#include <list>
#include <memory>
#include <span>
#include <streambuf>
#include <string>
#include <type_traits>
#include <vector>

#include <whisper.h>

#include "WhisperConfig.hpp"
#include "inference-addon-cpp/ModelInterfaces.hpp"
#include "inference-addon-cpp/RuntimeStats.hpp"
#include "model-interface/WhisperTypes.hpp"

#ifdef QVAC_ASR_GGML_TESTING
#include "model-interface/WhisperGpuSelection.hpp"
#endif

namespace qvac::asrggml::whisper {

#if defined(__ANDROID__) || defined(__linux__) || defined(_WIN32)
/**
 * Registers the ggml backends the @qvac/fabric runtime ships as separate
 * modules. Hosts whose backends are linked into the runtime do not declare
 * this.
 */
void ensureBackendsLoaded(const std::string& backendsDir);
#endif

class WhisperModel
    : public qvac_lib_inference_addon_cpp::model::IModel,
      public qvac_lib_inference_addon_cpp::model::IModelCancel,
      public qvac_lib_inference_addon_cpp::model::IModelAsyncLoad {
public:
  using OutputCallback = std::function<void(const Transcript&)>;
  using ValueType = float;
  using Input = std::vector<ValueType>;
  using InputView = std::span<const ValueType>;
  using Output = std::vector<Transcript>;
  struct AnyInput {
    Input input;
    OutputCallback outputCallback = nullptr;
    // Polled between encode and decode steps in addition to cancel(). The
    // browser binding uses it to read a cancel flag held in JS, since nothing
    // can call cancel() while the single-threaded run is suspended.
    std::function<bool()> cancelRequested = nullptr;
  };

  explicit WhisperModel(WhisperConfig config);
  ~WhisperModel() noexcept;

  // Interface stub for the shared ModelApiTest harness (not part of IModel*).
  // WhisperModel initializes in the constructor and load(), so this is empty.
  void initializeBackend() {}
  void setConfig(const WhisperConfig& config);

  auto setOnSegmentCallback(const OutputCallback& callback) -> void {
    on_segment_ = callback;
  }

  auto addTranscription(const Transcript& transcript) -> void {
    output_.push_back(transcript);
  }

  Output takeOutput() {
    Output result = std::move(output_);
    output_.clear();
    return result;
  }

  void prepareForStreaming() {
    reset();
    cancelRequested_.store(false, std::memory_order_relaxed);
  }

  // Polled with cancel() while a streaming session decodes, as
  // AnyInput::cancelRequested is for one run. Cleared with nullptr.
  void setStreamingCancelHook(std::function<bool()> hook) {
    externalCancelRequested_ = std::move(hook);
  }

  auto hasSegmentCallback() const -> bool {
    return static_cast<bool>(on_segment_);
  }
  auto emitSegment(const Transcript& transcript) -> void {
    if (on_segment_) {
      on_segment_(transcript);
    }
  }

  static auto formatCaptionOutput(Transcript& transcript) -> void;

  // A streaming session moves each VAD slice onto the session clock after
  // process() returns, so it adds the caption tags itself. While deferred,
  // process() leaves segment text untagged.
  void setCaptionFormattingDeferred(bool deferred) {
    captionFormattingDeferred_.store(deferred, std::memory_order_relaxed);
  }
  bool isCaptionFormattingDeferred() const {
    return captionFormattingDeferred_.load(std::memory_order_relaxed);
  }

  // Process methods
  std::string getName() const override { return "WhisperModel"; }
  std::any process(const std::any& input) override;
  void cancel() const override;

  void process(const Input& input);
  Output process(
      const Input& input, const std::function<void(const Output&)>& callback);

  void load();
  void unload();
  void unloadWeights() {
    // For WhisperModel, unloading weights is same as unloading model
    unload();
  }
  void reload();
  void reset();
  void endOfStream();
  void waitForLoadInitialization() override { load(); }
  // IModelAsyncLoad override: WhisperModel loads weights from the model file
  // path in load(), so there is no streambuf to honor here.
  void setWeightsForFile(
      const std::string& /*filename*/,
      std::unique_ptr<std::basic_streambuf<char>>&& /*streambuf*/) override {}
  // Interface stub for the shared ModelApiTest harness; weights come from the
  // model file path, so nothing is stored here.
  // NOLINTNEXTLINE(readability-identifier-naming)
  void set_weights_for_file(
      const std::string& /*filename*/,
      const std::span<const uint8_t>& /*contents*/, bool /*completed*/) {}
  bool isStreamEnded() const { return stream_ended_; }
  bool isLoaded() const { return is_loaded_; }
  bool isCaptionModeEnabled() const;
  // Read from whisperConfig; gate the optional per-segment output fields.
  bool isTokenTimestampsEnabled() const;
  bool isTdrzEnabled() const;
  bool isNoTimestampsEnabled() const;
  qvac_lib_inference_addon_cpp::RuntimeStats runtimeStats() const override;

  // Active backend identity captured by captureActiveBackendInfo() at load();
  // surfaced to JS via the addon's getBackendInfo() verb. getBackendId()
  // codes: 0=CPU 1=Metal 2=CUDA 3=Vulkan 4=OpenCL 5=WebGPU 99=other
  // (lock-stepped with parakeet's BackendId). Device class: 0=CPU 1=GPU 2=NPU
  // -1=unknown. gpuMem*Mb are the device-memory snapshot at load(); -1 =
  // "device does not report" (matching runtimeStats()). Report constructor
  // defaults (CPU / 0 / "CPU" / "") before load.
  bool getEncoderOnCoreml() const;
  int64_t getBackendId() const { return backend_id_; }
  int64_t getBackendDeviceClass() const { return backend_device_; }
  const std::string& getBackendName() const { return backend_name_; }
  const std::string& getBackendDescription() const {
    return gpu_device_description_;
  }
  int64_t getGpuMemTotalMb() const { return gpu_mem_total_mb_; }
  int64_t getGpuMemFreeMb() const { return gpu_mem_free_mb_; }
  void warmup();
  void recordSegmentStats(int nTokens) {
    totalSegments_ += 1;
    if (nTokens > 0) {
      totalTokens_ += static_cast<int64_t>(nTokens);
    }
  }

  static std::vector<float> preprocessAudioData(
      const std::vector<uint8_t>& audioData,
      const std::string& audioFormat = "s16le");

  // saveLoadParams for WhisperConfig - used by Addon::reload
  void saveLoadParams(const WhisperConfig& config); // Implement in .cpp

  // saveLoadParams fallback for other types (no-op) - placed after to ensure
  // WhisperConfig version is preferred
  template <typename T, typename... Args>
  typename std::enable_if<
      !std::is_same<typename std::decay<T>::type, WhisperConfig>::value,
      void>::type
  saveLoadParams(T&&, Args&&...) {}

#ifdef QVAC_ASR_GGML_TESTING
  template <typename Registry>
  main_gpu::WhisperLoadSelection resolveMainGpuSelectionForTesting(
      bool useGpu, int gpuDevice, bool hasLegacyGpuDevice,
      const Registry& registry) const {
    return main_gpu::resolveWhisperLoadSelection(
        useGpu,
        gpuDevice,
        hasLegacyGpuDevice,
        cfg_.whisperContextCfg,
        registry);
  }

  static bool configContextIsChangedForTesting(
      const WhisperConfig& oldCfg, const WhisperConfig& newCfg) {
    return configContextIsChanged(oldCfg, newCfg);
  }
#endif

private:
  static bool configContextIsChanged(
      const WhisperConfig& oldCfg, const WhisperConfig& newCfg);
  void resetContext();

  WhisperConfig cfg_;
  OutputCallback on_segment_;
  Output output_;

  struct WhisperContextDeleter {
    void operator()(whisper_context* ctx) const noexcept {
      if (ctx != nullptr) {
        whisper_free(ctx);
      }
    }
  };

  std::unique_ptr<whisper_context, WhisperContextDeleter> ctx_{nullptr};
  bool stream_ended_ = false;
  bool is_loaded_ = false;
  bool is_warmed_up_ = false;

  // Active backend identity + device-memory snapshot, populated once at
  // load() time (after backends are registered) and reported back via
  // runtimeStats(). Numeric ids kept in lock-step with transcription-
  // parakeet's BackendId so the same integer means the same backend
  // across speech-stack addons (cross-addon device-farm comparability).
  //   backend_device_:  0 = CPU, 1 = GPU
  //   backend_id_:      0 = CPU
  //                     1 = Metal
  //                     2 = CUDA
  //                     3 = Vulkan
  //                     4 = OpenCL
  //                     99 = other / unknown
  // gpu_mem_total_mb_ / gpu_mem_free_mb_ are device-reported memory in
  // megabytes (MiB) at load() time; -1 means "device does not report".
  int64_t backend_device_ = 0;
  int64_t backend_id_ = 0;
  int64_t gpu_mem_total_mb_ = -1;
  int64_t gpu_mem_free_mb_ = -1;
  std::string backend_name_ = "CPU";
  std::string gpu_device_description_;
  // Populates the active-backend fields above from the ggml device registry,
  // using the EXACT use_gpu / gpu_device the whisper context was created with
  // (post Adreno->OpenCL preference), so the report matches whisper's pick.
  void captureActiveBackendInfo(bool useGpu, int gpuDeviceIndex);

  // Runtime stats accumulated over a job (reset() clears these).
  int64_t totalSamples_ = 0;
  int64_t totalTokens_ = 0;
  int64_t totalSegments_ = 0;
  int64_t processCalls_ = 0;
  double totalWallMs_ = 0.0;
  double whisperSampleMs_ = 0.0;
  double whisperEncodeMs_ = 0.0;
  double whisperDecodeMs_ = 0.0;
  double whisperBatchdMs_ = 0.0;
  double whisperPromptMs_ = 0.0;
  mutable std::atomic_bool cancelRequested_{false};
  std::function<bool()> externalCancelRequested_;
  std::atomic_bool captionFormattingDeferred_{false};

  static bool shouldAbort(void* userData);
};

} // namespace qvac::asrggml::whisper
