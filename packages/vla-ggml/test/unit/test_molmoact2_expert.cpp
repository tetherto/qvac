// MolmoAct2 action expert and flow loop: host-side helpers (always run) and
// parity against the PyTorch fp32 reference dump (env-gated).
//
// The expert is first driven by the dump's raw `kv.layer_i.{K,V}`, so its
// error is measured apart from the prefill's: every stage of step 0, each
// flow step fed the reference trajectory, then the free-running chain from
// noise to the unnormalised chunk. A last test runs infer() end to end from
// the processor outputs.
//
//   MOLMOACT2_TEST_GGUF         molmoact2-f32.gguf or molmoact2-f16.gguf
//   MOLMOACT2_TEST_ACTIVATIONS  dump/activations.safetensors
//   MOLMOACT2_TEST_FIXTURE      dump/fixture.safetensors (optional: starts the
//                               chain from the unmasked `fixture.noise_raw`)
//   MOLMOACT2_TEST_FORCE_CPU=1  run on CPU even when a GPU is present
//   MOLMOACT2_TEST_BACKEND      GPU family list, e.g. vulkan (default order
//                               otherwise)
//   MOLMOACT2_TEST_BENCH=1      also time infer() (warmup + runs)
//
// Gates: f32 weights, every stage and the final action cos >= 0.9999. f16
// weights, the final action cos >= 0.999 on both paths and every stage
// >= 0.99. The end-to-end chunk is also gated in normalised units, on cosine
// and on max abs (MAX_ABS_NORMALISED).

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <limits>
#include <memory>
#include <set>
#include <stdexcept>
#include <string>
#include <vector>

#include <gtest/gtest.h>

#include "model-interface/molmoact2.hpp"
#include "molmoact2_test_util.hpp"
#include "utils/safetensors_lite.hpp"

namespace {

using molmoact2_test::Cmp;
using molmoact2_test::compare;
using molmoact2_test::envOrNull;
using molmoact2_test::MAX_ABS_NORMALISED;
using molmoact2_test::MIN_COS_F16;
using molmoact2_test::MIN_COS_F16_STAGE;
using molmoact2_test::MIN_COS_F32;
using molmoact2_test::normaliseActions;
using qvac_lib_infer_vla_ggml::MolmoAct2ExpertInput;
using qvac_lib_infer_vla_ggml::MolmoAct2ExpertOutput;
using qvac_lib_infer_vla_ggml::MolmoAct2Hparams;
using qvac_lib_infer_vla_ggml::MolmoAct2Model;
using qvac_lib_infer_vla_ggml::MolmoAct2NormSelection;
using qvac_lib_infer_vla_ggml::MolmoAct2NormTag;
using qvac_lib_infer_vla_ggml::MolmoAct2PrefillInput;
using qvac_lib_infer_vla_ggml::MolmoAct2PrefillOutput;
using qvac_lib_infer_vla_ggml::molmoact2ResolveNormTag;
using qvac_lib_infer_vla_ggml::molmoact2ValidateNormTag;
using qvac_lib_infer_vla_ggml::VlaEmbodimentRequest;
using qvac_lib_infer_vla_ggml::VlaTimingGeneric;

constexpr int BENCH_WARMUP = 1;
constexpr int BENCH_RUNS = 5;
constexpr double P50 = 0.50;
constexpr double P95 = 0.95;

// The dump holds every block of step 0 and these three for the other steps.
constexpr int DUMPED_BLOCKS[] = {0, 17, 35};

// Nearest-rank percentile of an unsorted sample.
double percentile(std::vector<double> v, double p) {
  std::sort(v.begin(), v.end());
  const auto rank = static_cast<size_t>(std::ceil(p * v.size()));
  return v[std::max<size_t>(rank, 1) - 1];
}

} // namespace

// ── Helpers ─────────────────────────────────────────────────────────────────

