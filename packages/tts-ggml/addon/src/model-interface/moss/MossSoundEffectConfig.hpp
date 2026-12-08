#pragma once

#include <optional>
#include <string>

#include <tts-cpp/coreml_options.h>

namespace qvac::ttsggml::moss {

struct MossSoundEffectConfig {
  std::string modelPath;
  std::optional<int> seed;
  std::optional<int> threads;
  std::optional<int> nGpuLayers;
  std::optional<bool> useGpu;
  std::string backend;
  std::string backendsDir;

  // Core ML runtime options (tts-cpp/coreml_options.h) from the JS `coreml`
  // object. Engines whose pinned tts-cpp version has no `coreml` option keep
  // their current behaviour (CoremlSupport.hpp).
  tts_cpp::CoremlOptions coreml;
};

struct MossSoundEffectCall {
  std::optional<double> seconds;
  std::optional<int> steps;
  std::optional<float> guidance;
  std::optional<float> shift;
  std::string negativePrompt;
};

} // namespace qvac::ttsggml::moss
