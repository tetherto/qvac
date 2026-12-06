#pragma once

#include <cstdio>
#include <filesystem>
#include <stdexcept>
#include <string>
#include <system_error>
#include <utility>

#include <common/common.h>

#include "addon/LlmErrors.hpp"
#include "model-interface/ImagePixelLimit.hpp"
#include "model-interface/LlamaModel.hpp"
#include "model-interface/LoadFitNormalization.hpp"
#include "model-interface/ModelMetadata.hpp"
#include "model-interface/SpeculativeRuntime.hpp"

namespace qvac_lib_inference_addon_llama {

// The load parameters a fit projects, normalized as the load does. Shared by
// the Bare and browser fit so the two read a request the same way.
inline common_params normalizeFitLoad(
    const std::string& modelPath, load_fit_normalization::ConfigMap config) {
  // Addon-only keys, consumed before llama.cpp's parser sees them, as at load.
  // image-max-megapixels only bounds decoding, so the fit just validates it.
  static_cast<void>(image_pixel_limit::takeMaxPixels(config));
  const auto speculativeConfig = speculative::parseSpeculativeConfig(config);
  // Before `spec-type: "auto"` opens the draft model to read its type: a FIFO
  // would block that open. The load checks it at the same point.
  speculative::requireDraftModelFile(speculativeConfig);
  ModelMetaData metadata;
  metadata.parse(modelPath, errors::ADDON_ID);
  auto normalized = load_fit_normalization::normalizeLoadForFit(
      modelPath,
      std::move(config),
      metadata,
      {},
      load_fit_normalization::productionDependencies(
          LlamaModel::llamaLogCallback));
  common_params params = std::move(normalized.params);
  speculative::applySpeculativeConfig(speculativeConfig, params);
  // The draft model (DFlash or an MTP head) is a second file the fit reads.
  // The load requires a regular file, and `fopen` opens a directory on POSIX.
  if (const std::string& draftPath = params.speculative.draft.mparams.path;
      !draftPath.empty()) {
    std::error_code error;
    std::FILE* file = std::filesystem::is_regular_file(draftPath, error)
                          ? std::fopen(draftPath.c_str(), "rb")
                          : nullptr;
    if (file == nullptr)
      throw std::invalid_argument("cannot open the draft model file");
    std::fclose(file);
  }
  return params;
}

} // namespace qvac_lib_inference_addon_llama