TEST(MolmoAct2ExpertHelpers, TimeEmbeddingIsSinThenCos) {
  constexpr int dim = 8;
  constexpr int half = dim / 2;
  // AE_TIME_MAX_PERIOD in scripts/convert_molmoact2_to_gguf.py, the
  // log(10000) of SinusoidalTimeEmbedding in modeling_molmoact2.py.
  constexpr float maxPeriod = 10000.0f;
  constexpr float t = 0.3f;
  const std::vector<float> emb =
      qvac_lib_infer_vla_ggml::molmoact2TimeEmbedding(t, dim, maxPeriod);
  ASSERT_EQ(emb.size(), static_cast<size_t>(dim));
  // Frequencies run from 1 down to 1 / maxPeriod.
  EXPECT_FLOAT_EQ(emb[0], std::sin(t));
  EXPECT_FLOAT_EQ(emb[half], std::cos(t));
  EXPECT_NEAR(emb[half - 1], std::sin(t / maxPeriod), 1e-9);
  EXPECT_NEAR(emb[dim - 1], std::cos(t / maxPeriod), 1e-6);

  const std::vector<float> zero =
      qvac_lib_infer_vla_ggml::molmoact2TimeEmbedding(0.0f, dim, maxPeriod);
  for (int i = 0; i < half; ++i) {
    EXPECT_EQ(zero[i], 0.0f);
    EXPECT_EQ(zero[half + i], 1.0f);
  }
  EXPECT_THROW(
      qvac_lib_infer_vla_ggml::molmoact2TimeEmbedding(t, dim - 1, maxPeriod),
      std::invalid_argument);
}

TEST(MolmoAct2ExpertHelpers, UnnormalizeClipsScalesAndPassesMaskedDims) {
  constexpr int stride = 4; // padded row width
  constexpr int rows = 3;
  constexpr float lo = -2.0f;
  constexpr float hi = 6.0f;
  MolmoAct2NormTag tag;
  tag.action_dim = 3;
  tag.action_q01 = {lo, lo, lo};
  tag.action_q99 = {hi, hi, hi};
  tag.action_mask = {1, 1, 0}; // last dim is a pass-through gripper
  // Row 0 is skipped (firstRow = 1). The fourth column is padding.
  const std::vector<float> traj = {
      9.0f,
      9.0f,
      9.0f,
      9.0f, // skipped
      -1.0f,
      0.0f,
      0.5f,
      9.0f, // ends of the range, masked dim unchanged
      1.0f,
      3.0f,
      3.0f,
      9.0f, // out-of-range values clip to 1
  };
  const std::vector<float> out =
      qvac_lib_infer_vla_ggml::molmoact2UnnormalizeActions(
          traj.data(), rows, stride, 1, 2, tag);
  const std::vector<float> expected = {
      lo, (lo + hi) / 2.0f, 0.5f, hi, hi, 1.0f};
  ASSERT_EQ(out.size(), expected.size());
  for (size_t i = 0; i < expected.size(); ++i) {
    EXPECT_FLOAT_EQ(out[i], expected[i]) << "element " << i;
  }
  // Rows past the trajectory are refused, also when firstRow + nRows wraps.
  EXPECT_THROW(
      qvac_lib_infer_vla_ggml::molmoact2UnnormalizeActions(
          traj.data(), rows, stride, 1, rows, tag),
      std::invalid_argument);
  EXPECT_THROW(
      qvac_lib_infer_vla_ggml::molmoact2UnnormalizeActions(
          traj.data(), rows, stride, std::numeric_limits<int>::max(), 2, tag),
      std::invalid_argument);
  tag.action_mask.pop_back();
  EXPECT_THROW(
      qvac_lib_infer_vla_ggml::molmoact2UnnormalizeActions(
          traj.data(), rows, stride, 1, 2, tag),
      std::invalid_argument);
}

