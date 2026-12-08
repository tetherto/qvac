#pragma once

// Shared by the MolmoAct2 parity tests: env lookup and the comparison metrics
// printed next to every stage.

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <stdexcept>
#include <string>
#include <vector>

#include "model-interface/molmoact2.hpp"
#include "utils/BackendSelection.hpp"

namespace molmoact2_test {

// Cosine floors against the PyTorch reference dump, per GGUF weight type.
constexpr double MIN_COS_F32 = 0.9999;
constexpr double MIN_COS_F16 = 0.999;
// Per-stage floor for f16 weights, where only the final actions and the last
// text layer carry MIN_COS_F16. The worst f16 stage measured is 0.99976 on
// Metal (a late text layer's V cache), 0.99997 on CPU; this floor catches a
// broken stage, not f16 rounding.
constexpr double MIN_COS_F16_STAGE = 0.99;

// End-to-end gate on the action chunk in the model's normalised [-1, 1]
// units, for every weight type. Cosine on robot units barely rejects a chunk
// that repeats the per-dim mean on every row (0.9989 on the base dump, 0.9999
// on DROID), because joint positions are large and move little within a
// chunk; in normalised units that chunk is off by 0.14 to 0.88 at its worst
// element across the base, DROID and Think-LIBERO dumps. f16 is off by at
// most 9e-4 on Metal (all three dumps) and 4e-4 on CPU (base dump).
constexpr double MAX_ABS_NORMALISED = 0.02;

inline const char* envOrNull(const char* n) {
  const char* v = std::getenv(n);
  return (v != nullptr && v[0] != '\0') ? v : nullptr;
}

// MOLMOACT2_TEST_BACKEND optionally names the GPU family, in the `backend`
// config syntax ("vulkan" forces Vulkan on an NVIDIA host, where the default
// order picks CUDA). Unset keeps the default order.
inline std::vector<std::string> backendOverride() {
  const char* env = envOrNull("MOLMOACT2_TEST_BACKEND");
  if (env == nullptr) {
    return {};
  }
  return vla_backend_selection::parseBackendRequest(env);
}

// The inverse of molmoact2UnnormalizeActions on its clipped range: an
// unnormalised [n, action_dim] chunk back to normalised units. Dims with mask
// 0 were passed through, so they stay.
inline std::vector<float> normaliseActions(
    const std::vector<float>& actions,
    const qvac_lib_infer_vla_ggml::MolmoAct2NormTag& tag) {
  const auto dim = static_cast<size_t>(tag.action_dim);
  if (dim == 0 || actions.size() % dim != 0 || tag.action_q01.size() != dim ||
      tag.action_q99.size() != dim || tag.action_mask.size() != dim) {
    throw std::invalid_argument("normaliseActions: bad shapes");
  }
  std::vector<float> out(actions.size());
  for (size_t i = 0; i < actions.size(); ++i) {
    const size_t d = i % dim;
    const float span = tag.action_q99[d] - tag.action_q01[d];
    if (tag.action_mask[d] == 0) {
      out[i] = actions[i];
    } else if (span > 0.0f) {
      out[i] = 2.0f * (actions[i] - tag.action_q01[d]) / span - 1.0f;
    } else {
      throw std::invalid_argument("normaliseActions: q99 <= q01");
    }
  }
  return out;
}

struct Cmp {
  double cos;
  double rel;
  double max_abs;
};

inline Cmp
compare(const std::vector<float>& got, const std::vector<float>& ref) {
  double dot = 0.0;
  double ng = 0.0;
  double nr = 0.0;
  double nd = 0.0;
  double maxAbs = 0.0;
  for (size_t i = 0; i < ref.size(); ++i) {
    const double g = got[i];
    const double r = ref[i];
    dot += g * r;
    ng += g * g;
    nr += r * r;
    nd += (g - r) * (g - r);
    maxAbs = std::max(maxAbs, std::fabs(g - r));
  }
  return {dot / (std::sqrt(ng) * std::sqrt(nr)), std::sqrt(nd / nr), maxAbs};
}

} // namespace molmoact2_test
