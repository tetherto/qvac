// MolmoAct2-Think depth reasoning: host-side helpers (always run) and parity
// against the PyTorch fp32 reference dump of MolmoAct2-Think-LIBERO with
// adaptive depth off (env-gated).
//
// One prefill() per suite replays the dump's processor outputs and greedily
// decodes the depth tokens. Every decoded token and depth bin must equal the
// reference: one different argmax changes the rest of the sequence. The
// per-layer gates and the gated layer-35 K/V are compared next, then infer()
// runs end to end.
//
//   MOLMOACT2_THINK_TEST_GGUF         molmoact2-think-*-f32.gguf or -f16.gguf
//   MOLMOACT2_THINK_TEST_ACTIVATIONS  dump/activations.safetensors
//   MOLMOACT2_THINK_TEST_FIXTURE      dump/fixture.safetensors (noise)
//   MOLMOACT2_TEST_FORCE_CPU=1        run on CPU even when a GPU is present
//   MOLMOACT2_TEST_BACKEND            GPU family list, e.g. vulkan
//   MOLMOACT2_TEST_BENCH=1            also time infer() (warmup + runs)
//
// Gates: decoded tokens and bins equal on every weight type. f32 weights,
// gates, K/V and the final action cos >= 0.9999; f16 weights, the gated K/V
// and the final action cos >= 0.999 and the per-layer gates >= 0.99. The
// end-to-end chunk is also gated in normalised units, on cosine and on max
// abs (MAX_ABS_NORMALISED).

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <memory>
#include <set>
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
using qvac_lib_infer_vla_ggml::molmoact2ApplyDepthGate;
using qvac_lib_infer_vla_ggml::molmoact2DepthBins;
using qvac_lib_infer_vla_ggml::MolmoAct2ExpertInput;
using qvac_lib_infer_vla_ggml::MolmoAct2Model;
using qvac_lib_infer_vla_ggml::MolmoAct2PrefillInput;
using qvac_lib_infer_vla_ggml::MolmoAct2PrefillOutput;
using qvac_lib_infer_vla_ggml::VlaTimingGeneric;

constexpr int BENCH_WARMUP = 1;
constexpr int BENCH_RUNS = 3;

// ExpertGraphIsReusedAcrossDecodeLengths: decoded rows dropped to make a
// shorter prefix, and the value written into those rows to prove a later
// shorter call does not see them.
constexpr int DROPPED_ROWS = 10;
constexpr float POISON = 1.0e6f;
// DeviceKvAndGateMatchTheHostPath: the device gate sums in F32 where the host
// sums in double, and the flow then runs on the same K/V, so only float
// rounding may differ.
constexpr float GATE_TOLERANCE = 1.0e-4f;
constexpr double MIN_COS_SAME = 0.999999;

} // namespace

// ── Helpers ─────────────────────────────────────────────────────────────────

TEST(MolmoAct2ThinkHelpers, DepthBinsSpanStartToEndAndSkipOtherIds) {
  constexpr int start = 10;
  constexpr int end = 11;
  constexpr int code0 = 100;
  constexpr int nCodes = 4;
  const int unrelated = code0 + nCodes; // just past the code range
  const std::vector<int32_t> tokens = {
      code0,
      start,
      code0 + 2,
      unrelated,
      code0,
      code0 + nCodes - 1,
      end,
      code0 + 1};
  EXPECT_EQ(
      molmoact2DepthBins(tokens, start, end, code0, nCodes),
      (std::vector<int32_t>{2, 0, nCodes - 1}));
  // No <depth_start>: from the first token; no <depth_end>: to the last.
  EXPECT_EQ(
      molmoact2DepthBins({code0 + 1, code0 + 3}, start, end, code0, nCodes),
      (std::vector<int32_t>{1, 3}));
}

