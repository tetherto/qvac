#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <utility>

#include <ggml-backend.h>
#include <llama.h>

/// The single-backend choice of @qvac/embed-llamacpp's BackendSelection, so
/// `device: 'gpu'` picks the backend embed picks. @qvac/llm-llamacpp's has the
/// same cascade and also accepts WebGPU, for its browser build; decision has no
/// browser build. Decision has no `main_gpu`, `backend` override or split mode,
/// so only the default cascade is kept.
namespace qvac_lib_inference_addon_decision::backend_selection {

enum class BackendType : std::uint8_t { CPU, GPU };

using llamaLogCallbackF =
    void (*)(ggml_log_level level, const char* text, void* userData);

/// The ggml registry calls the choice reads, injectable for tests.
struct BackendInterface {
  size_t (*ggml_backend_dev_count)();
  ggml_backend_reg_t (*ggml_backend_dev_backend_reg)(ggml_backend_dev_t device);
  ggml_backend_dev_t (*ggml_backend_dev_get)(size_t index);
  const char* (*ggml_backend_reg_name)(ggml_backend_reg_t reg);
  const char* (*ggml_backend_dev_description)(ggml_backend_dev_t device);
  const char* (*ggml_backend_dev_name)(ggml_backend_dev_t device);
  enum ggml_backend_dev_type (*ggml_backend_dev_type)(
      ggml_backend_dev_t device);
  llamaLogCallbackF llamaLogCallback;
};

/// @brief The live ggml registry, logging through @p logCallback.
BackendInterface registryInterface(llamaLogCallbackF logCallback);

/// The backend chosen for a load. `device` is null for the CPU.
struct ChosenBackend {
  BackendType type = BackendType::CPU;
  /// Lowercased device name, e.g. "vulkan0", "gpuopencl", or "none".
  std::string name = "none";
  ggml_backend_dev_t device = nullptr;
  bool isOpenCl = false;
  /// Lowercased device description, e.g. "adreno (tm) 830".
  std::string description;
  /// The highest Adreno tier among the eligible GPU devices, as llm reads it:
  /// OpenCL's device name may carry no tier where Vulkan's does.
  std::optional<int> adrenoVersion;
  /// Whether an eligible GPU device is a Mali, for the projector log.
  bool maliGpu = false;
};

/// @brief Choose the GPU device for a `device: 'gpu'` load, as embed and llm
/// do: OpenCL on an Adreno GPU first, then CUDA, then a discrete GPU (Vulkan,
/// Metal), then an integrated one. OpenCL on a non-Adreno GPU is not eligible,
/// and RPC devices are never chosen automatically. With no eligible device the
/// load falls back to the CPU, with a warning naming the rejected devices.
ChosenBackend chooseGpuBackend(const BackendInterface& bckI);

/// @brief The Adreno tier in a GPU description such as "adreno (tm) 830", as
/// llm and embed parse it; nullopt for a non-Adreno GPU.
std::optional<int> parseAdrenoVersion(const std::string& gpuDescription);

/// Where the multimodal projector runs, and why, for the load log.
struct ProjectorPlacement {
  bool onGpu = false;
  const char* reason = "";
};

/// @brief Whether the multimodal projector runs on the GPU the model was given,
/// as llm's and embed's default (QVAC-21867): on Android only a detected
/// Adreno 800-series or newer GPU encodes faster on the GPU, so the projector
/// runs on the CPU otherwise. Elsewhere it follows the model. There is no
/// override: decision has no `mmproj_use_gpu` key.
ProjectorPlacement
projectorPlacement(const ChosenBackend& chosen, bool android);

} // namespace qvac_lib_inference_addon_decision::backend_selection
