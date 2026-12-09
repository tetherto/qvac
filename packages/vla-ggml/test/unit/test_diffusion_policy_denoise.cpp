// Diffusion Policy U-Net and DDIM parity vs the step-1 PyTorch dump.
//
// TeacherForcedStepsMatchPytorch feeds the dumped encoder.global_cond and each
// dumped ddim.step_<k>.x_in, so a step's error is its own: U-Net internals of
// step 0, then unet_out and x_next of every step.
// FreeRunningChainMatchesPytorch runs infer() from the fixture obs and noise,
// so encoder and per-step errors compound as they do in use.
// RepeatedInferMatchesFreshModel checks that the graphs cached by the first
// infer() give, for new inputs, what a freshly loaded model gives.
// InferLatency prints p50/p95 of infer() and runs only with DP_TEST_BENCH=1.
//
// DP_TEST_DIR layout: diffusion_policy_test_util.hpp. A case skips when its
// files are absent, and the GPU cases skip when no GPU backend is picked.
//
// Gates: F32 on CPU, every stage and the final action cos >= 0.9999. F32 on
// GPU, every stage and the final action cos >= 0.999. F16: every stage
// cos >= 0.99 and the final action cos >= 0.999. On the real checkpoint (vitl)
// the unnormalised action is also gated on max abs error.

#include <algorithm>
#include <chrono>
#include <cstdlib>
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
using qvac_lib_infer_vla_ggml::DpDenoiseTrace;
using qvac_lib_infer_vla_ggml::VlaTimingGeneric;

constexpr double COS_GATE_F32_CPU = 0.9999;
constexpr double COS_GATE_GPU_OR_F16 = 0.999;
// Worst f16 stage measured on CPU and Metal is cos 0.99998 (vitb); CUDA and
// Vulkan are not measured per stage, so the floor leaves room for their f16
// paths and still catches a broken op.
constexpr double COS_GATE_F16_STAGE = 0.99;
// In action units (metres for xyz). The cos gate cannot see +2 cm on every
// xyz waypoint (cos 0.99966), so this has to fail it. Measured max abs on the
// vitl f16 action: 3e-4 on CPU and Metal, 1.4e-3 on CUDA.
constexpr double ACTION_MAX_ABS = 1e-2;
// ddimStep on the dumped unet_out has no model error left: only double here
// against float32 in diffusers, on values of magnitude about 1.
constexpr double DDIM_HOST_MAX_ABS = 1e-5;
// Same protocol as the PyTorch reference latency in the step-1 README.
constexpr int BENCH_WARMUP_RUNS = 3;
constexpr int BENCH_TIMED_RUNS = 10;
constexpr double P50 = 0.50;
constexpr double P95 = 0.95;
// Second input set for the cache test: pixels mirrored inside [0, 1], low-dim
// obs shifted by an arbitrary amount, noise negated.
constexpr float PIXEL_MAX = 1.0f;
constexpr float LOW_DIM_SHIFT = 0.25f;

bool isF32(const Case& tc) { return std::string(tc.precision) == "f32"; }

double stageGate(const Case& tc) {
  if (!isF32(tc)) {
    return COS_GATE_F16_STAGE;
  }
  return tc.gpu ? COS_GATE_GPU_OR_F16 : COS_GATE_F32_CPU;
}

double finalGate(const Case& tc) {
  return isF32(tc) && !tc.gpu ? COS_GATE_F32_CPU : COS_GATE_GPU_OR_F16;
}

// vitl is the UMI cup checkpoint, whose actions are in physical units. vitb has
// a random U-Net and normalizer (see the converter README), so its actions
// have no unit and an absolute bound would mean nothing; it keeps the cos gate.
bool hasPhysicalActionUnits(const Case& tc) {
  return std::string(tc.variant) == "vitl";
}

// Step-0 U-Net internals in forward order.
std::vector<std::string> unetStageOrder(int levels) {
  std::vector<std::string> s = {"unet.t_sinusoidal", "unet.t_embed"};
  for (int l = 0; l < levels; ++l) {
    const std::string p = "unet.down_" + std::to_string(l) + ".";
    s.push_back(p + "res0");
    s.push_back(p + "res1");
    if (l + 1 < levels) {
      s.push_back(p + "downsample");
    }
  }
  s.emplace_back("unet.mid_0");
  s.emplace_back("unet.mid_1");
  for (int i = 0; i + 1 < levels; ++i) {
    const std::string p = "unet.up_" + std::to_string(i) + ".";
    s.push_back(p + "res0");
    s.push_back(p + "res1");
    s.push_back(p + "upsample");
  }
  s.emplace_back("unet.final_conv_out");
  return s;
}