TEST(MolmoAct2ExpertHelpers, ResolveNormTagSelectsByTagOnly) {
  constexpr int droidCameras = 3;
  constexpr int bridgeCameras = 1;
  constexpr int cameraOverride = 2;
  constexpr int tooManyCameras =
      qvac_lib_infer_vla_ggml::MOLMOACT2_MAX_CAMERAS + 1;
  constexpr size_t droid = 0;
  constexpr size_t bridge = 1;
  constexpr size_t noCameraList = 2;
  std::vector<MolmoAct2NormTag> tags(3);
  tags[droid].tag = "franka_droid";
  tags[droid].num_cameras = droidCameras;
  tags[bridge].tag = "widowx_bridge";
  tags[bridge].num_cameras = bridgeCameras;
  // As so100_so101_molmoact2 in the base checkpoint: no camera keys stored.
  tags[noCameraList].tag = "so100_so101_molmoact2";
  tags[noCameraList].num_cameras = 0;

  // Nothing named keeps the current tag and its own camera count.
  MolmoAct2NormSelection sel = molmoact2ResolveNormTag(tags, bridge, {});
  EXPECT_EQ(sel.index, bridge);
  EXPECT_EQ(sel.num_cameras, bridgeCameras);

  VlaEmbodimentRequest request;
  request.tag = "widowx_bridge";
  sel = molmoact2ResolveNormTag(tags, droid, request);
  EXPECT_EQ(sel.index, bridge);
  EXPECT_EQ(sel.num_cameras, bridgeCameras);

  request.num_cameras = cameraOverride;
  sel = molmoact2ResolveNormTag(tags, droid, request);
  EXPECT_EQ(sel.index, bridge);
  EXPECT_EQ(sel.num_cameras, cameraOverride);

  // A camera override alone applies to the current tag.
  VlaEmbodimentRequest camerasOnly;
  camerasOnly.num_cameras = cameraOverride;
  sel = molmoact2ResolveNormTag(tags, droid, camerasOnly);
  EXPECT_EQ(sel.index, droid);
  EXPECT_EQ(sel.num_cameras, cameraOverride);

  // A tag without a camera list is selectable only with a camera count.
  VlaEmbodimentRequest noList;
  noList.tag = "so100_so101_molmoact2";
  EXPECT_THROW(
      (void)molmoact2ResolveNormTag(tags, droid, noList),
      std::invalid_argument);
  noList.num_cameras = cameraOverride;
  sel = molmoact2ResolveNormTag(tags, droid, noList);
  EXPECT_EQ(sel.index, noCameraList);
  EXPECT_EQ(sel.num_cameras, cameraOverride);
  noList.num_cameras = 0;

  // Every refusal carries the prefix index.js maps to INVALID_CONFIG.
  auto refusal = [&](const VlaEmbodimentRequest& r) -> std::string {
    try {
      (void)molmoact2ResolveNormTag(tags, droid, r);
    } catch (const std::invalid_argument& e) {
      return e.what();
    }
    return "";
  };
  VlaEmbodimentRequest unknown;
  unknown.tag = "no_such_robot";
  VlaEmbodimentRequest byId;
  byId.cat_id = 0;
  VlaEmbodimentRequest tagAndId = request;
  tagAndId.cat_id = 0;
  VlaEmbodimentRequest tooMany;
  tooMany.num_cameras = tooManyCameras;
  for (const VlaEmbodimentRequest& bad :
       {unknown, byId, tagAndId, tooMany, noList}) {
    EXPECT_EQ(refusal(bad).rfind("molmoact2ResolveNormTag:", 0), 0U)
        << "got '" << refusal(bad) << "'";
  }
}

// hparams.chunkSize is action_horizon, and callers read it as the number of
// returned rows, which is n_action_steps: a tag where they differ is refused.
TEST(MolmoAct2ExpertHelpers, NormTagMustReturnItsWholeHorizon) {
  // As franka_droid in the base checkpoint, which has n_obs_steps 1.
  constexpr int droidHorizon = 15;
  constexpr int droidActionDim = 8;
  constexpr int maxActionDim = 32;
  constexpr int maxActionHorizon = 32;
  MolmoAct2Hparams h;
  h.max_action_dim = maxActionDim;
  h.max_action_horizon = maxActionHorizon;
  h.n_obs_steps = 1;
  MolmoAct2NormTag t;
  t.tag = "franka_droid";
  t.action_horizon = droidHorizon;
  t.n_action_steps = droidHorizon;
  t.action_dim = droidActionDim;
  t.action_q01.assign(droidActionDim, 0.0f);
  t.action_q99.assign(droidActionDim, 1.0f);
  t.action_mask.assign(droidActionDim, 1);
  EXPECT_NO_THROW(molmoact2ValidateNormTag(t, h));

  MolmoAct2NormTag shorter = t;
  shorter.n_action_steps = droidHorizon - 1;
  try {
    molmoact2ValidateNormTag(shorter, h);
    FAIL() << "a tag returning fewer rows than its horizon loaded";
  } catch (const std::runtime_error& e) {
    const std::string what = e.what();
    EXPECT_NE(what.find("franka_droid"), std::string::npos) << what;
    EXPECT_NE(what.find("n_action_steps"), std::string::npos) << what;
  }
}

// ── Dump parity ─────────────────────────────────────────────────────────────

namespace {

struct ExpertSuite {
  std::unique_ptr<qvac_vla_safetensors_lite::Reader> acts;
  std::unique_ptr<MolmoAct2Model> model;
  // The reference prefill: raw dumped K/V and cross mask.
  MolmoAct2PrefillOutput ref_prefill;
  // Noise as drawn, before the padded action dims are zeroed.
  std::vector<float> noise;
};

ExpertSuite& suite() {
  static ExpertSuite s;
  return s;
}

} // namespace

