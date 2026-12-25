#pragma once

#include <array>

#include <ggml-backend.h>
#include <llama.h>

// Force-included into Fabric's conversation language model adapter on Android
// (see CMakeLists.txt). The adapter only sets n_gpu_layers. With no device
// list, llama also adds the integrated Vulkan device and may offload large
// batch operations to it even with zero GPU layers. An empty list keeps CPU
// mode on the CPU.
inline auto
qvacConversationLoadModel(const char* path, llama_model_params params)
    -> llama_model* {
  static std::array<ggml_backend_dev_t, 1> noDevices{};
  if (params.n_gpu_layers == 0 && params.devices == nullptr) {
    params.devices = noDevices.data();
  }
  return llama_model_load_from_file(path, params);
}

#define llama_model_load_from_file qvacConversationLoadModel
