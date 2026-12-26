#pragma once

#include <cmath>
#include <cstdio>
#include <filesystem>
#include <optional>
#include <stdexcept>
#include <string>
#include <system_error>
#include <utility>

#include <common/common.h>

#include "addon/LlmErrors.hpp"
#include "model-interface/ImagePixelLimit.hpp"
#include "model-interface/LlamaLazyInitializeBackend.hpp"
#include "model-interface/LlamaModel.hpp"
#include "model-interface/LoadFitNormalization.hpp"
#include "model-interface/ModelMetadata.hpp"
#include "model-interface/SpeculativeRuntime.hpp"

namespace qvac_lib_inference_addon_llama {

// The load parameters a fit projects, normalized as the load does. Shared by
// the Bare and browser fit so the two read a request the same way. Fabric's
// fit reads LLAMA_GDN_DEFERRED, so the caller keeps `gdnDeferredLease` until
// the fit is done.
inline common_params normalizeFitLoad(
    const std::string& modelPath, load_fit_normalization::ConfigMap config,
    std::optional<GdnDeferredLease>& gdnDeferredLease) {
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
  gdnDeferredLease.emplace(normalized.vulkanOnly);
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

// Why the fitter cannot project a normalized load, checked in the order the
// Bare fit always has; nullopt when it can. An invalid budget or tensor
// override list throws. Shared by the Bare and browser fit, so a new reason or
// check reaches both.
inline std::optional<std::string> fitUnknownReason(
    const common_params& params, std::optional<double> minCtxSize,
    std::optional<double> marginBytes) {
  // Each is a second resident file the projection does not count, so a load
  // carrying one would come back understated.
  if (!params.lora_adapters.empty()) {
    return "lora-adapter";
  }
  if (!params.mmproj.path.empty()) {
    return "projector";
  }
  if (minCtxSize.has_value() &&
      (!std::isfinite(*minCtxSize) || *minCtxSize < 0)) {
    throw std::invalid_argument("minCtxSize must be a non-negative count");
  }
  if (marginBytes.has_value() &&
      (!std::isfinite(*marginBytes) || *marginBytes < 0)) {
    throw std::invalid_argument(
        "marginBytes must be a non-negative byte count");
  }
  // llama walks the override array to its `{nullptr, nullptr}` terminator, so a
  // list that does not fit with the terminator would be read past its end.
  if (params.tensor_buft_overrides.size() > llama_max_tensor_buft_overrides()) {
    throw std::invalid_argument(
        "the load sets more tensor buffer overrides than llama accepts");
  }
  // Without the fitter the load places nothing, so there is no verdict.
  if (!params.fit_params) {
    return "fit-disabled";
  }
  return std::nullopt;
}

} // namespace qvac_lib_inference_addon_llama