class MolmoAct2ExpertParity : public ::testing::Test {
protected:
  static void SetUpTestSuite() {
    const char* gguf = envOrNull("MOLMOACT2_TEST_GGUF");
    const char* act = envOrNull("MOLMOACT2_TEST_ACTIVATIONS");
    if (gguf == nullptr || act == nullptr) {
      return;
    }
    ExpertSuite& s = suite();
    s.acts = std::make_unique<qvac_vla_safetensors_lite::Reader>();
    s.acts->open(act);
    const bool forceCpu = envOrNull("MOLMOACT2_TEST_FORCE_CPU") != nullptr;
    s.model = std::make_unique<MolmoAct2Model>(
        gguf, forceCpu, "", molmoact2_test::backendOverride());

    const auto& h = s.model->molmoHparams();
    MolmoAct2PrefillOutput& p = s.ref_prefill;
    p.kv_dim = h.expert_context_kv_dim;
    for (int l = 0; l < h.expert_num_layers; ++l) {
      const std::string name = "kv.layer_" + std::to_string(l);
      p.layer_k.push_back(s.acts->readF32(name + ".K"));
      p.layer_v.push_back(s.acts->readF32(name + ".V"));
    }
    for (int64_t v : s.acts->readInt("expert.cross_mask_valid")) {
      p.cross_mask_valid.push_back(v != 0 ? 1 : 0);
    }
    p.n_tokens = static_cast<int>(p.cross_mask_valid.size());

    if (const char* fixture = envOrNull("MOLMOACT2_TEST_FIXTURE")) {
      qvac_vla_safetensors_lite::Reader fx;
      fx.open(fixture);
      s.noise = fx.readF32("fixture.noise_raw");
    } else {
      s.noise = s.acts->readF32("flow.noise_masked");
    }
  }
  static void TearDownTestSuite() { suite() = ExpertSuite{}; }
  void SetUp() override {
    if (!suite().model) {
      GTEST_SKIP() << "Set MOLMOACT2_TEST_GGUF and MOLMOACT2_TEST_ACTIVATIONS "
                      "to run the MolmoAct2 parity tests.";
    }
  }

  static bool isF32() { return suite().model->weightType() == "f32"; }

  // Prints one comparison; gates it when `minCos` > 0.
  static void check(
      const std::string& name, const std::vector<float>& got,
      const std::string& refName, double minCos) {
    check(name, got, suite().acts->readF32(refName), minCos);
  }

  static void check(
      const std::string& name, const std::vector<float>& got,
      const std::vector<float>& ref, double minCos) {
    ASSERT_EQ(got.size(), ref.size()) << name;
    const Cmp c = compare(got, ref);
    std::printf(
        "[molmoact2 %s %s] %-34s cos=%.7f rel=%.3e max_abs=%.3e%s\n",
        suite().model->weightType().c_str(),
        suite().model->backendName().c_str(),
        name.c_str(),
        c.cos,
        c.rel,
        c.max_abs,
        minCos > 0.0 ? "" : " (not gated)");
    if (minCos > 0.0) {
      EXPECT_GE(c.cos, minCos) << name;
    }
  }

  // Both chunks mapped back to normalised units by the active norm tag, so
  // they carry the same clip, then gated on cosine and on max abs.
  static void checkNormalised(
      const std::string& name, const std::vector<float>& got,
      const std::vector<float>& ref, double minCos) {
    const MolmoAct2NormTag tag = suite().model->activeNormTag();
    const std::vector<float> g = normaliseActions(got, tag);
    const std::vector<float> r = normaliseActions(ref, tag);
    check(name, g, r, minCos);
    EXPECT_LE(compare(g, r).max_abs, MAX_ABS_NORMALISED) << name;
  }

  static void checkCaptures(
      const MolmoAct2ExpertOutput& out, const std::vector<std::string>& stages,
      double minCos) {
    for (const std::string& s : stages) {
      auto it = out.captures.find(s);
      ASSERT_NE(it, out.captures.end()) << "stage not captured: " << s;
      check(s, it->second, s, minCos);
    }
  }

  // One flow step fed the reference trajectory.
  static MolmoAct2ExpertOutput
  runStep(int step, const std::vector<std::string>& stages) {
    const std::vector<float> xIn =
        suite().acts->readF32("flow.step_" + std::to_string(step) + ".x_in");
    MolmoAct2ExpertInput in;
    in.prefill = &suite().ref_prefill;
    in.trajectory = xIn.data();
    in.first_step = step;
    in.n_steps = 1;
    in.capture = std::set<std::string>(stages.begin(), stages.end());
    return suite().model->runExpert(in);
  }

  // The chunk's first action_dim columns of a padded trajectory.
  static std::vector<float> sliceActionDims(const std::vector<float>& traj) {
    const int stride = suite().model->molmoHparams().max_action_dim;
    const int dim = suite().model->hparams().action_dim;
    std::vector<float> out;
    for (size_t r = 0; r * stride < traj.size(); ++r) {
      out.insert(
          out.end(),
          traj.begin() + r * stride,
          traj.begin() + r * stride + dim);
    }
    return out;
  }
};