// Prints cos and max abs diff of `got` against the dump and returns the cos.
double report(
    const std::string& tag, const std::string& stage,
    const std::vector<float>& got, const std::vector<float>& want) {
  const double cos = cosineSim(got, want);
  std::cout << tag << std::left << std::setw(28) << stage
            << " cos=" << std::setprecision(7) << cos
            << " maxabs=" << maxAbsDiff(got, want) << "\n";
  return cos;
}

void printFallbackOps(
    const std::string& tag, const char* graph,
    const std::vector<std::string>& ops) {
  for (const auto& op : ops) {
    std::cout << tag << graph << " op off GPU: " << op << "\n";
  }
}

double percentile(std::vector<double> v, double q) {
  std::sort(v.begin(), v.end());
  const double pos = q * double(v.size() - 1);
  const size_t lo = static_cast<size_t>(pos);
  const size_t hi = std::min(lo + 1, v.size() - 1);
  return v[lo] + (v[hi] - v[lo]) * (pos - double(lo));
}

class DiffusionPolicyDenoiseParity : public testing::TestWithParam<Case> {};

std::vector<float> runInfer(
    DiffusionPolicyModel& model, dp_test::Obs& obs,
    const std::vector<float>& noise) {
  const auto& hp = model.dpHparams();
  std::vector<float> action(
      static_cast<size_t>(hp.action.horizon) * hp.action.dim);
  int nActions = 0;
  EXPECT_TRUE(model.infer(
      obs.frames.data(),
      static_cast<int>(obs.frames.size()),
      hp.vit.image_size,
      hp.vit.image_size,
      obs.lowDim.data(),
      static_cast<int>(obs.lowDim.size()),
      nullptr,
      nullptr,
      0,
      noise.data(),
      action.data(),
      &nActions,
      nullptr));
  EXPECT_EQ(nActions, hp.action.horizon);
  return action;
}

TEST_P(DiffusionPolicyDenoiseParity, TeacherForcedStepsMatchPytorch) {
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
      dp_test::backendOverride(),
      dp_test::centerCrop());
  ASSERT_EQ(model.hasGpu(), tc.gpu) << model.backendName();
  const auto& hp = model.dpHparams();
  qvac_vla_safetensors_lite::Reader act;
  ASSERT_NO_THROW(act.open(paths.activations.string()));

  const std::string tag = "[dp-unet " + dp_test::caseLabel(tc) + "] ";
  const std::vector<float> cond = act.readF32("encoder.global_cond");
  const size_t actionElems =
      static_cast<size_t>(hp.action.horizon) * hp.action.dim;

  for (size_t k = 0; k < hp.scheduler.timesteps.size(); ++k) {
    const int t = hp.scheduler.timesteps[k];
    const std::string p = "ddim.step_" + std::to_string(k) + ".";
    const std::vector<float> xIn = act.readF32(p + "x_in");
    const std::vector<float> wantEps = act.readF32(p + "unet_out");
    const std::vector<float> wantNext = act.readF32(p + "x_next");
    ASSERT_EQ(xIn.size(), actionElems);

    DpDenoiseTrace trace;
    const std::vector<float> eps =
        model.predictNoise(cond, xIn.data(), t, k == 0 ? &trace : nullptr);
    ASSERT_EQ(eps.size(), actionElems);
    if (k == 0) {
      std::cout << tag << "backend " << model.backendName() << "\n";
      printFallbackOps(tag, "U-Net", model.lastDenoiseFallbackOps());
      const int levels = static_cast<int>(hp.unet.down_dims.size());
      for (const auto& stage : unetStageOrder(levels)) {
        ASSERT_TRUE(trace.count(stage)) << "trace lacks " << stage;
        ASSERT_TRUE(act.has(stage)) << "dump lacks " << stage;
        const std::vector<float> want = act.readF32(stage);
        ASSERT_EQ(trace.at(stage).size(), want.size()) << stage;
        EXPECT_GE(report(tag, stage, trace.at(stage), want), stageGate(tc))
            << stage;
      }
    }
    const double cosEps = report(tag, p + "unet_out", eps, wantEps);
    const std::vector<float> next = model.ddimStep(t, xIn.data(), eps.data());
    const double cosNext = report(tag, p + "x_next", next, wantNext);
    EXPECT_GE(cosEps, stageGate(tc)) << p << "unet_out";
    EXPECT_GE(cosNext, stageGate(tc)) << p << "x_next";
    const std::vector<float> hostNext =
        model.ddimStep(t, xIn.data(), wantEps.data());
    EXPECT_LE(maxAbsDiff(hostNext, wantNext), DDIM_HOST_MAX_ABS)
        << p << "x_next from the dumped unet_out";
  }
}

