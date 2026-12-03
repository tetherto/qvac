// Diffusion Policy obs encoder parity: DiffusionPolicyModel::encodeObs on the
// step-1 fixture vs the PyTorch stage dump, every stage from patch embed to
// encoder.global_cond.
//
// DP_TEST_DIR points at the step-1 output (see
// scripts/README-diffusion-policy-converter.md), laid out as:
//   gguf/dp-<variant>-<f32|f16>.gguf
//   <variant>/fixture.safetensors
//   <variant>/activations.safetensors
// with <variant> vitl or vitb. A case skips when its files are absent, and
// the GPU cases skip when no GPU backend is picked.
//
// Gates: F32 weights, every stage cos >= 0.9999 on CPU and >= 0.999 on GPU.
// F16 weights: encoder.global_cond cos >= 0.999, earlier stages are printed
// only.

#include <cmath>
#include <cstdlib>
#include <filesystem>
#include <iomanip>
#include <iostream>
#include <string>
#include <vector>

#include <gtest/gtest.h>

#include "model-interface/diffusion_policy.hpp"
#include "utils/BackendSelection.hpp"
#include "utils/safetensors_lite.hpp"

namespace {

using qvac_lib_infer_vla_ggml::DiffusionPolicyModel;
using qvac_lib_infer_vla_ggml::DpEncoderTrace;

constexpr float COS_GATE_F32_CPU = 0.9999f;
constexpr float COS_GATE_F32_GPU = 0.999f;
constexpr float COS_GATE_F16_COND = 0.999f;
constexpr const char* FINAL_STAGE = "encoder.global_cond";

struct Case {
  const char* variant;
  const char* precision;
  bool gpu;
};

std::string caseName(const testing::TestParamInfo<Case>& info) {
  return std::string(info.param.variant) + "_" + info.param.precision + "_" +
         (info.param.gpu ? "gpu" : "cpu");
}

double cosineSim(const std::vector<float>& a, const std::vector<float>& b) {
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

double maxAbsDiff(const std::vector<float>& a, const std::vector<float>& b) {
  double m = 0.0;
  for (size_t i = 0; i < a.size(); ++i) {
    m = std::max(m, std::fabs(double(a[i]) - double(b[i])));
  }
  return m;
}

// Stages in pipeline order, so the printout reads top to bottom.
std::vector<std::string>
stageOrder(int numBlocks, const std::vector<std::string>& lowDimKeys) {
  std::vector<std::string> s = {
      "vit.patch_embed_out", "vit.pos_embed_cls_norm_pre_out"};
  for (int i = 0; i < numBlocks; ++i) {
    s.push_back("vit.blk_" + std::to_string(i) + ".out");
  }
  s.emplace_back("vit.final_norm_out");
  s.emplace_back("encoder.cls_per_frame");
  for (const auto& k : lowDimKeys) {
    s.push_back("norm_obs." + k);
  }
  s.emplace_back(FINAL_STAGE);
  return s;
}

class DiffusionPolicyEncoderParity : public testing::TestWithParam<Case> {};

TEST_P(DiffusionPolicyEncoderParity, StagesMatchPytorch) {
  const Case& tc = GetParam();
  const char* dirEnv = std::getenv("DP_TEST_DIR");
  if (dirEnv == nullptr || dirEnv[0] == '\0') {
    GTEST_SKIP() << "Set DP_TEST_DIR to run the Diffusion Policy encoder "
                    "parity test.";
  }
  const std::filesystem::path dir(dirEnv);
  const std::filesystem::path gguf =
      dir / "gguf" /
      (std::string("dp-") + tc.variant + "-" + tc.precision + ".gguf");
  const std::filesystem::path fixturePath =
      dir / tc.variant / "fixture.safetensors";
  const std::filesystem::path actPath =
      dir / tc.variant / "activations.safetensors";
  for (const auto& p : {gguf, fixturePath, actPath}) {
    if (!std::filesystem::exists(p)) {
      GTEST_SKIP() << "missing " << p;
    }
  }
  if (tc.gpu) {
    vla_backend_selection::loadBackendsOnce("");
    if (vla_backend_selection::pickBestGpuDevice() == nullptr) {
      GTEST_SKIP() << "no GPU backend on this host";
    }
  }

  DiffusionPolicyModel model(gguf.string(), /*forceCpu=*/!tc.gpu, "");
  ASSERT_EQ(model.hasGpu(), tc.gpu) << model.backendName();
  const auto& hp = model.dpHparams();

  qvac_vla_safetensors_lite::Reader fixture;
  qvac_vla_safetensors_lite::Reader act;
  ASSERT_NO_THROW(fixture.open(fixturePath.string()));
  ASSERT_NO_THROW(act.open(actPath.string()));

  // The dumps hold one camera; its frames are contiguous CHW planes.
  ASSERT_EQ(hp.obs.rgb_keys.size(), 1u);
  const std::vector<float> rgb =
      fixture.readF32("fixture.obs." + hp.obs.rgb_keys[0]);
  const size_t frameElems = static_cast<size_t>(hp.obs.image_channels) *
                            hp.vit.image_size * hp.vit.image_size;
  ASSERT_EQ(rgb.size(), frameElems * hp.obs.total_frames);
  std::vector<const float*> frames;
  for (int t = 0; t < hp.obs.total_frames; ++t) {
    frames.push_back(rgb.data() + frameElems * t);
  }
  std::vector<float> lowDim;
  for (const auto& k : hp.obs.low_dim_keys) {
    const std::vector<float> v = fixture.readF32("fixture.obs." + k);
    lowDim.insert(lowDim.end(), v.begin(), v.end());
  }

  DpEncoderTrace trace;
  const std::vector<float> cond = model.encodeObs(
      frames.data(),
      static_cast<int>(frames.size()),
      hp.vit.image_size,
      hp.vit.image_size,
      lowDim.data(),
      static_cast<int>(lowDim.size()),
      &trace);
  ASSERT_EQ(cond.size(), static_cast<size_t>(hp.obs.global_cond_dim));

  const bool f32 = std::string(tc.precision) == "f32";
  const float stageGate = tc.gpu ? COS_GATE_F32_GPU : COS_GATE_F32_CPU;
  const std::string tag =
      "[dp-encoder " + caseName(testing::TestParamInfo<Case>(tc, 0)) + "] ";
  std::cout << tag << "backend " << model.backendName() << "\n";
  for (const auto& op : model.lastFallbackOps()) {
    std::cout << tag << "op off GPU: " << op << "\n";
  }
  for (const auto& stage : stageOrder(hp.vit.num_blocks, hp.obs.low_dim_keys)) {
    ASSERT_TRUE(trace.count(stage)) << "trace lacks " << stage;
    ASSERT_TRUE(act.has(stage)) << "dump lacks " << stage;
    const std::vector<float>& got = trace.at(stage);
    const std::vector<float> want = act.readF32(stage);
    ASSERT_EQ(got.size(), want.size()) << stage;
    const double cos = cosineSim(got, want);
    std::cout << tag << std::left << std::setw(32) << stage
              << " cos=" << std::setprecision(7) << cos
              << " maxabs=" << maxAbsDiff(got, want) << "\n";
    if (f32) {
      EXPECT_GE(cos, stageGate) << stage;
    } else if (stage == FINAL_STAGE) {
      EXPECT_GE(cos, COS_GATE_F16_COND) << stage;
    }
  }
  EXPECT_EQ(trace.at(FINAL_STAGE), cond);
}

INSTANTIATE_TEST_SUITE_P(
    AllVariants, DiffusionPolicyEncoderParity,
    testing::Values(
        Case{"vitl", "f32", false}, Case{"vitl", "f32", true},
        Case{"vitl", "f16", false}, Case{"vitl", "f16", true},
        Case{"vitb", "f32", false}, Case{"vitb", "f32", true},
        Case{"vitb", "f16", false}, Case{"vitb", "f16", true}),
    caseName);

} // namespace