TEST_F(MolmoAct2ExpertParity, DefaultNormTagSetsTheActionShape) {
  const MolmoAct2NormTag tag = suite().model->activeNormTag();
  const auto& hp = suite().model->hparams();
  EXPECT_EQ(tag.tag, "franka_droid");
  EXPECT_EQ(hp.selected_embodiment_tag, tag.tag);
  EXPECT_EQ(hp.chunk_size, tag.action_horizon);
  EXPECT_EQ(hp.action_dim, tag.action_dim);
  const size_t padded =
      static_cast<size_t>(tag.action_horizon) * hp.max_action_dim;
  EXPECT_EQ(suite().noise.size(), padded);
  EXPECT_EQ(
      suite().acts->readF32("out.actions_unnormalised").size(),
      static_cast<size_t>(tag.n_action_steps) * tag.action_dim);

  qvac_lib_infer_vla_ggml::VlaEmbodimentRequest unknown;
  unknown.tag = "no_such_robot";
  EXPECT_THROW(suite().model->setEmbodiment(unknown), std::invalid_argument);
  EXPECT_EQ(suite().model->activeNormTag().tag, tag.tag);
}

TEST_F(MolmoAct2ExpertParity, Step0StagesMatchReference) {
  const auto& h = suite().model->molmoHparams();
  std::vector<std::string> stages;
  for (int l : DUMPED_BLOCKS) {
    stages.push_back("expert.ctx_" + std::to_string(l) + ".K");
    stages.push_back("expert.ctx_" + std::to_string(l) + ".V");
  }
  stages.push_back("expert.step_0.cond");
  stages.push_back("expert.step_0.action_embed_out");
  for (int l = 0; l < h.expert_num_layers; ++l) {
    stages.push_back("expert.step_0.blk_" + std::to_string(l) + ".out");
  }
  stages.push_back("expert.step_0.final_out");
  stages.push_back("flow.step_0.v");
  stages.push_back("flow.step_0.x_next");
  checkCaptures(
      runStep(0, stages), stages, isF32() ? MIN_COS_F32 : MIN_COS_F16_STAGE);
}

TEST_F(MolmoAct2ExpertParity, EveryStepMatchesWithReferenceInput) {
  const int nSteps = suite().model->molmoHparams().flow_num_steps;
  for (int k = 0; k < nSteps; ++k) {
    const std::string e = "expert.step_" + std::to_string(k) + ".";
    const std::string f = "flow.step_" + std::to_string(k) + ".";
    std::vector<std::string> stages = {e + "cond", e + "action_embed_out"};
    for (int l : DUMPED_BLOCKS) {
      stages.push_back(e + "blk_" + std::to_string(l) + ".out");
    }
    stages.push_back(e + "final_out");
    stages.push_back(f + "v");
    stages.push_back(f + "x_next");
    checkCaptures(
        runStep(k, stages), stages, isF32() ? MIN_COS_F32 : MIN_COS_F16_STAGE);
  }
}

TEST_F(MolmoAct2ExpertParity, FreeRunningChainMatchesReference) {
  MolmoAct2ExpertInput in;
  in.prefill = &suite().ref_prefill;
  in.trajectory = suite().noise.data();
  const MolmoAct2ExpertOutput out = suite().model->runExpert(in);
  const double gate = isF32() ? MIN_COS_F32 : MIN_COS_F16;
  check(
      "chain: normalised padded",
      out.trajectory,
      "out.actions_normalised_padded",
      gate);
  check(
      "chain: normalised",
      sliceActionDims(out.trajectory),
      suite().acts->readF32("out.actions_normalised"),
      gate);
  check("chain: unnormalised", out.actions, "out.actions_unnormalised", gate);
  std::printf(
      "[molmoact2 %s %s] expert (context + flow) %.1f ms\n",
      suite().model->weightType().c_str(),
      suite().model->backendName().c_str(),
      out.expert_ms);
}

// The flow graph is kept across calls with the same shape. A reused graph,
// and one rebuilt after a capturing call and a different step count have
// reallocated the scheduler, must give the first call's trajectory exactly.
TEST_F(MolmoAct2ExpertParity, CachedFlowGraphGivesTheSameTrajectory) {
  MolmoAct2ExpertInput in;
  in.prefill = &suite().ref_prefill;
  in.trajectory = suite().noise.data();
  const std::vector<float> first = suite().model->runExpert(in).trajectory;
  EXPECT_EQ(suite().model->runExpert(in).trajectory, first);

  runStep(0, {"flow.step_0.v"});
  MolmoAct2ExpertInput oneStep = in;
  oneStep.n_steps = 1;
  suite().model->runExpert(oneStep);

  EXPECT_EQ(suite().model->runExpert(in).trajectory, first);
}

