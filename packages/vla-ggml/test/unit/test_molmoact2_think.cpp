// MolmoAct2-Think depth reasoning: host-side helpers (always run) and parity
// against the PyTorch fp32 reference dump of MolmoAct2-Think-LIBERO with
// adaptive depth off (env-gated).
//
// One prefill() per suite replays the dump's processor outputs and greedily
// decodes the depth tokens. Every decoded token and depth bin must equal the
// reference: one different argmax changes the rest of the sequence. The
// per-layer gates and the gated layer-35 K/V are compared next, then infer()
// runs end to end, also with adaptive depth off.
//
// Adaptive depth (the Adaptive* cases) is checked against
// fixtures/molmoact2-adaptive-depth-reference.json: two predict_action calls
// with adaptive depth on, frame 2 being the dump's frame with a checker
// rectangle on camera 0, rebuilt here. The update mask helper is checked
// against fixtures/molmoact2-depth-mask-reference.json without a model. Both
// come from scripts/generate_molmoact2_adaptive_depth_reference.py.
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
// abs (MAX_ABS_NORMALISED). Adaptive depth: masks, decoded tokens and bins
// equal, actions under the same gates.

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <memory>
#include <optional>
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
using molmoact2_test::Json;
using molmoact2_test::maskFromString;
using molmoact2_test::MAX_ABS_NORMALISED;
using molmoact2_test::MIN_COS_F16;
using molmoact2_test::MIN_COS_F16_STAGE;
using molmoact2_test::MIN_COS_F32;
using molmoact2_test::normaliseActions;
using molmoact2_test::readJson;
using molmoact2_test::RgbImage;
using molmoact2_test::syntheticImage;
using qvac_lib_infer_vla_ggml::MOLMOACT2_DEPTH_CELL_PIXELS;
using qvac_lib_infer_vla_ggml::MOLMOACT2_DEPTH_CHANGE_THRESHOLD;
using qvac_lib_infer_vla_ggml::molmoact2ApplyDepthGate;
using qvac_lib_infer_vla_ggml::molmoact2DepthBins;
using qvac_lib_infer_vla_ggml::molmoact2DepthCellSimilarity;
using qvac_lib_infer_vla_ggml::molmoact2DepthUpdateMask;
using qvac_lib_infer_vla_ggml::MolmoAct2ExpertInput;
using qvac_lib_infer_vla_ggml::MolmoAct2ExpertOutput;
using qvac_lib_infer_vla_ggml::MolmoAct2Model;
using qvac_lib_infer_vla_ggml::MolmoAct2PrefillInput;
using qvac_lib_infer_vla_ggml::MolmoAct2PrefillOutput;
using qvac_lib_infer_vla_ggml::molmoact2ResizeDepthImage;
using qvac_lib_infer_vla_ggml::VlaDepthRequest;
using qvac_lib_infer_vla_ggml::VlaRgbFrame;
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

const std::string MASK_REFERENCE =
    std::string(VLA_TEST_FIXTURES_DIR) + "/molmoact2-depth-mask-reference.json";
const std::string ADAPTIVE_REFERENCE =
    std::string(VLA_TEST_FIXTURES_DIR) +
    "/molmoact2-adaptive-depth-reference.json";
// Depth grid of MolmoAct2-Think-LIBERO, the grid the mask reference uses.
constexpr int THINK_DEPTH_CODES = 100;
// Cells a non-square grid has, which adaptive depth rejects.
constexpr int NON_SQUARE_CODES = THINK_DEPTH_CODES - 1;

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

