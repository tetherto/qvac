#pragma once

// Shared by the MolmoAct2 parity tests: env lookup and the comparison metrics
// printed next to every stage.

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <vector>

namespace molmoact2_test {

inline const char* envOrNull(const char* n) {
  const char* v = std::getenv(n);
  return (v != nullptr && v[0] != '\0') ? v : nullptr;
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