TEST(MolmoAct2ThinkHelpers, DepthGatePoolsNonDepthRowsAndScalesDepthRows) {
  // 4 tokens, kv_dim 2, 1 layer: token 0 is masked out of cross attention,
  // tokens 2 and 3 are depth tokens, so only token 1 is pooled.
  MolmoAct2PrefillOutput kv;
  kv.n_tokens = 4;
  kv.kv_dim = 2;
  kv.cross_mask_valid = {0, 1, 1, 1};
  kv.layer_k = {{1, 1, 2, 2, 3, 3, 4, 4}};
  kv.layer_v = {{9, 9, 1, -1, 5, 5, 6, 6}};
  const std::vector<uint8_t> depth = {0, 0, 1, 1};
  // logit = w . pooled + b = 2 * 1 + 1 * (-1) + 0.5
  const std::vector<float> weights = {2.0f, 1.0f, 0.5f};
  const float gate = 1.0f / (1.0f + std::exp(-1.5f));
  const std::vector<float> gates = molmoact2ApplyDepthGate(kv, depth, weights);
  ASSERT_EQ(gates.size(), 1U);
  EXPECT_FLOAT_EQ(gates[0], gate);
  EXPECT_EQ(kv.layer_k[0][0], 1.0f);
  EXPECT_EQ(kv.layer_v[0][3], -1.0f);
  EXPECT_FLOAT_EQ(kv.layer_k[0][4], 3.0f * gate);
  EXPECT_FLOAT_EQ(kv.layer_v[0][7], 6.0f * gate);

  // Every valid token a depth token: the pool falls back to all valid rows.
  MolmoAct2PrefillOutput all = kv;
  all.layer_v = {{0, 0, 2, 2, 4, 4, 6, 6}};
  const std::vector<float> g2 =
      molmoact2ApplyDepthGate(all, {0, 1, 1, 1}, weights);
  const float mean = (2.0f + 4.0f + 6.0f) / 3.0f;
  EXPECT_FLOAT_EQ(g2[0], 1.0f / (1.0f + std::exp(-(3.0f * mean + weights[2]))));
}

// ── Dump parity ─────────────────────────────────────────────────────────────

namespace {

struct ThinkSuite {
  std::unique_ptr<qvac_vla_safetensors_lite::Reader> acts;
  std::unique_ptr<MolmoAct2Model> model;
  std::vector<float> pixels;
  std::vector<int32_t> prompt;
  std::vector<float> noise;
  MolmoAct2PrefillOutput pre;
};

ThinkSuite& suite() {
  static ThinkSuite s;
  return s;
}

} // namespace

class MolmoAct2ThinkParity : public ::testing::Test {
protected:
  static void SetUpTestSuite() {
    const char* gguf = envOrNull("MOLMOACT2_THINK_TEST_GGUF");
    const char* act = envOrNull("MOLMOACT2_THINK_TEST_ACTIVATIONS");
    const char* fixture = envOrNull("MOLMOACT2_THINK_TEST_FIXTURE");
    if (gguf == nullptr || act == nullptr || fixture == nullptr) {
      return;
    }
    ThinkSuite& s = suite();
    s.acts = std::make_unique<qvac_vla_safetensors_lite::Reader>();
    s.acts->open(act);
    qvac_vla_safetensors_lite::Reader fx;
    fx.open(fixture);
    s.noise = fx.readF32("fixture.noise_raw");
    const bool forceCpu = envOrNull("MOLMOACT2_TEST_FORCE_CPU") != nullptr;
    s.model = std::make_unique<MolmoAct2Model>(
        gguf, forceCpu, "", molmoact2_test::backendOverride());
    s.pixels = s.acts->readF32("proc.pixel_values");
    for (int64_t id : s.acts->readInt("tokens.input_ids")) {
      s.prompt.push_back(static_cast<int32_t>(id));
    }
    const auto perCam =
        static_cast<size_t>(s.model->hparams().image_patch_elems);
    MolmoAct2PrefillInput in;
    in.pixel_values = s.pixels.data();
    in.n_cameras = static_cast<int>(s.pixels.size() / perCam);
    in.token_ids = s.prompt.data();
    in.n_tokens = static_cast<int>(s.prompt.size());
    in.capture = {"depth.logits", "gate"};
    s.pre = s.model->prefill(in);
  }
  static void TearDownTestSuite() { suite() = ThinkSuite{}; }
  void SetUp() override {
    if (!suite().model) {
      GTEST_SKIP() << "Set MOLMOACT2_THINK_TEST_GGUF, "
                      "MOLMOACT2_THINK_TEST_ACTIVATIONS and "
                      "MOLMOACT2_THINK_TEST_FIXTURE to run the Think parity "
                      "tests.";
    }
  }

  static bool isF32() { return suite().model->weightType() == "f32"; }

  static std::vector<int32_t> refInts(const std::string& name) {
    std::vector<int32_t> out;
    for (int64_t v : suite().acts->readInt(name)) {
      out.push_back(static_cast<int32_t>(v));
    }
    return out;
  }