// Every case's resize must equal PIL's bit for bit, and every cell must sit
// at least the generator's margin away from the threshold, where summing in
// double instead of float32 cannot change the mask.
TEST(MolmoAct2ThinkHelpers, DepthUpdateMaskMatchesTheReference) {
  const Json ref = readJson(MASK_REFERENCE);
  const int codes = ref["numDepthCodes"].asInt();
  const int checker = ref["checkerSide"].asInt();
  const double margin = ref["minThresholdMargin"].num;
  EXPECT_DOUBLE_EQ(ref["threshold"].num, MOLMOACT2_DEPTH_CHANGE_THRESHOLD);
  EXPECT_EQ(ref["patchSize"].asInt(), MOLMOACT2_DEPTH_CELL_PIXELS);
  const auto side = static_cast<int>(std::lround(std::sqrt(codes)));
  const int target = side * MOLMOACT2_DEPTH_CELL_PIXELS;
  ASSERT_FALSE(ref["cases"].arr.empty());
  for (const Json& c : ref["cases"].arr) {
    const std::string name = c["name"].str;
    const RgbImage prev = syntheticImage(c["previous"], checker);
    const RgbImage cur = syntheticImage(c["current"], checker);
    EXPECT_EQ(
        molmoact2_test::fnv1a32(molmoact2ResizeDepthImage(
            prev.pixels.data(), prev.width, prev.height, target)),
        static_cast<uint32_t>(c["previousResizedFnv1a32"].num))
        << name;
    EXPECT_EQ(
        molmoact2_test::fnv1a32(molmoact2ResizeDepthImage(
            cur.pixels.data(), cur.width, cur.height, target)),
        static_cast<uint32_t>(c["currentResizedFnv1a32"].num))
        << name;
    const std::vector<double> sim = molmoact2DepthCellSimilarity(
        cur.pixels.data(),
        cur.width,
        cur.height,
        prev.pixels.data(),
        prev.width,
        prev.height,
        codes);
    for (size_t i = 0; i < sim.size(); ++i) {
      EXPECT_GE(std::fabs(sim[i] - MOLMOACT2_DEPTH_CHANGE_THRESHOLD), margin)
          << name << " cell " << i;
    }
    EXPECT_EQ(
        molmoact2DepthUpdateMask(
            cur.pixels.data(),
            cur.width,
            cur.height,
            prev.pixels.data(),
            prev.width,
            prev.height,
            codes),
        maskFromString(c["mask"].str))
        << name;
  }
}

