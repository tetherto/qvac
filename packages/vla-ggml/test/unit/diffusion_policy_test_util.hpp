#pragma once

// Shared by the Diffusion Policy parity tests.
//
// DP_TEST_DIR points at the step-1 output (see
// scripts/README-diffusion-policy-converter.md), laid out as:
//   gguf/dp-<variant>-<f32|f16>.gguf
//   <variant>/fixture.safetensors
//   <variant>/activations.safetensors
// with <variant> vitl or vitb.
//
// DP_TEST_GGUF_DIR optionally holds the GGUFs instead of DP_TEST_DIR/gguf.
// CI stages them under model/vla/diffusion-policy/ like every other model
// and only the oracle dumps under test/dp-oracle/.
//
// DP_TEST_CENTER_CROP=1 loads the model with its center crop on. The CI dumps
// feed full frames to the ViT, so the default here is off; a dump taken with
// UMI's crop as CenterCrop + Resize needs it on.
//
// DP_TEST_BACKEND optionally names the GPU family for the GPU cases, in the
// `backend` config syntax ("vulkan" forces Vulkan on an NVIDIA host, where the
// default order picks CUDA). Unset keeps the default order.

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <filesystem>
#include <limits>
#include <string>
#include <vector>

#include <gtest/gtest.h>

#include "model-interface/diffusion_policy.hpp"
#include "utils/BackendSelection.hpp"
#include "utils/safetensors_lite.hpp"

namespace dp_test {

struct Case {
  const char* variant;
  const char* precision;
  bool gpu;
};

inline std::string caseLabel(const Case& tc) {
  return std::string(tc.variant) + "_" + tc.precision + "_" +
         (tc.gpu ? "gpu" : "cpu");
}

inline std::string caseName(const testing::TestParamInfo<Case>& info) {
  return caseLabel(info.param);
}

inline const auto ALL_CASES = testing::Values(
    Case{"vitl", "f32", false}, Case{"vitl", "f32", true},
    Case{"vitl", "f16", false}, Case{"vitl", "f16", true},
    Case{"vitb", "f32", false}, Case{"vitb", "f32", true},
    Case{"vitb", "f16", false}, Case{"vitb", "f16", true});

// A dump tensor of the wrong length fails the test instead of being read out
// of bounds; the returned value then fails any gate as well.
inline bool sameSize(const std::vector<float>& a, const std::vector<float>& b) {
  if (a.size() == b.size()) {
    return true;
  }
  ADD_FAILURE() << "size mismatch: " << a.size() << " vs " << b.size();
  return false;
}

inline double
cosineSim(const std::vector<float>& a, const std::vector<float>& b) {
  if (!sameSize(a, b)) {
    return 0.0;
  }
  double dot = 0.0;
  double na = 0.0;
  double nb = 0.0;
  for (size_t i = 0; i < a.size(); ++i) {
    dot += double(a[i]) * double(b[i]);
    na += double(a[i]) * double(a[i]);
    nb += double(b[i]) * double(b[i]);
  }
  const double denom = std::sqrt(na) * std::sqrt(nb);
  return denom > 0.0 ? dot / denom : 0.0;
}

inline double
maxAbsDiff(const std::vector<float>& a, const std::vector<float>& b) {
  if (!sameSize(a, b)) {
    return std::numeric_limits<double>::infinity();
  }
  double m = 0.0;
  for (size_t i = 0; i < a.size(); ++i) {
    m = std::max(m, std::fabs(double(a[i]) - double(b[i])));
  }
  return m;
}

inline std::vector<std::string> backendOverride() {
  const char* env = std::getenv("DP_TEST_BACKEND");
  if (env == nullptr || env[0] == '\0') {
    return {};
  }
  return vla_backend_selection::parseBackendRequest(env);
}

inline bool centerCrop() {
  const char* env = std::getenv("DP_TEST_CENTER_CROP");
  return env != nullptr && std::string(env) == "1";
}

struct Paths {
  std::filesystem::path gguf;
  std::filesystem::path fixture;
  std::filesystem::path activations;
};

// Empty string when the case can run, else why it skips.
inline std::string resolve(const Case& tc, Paths& out) {
  const char* dirEnv = std::getenv("DP_TEST_DIR");
  if (dirEnv == nullptr || dirEnv[0] == '\0') {
    return "Set DP_TEST_DIR to run the Diffusion Policy parity tests.";
  }
  const std::filesystem::path dir(dirEnv);
  const char* ggufDirEnv = std::getenv("DP_TEST_GGUF_DIR");
  const std::filesystem::path ggufDir =
      ggufDirEnv != nullptr && ggufDirEnv[0] != '\0'
          ? std::filesystem::path(ggufDirEnv)
          : dir / "gguf";
  out.gguf = ggufDir /
             (std::string("dp-") + tc.variant + "-" + tc.precision + ".gguf");
  out.fixture = dir / tc.variant / "fixture.safetensors";
  out.activations = dir / tc.variant / "activations.safetensors";
  for (const auto& p : {out.gguf, out.fixture, out.activations}) {
    if (!std::filesystem::exists(p)) {
      return "missing " + p.string();
    }
  }
  if (tc.gpu) {
    vla_backend_selection::loadBackendsOnce("");
    if (vla_backend_selection::pickBestGpuDevice(backendOverride()) ==
        nullptr) {
      return "no GPU backend on this host";
    }
  }
  return "";
}

// Fixture obs in the layout encodeObs and infer take. `frames` points into
// `rgb`.
struct Obs {
  std::vector<float> rgb;
  std::vector<const float*> frames;
  std::vector<float> lowDim;
};

inline void loadObs(
    const qvac_vla_safetensors_lite::Reader& fixture,
    const qvac_lib_infer_vla_ggml::DiffusionPolicyHparams& hp, Obs& obs) {
  // The dumps hold one camera; its frames are contiguous CHW planes.
  ASSERT_EQ(hp.obs.rgb_keys.size(), 1u);
  obs.rgb = fixture.readF32("fixture.obs." + hp.obs.rgb_keys[0]);
  const size_t frameElems = static_cast<size_t>(hp.obs.image_channels) *
                            hp.vit.image_size * hp.vit.image_size;
  ASSERT_EQ(obs.rgb.size(), frameElems * hp.obs.total_frames);
  for (int t = 0; t < hp.obs.total_frames; ++t) {
    obs.frames.push_back(obs.rgb.data() + frameElems * t);
  }
  for (const auto& k : hp.obs.low_dim_keys) {
    const std::vector<float> v = fixture.readF32("fixture.obs." + k);
    obs.lowDim.insert(obs.lowDim.end(), v.begin(), v.end());
  }
}

} // namespace dp_test