// The prompt length changes with the task string. A host prefix of another
// length reallocates the K/V store and must drop the expert graph built on
// the old one: the shorter prefix gives the trajectory of the full prefix
// with those rows masked off, and the full prefix afterwards gives its first
// trajectory again.
TEST_F(MolmoAct2ExpertParity, ShorterPromptReallocatesTheKvStore) {
  // Any count below the prefix length changes the store size; a few rows
  // keep most of the prompt for the expert to attend to.
  constexpr int droppedRows = 8;
  const MolmoAct2PrefillOutput& full = suite().ref_prefill;
  ASSERT_GT(full.n_tokens, droppedRows);
  const int kept = full.n_tokens - droppedRows;
  const auto keptElems = static_cast<size_t>(kept) * full.kv_dim;

  MolmoAct2ExpertInput in;
  in.prefill = &full;
  in.trajectory = suite().noise.data();
  const std::vector<float> first = suite().model->runExpert(in).trajectory;

  MolmoAct2PrefillOutput masked = full;
  std::fill(
      masked.cross_mask_valid.begin() + kept, masked.cross_mask_valid.end(), 0);
  ASSERT_NE(
      std::find(
          masked.cross_mask_valid.begin(), masked.cross_mask_valid.end(), 1),
      masked.cross_mask_valid.end());
  in.prefill = &masked;
  const size_t buildsBefore = suite().model->expertGraphBuilds();
  const std::vector<float> maskedTraj = suite().model->runExpert(in).trajectory;
  // Same length: the store and the cached graph stay.
  EXPECT_EQ(suite().model->expertGraphBuilds(), buildsBefore);

  MolmoAct2PrefillOutput shorter;
  shorter.n_tokens = kept;
  shorter.kv_dim = full.kv_dim;
  for (size_t l = 0; l < full.layer_k.size(); ++l) {
    shorter.layer_k.emplace_back(
        full.layer_k[l].begin(), full.layer_k[l].begin() + keptElems);
    shorter.layer_v.emplace_back(
        full.layer_v[l].begin(), full.layer_v[l].begin() + keptElems);
  }
  shorter.cross_mask_valid.assign(
      full.cross_mask_valid.begin(), full.cross_mask_valid.begin() + kept);
  in.prefill = &shorter;
  check(
      "shorter prompt vs masked full",
      suite().model->runExpert(in).trajectory,
      maskedTraj,
      isF32() ? MIN_COS_F32 : MIN_COS_F16);
  EXPECT_EQ(suite().model->expertGraphBuilds(), buildsBefore + 1);

  in.prefill = &full;
  EXPECT_EQ(suite().model->runExpert(in).trajectory, first);
  EXPECT_EQ(suite().model->expertGraphBuilds(), buildsBefore + 2);
}

namespace {

// infer() arguments rebuilt from the dump's processor outputs.
struct InferArgs {
  std::vector<float> pixels;
  std::vector<const float*> images;
  std::vector<int32_t> tokens;
};

InferArgs inferArgs() {
  InferArgs a;
  a.pixels = suite().acts->readF32("proc.pixel_values");
  const auto perCam =
      static_cast<size_t>(suite().model->hparams().image_patch_elems);
  for (size_t c = 0; c * perCam < a.pixels.size(); ++c) {
    a.images.push_back(a.pixels.data() + c * perCam);
  }
  for (int64_t id : suite().acts->readInt("tokens.input_ids")) {
    a.tokens.push_back(static_cast<int32_t>(id));
  }
  return a;
}

bool runInfer(
    InferArgs& a, std::vector<float>& actions, VlaTimingGeneric& timing) {
  const auto& hp = suite().model->hparams();
  actions.assign(static_cast<size_t>(hp.chunk_size) * hp.action_dim, 0.0f);
  int nActions = 0;
  const bool ok = suite().model->infer(
      a.images.data(),
      static_cast<int>(a.images.size()),
      hp.vision_image_size,
      hp.vision_image_size,
      nullptr,
      0,
      a.tokens.data(),
      nullptr,
      static_cast<int>(a.tokens.size()),
      suite().noise.data(),
      actions.data(),
      &nActions,
      &timing);
  actions.resize(static_cast<size_t>(nActions) * hp.action_dim);
  return ok;
}

} // namespace

