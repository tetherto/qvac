#pragma once

#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <unordered_map>
#include <variant>
#include <vector>

#include "NmtLazyInitializeBackend.hpp"
#include "nmt.hpp"
#ifdef HAVE_BERGAMOT
#include "bergamot.hpp"
#endif
#include "inference-addon-cpp/ModelInterfaces.hpp"
#include "inference-addon-cpp/RuntimeStats.hpp"

namespace qvac_lib_inference_addon_nmt {

enum class BackendType { // NOLINT(performance-enum-size)
  GGML,
#ifdef HAVE_BERGAMOT
  BERGAMOT
#endif
};

class TranslationModel // NOLINT(cppcoreguidelines-special-member-functions)
    : public qvac_lib_inference_addon_cpp::model::IModel,
      public qvac_lib_inference_addon_cpp::model::IModelCancel {
public:
  TranslationModel() = default;

  explicit TranslationModel(const std::string& modelPath);

  ~TranslationModel() override;

  TranslationModel(const TranslationModel&) = delete;

  TranslationModel& operator=(const TranslationModel&) = delete;

  void load();

  void unload();

  void reload();

  void reset() const;

  void setUseGpu(bool useGpu);

  void setGpuBackend(const std::string& gpuBackend);

  void setGpuDevice(int gpuDevice);

  void setOpOffloadMinBatch(int opOffloadMinBatch);

  std::unordered_map<std::string, std::variant<double, int64_t, std::string>>
  getConfig() const;

  bool isLoaded() const;

  void setConfig(std::unordered_map<
                 std::string, std::variant<double, int64_t, std::string>>
                     config);

  void saveLoadParams(const std::string& modelPath);

  std::vector<std::string> processBatch(const std::vector<std::string>& texts);

  /**
   * Returns the name of the currently-loaded non-CPU backend (e.g. "Vulkan0",
   * "OpenCL", "Metal"), or a sentinel string when no GPU backend is active.
   *
   * Sentinels:
   *   - "Unloaded"     — model is not loaded
   *   - "Bergamot-CPU" — non-GGML backend (Bergamot); CPU-only by design
   *   - "CPU"          — GGML backend loaded but only the CPU backend
   * registered
   *
   * Otherwise returns the device name of the first non-CPU backend in
   * nmtCtx_->state->backends (GPU is always pushed first per nmt_backend_init).
   */
  std::string getActiveBackendName() const;

  /**
   * Returns the human-readable device description (e.g. "NVIDIA GeForce RTX
   * 5070", "Intel(R) UHD Graphics") for the active GPU backend, or an empty
   * string when no GPU backend is loaded.
   */
  std::string getActiveBackendDescription() const;

  std::string getName() const override;

  std::any process(const std::any& input) override;

  [[nodiscard]] qvac_lib_inference_addon_cpp::RuntimeStats
  runtimeStats() const override;

  void cancel() const override;

  /**
   * Splits text into sentences after '.', '!', '?' or the danda (U+0964)
   * when followed by whitespace. Closing quotes and brackets after the
   * sentence end stay with the sentence. Each sentence keeps its punctuation
   * and has surrounding whitespace trimmed; empty pieces are dropped.
   */
  static std::vector<std::string> splitIntoSentences(const std::string& text);

#ifdef QVAC_TRANSLATION_NMTCPP_TESTING
  [[nodiscard]] const NmtMainGpu& mainGpuForTesting() const { return mainGpu_; }

  [[nodiscard]] bool legacyGpuSelectionForTesting() const {
    return legacyGpuSelection_;
  }

  [[nodiscard]] int gpuDeviceForTesting() const { return gpuDevice_; }

  [[nodiscard]] nmt_context* nmtContextForTesting() const {
    return nmtCtx_.get();
  }
#endif

private:
  BackendType detectBackendType(const std::string& modelPath);

  std::string indictransPreProcess(const std::string& text);

  void updateConfig();

  std::string processString(const std::string& text);

  // Runs one GGML translation pass. Returns false when the input or output
  // does not fit the model's encoder or decoder context; throws on any other
  // failure.
  bool translateOnce(const std::string& input, std::string& output);

  mutable std::mutex mtx_;

  std::string srcLang_;

  std::string tgtLang_;

  std::string modelPath_;

  BackendType backendType_ = BackendType::GGML;

  mutable std::unique_ptr<nmt_context, decltype(&nmt_free)> nmtCtx_{
      nullptr, nmt_free};

#ifdef HAVE_BERGAMOT
  std::unique_ptr<bergamot_context, decltype(&bergamotFree)> bergamotCtx_{
      nullptr, bergamotFree};
#endif

  mutable bool isFirstSentence_ = true;

  bool useGpu_ = false;

  // Case-insensitive filter over eligible GPU device names (e.g. "vulkan0",
  // "opencl", "metal"). Empty → gated default selection.
  std::string gpuBackend_;

  int gpuDevice_ = 0;

  NmtMainGpu mainGpu_;
  bool legacyGpuSelection_ = false;

  int opOffloadMinBatch_ = -1;

  // Cached at load() time; cleared on unload(). Avoids mutex + ggml traversal
  // on every getActiveBackendName() call since the active backend is immutable
  // after load().
  std::string activeBackendName_;
  std::string activeBackendDescription_;

  std::unordered_map<std::string, std::variant<double, int64_t, std::string>>
      config_;

  std::optional<NmtBackendsHandle> backendsHandle_;
};

} // namespace qvac_lib_inference_addon_nmt
