// MolmoAct2 prefill: host-side helpers (always run) and stage parity against
// the PyTorch fp32 reference dump (env-gated).
//
// Parity replays the dump's processor outputs (`proc.pixel_values`,
// `tokens.input_ids`) and compares every stage the dump holds. The pooling
// indices, image-token mask and expert cross mask are rebuilt in C++ and
// checked against `proc.image_token_pooling`, `proc.token_type_ids` and
// `expert.cross_mask_valid`.
//
//   MOLMOACT2_TEST_GGUF         molmoact2-f32.gguf or molmoact2-f16.gguf
//   MOLMOACT2_TEST_ACTIVATIONS  dump/activations.safetensors
//   MOLMOACT2_TEST_FORCE_CPU=1  run on CPU even when a GPU is present
//   MOLMOACT2_TEST_BENCH=1      also time the prefill (warmup + runs)
//
// Gates: f32 weights, every stage cos >= 0.9999. f16 weights, the last text
// block and the layer-35 K/V cos >= 0.999; earlier stages are printed only.
// Activations reach ~1.8e4, so the gate is cosine; the relative L2 is printed.

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <memory>
#include <set>
#include <string>
#include <vector>

#include <gtest/gtest.h>

#include "model-interface/molmoact2.hpp"
#include "utils/safetensors_lite.hpp"

namespace {

using qvac_lib_infer_vla_ggml::MolmoAct2Model;
using qvac_lib_infer_vla_ggml::MolmoAct2PrefillInput;
using qvac_lib_infer_vla_ggml::MolmoAct2PrefillOutput;

constexpr double MIN_COS_F32 = 0.9999;
constexpr double MIN_COS_F16 = 0.999;
constexpr int BENCH_WARMUP = 1;
constexpr int BENCH_RUNS = 3;

// MolmoAct2 geometry for the helper tests: 378 px / patch 14 = 27x27 grid,
// pooled 2x2.
constexpr int GRID = 27;
constexpr int POOL = 2;
constexpr int POOLED = (GRID + POOL - 1) / POOL;
constexpr int WINDOW = POOL * POOL;

const char* envOrNull(const char* n) {
  const char* v = std::getenv(n);
  return (v != nullptr && v[0] != '\0') ? v : nullptr;
}

struct Cmp {
  double cos;
  double rel;
};

Cmp compare(const std::vector<float>& got, const std::vector<float>& ref) {
  double dot = 0.0;
  double ng = 0.0;
  double nr = 0.0;
  double nd = 0.0;
  for (size_t i = 0; i < ref.size(); ++i) {
    const double g = got[i];
    const double r = ref[i];
    dot += g * r;
    ng += g * g;
    nr += r * r;
    nd += (g - r) * (g - r);
  }
  return {dot / (std::sqrt(ng) * std::sqrt(nr)), std::sqrt(nd / nr)};
}

} // namespace

// ── Helpers ─────────────────────────────────────────────────────────────────

TEST(MolmoAct2Helpers, PoolingIndicesPadTheOddEdge) {
  const std::vector<int32_t> idx =
      qvac_lib_infer_vla_ggml::molmoact2BuildPoolingIndices(GRID, POOL, POOL);
  ASSERT_EQ(idx.size(), static_cast<size_t>(POOLED * POOLED * WINDOW));
  // First window: patches (0,0), (0,1), (1,0), (1,1).
  EXPECT_EQ(idx[0], 0);
  EXPECT_EQ(idx[1], 1);
  EXPECT_EQ(idx[2], GRID);
  EXPECT_EQ(idx[3], GRID + 1);
  // Last window of the first row: only the left column exists.
  const size_t lastCol = static_cast<size_t>(POOLED - 1) * WINDOW;
  EXPECT_EQ(idx[lastCol + 0], GRID - 1);
  EXPECT_EQ(idx[lastCol + 1], -1);
  EXPECT_EQ(idx[lastCol + 2], 2 * GRID - 1);
  EXPECT_EQ(idx[lastCol + 3], -1);
  // Bottom-right window: a single real patch.
  const size_t last = idx.size() - WINDOW;
  EXPECT_EQ(idx[last + 0], GRID * GRID - 1);
  EXPECT_EQ(idx[last + 1], -1);
  EXPECT_EQ(idx[last + 2], -1);
  EXPECT_EQ(idx[last + 3], -1);
}

TEST(MolmoAct2Helpers, PrefillMaskIsCausalExceptImageBlock) {
  // Positions 1 and 3 are image tokens; 2 is text between them.
  const std::vector<uint8_t> image = {0, 1, 0, 1, 0};
  const std::vector<float> m =
      qvac_lib_infer_vla_ggml::molmoact2BuildPrefillMask(image);
  const size_t n = image.size();
  auto allowed = [&](size_t q, size_t k) { return m[q * n + k] == 0.0f; };
  EXPECT_TRUE(allowed(1, 3));  // image sees a later image token
  EXPECT_FALSE(allowed(1, 2)); // but not later text
  EXPECT_FALSE(allowed(2, 3)); // text stays causal
  EXPECT_TRUE(allowed(4, 3));
  EXPECT_FALSE(allowed(0, 1));
  EXPECT_TRUE(std::isinf(m[0 * n + 4]));
}

