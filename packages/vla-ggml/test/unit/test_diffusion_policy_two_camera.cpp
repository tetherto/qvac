// Diffusion Policy with two cameras, on tiny synthetic GGUFs with random
// weights, so it needs no model assets. The UMI checkpoints the parity tests
// use have one camera, so these are the only tests that run the per-camera
// ViT, normalizer and frame indexing in encodeObs with c > 0. Also checks
// that vit.crop_ratio reaches the model.

#include <cstdint>
#include <filesystem>
#include <map>
#include <optional>
#include <random>
#include <string>
#include <utility>
#include <vector>

#include <ggml.h>
#include <gguf.h>
#include <gtest/gtest.h>

#include "model-interface/diffusion_policy.hpp"

namespace {

using qvac_lib_infer_vla_ggml::DiffusionPolicyModel;
using qvac_lib_infer_vla_ggml::DP_CROP_RATIO;

constexpr const char* KV = "diffusion_policy.";

// Small enough to load and encode in milliseconds on CPU, large enough for a
// 2x2 patch grid, two attention heads and a center crop that moves pixels.
constexpr int64_t IMAGE_SIZE = 8;
constexpr int64_t PATCH_SIZE = 4;
constexpr int64_t GRID = IMAGE_SIZE / PATCH_SIZE;
constexpr int64_t NUM_TOKENS = GRID * GRID + 1;
constexpr int64_t EMBED_DIM = 8;
constexpr int64_t NUM_HEADS = 2;
constexpr int64_t HEAD_DIM = EMBED_DIM / NUM_HEADS;
constexpr int64_t NUM_BLOCKS = 1;
constexpr int64_t MLP_DIM = 2 * EMBED_DIM;
constexpr int64_t RGB_CHANNELS = 3;
constexpr int64_t RGB_HORIZON = 1;
constexpr int NUM_CAMERAS = 2;
constexpr int64_t LOW_DIM = 2;
constexpr int64_t LOW_DIM_HORIZON = 1;
constexpr int64_t LOW_DIM_TOTAL = LOW_DIM * LOW_DIM_HORIZON;
constexpr int64_t GLOBAL_COND_DIM =
    NUM_CAMERAS * RGB_HORIZON * EMBED_DIM + LOW_DIM_TOTAL;
constexpr int64_t ACTION_DIM = 2;
// A multiple of 2^(levels - 1) for the two U-Net levels below.
constexpr int64_t ACTION_HORIZON = 4;
// down_dims[0] must be a multiple of the loader's final conv groups (8).
const std::vector<int64_t> DOWN_DIMS = {8, 16};
constexpr int64_t N_GROUPS = 8;
constexpr int64_t KERNEL_SIZE = 3;
constexpr int64_t STEP_EMBED_DIM = 4;
constexpr int64_t COND_DIM = STEP_EMBED_DIM + GLOBAL_COND_DIM;
// UMI's ConditionalUnet1D layout, mirrored from bindUnet.
constexpr int64_t STEP_ENC_HIDDEN_MULT = 4;
constexpr int64_t DOWNSAMPLE_KERNEL = 3;
constexpr int64_t UPSAMPLE_KERNEL = 4;
constexpr int MID_BLOCKS = 2;
constexpr float LAYER_NORM_EPS = 1e-5f;
constexpr float SINUSOIDAL_MAX_PERIOD = 10000.0f;
constexpr uint32_t NUM_TRAIN_TIMESTEPS = 2;
constexpr uint32_t NUM_INFERENCE_STEPS = 1;
constexpr float ALPHA_CUMPROD = 0.5f;

// Distinct rgb normalizers per camera, so a swapped one changes the result.
constexpr float CAM0_SCALE = 2.0f;
constexpr float CAM0_OFFSET = -1.0f;
constexpr float CAM1_SCALE = 1.5f;
constexpr float CAM1_OFFSET = -0.25f;
// Any low-dim obs; the swap test only needs the tail to pass through.
const std::vector<float> LOW_DIM_OBS = {0.25f, -0.5f};

// Fixed so a failure reproduces.
constexpr uint32_t WEIGHT_SEED = 29151;
constexpr uint32_t FRAME_SEED = 29152;
// Small enough that one ViT block of random weights stays well inside f32.
constexpr float WEIGHT_RANGE = 0.5f;

using Tensors =
    std::map<std::string, std::pair<std::vector<int64_t>, std::vector<float>>>;

class RandomTensors {
public:
  explicit RandomTensors(uint32_t seed) : rng_(seed) {}