TEST_F(MolmoAct2ExpertParity, EndToEndInferMatchesReference) {
  InferArgs args = inferArgs();
  std::vector<float> actions;
  VlaTimingGeneric timing;
  ASSERT_TRUE(runInfer(args, actions, timing));
  EXPECT_FALSE(suite().model->hparams().depth_reasoning);
  EXPECT_TRUE(suite().model->lastDepthBins().empty());
  EXPECT_EQ(timing.depth_ms, 0.0);
  const double gate = isF32() ? MIN_COS_F32 : MIN_COS_F16;
  const std::vector<float> ref =
      suite().acts->readF32("out.actions_unnormalised");
  check("end to end: unnormalised", actions, ref, gate);
  checkNormalised("end to end: normalised", actions, ref, gate);

  // Missing noise is refused rather than replaced by an unseeded draw.
  const auto& hp = suite().model->hparams();
  int nActions = 0;
  EXPECT_FALSE(
      suite().model->infer(
          args.images.data(),
          static_cast<int>(args.images.size()),
          hp.vision_image_size,
          hp.vision_image_size,
          nullptr,
          0,
          args.tokens.data(),
          nullptr,
          static_cast<int>(args.tokens.size()),
          nullptr,
          actions.data(),
          &nActions,
          nullptr));
}

// A prefill may leave its K/V on the device for the expert to read in place,
// as infer() does. The flow must come out exactly as from the host copy of
// the same K/V, and the output is refused once the device rows are replaced.
TEST_F(MolmoAct2ExpertParity, DeviceKvGivesTheHostKvTrajectory) {
  const InferArgs args = inferArgs();
  MolmoAct2PrefillInput pin;
  pin.pixel_values = args.pixels.data();
  pin.n_cameras = static_cast<int>(args.images.size());
  pin.token_ids = args.tokens.data();
  pin.n_tokens = static_cast<int>(args.tokens.size());
  const MolmoAct2PrefillOutput host = suite().model->prefill(pin);
  ASSERT_FALSE(host.layer_k.empty());
  MolmoAct2ExpertInput in;
  in.prefill = &host;
  in.trajectory = suite().noise.data();
  const std::vector<float> hostTraj = suite().model->runExpert(in).trajectory;

  pin.kv_on_device = true;
  const MolmoAct2PrefillOutput device = suite().model->prefill(pin);
  EXPECT_TRUE(device.layer_k.empty());
  EXPECT_TRUE(device.layer_v.empty());
  in.prefill = &device;
  EXPECT_EQ(suite().model->runExpert(in).trajectory, hostTraj);
  // Reading the rows in place leaves them as they were.
  EXPECT_EQ(suite().model->runExpert(in).trajectory, hostTraj);

  // A host-fed call overwrites the device rows.
  in.prefill = &host;
  suite().model->runExpert(in);
  in.prefill = &device;
  EXPECT_THROW(suite().model->runExpert(in), std::invalid_argument);
}

// infer() with `images` and the reference prompt. True when it refused with
// std::invalid_argument and left the action buffer untouched.
bool inferRefusesImages(
    const std::vector<const float*>& images, const InferArgs& args,
    std::string& why) {
  // A value no action takes, to show the buffer was not written.
  constexpr float untouched = -12345.0f;
  const auto& hp = suite().model->hparams();
  std::vector<float> actions(
      static_cast<size_t>(hp.chunk_size) * hp.action_dim, untouched);
  int nActions = 0;
  std::vector<const float*> ptrs = images;
  try {
    (void)suite().model->infer(
        ptrs.data(),
        static_cast<int>(ptrs.size()),
        hp.vision_image_size,
        hp.vision_image_size,
        nullptr,
        0,
        args.tokens.data(),
        nullptr,
        static_cast<int>(args.tokens.size()),
        suite().noise.data(),
        actions.data(),
        &nActions,
        nullptr);
  } catch (const std::invalid_argument& e) {
    why = e.what();
    return nActions == 0 &&
           std::all_of(actions.begin(), actions.end(), [&](float v) {
             return v == untouched;
           });
  }
  why = "infer() did not throw";
  return false;
}