  static void check(
      const std::string& name, const std::vector<float>& got,
      const std::vector<float>& ref, double minCos) {
    ASSERT_EQ(got.size(), ref.size()) << name;
    const Cmp c = compare(got, ref);
    std::printf(
        "[molmoact2-think %s %s] %-30s cos=%.7f rel=%.3e max_abs=%.3e%s\n",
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
};

TEST_F(MolmoAct2ThinkParity, DecodesTheReferenceDepthTokens) {
  const MolmoAct2PrefillOutput& pre = suite().pre;
  const std::vector<int32_t> ref = refInts("depth.token_ids");
  ASSERT_EQ(pre.depth_tokens.size(), ref.size());
  for (size_t i = 0; i < ref.size(); ++i) {
    ASSERT_EQ(pre.depth_tokens[i], ref[i]) << "first different token at " << i;
  }
  EXPECT_EQ(pre.depth_bins, refInts("depth.bins"));
  EXPECT_EQ(pre.n_tokens, static_cast<int>(suite().prompt.size() + ref.size()));
}

// The margin between the reference's top two logits at each step, against
// the error in ours: how close a precision change is to flipping a token.
TEST_F(MolmoAct2ThinkParity, StepLogitsMatchTheReferenceTopK) {
  const MolmoAct2PrefillOutput& pre = suite().pre;
  const size_t steps = refInts("depth.token_ids").size();
  double minMargin = INFINITY;
  double maxErr = 0.0;
  for (size_t i = 0; i < steps; ++i) {
    const std::string p = "depth.step_" + std::to_string(i);
    auto it = pre.captures.find(p + ".logits");
    ASSERT_NE(it, pre.captures.end()) << p;
    const std::vector<int32_t> ids = refInts(p + ".top_ids");
    const std::vector<float> vals = suite().acts->readF32(p + ".top_vals");
    for (size_t j = 0; j < ids.size(); ++j) {
      maxErr = std::max(
          maxErr, static_cast<double>(std::fabs(it->second[ids[j]] - vals[j])));
    }
    minMargin = std::min(minMargin, static_cast<double>(vals[0] - vals[1]));
  }
  std::printf(
      "[molmoact2-think %s %s] depth logits: max |err| at the ref top-k %.4f, "
      "smallest ref top-1 margin %.4f\n",
      suite().model->weightType().c_str(),
      suite().model->backendName().c_str(),
      maxErr,
      minMargin);
  EXPECT_LT(maxErr, minMargin / 2) << "an argmax could flip";
}

TEST_F(MolmoAct2ThinkParity, GatesAndGatedKvMatchReference) {
  const MolmoAct2PrefillOutput& pre = suite().pre;
  const auto& h = suite().model->molmoHparams();
  const double minCos = isF32() ? MIN_COS_F32 : MIN_COS_F16_STAGE;
  std::vector<float> got;
  std::vector<float> ref;
  for (int l = 0; l < h.expert_num_layers; ++l) {
    const std::string name = "gate.layer_" + std::to_string(l);
    got.push_back(pre.captures.at(name)[0]);
    ref.push_back(suite().acts->readF32(name)[0]);
  }
  check("gates", got, ref, minCos);
  const std::vector<int32_t> refMask = refInts("gate.depth_mask");
  const std::vector<float>& mask = pre.captures.at("gate.depth_mask");
  ASSERT_EQ(mask.size(), refMask.size());
  for (size_t i = 0; i < mask.size(); ++i) {
    EXPECT_EQ(mask[i] != 0.0f, refMask[i] != 0) << "depth mask at " << i;
  }
  // The dump's K/V are taken before the gate: scale the depth rows by the
  // reference gate to compare.
  const int last = h.expert_num_layers - 1;
  const std::string kv = "kv.layer_" + std::to_string(last);
  for (const char* which : {".K", ".V"}) {
    std::vector<float> r = suite().acts->readF32(kv + which);
    const float g = ref[last];
    for (size_t i = 0; i < refMask.size(); ++i) {
      if (refMask[i] != 0) {
        for (int d = 0; d < pre.kv_dim; ++d) {
          r[i * pre.kv_dim + d] *= g;
        }
      }
    }
    const auto& mine =
        std::string(which) == ".K" ? pre.layer_k[last] : pre.layer_v[last];
    check(kv + which + " gated", mine, r, isF32() ? MIN_COS_F32 : MIN_COS_F16);
  }
}

namespace {

bool runInfer(std::vector<float>& actions, VlaTimingGeneric& timing) {
  ThinkSuite& s = suite();
  const auto& hp = s.model->hparams();
  const auto perCam = static_cast<size_t>(hp.image_patch_elems);
  std::vector<const float*> images;
  for (size_t c = 0; c * perCam < s.pixels.size(); ++c) {
    images.push_back(s.pixels.data() + c * perCam);
  }
  actions.assign(static_cast<size_t>(hp.chunk_size) * hp.action_dim, 0.0f);
  int nActions = 0;
  const bool ok = s.model->infer(
      images.data(),
      static_cast<int>(images.size()),
      hp.vision_image_size,
      hp.vision_image_size,
      nullptr,
      0,
      s.prompt.data(),
      nullptr,
      static_cast<int>(s.prompt.size()),
      s.noise.data(),
      actions.data(),
      &nActions,
      &timing);
  actions.resize(static_cast<size_t>(nActions) * hp.action_dim);
  return ok;
}

} // namespace

TEST_F(MolmoAct2ThinkParity, EndToEndInferMatchesReference) {
  std::vector<float> actions;
  VlaTimingGeneric timing;
  ASSERT_TRUE(runInfer(actions, timing));
  EXPECT_TRUE(suite().model->hparams().depth_reasoning);
  EXPECT_EQ(suite().model->lastDepthBins(), refInts("depth.bins"));
  EXPECT_GT(timing.depth_ms, 0.0);
  const double gate = isF32() ? MIN_COS_F32 : MIN_COS_F16;
  const std::vector<float> ref =
      suite().acts->readF32("out.actions_unnormalised");
  check("end to end: unnormalised", actions, ref, gate);
  // Both chunks mapped back by the active norm tag, so they carry the same
  // clip.
  const auto tag = suite().model->activeNormTag();
  const std::vector<float> got = normaliseActions(actions, tag);
  const std::vector<float> refNorm = normaliseActions(ref, tag);
  check("end to end: normalised", got, refNorm, gate);
  EXPECT_LE(compare(got, refNorm).max_abs, MAX_ABS_NORMALISED);
}

// The expert graph spans the prompt plus the whole decode budget and masks
// the rows a call does not fill, so a shorter decode reuses it. The fixture
// always decodes the same length (<depth_start>, the depth grid, <depth_end>),
// so the shorter prefix is the real one with its last rows dropped.
TEST_F(MolmoAct2ThinkParity, ExpertGraphIsReusedAcrossDecodeLengths) {
  const MolmoAct2PrefillOutput& full = suite().pre;
  ASSERT_GT(static_cast<int>(full.depth_tokens.size()), DROPPED_ROWS);
  auto run = [](const MolmoAct2PrefillOutput& pre) {
    MolmoAct2ExpertInput in;
    in.prefill = &pre;
    in.trajectory = suite().noise.data();
    return suite().model->runExpert(in).trajectory;
  };
  const int shortLen = full.n_tokens - DROPPED_ROWS;
  const size_t shortElems = static_cast<size_t>(shortLen) * full.kv_dim;
  MolmoAct2PrefillOutput shorter = full;
  shorter.n_tokens = shortLen;
  shorter.cross_mask_valid.resize(shortLen);
  shorter.depth_tokens.resize(full.depth_tokens.size() - DROPPED_ROWS);
  for (auto* layers : {&shorter.layer_k, &shorter.layer_v}) {
    for (std::vector<float>& rows : *layers) {
      rows.resize(shortElems);
    }
  }
  // The same prefix with the dropped rows holding large values: they stay in
  // the graph's spare rows unless the next call clears or masks them.
  MolmoAct2PrefillOutput poisoned = full;
  for (auto* layers : {&poisoned.layer_k, &poisoned.layer_v}) {
    for (std::vector<float>& rows : *layers) {
      std::fill(rows.begin() + shortElems, rows.end(), POISON);
    }
  }

  const std::vector<float> fullTraj = run(full);
  const size_t builds = suite().model->expertGraphBuilds();
  const std::vector<float> shortTraj = run(shorter);
  EXPECT_NE(shortTraj, fullTraj) << "the dropped rows should matter";
  // The whole prefix with the same rows hidden by the cross mask instead of
  // dropped: the expert sees the same rows either way. This is what fails
  // when the spare rows of a shorter prefix are not masked.
  MolmoAct2PrefillOutput hidden = full;
  std::fill(
      hidden.cross_mask_valid.begin() + shortLen,
      hidden.cross_mask_valid.end(),
      0);
  EXPECT_EQ(run(hidden), shortTraj);
  run(poisoned);
  EXPECT_EQ(run(shorter), shortTraj);
  EXPECT_EQ(run(full), fullTraj);
  EXPECT_EQ(suite().model->expertGraphBuilds(), builds)
      << "a different decode length rebuilt the expert graph";

  // A capturing call drops the cached graph; the one built next gives the
  // same trajectory.
  MolmoAct2ExpertInput capturing;
  capturing.prefill = &shorter;
  capturing.trajectory = suite().noise.data();
  capturing.n_steps = 1;
  capturing.capture = {"flow.step_0.v"};
  suite().model->runExpert(capturing);
  EXPECT_EQ(run(shorter), shortTraj);
  EXPECT_EQ(suite().model->expertGraphBuilds(), builds + 2);
}

// infer() leaves the K/V on the device and the expert graph applies the
// depth gate there. The gates must match the reference and the host ones,
// and the flow the host-gated one.
TEST_F(MolmoAct2ThinkParity, DeviceKvAndGateMatchTheHostPath) {
  ThinkSuite& s = suite();
  const auto& h = s.model->molmoHparams();
  MolmoAct2ExpertInput in;
  in.prefill = &s.pre;
  in.trajectory = s.noise.data();
  const std::vector<float> hostTraj = s.model->runExpert(in).trajectory;

  const auto perCam = static_cast<size_t>(s.model->hparams().image_patch_elems);
  MolmoAct2PrefillInput pin;
  pin.pixel_values = s.pixels.data();
  pin.n_cameras = static_cast<int>(s.pixels.size() / perCam);
  pin.token_ids = s.prompt.data();
  pin.n_tokens = static_cast<int>(s.prompt.size());
  pin.kv_on_device = true;
  const MolmoAct2PrefillOutput device = s.model->prefill(pin);
  EXPECT_TRUE(device.layer_k.empty());
  EXPECT_EQ(device.depth_tokens, s.pre.depth_tokens);
  in.prefill = &device;
  check(
      "device K/V: trajectory vs host",
      s.model->runExpert(in).trajectory,
      hostTraj,
      MIN_COS_SAME);

  in.capture = {"expert.depth_gate"};
  const std::vector<float> gates =
      s.model->runExpert(in).captures.at("expert.depth_gate");
  ASSERT_EQ(gates.size(), static_cast<size_t>(h.expert_num_layers));
  std::vector<float> ref;
  for (int l = 0; l < h.expert_num_layers; ++l) {
    const std::string name = "gate.layer_" + std::to_string(l);
    ref.push_back(s.acts->readF32(name)[0]);
    EXPECT_NEAR(gates[l], s.pre.captures.at(name)[0], GATE_TOLERANCE) << name;
  }
  check("device gates", gates, ref, isF32() ? MIN_COS_F32 : MIN_COS_F16_STAGE);

  // A host-fed call overwrites the device rows.
  in.capture.clear();
  in.prefill = &s.pre;
  s.model->runExpert(in);
  in.prefill = &device;
  EXPECT_THROW(s.model->runExpert(in), std::invalid_argument);
}

TEST_F(MolmoAct2ThinkParity, InferTiming) {
  if (envOrNull("MOLMOACT2_TEST_BENCH") == nullptr) {
    GTEST_SKIP() << "Set MOLMOACT2_TEST_BENCH=1 to time infer().";
  }
  std::vector<float> actions;
  VlaTimingGeneric timing;
  for (int i = 0; i < BENCH_WARMUP; ++i) {
    ASSERT_TRUE(runInfer(actions, timing));
  }
  for (int i = 0; i < BENCH_RUNS; ++i) {
    ASSERT_TRUE(runInfer(actions, timing));
    std::printf(
        "[molmoact2-think bench %s %s] run %d vision %.1f ms, text prefill "
        "%.1f ms, depth %.1f ms, expert %.1f ms, total %.1f ms\n",
        suite().model->weightType().c_str(),
        suite().model->backendName().c_str(),
        i,
        timing.vision_ms,
        timing.prefill_total_ms,
        timing.depth_ms,
        timing.ode_ms,
        timing.total_ms);
  }
}
