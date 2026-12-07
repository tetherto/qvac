#pragma once

// Shared by the MolmoAct2 parity tests: env lookup and the comparison metrics
// printed next to every stage.

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <string>
#include <vector>

#include "utils/BackendSelection.hpp"

namespace molmoact2_test {

// Cosine floors against the PyTorch reference dump, per GGUF weight type.
constexpr double MIN_COS_F32 = 0.9999;
constexpr double MIN_COS_F16 = 0.999;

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
