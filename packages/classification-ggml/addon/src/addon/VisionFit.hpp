#pragma once

#include "model-interface/ModelFit.hpp"

namespace classification_ggml::fit {

// WorldGround3D needs two companion files in addition to the head GGUF.
FitResult assessVisionFit(
    const std::string& path, const std::string& backend,
    const std::string& backendsDir, int width, int height, int threads,
    uint64_t marginBytes, std::optional<uint32_t> maxInstances = std::nullopt,
    const std::string& textModelPath = {}, const std::string& mmprojPath = {});

} // namespace classification_ggml::fit