TEST(MolmoAct2ThinkHelpers, DepthUpdateMaskNeedsASquareGrid) {
  const std::vector<uint8_t> px(
      static_cast<size_t>(MOLMOACT2_DEPTH_CELL_PIXELS) *
          MOLMOACT2_DEPTH_CELL_PIXELS * molmoact2_test::RGB,
      0);
  EXPECT_THROW(
      molmoact2DepthUpdateMask(
          px.data(),
          MOLMOACT2_DEPTH_CELL_PIXELS,
          MOLMOACT2_DEPTH_CELL_PIXELS,
          px.data(),
          MOLMOACT2_DEPTH_CELL_PIXELS,
          MOLMOACT2_DEPTH_CELL_PIXELS,
          NON_SQUARE_CODES),
      std::invalid_argument);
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

// Full mode unless `depth` says otherwise. `pixels` defaults to the dump's.
bool runInfer(
    std::vector<float>& actions, VlaTimingGeneric& timing,
    const std::optional<VlaDepthRequest>& depth = std::nullopt,
    const std::vector<float>* pixels = nullptr) {
  ThinkSuite& s = suite();
  const auto& hp = s.model->hparams();
  const auto perCam = static_cast<size_t>(hp.image_patch_elems);
  const std::vector<float>& px = pixels != nullptr ? *pixels : s.pixels;
  std::vector<const float*> images;
  for (size_t c = 0; c * perCam < px.size(); ++c) {
    images.push_back(px.data() + c * perCam);
  }
  VlaDepthRequest full;
  full.adaptive = false;
  s.model->setDepthRequest(depth.value_or(full));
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

// ── Adaptive depth ──────────────────────────────────────────────────────────

namespace {

// The two-frame reference and what the tests derive from it, built once.
struct AdaptiveFrames {
  Json ref;
  // Camera 0 before preprocessing: the dump's frame, frame 2, and the frame
  // with every cell changed.
  RgbImage frame1;
  RgbImage frame2;
  RgbImage changed;
  // Processor patches of both cameras for frames 2 and `changed`; frame 1's
  // are the dump's.
  std::vector<float> pixels2;
  std::vector<float> pixelsChanged;
};

RgbImage fixtureCamera0() {
  qvac_vla_safetensors_lite::Reader fx;
  fx.open(envOrNull("MOLMOACT2_THINK_TEST_FIXTURE"));
  const std::vector<int64_t> all = fx.readInt("fixture.images_u8");
  // [cameras, height, width, 3] with square cameras, as the dump stores them.
  const int cams = static_cast<int>(suite().pixels.size()) /
                   suite().model->hparams().image_patch_elems;
  const auto side = static_cast<int>(std::lround(
      std::sqrt(static_cast<double>(all.size()) / cams / molmoact2_test::RGB)));
  RgbImage img;
  img.width = side;
  img.height = side;
  img.pixels.assign(
      all.begin(),
      all.begin() + static_cast<std::ptrdiff_t>(all.size() / cams));
  return img;
}

// Camera 0 replaced by `cam0`'s patches, the other cameras the dump's.
std::vector<float> withCamera0(const RgbImage& cam0) {
  const auto& h = suite().model->molmoHparams();
  std::vector<float> px = suite().pixels;
  const std::vector<float> p0 = molmoact2_test::preprocessMolmoAct2(
      cam0, h.vision_image_size, h.vision_patch_size);
  std::copy(p0.begin(), p0.end(), px.begin());
  return px;
}

AdaptiveFrames& frames() {
  static std::unique_ptr<AdaptiveFrames> f;
  if (!f) {
    f = std::make_unique<AdaptiveFrames>();
    f->ref = readJson(ADAPTIVE_REFERENCE);
    const int checker = f->ref["checkerSide"].asInt();
    f->frame1 = fixtureCamera0();
    f->frame2 = f->frame1;
    molmoact2_test::applyEdit(f->frame2, f->ref["frame2Edit"], checker);
    f->changed = f->frame1;
    molmoact2_test::applyEdit(f->changed, f->ref["fullEdit"], checker);
    f->pixels2 = withCamera0(f->frame2);
    f->pixelsChanged = withCamera0(f->changed);
  }
  return *f;
}

struct AdaptiveRun {
  MolmoAct2PrefillOutput pre;
  std::vector<float> actions;
  std::vector<float> trajectory;
};

// prefill() with adaptive depth, the update mask and previous bins as given,
// then the expert on the host-gated K/V.
AdaptiveRun runAdaptive(
    const std::vector<float>& pixels, const std::vector<uint8_t>& mask = {},
    const std::vector<int32_t>& previousBins = {}) {
  ThinkSuite& s = suite();
  const auto perCam = static_cast<size_t>(s.model->hparams().image_patch_elems);
  MolmoAct2PrefillInput in;
  in.pixel_values = pixels.data();
  in.n_cameras = static_cast<int>(pixels.size() / perCam);
  in.token_ids = s.prompt.data();
  in.n_tokens = static_cast<int>(s.prompt.size());
  in.adaptive_depth = true;
  in.depth_update_mask = mask;
  in.depth_previous_bins = previousBins;
  AdaptiveRun r;
  r.pre = s.model->prefill(in);
  MolmoAct2ExpertInput ein;
  ein.prefill = &r.pre;
  ein.trajectory = s.noise.data();
  const MolmoAct2ExpertOutput out = s.model->runExpert(ein);
  r.actions = out.actions;
  r.trajectory = out.trajectory;
  return r;
}

// The first adaptive call, no cache, on the dump's frame; shared by the cases
// that start from its depth codes.
const AdaptiveRun& adaptiveCall1() {
  static std::unique_ptr<AdaptiveRun> r;
  if (!r) {
    r = std::make_unique<AdaptiveRun>(runAdaptive(suite().pixels));
  }
  return *r;
}

std::vector<uint8_t>
updateMask(const RgbImage& current, const RgbImage& previous) {
  return molmoact2DepthUpdateMask(
      current.pixels.data(),
      current.width,
      current.height,
      previous.pixels.data(),
      previous.width,
      previous.height,
      suite().model->molmoHparams().depth_num_codes);
}

uint32_t levelsFnv(const float* unit, size_t n) {
  std::vector<uint8_t> levels(n);
  for (size_t i = 0; i < n; ++i) {
    levels[i] = static_cast<uint8_t>(std::lround(
        (static_cast<double>(unit[i]) + 1.0) / 2.0 *
        molmoact2_test::UINT8_MAX_LEVEL));
  }
  return molmoact2_test::fnv1a32(levels);
}

} // namespace

class MolmoAct2ThinkAdaptive : public MolmoAct2ThinkParity {
protected:
  static void checkActions(
      const std::string& name, const std::vector<float>& got,
      const std::vector<float>& ref) {
    const double gate = isF32() ? MIN_COS_F32 : MIN_COS_F16;
    const auto tag = suite().model->activeNormTag();
    const std::vector<float> g = normaliseActions(got, tag);
    const std::vector<float> r = normaliseActions(ref, tag);
    check(name + ": normalised", g, r, gate);
    EXPECT_LE(compare(g, r).max_abs, MAX_ABS_NORMALISED) << name;
  }
};

// The test's own preprocessing must reproduce the processor before frame 2's
// patches, which only it makes, can be trusted.
TEST_F(MolmoAct2ThinkAdaptive, PreprocessingReproducesTheProcessor) {
  const AdaptiveFrames& f = frames();
  EXPECT_EQ(withCamera0(f.frame1), suite().pixels);
  EXPECT_EQ(
      levelsFnv(
          f.pixels2.data(),
          static_cast<size_t>(suite().model->hparams().image_patch_elems)),
      static_cast<uint32_t>(f.ref["frame2Camera0LevelsFnv1a32"].num));
}

// Without a cache the adaptive branch decodes every cell. It forces
// <depth_start> and takes the codes from the code logits only, and on this
// frame lands on the full mode's tokens.
TEST_F(MolmoAct2ThinkAdaptive, FirstCallDecodesTheReferenceTokens) {
  const AdaptiveRun& r = adaptiveCall1();
  const Json& call1 = frames().ref["call1"];
  EXPECT_EQ(r.pre.depth_tokens, call1["depthTokens"].ints());
  EXPECT_EQ(r.pre.depth_bins, call1["depthBins"].ints());
  EXPECT_EQ(r.pre.depth_tokens, refInts("depth.token_ids"));
  checkActions("adaptive call 1", r.actions, call1["actions"].floats());
}

TEST_F(MolmoAct2ThinkAdaptive, SecondCallReplaysUnchangedCellsAsTheReference) {
  const AdaptiveFrames& f = frames();
  const Json& call2 = f.ref["call2"];
  const std::vector<uint8_t> mask = updateMask(f.frame2, f.frame1);
  ASSERT_EQ(mask, maskFromString(call2["updateMask"].str));
  const AdaptiveRun& first = adaptiveCall1();
  const AdaptiveRun r = runAdaptive(f.pixels2, mask, first.pre.depth_bins);
  EXPECT_EQ(r.pre.depth_tokens, call2["depthTokens"].ints());
  EXPECT_EQ(r.pre.depth_bins, call2["depthBins"].ints());
  checkActions("adaptive call 2", r.actions, call2["actions"].floats());
  const auto changed = std::count(mask.begin(), mask.end(), 1);
  std::printf(
      "[molmoact2-think %s %s] adaptive call 2: %d of %zu cells decoded, "
      "depth %.1f ms (call 1, every cell: %.1f ms)\n",
      suite().model->weightType().c_str(),
      suite().model->backendName().c_str(),
      static_cast<int>(changed),
      mask.size(),
      r.pre.depth_ms,
      first.pre.depth_ms);
}

// Every cell unchanged: one step replays the whole grid, which must give
// call 1's tokens and, up to the rounding of a 100-token step, its actions.
TEST_F(MolmoAct2ThinkAdaptive, IdenticalFrameReplaysEveryCell) {
  const AdaptiveFrames& f = frames();
  const std::vector<uint8_t> mask = updateMask(f.frame1, f.frame1);
  ASSERT_EQ(std::count(mask.begin(), mask.end(), 1), 0);
  const AdaptiveRun& first = adaptiveCall1();
  const AdaptiveRun r = runAdaptive(suite().pixels, mask, first.pre.depth_bins);
  EXPECT_EQ(r.pre.depth_tokens, first.pre.depth_tokens);
  checkActions(
      "identical frame", r.actions, f.ref["call1"]["actions"].floats());
}

// Every cell changed: nothing is replayed, so the run is the no-cache one.
TEST_F(MolmoAct2ThinkAdaptive, FullyChangedFrameEqualsNoCache) {
  const AdaptiveFrames& f = frames();
  EXPECT_TRUE(f.ref["fullEditChangesEveryCell"].b);
  const std::vector<uint8_t> mask = updateMask(f.changed, f.frame1);
  ASSERT_EQ(
      std::count(mask.begin(), mask.end(), 1),
      static_cast<std::ptrdiff_t>(mask.size()));
  const AdaptiveRun cached =
      runAdaptive(f.pixelsChanged, mask, adaptiveCall1().pre.depth_bins);
  const AdaptiveRun fresh = runAdaptive(f.pixelsChanged);
  EXPECT_EQ(cached.pre.depth_tokens, fresh.pre.depth_tokens);
  EXPECT_EQ(cached.trajectory, fresh.trajectory);
}

// One unchanged cell between decoded ones takes the single-token replay
// branch. Replaying the code call 1 decoded for that cell, on call 1's frame,
// feeds the same token at the same row that decoding it does, so the run must
// equal call 1 exactly. Checks the replay without a second reference run.
TEST_F(MolmoAct2ThinkAdaptive, OneReplayedCellEqualsDecodingIt) {
  const AdaptiveRun& first = adaptiveCall1();
  const auto& h = suite().model->molmoHparams();
  const int nCodes = h.depth_num_codes;
  std::vector<uint8_t> mask(static_cast<size_t>(nCodes), 1);
  // A middle cell, so decoded cells sit on both sides of the replay.
  const auto mid = static_cast<size_t>(nCodes / 2);
  mask[mid] = 0;
  const AdaptiveRun r = runAdaptive(suite().pixels, mask, first.pre.depth_bins);
  EXPECT_EQ(r.pre.depth_tokens, first.pre.depth_tokens);
  EXPECT_EQ(r.pre.depth_bins, first.pre.depth_bins);
  EXPECT_EQ(r.trajectory, first.trajectory);

  // A different cached code shows up as is: the cell was replayed, not
  // decoded again.
  std::vector<int32_t> other = first.pre.depth_bins;
  other[mid] = (other[mid] + 1) % h.depth_num_tokens;
  const AdaptiveRun swapped = runAdaptive(suite().pixels, mask, other);
  EXPECT_EQ(swapped.pre.depth_bins[mid], other[mid]);
  // depth_tokens starts with <depth_start>, then one token per cell.
  EXPECT_EQ(swapped.pre.depth_tokens[mid + 1], h.depth_code_token + other[mid]);
}

// The same second call through infer(), the path the addon takes: the mask
// comes from the request's frames.
TEST_F(MolmoAct2ThinkAdaptive, InferUsesTheDepthRequest) {
  const AdaptiveFrames& f = frames();
  VlaDepthRequest req;
  req.frame = {f.frame2.pixels, f.frame2.width, f.frame2.height};
  req.cache_frame = {f.frame1.pixels, f.frame1.width, f.frame1.height};
  req.cache_bins = f.ref["call1"]["depthBins"].ints();
  std::vector<float> actions;
  VlaTimingGeneric timing;
  ASSERT_TRUE(runInfer(actions, timing, req, &f.pixels2));
  EXPECT_EQ(suite().model->lastDepthBins(), f.ref["call2"]["depthBins"].ints());
  checkActions("infer call 2", actions, f.ref["call2"]["actions"].floats());

  // A bad cache is refused before the prefill, and a refused run leaves no
  // map behind.
  const std::vector<int32_t> goodBins = req.cache_bins;
  req.cache_bins.pop_back();
  EXPECT_THROW(
      runInfer(actions, timing, req, &f.pixels2), std::invalid_argument);
  EXPECT_TRUE(suite().model->lastDepthBins().empty());

  // One past each end of the code range [0, depth_num_tokens).
  const int numTokens = suite().model->molmoHparams().depth_num_tokens;
  for (const int32_t bad : {-1, numTokens}) {
    req.cache_bins = goodBins;
    req.cache_bins.back() = bad;
    EXPECT_THROW(
        runInfer(actions, timing, req, &f.pixels2), std::invalid_argument)
        << "bin " << bad;
    EXPECT_TRUE(suite().model->lastDepthBins().empty()) << "bin " << bad;
  }
}

TEST_F(MolmoAct2ThinkAdaptive, InferTiming) {
  if (envOrNull("MOLMOACT2_TEST_BENCH") == nullptr) {
    GTEST_SKIP() << "Set MOLMOACT2_TEST_BENCH=1 to time infer().";
  }
  const AdaptiveFrames& f = frames();
  VlaDepthRequest call2;
  call2.frame = {f.frame2.pixels, f.frame2.width, f.frame2.height};
  call2.cache_frame = {f.frame1.pixels, f.frame1.width, f.frame1.height};
  call2.cache_bins = f.ref["call1"]["depthBins"].ints();
  VlaDepthRequest full;
  full.adaptive = false;
  std::vector<float> actions;
  VlaTimingGeneric timing;
  for (const auto& [name, req] :
       {std::pair{"full mode", full}, std::pair{"adaptive call 2", call2}}) {
    for (int i = 0; i < BENCH_WARMUP + BENCH_RUNS; ++i) {
      ASSERT_TRUE(runInfer(actions, timing, req, &f.pixels2));
      if (i < BENCH_WARMUP) {
        continue;
      }
      std::printf(
          "[molmoact2-think bench %s %s] %s run %d: depth %.1f ms, total "
          "%.1f ms\n",
          suite().model->weightType().c_str(),
          suite().model->backendName().c_str(),
          name,
          i - BENCH_WARMUP,
          timing.depth_ms,
          timing.total_ms);
    }
  }
}