TEST_F(MolmoAct2ExpertParity, ImageCountMustMatchThePrompt) {
  const InferArgs args = inferArgs();
  const auto& hp = suite().model->hparams();
  const size_t promptImages = args.images.size();
  // The reference prompt has fewer image blocks than the tag's camera limit,
  // so one image fewer and one more are both inside 1..num_cameras.
  ASSERT_GT(promptImages, 1U);
  ASSERT_LT(promptImages, static_cast<size_t>(hp.num_cameras));

  std::string why;
  std::vector<const float*> fewer(args.images.begin(), args.images.end() - 1);
  EXPECT_TRUE(inferRefusesImages(fewer, args, why)) << why;
  EXPECT_NE(why.find("<im_patch>"), std::string::npos) << why;

  std::vector<const float*> more = args.images;
  more.push_back(args.images.front());
  EXPECT_TRUE(inferRefusesImages(more, args, why)) << why;
  EXPECT_NE(why.find("<im_patch>"), std::string::npos) << why;

  // Above the camera limit is refused whatever the prompt says.
  VlaEmbodimentRequest limit;
  limit.num_cameras = static_cast<int>(promptImages) - 1;
  suite().model->setEmbodiment(limit);
  EXPECT_EQ(hp.num_cameras, limit.num_cameras);
  EXPECT_TRUE(inferRefusesImages(args.images, args, why)) << why;
  EXPECT_NE(why.find("takes 1.."), std::string::npos) << why;

  // Naming the tag again restores its own camera count.
  const MolmoAct2NormTag tag = suite().model->activeNormTag();
  VlaEmbodimentRequest restore;
  restore.tag = tag.tag;
  suite().model->setEmbodiment(restore);
  EXPECT_EQ(hp.num_cameras, tag.num_cameras);
}

TEST_F(MolmoAct2ExpertParity, SetEmbodimentSwitchesTheNormTag) {
  const MolmoAct2NormTag before = suite().model->activeNormTag();
  const std::vector<std::string> tags = suite().model->normTags();
  const auto other =
      std::find_if(tags.begin(), tags.end(), [&](const std::string& t) {
        return t != before.tag;
      });
  if (other == tags.end()) {
    // Fine-tuned checkpoints such as MolmoAct2-DROID ship one tag.
    GTEST_SKIP() << "the GGUF has a single norm tag, nothing to switch to";
  }

  // A camera count goes with the tag, since not every tag stores one.
  constexpr int cameraLimit = 2;
  VlaEmbodimentRequest request;
  request.tag = *other;
  request.num_cameras = cameraLimit;
  suite().model->setEmbodiment(request);
  const MolmoAct2NormTag after = suite().model->activeNormTag();
  const auto& hp = suite().model->hparams();
  EXPECT_EQ(after.tag, *other);
  EXPECT_EQ(hp.selected_embodiment_tag, *other);
  EXPECT_EQ(hp.chunk_size, after.action_horizon);
  EXPECT_EQ(hp.action_dim, after.action_dim);
  EXPECT_EQ(hp.num_cameras, cameraLimit);
  request.num_cameras = 0;

  VlaEmbodimentRequest byId;
  byId.cat_id = 0;
  EXPECT_THROW(suite().model->setEmbodiment(byId), std::invalid_argument);
  EXPECT_EQ(suite().model->activeNormTag().tag, *other);

  request.tag = before.tag;
  suite().model->setEmbodiment(request);
  EXPECT_EQ(suite().model->activeNormTag().tag, before.tag);
}

TEST_F(MolmoAct2ExpertParity, InferTiming) {
  if (envOrNull("MOLMOACT2_TEST_BENCH") == nullptr) {
    GTEST_SKIP() << "Set MOLMOACT2_TEST_BENCH=1 to time infer().";
  }
  InferArgs args = inferArgs();
  std::vector<float> actions;
  VlaTimingGeneric timing;
  for (int i = 0; i < BENCH_WARMUP; ++i) {
    ASSERT_TRUE(runInfer(args, actions, timing));
  }
  std::vector<double> total;
  std::vector<double> vision;
  std::vector<double> prefill;
  std::vector<double> expert;
  for (int i = 0; i < BENCH_RUNS; ++i) {
    ASSERT_TRUE(runInfer(args, actions, timing));
    total.push_back(timing.total_ms);
    vision.push_back(timing.vision_ms);
    prefill.push_back(timing.prefill_total_ms);
    expert.push_back(timing.ode_ms);
    std::printf(
        "[molmoact2 bench %s %s] run %d vision %.1f ms, text prefill %.1f ms, "
        "expert %.1f ms, total %.1f ms\n",
        suite().model->weightType().c_str(),
        suite().model->backendName().c_str(),
        i,
        timing.vision_ms,
        timing.prefill_total_ms,
        timing.ode_ms,
        timing.total_ms);
  }
  auto report = [](const char* what, const std::vector<double>& v) {
    std::printf(
        "[molmoact2 bench %s %s] %-12s p50 %.1f ms, p95 %.1f ms\n",
        suite().model->weightType().c_str(),
        suite().model->backendName().c_str(),
        what,
        percentile(v, P50),
        percentile(v, P95));
  };
  report("infer", total);
  report("vision", vision);
  report("text prefill", prefill);
  report("expert", expert);
}
