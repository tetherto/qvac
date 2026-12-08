// Diffusion Policy obs encoder parity: DiffusionPolicyModel::encodeObs on the
// step-1 fixture vs the PyTorch stage dump, every stage from patch embed to
// encoder.global_cond.
//
// DP_TEST_DIR layout: diffusion_policy_test_util.hpp. A case skips when its
// files are absent, and the GPU cases skip when no GPU backend is picked.
//
// Gates: F32 weights, every stage cos >= 0.9999 on CPU and >= 0.999 on GPU.
// F16 weights: encoder.global_cond cos >= 0.999, earlier stages cos >= 0.99.

#include <iomanip>
#include <iostream>
#include <string>
#include <vector>

#include <gtest/gtest.h>

#include "diffusion_policy_test_util.hpp"
#include "model-interface/diffusion_policy.hpp"
#include "utils/safetensors_lite.hpp"

namespace {

using dp_test::Case;
using dp_test::cosineSim;
using dp_test::maxAbsDiff;
using qvac_lib_infer_vla_ggml::DiffusionPolicyModel;
using qvac_lib_infer_vla_ggml::DpEncoderTrace;

constexpr float COS_GATE_F32_CPU = 0.9999f;
constexpr float COS_GATE_F32_GPU = 0.999f;
constexpr float COS_GATE_F16_COND = 0.999f;
// Worst f16 stage measured on CPU and Metal is cos 0.99998 (vitb
// vit.final_norm_out); CUDA and Vulkan are not measured per stage, so the
// floor leaves room for their f16 paths and still catches a broken op.
constexpr float COS_GATE_F16_STAGE = 0.99f;
constexpr const char* FINAL_STAGE = "encoder.global_cond";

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
  dp_test::Paths paths;
  const std::string skip = dp_test::resolve(tc, paths);
  if (!skip.empty()) {
    GTEST_SKIP() << skip;
  }

  DiffusionPolicyModel model(
      paths.gguf.string(),
      /*forceCpu=*/!tc.gpu,
      "",
      dp_test::backendOverride());
  ASSERT_EQ(model.hasGpu(), tc.gpu) << model.backendName();
  const auto& hp = model.dpHparams();

  qvac_vla_safetensors_lite::Reader fixture;
  qvac_vla_safetensors_lite::Reader act;
  ASSERT_NO_THROW(fixture.open(paths.fixture.string()));
  ASSERT_NO_THROW(act.open(paths.activations.string()));

  dp_test::Obs obs;
  ASSERT_NO_FATAL_FAILURE(dp_test::loadObs(fixture, hp, obs));
  const std::vector<const float*>& frames = obs.frames;
  const std::vector<float>& lowDim = obs.lowDim;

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
  const std::string tag = "[dp-encoder " + dp_test::caseLabel(tc) + "] ";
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
    } else {
      EXPECT_GE(
          cos, stage == FINAL_STAGE ? COS_GATE_F16_COND : COS_GATE_F16_STAGE)
          << stage;
    }
  }
  EXPECT_EQ(trace.at(FINAL_STAGE), cond);
}

INSTANTIATE_TEST_SUITE_P(
    AllVariants, DiffusionPolicyEncoderParity, dp_test::ALL_CASES,
    dp_test::caseName);

} // namespace