TEST_P(DiffusionPolicyDenoiseParity, FreeRunningChainMatchesPytorch) {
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
      dp_test::backendOverride(),
      dp_test::centerCrop());
  ASSERT_EQ(model.hasGpu(), tc.gpu) << model.backendName();
  const auto& hp = model.dpHparams();
  qvac_vla_safetensors_lite::Reader fixture;
  qvac_vla_safetensors_lite::Reader act;
  ASSERT_NO_THROW(fixture.open(paths.fixture.string()));
  ASSERT_NO_THROW(act.open(paths.activations.string()));
  dp_test::Obs obs;
  ASSERT_NO_FATAL_FAILURE(dp_test::loadObs(fixture, hp, obs));
  const std::vector<float> noise = fixture.readF32("fixture.noise");
  const size_t actionElems =
      static_cast<size_t>(hp.action.horizon) * hp.action.dim;
  ASSERT_EQ(noise.size(), actionElems);

  const std::string tag = "[dp-chain " + dp_test::caseLabel(tc) + "] ";
  const double gate = finalGate(tc);

  // The per-step drift of the chain, from the model's own cond.
  const std::vector<float> cond = model.encodeObs(
      obs.frames.data(),
      static_cast<int>(obs.frames.size()),
      hp.vit.image_size,
      hp.vit.image_size,
      obs.lowDim.data(),
      static_cast<int>(obs.lowDim.size()));
  DpDenoiseTrace trace;
  model.denoise(cond, noise.data(), &trace);
  for (size_t k = 0; k < hp.scheduler.timesteps.size(); ++k) {
    const std::string stage = "ddim.step_" + std::to_string(k) + ".x_next";
    ASSERT_TRUE(trace.count(stage)) << stage;
    EXPECT_GE(
        report(tag, stage, trace.at(stage), act.readF32(stage)), stageGate(tc))
        << stage;
  }
  const std::string normStage = "action.denoised_normalized";
  EXPECT_GE(
      report(tag, normStage, trace.at(normStage), act.readF32(normStage)),
      gate);

  std::vector<float> action(actionElems);
  int nActions = 0;
  VlaTimingGeneric timing;
  ASSERT_TRUE(model.infer(
      obs.frames.data(),
      static_cast<int>(obs.frames.size()),
      hp.vit.image_size,
      hp.vit.image_size,
      obs.lowDim.data(),
      static_cast<int>(obs.lowDim.size()),
      nullptr,
      nullptr,
      0,
      noise.data(),
      action.data(),
      &nActions,
      &timing));
  EXPECT_EQ(nActions, hp.action.horizon);
  printFallbackOps(tag, "encoder", model.lastFallbackOps());
  printFallbackOps(tag, "U-Net", model.lastDenoiseFallbackOps());
  const std::vector<float> wantAction = act.readF32("action.unnormalized");
  EXPECT_GE(report(tag, "infer action.unnormalized", action, wantAction), gate);
  if (hasPhysicalActionUnits(tc)) {
    EXPECT_LE(maxAbsDiff(action, wantAction), ACTION_MAX_ABS);
  }
  EXPECT_GT(timing.vision_ms, 0.0);
  EXPECT_GT(timing.ode_ms, 0.0);
  EXPECT_GE(timing.total_ms, timing.vision_ms);
}

