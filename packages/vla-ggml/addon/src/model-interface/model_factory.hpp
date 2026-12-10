#pragma once

// GGUF-keyed VLA model factory.
//
// Sniffs the `general.architecture` string key (falling back to `model_type`
// for older converters, then defaulting to "smolvla" so the existing GGUFs
// that don't set the key continue to load) and returns the matching
// `IVlaModel` subclass. The sniff opens the GGUF a second time on the
// fast path — accepted ~10–100 ms cost; the real load reopens and mmaps
// from scratch so no state is shared.

#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "model-interface/vla_model.hpp"

namespace qvac_lib_infer_vla_ggml {

// Read the `general.architecture` key from a GGUF file. Returns the lower-
// cased value, or `"smolvla"` if neither `general.architecture` nor
// `model_type` is present (legacy GGUFs converted before the key was
// introduced). Throws std::runtime_error if the file cannot be opened.
std::string sniffGgufArchitecture(const std::string& ggufPath);

// Build the matching `IVlaModel` instance. Recognised architectures:
//   "smolvla"          → SmolvlaModelAdapter (the existing implementation)
//   "pi05"             → Pi05Model
//   "groot"            → GrootModel
//   "diffusion_policy" → DiffusionPolicyModel
//   "molmoact2"        → MolmoAct2Model
// Any other value throws std::runtime_error with the offending arch name.
// `embodiment` selects a multi-embodiment GR00T GGUF's embodiment by tag or
// numeric cat_id, or a MolmoAct2 norm tag (tag only), optionally overriding
// its camera count (unset = the GGUF's default). SmolVLA and pi05 reject one.
// `backendOverride` lists GPU backend families in priority order, e.g.
// {"cuda", "vulkan"}; empty means the default order. QVAC-23763.
// `centerCrop` switches Diffusion Policy's center crop (dpCenterCropResize);
// unset keeps DP_CENTER_CROP_DEFAULT. Set on any other architecture, it
// throws like `embodiment` does.
std::unique_ptr<IVlaModel> createVlaModelFromGguf(
    const std::string& ggufPath, bool forceCpu, const std::string& backendsDir,
    const VlaEmbodimentRequest& embodiment = {},
    const std::vector<std::string>& backendOverride = {},
    std::optional<bool> centerCrop = std::nullopt);

} // namespace qvac_lib_infer_vla_ggml