TEST(MolmoAct2Helpers, CrossMaskHidesEosAndActionSpans) {
  constexpr int eosId = 7;
  constexpr int startId = 8;
  constexpr int endId = 9;
  const std::vector<int32_t> tok = {eosId, 1, startId, 2, endId, 3, startId, 4};
  const std::vector<uint8_t> v =
      qvac_lib_infer_vla_ggml::molmoact2BuildCrossMask(
          tok.data(),
          static_cast<int>(tok.size()),
          true,
          {eosId},
          startId,
          endId);
  // An unmatched start masks through the end of the prefix.
  const std::vector<uint8_t> expected = {0, 1, 0, 0, 0, 1, 0, 0};
  EXPECT_EQ(v, expected);
  const std::vector<uint8_t> off =
      qvac_lib_infer_vla_ggml::molmoact2BuildCrossMask(
          tok.data(),
          static_cast<int>(tok.size()),
          false,
          {eosId},
          startId,
          endId);
  EXPECT_EQ(off, std::vector<uint8_t>(tok.size(), 1));
}

// ── Dump parity ─────────────────────────────────────────────────────────────

namespace {

// Loaded once per test suite: the f32 GGUF takes most of the machine's RAM.
struct ParitySuite {
  std::unique_ptr<qvac_vla_safetensors_lite::Reader> acts;
  std::unique_ptr<MolmoAct2Model> model;
  std::vector<int32_t> tokens;
  std::vector<float> pixels;
};

ParitySuite& suite() {
  static ParitySuite s;
  return s;
}

} // namespace

class MolmoAct2Parity : public ::testing::Test {
protected:
  static void SetUpTestSuite() {
    const char* gguf = envOrNull("MOLMOACT2_TEST_GGUF");
    const char* act = envOrNull("MOLMOACT2_TEST_ACTIVATIONS");
    if (gguf == nullptr || act == nullptr) {
      return;
    }
    suite().acts = std::make_unique<qvac_vla_safetensors_lite::Reader>();
    suite().acts->open(act);
    const bool forceCpu = envOrNull("MOLMOACT2_TEST_FORCE_CPU") != nullptr;
    suite().model = std::make_unique<MolmoAct2Model>(gguf, forceCpu, "");
    for (int64_t id : suite().acts->readInt("tokens.input_ids")) {
      suite().tokens.push_back(static_cast<int32_t>(id));
    }
    suite().pixels = suite().acts->readF32("proc.pixel_values");
  }
  static void TearDownTestSuite() {
    suite().model.reset();
    suite().acts.reset();
  }
  void SetUp() override {
    if (!suite().model) {
      GTEST_SKIP() << "Set MOLMOACT2_TEST_GGUF and MOLMOACT2_TEST_ACTIVATIONS "
                      "to run the MolmoAct2 parity tests.";
    }
  }

  static MolmoAct2PrefillInput input(std::set<std::string> capture) {
    const auto& h = suite().model->molmoHparams();
    const size_t perCam = static_cast<size_t>(h.vision_num_patches) *
                          h.vision_patch_size * h.vision_patch_size * 3;
    MolmoAct2PrefillInput in;
    in.pixel_values = suite().pixels.data();
    in.n_cameras = static_cast<int>(suite().pixels.size() / perCam);
    in.token_ids = suite().tokens.data();
    in.n_tokens = static_cast<int>(suite().tokens.size());
    in.capture = std::move(capture);
    return in;
  }
};

TEST_F(MolmoAct2Parity, HostInputsMatchProcessor) {
  const auto& h = suite().model->molmoHparams();
  const int nTok = static_cast<int>(suite().tokens.size());

  const std::vector<int64_t> pool =
      suite().acts->readInt("proc.image_token_pooling");
  const std::vector<int32_t> base =
      qvac_lib_infer_vla_ggml::molmoact2BuildPoolingIndices(
          h.vision_image_size / h.vision_patch_size, h.pool_h, h.pool_w);
  ASSERT_EQ(pool.size() % base.size(), 0U);
  for (size_t i = 0; i < pool.size(); ++i) {
    ASSERT_EQ(pool[i], base[i % base.size()]) << "pooling index " << i;
  }

  const std::vector<int64_t> tt = suite().acts->readInt("proc.token_type_ids");
  const std::vector<uint8_t> img =
      qvac_lib_infer_vla_ggml::molmoact2BuildImageTokenMask(
          suite().tokens.data(), nTok, h.image_token_ids);
  ASSERT_EQ(tt.size(), img.size());
  for (size_t i = 0; i < img.size(); ++i) {
    ASSERT_EQ(tt[i], img[i]) << "token_type_ids at " << i;
  }

  const std::vector<int64_t> cross =
      suite().acts->readInt("expert.cross_mask_valid");
  const std::vector<uint8_t> mine =
      qvac_lib_infer_vla_ggml::molmoact2BuildCrossMask(
          suite().tokens.data(),
          nTok,
          h.cross_mask_enabled,
          h.cross_mask_token_ids,
          h.cross_mask_span_start,
          h.cross_mask_span_end);
  ASSERT_EQ(cross.size(), mine.size());
  for (size_t i = 0; i < mine.size(); ++i) {
    ASSERT_EQ(cross[i], mine[i]) << "cross mask at " << i;
  }
}