TEST_P(DiffusionPolicyDenoiseParity, RepeatedInferMatchesFreshModel) {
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
      dp_test::backendOverride(),
      dp_test::centerCrop());
  ASSERT_EQ(model.hasGpu(), tc.gpu) << model.backendName();
  const auto& hp = model.dpHparams();
  qvac_vla_safetensors_lite::Reader fixture;
  ASSERT_NO_THROW(fixture.open(paths.fixture.string()));
  dp_test::Obs obsA;
  ASSERT_NO_FATAL_FAILURE(dp_test::loadObs(fixture, hp, obsA));
  const std::vector<float> noiseA = fixture.readF32("fixture.noise");

  dp_test::Obs obsB;
  ASSERT_NO_FATAL_FAILURE(dp_test::loadObs(fixture, hp, obsB));
  for (float& px : obsB.rgb) {
    px = PIXEL_MAX - px;
  }
  for (float& x : obsB.lowDim) {
    x += LOW_DIM_SHIFT;
  }
  std::vector<float> noiseB = noiseA;
  for (float& x : noiseB) {
    x = -x;
  }

  const std::vector<float> firstA = runInfer(model, obsA, noiseA);
  const std::vector<float> cachedB = runInfer(model, obsB, noiseB);
  const std::vector<float> againA = runInfer(model, obsA, noiseA);
  EXPECT_NE(firstA, cachedB) << "the second input set did not move the action";
  EXPECT_EQ(firstA, againA);

  DiffusionPolicyModel fresh(
      paths.gguf.string(),
      /*forceCpu=*/!tc.gpu,
      "",
      dp_test::backendOverride(),
      dp_test::centerCrop());
  const std::vector<float> freshB = runInfer(fresh, obsB, noiseB);
  EXPECT_EQ(cachedB, freshB) << "max abs diff " << maxAbsDiff(cachedB, freshB);
}

TEST_P(DiffusionPolicyDenoiseParity, InferLatency) {
  const Case& tc = GetParam();
  const char* bench = std::getenv("DP_TEST_BENCH");
  if (bench == nullptr || std::string(bench) != "1") {
    GTEST_SKIP() << "Set DP_TEST_BENCH=1 to time infer().";
  }
  dp_test::Paths paths;
  const std::string skip = dp_test::resolve(tc, paths);
  if (!skip.empty()) {
    GTEST_SKIP() << skip;
  }
  DiffusionPolicyModel model(
      paths.gguf.string(),
      /*forceCpu=*/!tc.gpu,
      "",
      dp_test::backendOverride(),
      dp_test::centerCrop());
  ASSERT_EQ(model.hasGpu(), tc.gpu) << model.backendName();
  const auto& hp = model.dpHparams();
  qvac_vla_safetensors_lite::Reader fixture;
  ASSERT_NO_THROW(fixture.open(paths.fixture.string()));
  dp_test::Obs obs;
  ASSERT_NO_FATAL_FAILURE(dp_test::loadObs(fixture, hp, obs));
  const std::vector<float> noise = fixture.readF32("fixture.noise");
  std::vector<float> action(
      static_cast<size_t>(hp.action.horizon) * hp.action.dim);

  std::vector<double> total;
  std::vector<double> vision;
  std::vector<double> ode;
  for (int i = 0; i < BENCH_WARMUP_RUNS + BENCH_TIMED_RUNS; ++i) {
    int nActions = 0;
    VlaTimingGeneric timing;
    const auto start = std::chrono::steady_clock::now();
    ASSERT_TRUE(model.infer(
        obs.frames.data(),
        static_cast<int>(obs.frames.size()),
        hp.vit.image_size,
        hp.vit.image_size,
        obs.lowDim.data(),
        static_cast<int>(obs.lowDim.size()),
        nullptr,
        nullptr,
        0,
        noise.data(),
        action.data(),
        &nActions,
        &timing));
    const double ms = std::chrono::duration<double, std::milli>(
                          std::chrono::steady_clock::now() - start)
                          .count();
    if (i >= BENCH_WARMUP_RUNS) {
      total.push_back(ms);
      vision.push_back(timing.vision_ms);
      ode.push_back(timing.ode_ms);
    }
  }
  std::cout << "[dp-bench " << dp_test::caseLabel(tc) << "] backend "
            << model.backendName() << std::fixed << std::setprecision(1)
            << " infer p50=" << percentile(total, P50)
            << " p95=" << percentile(total, P95)
            << " ms, encoder p50=" << percentile(vision, P50)
            << " ms, ddim p50=" << percentile(ode, P50) << " ms\n";
}

INSTANTIATE_TEST_SUITE_P(
    AllVariants, DiffusionPolicyDenoiseParity, dp_test::ALL_CASES,
    dp_test::caseName);

} // namespace