  void add(Tensors& out, const std::string& name, std::vector<int64_t> ne) {
    int64_t n = 1;
    for (int64_t d : ne) {
      n *= d;
    }
    std::uniform_real_distribution<float> dist(-WEIGHT_RANGE, WEIGHT_RANGE);
    std::vector<float> data(static_cast<size_t>(n));
    for (float& x : data) {
      x = dist(rng_);
    }
    out[name] = {std::move(ne), std::move(data)};
  }

  void affine(
      Tensors& out, const std::string& name, std::vector<int64_t> ne,
      int64_t nBias) {
    add(out, name + ".weight", std::move(ne));
    add(out, name + ".bias", {nBias});
  }

private:
  std::mt19937 rng_;
};

// One camera's ViT, named without the vit.<c>. prefix.
Tensors makeVit(RandomTensors& rt) {
  Tensors t;
  rt.add(
      t,
      "patch_embed.weight",
      {PATCH_SIZE, PATCH_SIZE, RGB_CHANNELS, EMBED_DIM});
  rt.add(t, "cls_token", {EMBED_DIM});
  rt.add(t, "pos_embed", {EMBED_DIM, NUM_TOKENS});
  for (const char* n : {"norm_pre", "norm"}) {
    rt.affine(t, n, {EMBED_DIM}, EMBED_DIM);
  }
  for (int64_t i = 0; i < NUM_BLOCKS; ++i) {
    const std::string b = "blk." + std::to_string(i) + ".";
    rt.affine(t, b + "ln1", {EMBED_DIM}, EMBED_DIM);
    rt.affine(t, b + "attn_qkv", {EMBED_DIM, 3 * EMBED_DIM}, 3 * EMBED_DIM);
    rt.affine(t, b + "attn_out", {EMBED_DIM, EMBED_DIM}, EMBED_DIM);
    rt.affine(t, b + "ln2", {EMBED_DIM}, EMBED_DIM);
    rt.affine(t, b + "fc1", {EMBED_DIM, MLP_DIM}, MLP_DIM);
    rt.affine(t, b + "fc2", {MLP_DIM, EMBED_DIM}, EMBED_DIM);
  }
  return t;
}

void addResBlock(
    RandomTensors& rt, Tensors& t, const std::string& p, int64_t in,
    int64_t out) {
  rt.affine(t, p + "conv0", {KERNEL_SIZE, in, out}, out);
  rt.affine(t, p + "gn0", {out}, out);
  rt.affine(t, p + "conv1", {KERNEL_SIZE, out, out}, out);
  rt.affine(t, p + "gn1", {out}, out);
  rt.affine(t, p + "film", {COND_DIM, 2 * out}, 2 * out);
  if (in != out) {
    rt.affine(t, p + "res_conv", {1, in, out}, out);
  }
}

// The U-Net is bound at load but never runs here: encodeObs stops before it.
Tensors makeUnet(RandomTensors& rt) {
  Tensors t;
  const int64_t se = STEP_EMBED_DIM;
  const int64_t seHidden = se * STEP_ENC_HIDDEN_MULT;
  rt.affine(t, "unet.step_enc.fc1", {se, seHidden}, seHidden);
  rt.affine(t, "unet.step_enc.fc2", {seHidden, se}, se);
  const size_t levels = DOWN_DIMS.size();
  int64_t in = ACTION_DIM;
  for (size_t l = 0; l < levels; ++l) {
    const int64_t out = DOWN_DIMS[l];
    const std::string p = "unet.down." + std::to_string(l) + ".";
    addResBlock(rt, t, p + "res0.", in, out);
    addResBlock(rt, t, p + "res1.", out, out);
    if (l + 1 < levels) {
      rt.affine(t, p + "downsample", {DOWNSAMPLE_KERNEL, out, out}, out);
    }
    in = out;
  }
  for (int j = 0; j < MID_BLOCKS; ++j) {
    addResBlock(rt, t, "unet.mid." + std::to_string(j) + ".", in, in);
  }
  for (size_t i = 0; i + 1 < levels; ++i) {
    const int64_t wide = DOWN_DIMS[levels - 1 - i];
    const int64_t out = DOWN_DIMS[levels - 2 - i];
    const std::string p = "unet.up." + std::to_string(i) + ".";
    addResBlock(rt, t, p + "res0.", 2 * wide, out);
    addResBlock(rt, t, p + "res1.", out, out);
    rt.affine(t, p + "upsample", {UPSAMPLE_KERNEL, out, out}, out);
  }
  const int64_t d0 = DOWN_DIMS[0];
  rt.affine(t, "unet.final.conv0", {KERNEL_SIZE, d0, d0}, d0);
  rt.affine(t, "unet.final.gn0", {d0}, d0);
  rt.affine(t, "unet.final.out", {1, d0, ACTION_DIM}, ACTION_DIM);
  return t;
}

// A camera's ViT and its scalar rgb normalizer travel together, so swapping
// cameras swaps both.
struct Camera {
  Tensors vit;
  float rgbScale = 0.0f;
  float rgbOffset = 0.0f;
};

std::string key(const char* k) { return std::string(KV) + k; }

void setU32(gguf_context* g, const char* k, int64_t v) {
  gguf_set_val_u32(g, key(k).c_str(), static_cast<uint32_t>(v));
}

void setU32s(gguf_context* g, const char* k, const std::vector<int64_t>& v) {
  std::vector<uint32_t> u(v.begin(), v.end());
  gguf_set_arr_data(g, key(k).c_str(), GGUF_TYPE_UINT32, u.data(), u.size());
}

void setStrs(
    gguf_context* g, const char* k, const std::vector<std::string>& v) {
  std::vector<const char*> ptrs;
  for (const auto& s : v) {
    ptrs.push_back(s.c_str());
  }
  gguf_set_arr_str(g, key(k).c_str(), ptrs.data(), ptrs.size());
}

void setKvs(gguf_context* g, std::optional<double> cropRatio) {
  gguf_set_val_str(g, "general.architecture", "diffusion_policy");
  gguf_set_val_str(g, key("vit.activation").c_str(), "gelu");
  gguf_set_val_bool(g, key("vit.norm_pre").c_str(), true);
  gguf_set_val_str(g, key("vit.feature").c_str(), "cls_after_final_norm");
  gguf_set_val_str(g, key("vit.pixel_norm").c_str(), "none");
  setU32(g, "vit.image_size", IMAGE_SIZE);
  setU32(g, "vit.patch_size", PATCH_SIZE);
  setU32(g, "vit.num_patches", GRID * GRID);
  setU32(g, "vit.num_tokens", NUM_TOKENS);
  setU32(g, "vit.embed_dim", EMBED_DIM);
  setU32(g, "vit.num_heads", NUM_HEADS);
  setU32(g, "vit.head_dim", HEAD_DIM);
  setU32(g, "vit.num_blocks", NUM_BLOCKS);
  setU32(g, "vit.mlp_dim", MLP_DIM);
  gguf_set_val_f32(g, key("vit.layer_norm_eps").c_str(), LAYER_NORM_EPS);
  if (cropRatio) {
    gguf_set_val_f64(g, key("vit.crop_ratio").c_str(), *cropRatio);
  }

  setStrs(g, "obs.rgb_keys", {"camera0_rgb", "camera1_rgb"});
  setU32s(g, "obs.rgb_horizons", {RGB_HORIZON, RGB_HORIZON});
  setU32s(g, "obs.image_shape", {RGB_CHANNELS, IMAGE_SIZE, IMAGE_SIZE});
  setStrs(g, "obs.low_dim_keys", {"robot0_gripper_width"});
  setU32s(g, "obs.low_dim_dims", {LOW_DIM});
  setU32s(g, "obs.low_dim_horizons", {LOW_DIM_HORIZON});
  setU32(g, "obs.global_cond_dim", GLOBAL_COND_DIM);

  setU32(g, "unet.input_dim", ACTION_DIM);
  setU32s(g, "unet.down_dims", DOWN_DIMS);
  setU32(g, "unet.kernel_size", KERNEL_SIZE);
  setU32(g, "unet.n_groups", N_GROUPS);
  gguf_set_val_f32(g, key("unet.group_norm_eps").c_str(), LAYER_NORM_EPS);
  setU32(g, "unet.step_embed_dim", STEP_EMBED_DIM);
  gguf_set_val_f32(
      g, key("unet.sinusoidal_max_period").c_str(), SINUSOIDAL_MAX_PERIOD);
  gguf_set_val_bool(g, key("unet.cond_predict_scale").c_str(), true);
  setU32(g, "unet.cond_dim", COND_DIM);

  setU32(g, "action.horizon", ACTION_HORIZON);
  setU32(g, "action.dim", ACTION_DIM);

  gguf_set_val_str(g, key("scheduler.type").c_str(), "ddim");
  setU32(g, "scheduler.num_train_timesteps", NUM_TRAIN_TIMESTEPS);
  setU32(g, "scheduler.num_inference_steps", NUM_INFERENCE_STEPS);
  const std::vector<int32_t> timesteps(NUM_INFERENCE_STEPS, 0);
  gguf_set_arr_data(
      g,
      key("scheduler.timesteps").c_str(),
      GGUF_TYPE_INT32,
      timesteps.data(),
      timesteps.size());
  const std::vector<float> alphas(NUM_TRAIN_TIMESTEPS, ALPHA_CUMPROD);
  gguf_set_arr_data(
      g,
      key("scheduler.alphas_cumprod").c_str(),
      GGUF_TYPE_FLOAT32,
      alphas.data(),
      alphas.size());
  gguf_set_val_f32(g, key("scheduler.final_alpha_cumprod").c_str(), 1.0f);
  gguf_set_val_bool(g, key("scheduler.clip_sample").c_str(), true);
  gguf_set_val_f32(g, key("scheduler.clip_sample_range").c_str(), 1.0f);
  gguf_set_val_str(g, key("scheduler.prediction_type").c_str(), "epsilon");
  gguf_set_val_f32(g, key("scheduler.eta").c_str(), 0.0f);
}

// Writes a GGUF whose vit.<c> and normalizer.camera<c>_rgb come from
// cameras[c]. Returns false when the write fails.
bool writeModel(
    const std::filesystem::path& path, const std::vector<Camera>& cameras,
    const Tensors& shared, std::optional<double> cropRatio) {
  Tensors all = shared;
  for (size_t c = 0; c < cameras.size(); ++c) {
    for (const auto& [name, t] : cameras[c].vit) {
      all["vit." + std::to_string(c) + "." + name] = t;
    }
    const std::string base = "normalizer.camera" + std::to_string(c) + "_rgb";
    all[base + ".scale"] = {{1}, {cameras[c].rgbScale}};
    all[base + ".offset"] = {{1}, {cameras[c].rgbOffset}};
  }

  size_t bytes = 0;
  for (const auto& [name, t] : all) {
    // ggml aligns each tensor's data to GGML_MEM_ALIGN.
    bytes += ggml_tensor_overhead() + t.second.size() * sizeof(float) +
             GGML_MEM_ALIGN;
  }
  ggml_init_params ip{};
  ip.mem_size = bytes;
  ggml_context* ctx = ggml_init(ip);
  gguf_context* g = gguf_init_empty();
  setKvs(g, cropRatio);
  for (const auto& [name, t] : all) {
    ggml_tensor* tensor = ggml_new_tensor(
        ctx, GGML_TYPE_F32, static_cast<int>(t.first.size()), t.first.data());
    ggml_set_name(tensor, name.c_str());
    std::copy(
        t.second.begin(), t.second.end(), static_cast<float*>(tensor->data));
    gguf_add_tensor(g, tensor);
  }
  const bool ok = gguf_write_to_file(g, path.string().c_str(), false);
  gguf_free(g);
  ggml_free(ctx);
  return ok;
}

std::filesystem::path testPath(const std::string& suffix) {
  const ::testing::TestInfo* info =
      ::testing::UnitTest::GetInstance()->current_test_info();
  return std::filesystem::temp_directory_path() /
         (std::string("dp_two_camera_") + info->name() + suffix + ".gguf");
}

// Removes the file when the test ends, pass or fail.
struct TempFile {
  std::filesystem::path path;
  ~TempFile() {
    std::error_code ec;
    std::filesystem::remove(path, ec);
  }
};

// Two different cameras plus the U-Net, low-dim and action normalizers.
struct Fixture {
  std::vector<Camera> cameras;
  Tensors shared;
};

Fixture makeFixture() {
  RandomTensors rt(WEIGHT_SEED);
  Fixture f;
  f.cameras.push_back({makeVit(rt), CAM0_SCALE, CAM0_OFFSET});
  f.cameras.push_back({makeVit(rt), CAM1_SCALE, CAM1_OFFSET});
  f.shared = makeUnet(rt);
  rt.add(f.shared, "normalizer.robot0_gripper_width.scale", {LOW_DIM});
  rt.add(f.shared, "normalizer.robot0_gripper_width.offset", {LOW_DIM});
  // Unnormalise divides by the action scale, so keep it away from zero.
  f.shared["normalizer.action.scale"] = {
      {ACTION_DIM}, std::vector<float>(ACTION_DIM, 1.0f)};
  rt.add(f.shared, "normalizer.action.offset", {ACTION_DIM});
  return f;
}

std::vector<float> randomFrame(std::mt19937& rng) {
  std::uniform_real_distribution<float> pixel(0.0f, 1.0f);
  std::vector<float> f(
      static_cast<size_t>(RGB_CHANNELS * IMAGE_SIZE * IMAGE_SIZE));
  for (float& x : f) {
    x = pixel(rng);
  }
  return f;
}

std::vector<float> encode(
    DiffusionPolicyModel& model, const std::vector<float>& first,
    const std::vector<float>& second, const std::vector<float>& lowDim) {
  const std::vector<const float*> frames = {first.data(), second.data()};
  return model.encodeObs(
      frames.data(),
      static_cast<int>(frames.size()),
      static_cast<int>(IMAGE_SIZE),
      static_cast<int>(IMAGE_SIZE),
      lowDim.data(),
      static_cast<int>(lowDim.size()));
}

// Model 1 has cameras (A, B), model 2 (B, A). Feeding model 1 frames (a, b)
// and model 2 frames (b, a) must give the same two CLS features in swapped
// order and the same low-dim tail. A frame offset shared by both cameras, one
// ViT used for both or a swapped normalizer each breaks that.
TEST(DiffusionPolicyTwoCamera, SwappingCamerasSwapsTheirCondBlocks) {
  const Fixture f = makeFixture();
  const TempFile ab{testPath("_ab")};
  const TempFile ba{testPath("_ba")};
  ASSERT_TRUE(writeModel(ab.path, f.cameras, f.shared, DP_CROP_RATIO));
  ASSERT_TRUE(writeModel(
      ba.path, {f.cameras[1], f.cameras[0]}, f.shared, DP_CROP_RATIO));
  DiffusionPolicyModel modelAb(ab.path.string(), /*forceCpu=*/true, "");
  DiffusionPolicyModel modelBa(ba.path.string(), /*forceCpu=*/true, "");
  ASSERT_EQ(modelAb.dpHparams().obs.rgb_keys.size(), NUM_CAMERAS);

  std::mt19937 rng(FRAME_SEED);
  const std::vector<float> frameA = randomFrame(rng);
  const std::vector<float> frameB = randomFrame(rng);
  const std::vector<float>& lowDim = LOW_DIM_OBS;
  ASSERT_EQ(lowDim.size(), LOW_DIM_TOTAL);

  const std::vector<float> condAb = encode(modelAb, frameA, frameB, lowDim);
  const std::vector<float> condBa = encode(modelBa, frameB, frameA, lowDim);
  ASSERT_EQ(condAb.size(), GLOBAL_COND_DIM);
  ASSERT_EQ(condBa.size(), GLOBAL_COND_DIM);

  const auto block = [](const std::vector<float>& v, int64_t at, int64_t n) {
    return std::vector<float>(v.begin() + at, v.begin() + at + n);
  };
  EXPECT_EQ(block(condAb, 0, EMBED_DIM), block(condBa, EMBED_DIM, EMBED_DIM));
  EXPECT_EQ(block(condAb, EMBED_DIM, EMBED_DIM), block(condBa, 0, EMBED_DIM));
  const int64_t tail = NUM_CAMERAS * EMBED_DIM;
  EXPECT_EQ(
      block(condAb, tail, LOW_DIM_TOTAL), block(condBa, tail, LOW_DIM_TOTAL));
  // Different cameras on different frames must not give equal features, or
  // the swap check above proves nothing.
  EXPECT_NE(block(condAb, 0, EMBED_DIM), block(condAb, EMBED_DIM, EMBED_DIM));
}

TEST(DiffusionPolicyTwoCamera, ReadsCropRatioAndDefaultsWhenAbsent) {
  const Fixture f = makeFixture();
  constexpr double otherRatio = 0.75;
  const TempFile withRatio{testPath("_ratio")};
  const TempFile without{testPath("_none")};
  ASSERT_TRUE(writeModel(withRatio.path, f.cameras, f.shared, otherRatio));
  ASSERT_TRUE(writeModel(without.path, f.cameras, f.shared, std::nullopt));
  DiffusionPolicyModel a(withRatio.path.string(), /*forceCpu=*/true, "");
  DiffusionPolicyModel b(without.path.string(), /*forceCpu=*/true, "");
  EXPECT_EQ(a.dpHparams().vit.crop_ratio, otherRatio);
  EXPECT_EQ(b.dpHparams().vit.crop_ratio, DP_CROP_RATIO);
}

// A checkpoint without a crop (ratio 0) must see the frame as is, even with
// the centerCrop option on.
TEST(DiffusionPolicyTwoCamera, ZeroCropRatioFeedsTheFullFrame) {
  const Fixture f = makeFixture();
  constexpr double noCrop = 0.0;
  const TempFile path{testPath("")};
  ASSERT_TRUE(writeModel(path.path, f.cameras, f.shared, noCrop));
  DiffusionPolicyModel cropOn(
      path.path.string(), /*forceCpu=*/true, "", {}, /*centerCrop=*/true);
  DiffusionPolicyModel cropOff(
      path.path.string(), /*forceCpu=*/true, "", {}, /*centerCrop=*/false);

  std::mt19937 rng(FRAME_SEED);
  const std::vector<float> frameA = randomFrame(rng);
  const std::vector<float> frameB = randomFrame(rng);
  const std::vector<float> lowDim(LOW_DIM_TOTAL, 0.0f);
  EXPECT_EQ(
      encode(cropOn, frameA, frameB, lowDim),
      encode(cropOff, frameA, frameB, lowDim));
}

} // namespace