TEST_F(MolmoAct2Parity, StagesMatchReference) {
  const auto& h = suite().model->molmoHparams();
  std::vector<std::string> stages;
  const int nCams = input({}).n_cameras;
  for (int c = 0; c < nCams; ++c) {
    const std::string cam = "[cam" + std::to_string(c) + "]";
    stages.push_back("vit.patch_embed_out" + cam);
    stages.push_back("vit.pos_embed_out" + cam);
    for (const char* b : {"0", "12", "18", "24"}) {
      stages.push_back(std::string("vit.blk_") + b + ".out" + cam);
    }
  }
  for (const char* s :
       {"connector.pool_out",
        "connector.proj_out",
        "vision.features",
        "llm.wte_out",
        "llm.embed_in",
        "llm.blk_0.out",
        "llm.blk_17.out",
        "llm.blk_35.out",
        "llm.final_norm_out"}) {
    stages.push_back(s);
  }
  const std::set<std::string> capture(stages.begin(), stages.end());
  const MolmoAct2PrefillOutput out = suite().model->prefill(input(capture));

  const bool f32 = suite().model->weightType() == "f32";
  const std::string lastBlock =
      "llm.blk_" + std::to_string(h.text_num_layers - 1) + ".out";
  const std::string lastK = "kv.layer_" + std::to_string(h.text_num_layers - 1);
  auto gate = [&](const std::string& name) -> double {
    if (f32) {
      return MIN_COS_F32;
    }
    return (name == lastBlock || name == lastK + ".K" || name == lastK + ".V")
               ? MIN_COS_F16
               : 0.0;
  };
  auto check = [&](const std::string& name, const std::vector<float>& got) {
    const std::vector<float> ref = suite().acts->readF32(name);
    ASSERT_EQ(got.size(), ref.size()) << name;
    const Cmp c = compare(got, ref);
    const double g = gate(name);
    std::printf(
        "[molmoact2 %s %s] %-28s cos=%.7f rel=%.3e%s\n",
        suite().model->weightType().c_str(),
        suite().model->backendName().c_str(),
        name.c_str(),
        c.cos,
        c.rel,
        g > 0.0 ? "" : " (not gated)");
    if (g > 0.0) {
      EXPECT_GE(c.cos, g) << name;
    }
  };

  for (const std::string& s : stages) {
    auto it = out.captures.find(s);
    ASSERT_NE(it, out.captures.end()) << "stage not captured: " << s;
    check(s, it->second);
  }
  ASSERT_EQ(out.layer_k.size(), static_cast<size_t>(h.text_num_layers));
  for (int l = 0; l < h.text_num_layers; ++l) {
    check("kv.layer_" + std::to_string(l) + ".K", out.layer_k[l]);
    check("kv.layer_" + std::to_string(l) + ".V", out.layer_v[l]);
  }
}

TEST_F(MolmoAct2Parity, PrefillTiming) {
  if (envOrNull("MOLMOACT2_TEST_BENCH") == nullptr) {
    GTEST_SKIP() << "Set MOLMOACT2_TEST_BENCH=1 to time the prefill.";
  }
  for (int i = 0; i < BENCH_WARMUP; ++i) {
    (void)suite().model->prefill(input({}));
  }
  std::vector<double> vision;
  std::vector<double> prefill;
  for (int i = 0; i < BENCH_RUNS; ++i) {
    const MolmoAct2PrefillOutput out = suite().model->prefill(input({}));
    vision.push_back(out.vision_ms);
    prefill.push_back(out.prefill_ms);
    std::printf(
        "[molmoact2 bench %s %s] run %d vision %.1f ms, text prefill %.1f ms, "
        "total %.1f ms\n",
        suite().model->weightType().c_str(),
        suite().model->backendName().c_str(),
        i,
        out.vision_ms,
        out.prefill_ms,
        out.vision_ms + out.prefill_ms);
  }
  std::sort(vision.begin(), vision.end());
  std::sort(prefill.begin(), prefill.end());
  std::printf(
      "[molmoact2 bench %s %s] median vision %.1f ms, text prefill %.1f ms\n",
      suite().model->weightType().c_str(),
      suite().model->backendName().c_str(),
      vision[BENCH_RUNS / 2],
      prefill[BENCH_RUNS / 2]);
}
