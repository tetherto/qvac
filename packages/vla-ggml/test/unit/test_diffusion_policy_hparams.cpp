// Diffusion Policy hparam validation. Each case writes a KV-only GGUF from a
// valid baseline with one KV changed and checks the loader rejects it with
// the expected message. The baseline itself passes readHparams and then fails
// on the first missing tensor, which proves a rejection comes from the
// changed KV. Needs no model assets.

#include <cstdint>
#include <filesystem>
#include <functional>
#include <limits>
#include <numeric>
#include <stdexcept>
#include <string>
#include <vector>

#include <gguf.h>
#include <gtest/gtest.h>

#include "model-interface/diffusion_policy.hpp"

namespace {

using qvac_lib_infer_vla_ggml::DiffusionPolicyModel;
using qvac_lib_infer_vla_ggml::DP_RGB_NORMALIZER_ELEMS;
using qvac_lib_infer_vla_ggml::dpCheckNormalizerSize;

constexpr const char* KV = "diffusion_policy.";

// Baseline: the hparams of the ViT-B/16 test checkpoint (dp-vitb).
constexpr uint32_t IMAGE_SIZE = 224;
constexpr uint32_t PATCH_SIZE = 16;
constexpr uint32_t GRID = IMAGE_SIZE / PATCH_SIZE;
constexpr uint32_t EMBED_DIM = 768;
constexpr uint32_t NUM_HEADS = 12;
constexpr uint32_t HEAD_DIM = EMBED_DIM / NUM_HEADS;
constexpr uint32_t NUM_BLOCKS = 12;
constexpr uint32_t MLP_DIM = 3072;
constexpr float LAYER_NORM_EPS = 1e-5f;
constexpr uint32_t RGB_CHANNELS = 3;
constexpr uint32_t RGB_HORIZON = 2;
// robot0_eef_pos, eef_rot_axis_angle, eef_rot_axis_angle_wrt_start,
// gripper_width, each over 2 obs steps.
const std::vector<uint32_t> LOW_DIM_DIMS = {3, 6, 6, 1};
constexpr uint32_t LOW_DIM_HORIZON = 2;
constexpr uint32_t ACTION_DIM = 10;
constexpr uint32_t ACTION_HORIZON = 16;
const std::vector<uint32_t> DOWN_DIMS = {256, 512, 1024};
constexpr uint32_t KERNEL_SIZE = 5;
constexpr uint32_t N_GROUPS = 8;
constexpr uint32_t STEP_EMBED_DIM = 128;
constexpr float SINUSOIDAL_MAX_PERIOD = 10000.0f;
constexpr uint32_t NUM_TRAIN_TIMESTEPS = 50;
constexpr uint32_t NUM_INFERENCE_STEPS = 16;

uint32_t lowDimTotal() {
  return std::accumulate(LOW_DIM_DIMS.begin(), LOW_DIM_DIMS.end(), 0u) *
         LOW_DIM_HORIZON;
}

uint32_t globalCondDim() { return RGB_HORIZON * EMBED_DIM + lowDimTotal(); }

std::string key(const char* k) { return std::string(KV) + k; }

void setU32(gguf_context* g, const char* k, uint32_t v) {
  gguf_set_val_u32(g, key(k).c_str(), v);
}

void setU32s(gguf_context* g, const char* k, const std::vector<uint32_t>& v) {
  gguf_set_arr_data(g, key(k).c_str(), GGUF_TYPE_UINT32, v.data(), v.size());
}

void setStrs(
    gguf_context* g, const char* k, const std::vector<std::string>& v) {
  std::vector<const char*> ptrs;
  for (const auto& s : v) {
    ptrs.push_back(s.c_str());
  }
  gguf_set_arr_str(g, key(k).c_str(), ptrs.data(), ptrs.size());
}

// Timesteps and alphas for `train` train and `inference` inference steps,
// "leading" spacing as in diffusers DDIMScheduler.set_timesteps.
void setSchedule(gguf_context* g, uint32_t train, uint32_t inference) {
  setU32(g, "scheduler.num_train_timesteps", train);
  setU32(g, "scheduler.num_inference_steps", inference);
  const uint32_t stride = inference <= train ? train / inference : 0;
  std::vector<int32_t> timesteps;
  for (uint32_t i = inference; i-- > 0;) {
    timesteps.push_back(static_cast<int32_t>(i * stride));
  }
  gguf_set_arr_data(
      g,
      key("scheduler.timesteps").c_str(),
      GGUF_TYPE_INT32,
      timesteps.data(),
      timesteps.size());
  // Any values in (0, 1] pass; a falling ramp looks like a real schedule.
  std::vector<float> alphas;
  for (uint32_t i = 0; i < train; ++i) {
    alphas.push_back(1.0f - float(i) / float(train + 1));
  }
  gguf_set_arr_data(
      g,
      key("scheduler.alphas_cumprod").c_str(),
      GGUF_TYPE_FLOAT32,
      alphas.data(),
      alphas.size());
}

void setBaseline(gguf_context* g) {
  gguf_set_val_str(g, "general.architecture", "diffusion_policy");

  gguf_set_val_str(g, key("vit.activation").c_str(), "gelu");
  gguf_set_val_bool(g, key("vit.norm_pre").c_str(), true);
  gguf_set_val_str(g, key("vit.feature").c_str(), "cls_after_final_norm");
  gguf_set_val_str(g, key("vit.pixel_norm").c_str(), "none");
  setU32(g, "vit.image_size", IMAGE_SIZE);
  setU32(g, "vit.patch_size", PATCH_SIZE);
  setU32(g, "vit.num_patches", GRID * GRID);
  setU32(g, "vit.num_tokens", GRID * GRID + 1);
  setU32(g, "vit.embed_dim", EMBED_DIM);
  setU32(g, "vit.num_heads", NUM_HEADS);
  setU32(g, "vit.head_dim", HEAD_DIM);
  setU32(g, "vit.num_blocks", NUM_BLOCKS);
  setU32(g, "vit.mlp_dim", MLP_DIM);
  gguf_set_val_f32(g, key("vit.layer_norm_eps").c_str(), LAYER_NORM_EPS);

  setStrs(g, "obs.rgb_keys", {"camera0_rgb"});
  setU32s(g, "obs.rgb_horizons", {RGB_HORIZON});
  setU32s(g, "obs.image_shape", {RGB_CHANNELS, IMAGE_SIZE, IMAGE_SIZE});
  setStrs(
      g,
      "obs.low_dim_keys",
      {"robot0_eef_pos",
       "robot0_eef_rot_axis_angle",
       "robot0_eef_rot_axis_angle_wrt_start",
       "robot0_gripper_width"});
  setU32s(g, "obs.low_dim_dims", LOW_DIM_DIMS);
  setU32s(
      g,
      "obs.low_dim_horizons",
      std::vector<uint32_t>(LOW_DIM_DIMS.size(), LOW_DIM_HORIZON));
  setU32(g, "obs.global_cond_dim", globalCondDim());

  setU32(g, "unet.input_dim", ACTION_DIM);
  setU32s(g, "unet.down_dims", DOWN_DIMS);
  setU32(g, "unet.kernel_size", KERNEL_SIZE);
  setU32(g, "unet.n_groups", N_GROUPS);
  gguf_set_val_f32(g, key("unet.group_norm_eps").c_str(), LAYER_NORM_EPS);
  setU32(g, "unet.step_embed_dim", STEP_EMBED_DIM);
  gguf_set_val_f32(
      g, key("unet.sinusoidal_max_period").c_str(), SINUSOIDAL_MAX_PERIOD);
  gguf_set_val_bool(g, key("unet.cond_predict_scale").c_str(), true);
  setU32(g, "unet.cond_dim", STEP_EMBED_DIM + globalCondDim());

  setU32(g, "action.horizon", ACTION_HORIZON);
  setU32(g, "action.dim", ACTION_DIM);
  gguf_set_val_str(g, key("action.rotation_rep").c_str(), "rotation_6d");

  gguf_set_val_str(g, key("scheduler.type").c_str(), "ddim");
  setSchedule(g, NUM_TRAIN_TIMESTEPS, NUM_INFERENCE_STEPS);
  gguf_set_val_f32(g, key("scheduler.final_alpha_cumprod").c_str(), 1.0f);
  gguf_set_val_bool(g, key("scheduler.clip_sample").c_str(), true);
  gguf_set_val_f32(g, key("scheduler.clip_sample_range").c_str(), 1.0f);
  gguf_set_val_str(g, key("scheduler.prediction_type").c_str(), "epsilon");
  gguf_set_val_f32(g, key("scheduler.eta").c_str(), 0.0f);
}

// Loads the baseline with `mutate` applied and returns the load error.
std::string loadError(const std::function<void(gguf_context*)>& mutate) {
  const ::testing::TestInfo* info =
      ::testing::UnitTest::GetInstance()->current_test_info();
  const std::filesystem::path path =
      std::filesystem::temp_directory_path() /
      (std::string("dp_hparams_") + info->name() + ".gguf");
  gguf_context* g = gguf_init_empty();
  setBaseline(g);
  mutate(g);
  const bool ok = gguf_write_to_file(g, path.string().c_str(), true);
  gguf_free(g);
  if (!ok) {
    ADD_FAILURE() << "gguf_write_to_file failed for " << path;
    return {};
  }
  std::string what;
  try {
    DiffusionPolicyModel model(path.string(), /*forceCpu=*/true, "");
    ADD_FAILURE() << "a KV-only GGUF must not load";
  } catch (const std::runtime_error& e) {
    what = e.what();
  }
  std::error_code ec;
  std::filesystem::remove(path, ec);
  return what;
}

void expectRejected(
    const std::function<void(gguf_context*)>& mutate, const char* message) {
  const std::string what = loadError(mutate);
  EXPECT_NE(what.find(message), std::string::npos) << what;
}

constexpr const char* VIT_RANGE = "vit hparams out of range";
constexpr const char* UNET_RANGE = "unet hparams out of range";

// Above every hparam cap in diffusion_policy.cpp, still a valid u32.
constexpr uint32_t HUGE_DIM = 1u << 24;
// Within every cap, but twice HEAD_DIM, so heads * head_dim != embed_dim.
constexpr uint32_t MISMATCHED_HEAD_DIM = 2 * HEAD_DIM;
// MAX_LOW_DIM_TOTAL and MAX_FRAMES in diffusion_policy.cpp.
constexpr uint32_t MAX_LOW_DIM_TOTAL = 65536;
constexpr uint32_t MAX_FRAMES = 64;
// MAX_VIT_HEADS in diffusion_policy.cpp is 64; twice that, with head_dim cut
// so heads * head_dim still equals EMBED_DIM.
constexpr uint32_t OVER_CAP_HEADS = 128;
constexpr uint32_t OVER_CAP_HEADS_HEAD_DIM = EMBED_DIM / OVER_CAP_HEADS;
// 1024 / 16 = 64x64 patches, 4097 tokens: 4097^2 * 12 heads * 2 frames * 4 B
// is about 1.6 GB of scores, over the 1 GiB MAX_VIT_SCORE_BYTES.
constexpr uint32_t OVER_CAP_SCORE_IMAGE_SIZE = 1024;
// The shipped ViT-L/14 encoder (dp-vitl), the largest real score tensor.
constexpr uint32_t VITL_PATCH_SIZE = 14;
constexpr uint32_t VITL_EMBED_DIM = 1024;
constexpr uint32_t VITL_NUM_HEADS = 16;
constexpr uint32_t VITL_MLP_DIM = 4096;
// One frame per rgb key: each key is in range, the total is one over the cap.
constexpr size_t RGB_KEYS_OVER_CAP = MAX_FRAMES + 1;
constexpr uint32_t FRAMES_PER_RGB_KEY = 1;
// Keys at the per-key caps: 512 * 65536 * 64 = 2^31, which wraps int32 if
// the total is summed in int before the cap check.
constexpr size_t WRAP_LOW_DIM_KEYS = 512;
// The largest even int32: passes the parity check, and adding
// global_cond_dim overflows int32.
constexpr uint32_t WRAP_STEP_EMBED_DIM = INT32_MAX - 1;
// Even, but below MIN_STEP_EMBED_DIM in diffusion_policy.cpp.
constexpr uint32_t SMALL_STEP_EMBED_DIM = 2;

} // namespace

TEST(DiffusionPolicyHparams, BaselinePassesHparamsAndStopsAtTensors) {
  const std::string what = loadError([](gguf_context*) {});
  EXPECT_NE(what.find("tensor missing from GGUF"), std::string::npos) << what;
}

// vit.crop_ratio: 0 is no crop, 1 keeps the whole frame; both are valid.
TEST(DiffusionPolicyHparams, AcceptsCropRatioZeroAndOne) {
  for (const double ratio : {0.0, 1.0}) {
    SCOPED_TRACE(ratio);
    const std::string what = loadError([&](gguf_context* g) {
      gguf_set_val_f64(g, key("vit.crop_ratio").c_str(), ratio);
    });
    EXPECT_NE(what.find("tensor missing from GGUF"), std::string::npos) << what;
  }
}

TEST(DiffusionPolicyHparams, RejectsCropRatioOutOfRange) {
  // Half a pixel of the side truncates to a 0-pixel crop.
  const double zeroPixelCrop = 0.5 / IMAGE_SIZE;
  constexpr double overOne = 1.5;
  constexpr double negativeRatio = -0.5;
  for (const double ratio :
       {overOne,
        negativeRatio,
        zeroPixelCrop,
        std::numeric_limits<double>::quiet_NaN()}) {
    SCOPED_TRACE(ratio);
    expectRejected(
        [&](gguf_context* g) {
          gguf_set_val_f64(g, key("vit.crop_ratio").c_str(), ratio);
        },
        "vit.crop_ratio");
  }
}

// The converter writes float64 so int(side * ratio) matches Python's.
TEST(DiffusionPolicyHparams, RejectsFloat32CropRatio) {
  constexpr float umiRatio = 0.95f;
  expectRejected(
      [](gguf_context* g) {
        gguf_set_val_f32(g, key("vit.crop_ratio").c_str(), umiRatio);
      },
      "vit.crop_ratio has type");
}

TEST(DiffusionPolicyHparams, RejectsHeadsTimesHeadDimNotEmbedDim) {
  expectRejected(
      [](gguf_context* g) { setU32(g, "vit.head_dim", MISMATCHED_HEAD_DIM); },
      VIT_RANGE);
}

TEST(DiffusionPolicyHparams, AcceptsMissingRotationRep) {
  const std::string what = loadError([](gguf_context* g) {
    gguf_remove_key(g, key("action.rotation_rep").c_str());
  });
  EXPECT_NE(what.find("tensor missing from GGUF"), std::string::npos) << what;
}

TEST(DiffusionPolicyHparams, RejectsLowDimTotalBeforeItWraps) {
  expectRejected(
      [](gguf_context* g) {
        std::vector<std::string> keys;
        for (size_t i = 0; i < WRAP_LOW_DIM_KEYS; ++i) {
          keys.push_back("low_dim_" + std::to_string(i));
        }
        setStrs(g, "obs.low_dim_keys", keys);
        setU32s(
            g,
            "obs.low_dim_dims",
            std::vector<uint32_t>(WRAP_LOW_DIM_KEYS, MAX_LOW_DIM_TOTAL));
        setU32s(
            g,
            "obs.low_dim_horizons",
            std::vector<uint32_t>(WRAP_LOW_DIM_KEYS, MAX_FRAMES));
      },
      "obs low-dim total out of range");
}

TEST(DiffusionPolicyHparams, RejectsRgbFramesOverCapAcrossKeys) {
  // Every key is within the per-key cap; only the running total crosses it.
  // The loader must stop at the first key past the cap, since the key count
  // is unbounded and a sum checked after the loop could wrap int first.
  expectRejected(
      [](gguf_context* g) {
        std::vector<std::string> keys;
        for (size_t i = 0; i < RGB_KEYS_OVER_CAP; ++i) {
          keys.push_back("camera" + std::to_string(i) + "_rgb");
        }
        setStrs(g, "obs.rgb_keys", keys);
        setU32s(
            g,
            "obs.rgb_horizons",
            std::vector<uint32_t>(RGB_KEYS_OVER_CAP, FRAMES_PER_RGB_KEY));
      },
      "too many rgb frames");
}

TEST(DiffusionPolicyHparams, RejectsTooManyVitHeads) {
  expectRejected(
      [](gguf_context* g) {
        setU32(g, "vit.num_heads", OVER_CAP_HEADS);
        setU32(g, "vit.head_dim", OVER_CAP_HEADS_HEAD_DIM);
      },
      VIT_RANGE);
}

TEST(DiffusionPolicyHparams, RejectsVitScoreTensorOverCap) {
  // Every ViT hparam is within its own cap; only the score tensor is not.
  expectRejected(
      [](gguf_context* g) {
        constexpr uint32_t grid = OVER_CAP_SCORE_IMAGE_SIZE / PATCH_SIZE;
        setU32(g, "vit.image_size", OVER_CAP_SCORE_IMAGE_SIZE);
        setU32(g, "vit.num_patches", grid * grid);
        setU32(g, "vit.num_tokens", grid * grid + 1);
        setU32s(
            g,
            "obs.image_shape",
            {RGB_CHANNELS,
             OVER_CAP_SCORE_IMAGE_SIZE,
             OVER_CAP_SCORE_IMAGE_SIZE});
      },
      "vit attention scores need");
}

TEST(DiffusionPolicyHparams, AcceptsVitLAtMaxFrames) {
  // The score cap must leave room for the real ViT-L/14 at every frame count.
  const std::string what = loadError([](gguf_context* g) {
    constexpr uint32_t grid = IMAGE_SIZE / VITL_PATCH_SIZE;
    const uint32_t condDim = MAX_FRAMES * VITL_EMBED_DIM + lowDimTotal();
    setU32(g, "vit.patch_size", VITL_PATCH_SIZE);
    setU32(g, "vit.num_patches", grid * grid);
    setU32(g, "vit.num_tokens", grid * grid + 1);
    setU32(g, "vit.embed_dim", VITL_EMBED_DIM);
    setU32(g, "vit.num_heads", VITL_NUM_HEADS);
    setU32(g, "vit.head_dim", VITL_EMBED_DIM / VITL_NUM_HEADS);
    setU32(g, "vit.mlp_dim", VITL_MLP_DIM);
    setU32s(g, "obs.rgb_horizons", {MAX_FRAMES});
    setU32(g, "obs.global_cond_dim", condDim);
    setU32(g, "unet.cond_dim", STEP_EMBED_DIM + condDim);
  });
  EXPECT_NE(what.find("tensor missing from GGUF"), std::string::npos) << what;
}

TEST(DiffusionPolicyHparams, RejectsHorizonNotMultipleOfDownsampling) {
  // ACTION_HORIZON is even, so +1 is odd and no power of two divides it.
  expectRejected(
      [](gguf_context* g) { setU32(g, "action.horizon", ACTION_HORIZON + 1); },
      "action.horizon must be a multiple of 2^(unet levels - 1)");
}

TEST(DiffusionPolicyHparams, RejectsTimestepOutsideTrainRange) {
  expectRejected(
      [](gguf_context* g) {
        std::vector<int32_t> timesteps(NUM_INFERENCE_STEPS, 0);
        timesteps.front() = static_cast<int32_t>(NUM_TRAIN_TIMESTEPS);
        gguf_set_arr_data(
            g,
            key("scheduler.timesteps").c_str(),
            GGUF_TYPE_INT32,
            timesteps.data(),
            timesteps.size());
      },
      "scheduler.timesteps entry out of range");
}

TEST(DiffusionPolicyHparams, RejectsZeroFinalAlphaCumprod) {
  // The DDIM update divides by sqrt(alpha_cumprod).
  expectRejected(
      [](gguf_context* g) {
        gguf_set_val_f32(g, key("scheduler.final_alpha_cumprod").c_str(), 0.0f);
      },
      "scheduler alphas or clip_sample_range out of range");
}

TEST(DiffusionPolicyHparams, RejectsHugeStepEmbedDim) {
  // step_embed_dim + global_cond_dim wraps negative in int32 and cond_dim
  // holds the same wrapped value, so only the bounds can reject it.
  expectRejected(
      [](gguf_context* g) {
        setU32(g, "unet.step_embed_dim", WRAP_STEP_EMBED_DIM);
        setU32(g, "unet.cond_dim", WRAP_STEP_EMBED_DIM + globalCondDim());
      },
      UNET_RANGE);
}

TEST(DiffusionPolicyHparams, RejectsHugeKernelSize) {
  expectRejected(
      [](gguf_context* g) { setU32(g, "unet.kernel_size", HUGE_DIM + 1); },
      UNET_RANGE);
}

TEST(DiffusionPolicyHparams, RejectsHugeInputDim) {
  expectRejected(
      [](gguf_context* g) {
        setU32(g, "unet.input_dim", HUGE_DIM);
        setU32(g, "action.dim", HUGE_DIM);
      },
      UNET_RANGE);
}

TEST(DiffusionPolicyHparams, RejectsNegativeCondDim) {
  // The loader reads u32 KVs into int, so this lands as a negative cond_dim.
  expectRejected(
      [](gguf_context* g) { setU32(g, "unet.cond_dim", UINT32_MAX); },
      UNET_RANGE);
}

TEST(DiffusionPolicyHparams, RejectsStepEmbedBelowSinusoidalMinimum) {
  expectRejected(
      [](gguf_context* g) {
        setU32(g, "unet.step_embed_dim", SMALL_STEP_EMBED_DIM);
        setU32(g, "unet.cond_dim", SMALL_STEP_EMBED_DIM + globalCondDim());
      },
      "unet kernel/step-embed/eps/levels out of range");
}

TEST(DiffusionPolicyHparams, RejectsMoreInferenceThanTrainSteps) {
  expectRejected(
      [](gguf_context* g) {
        setSchedule(g, NUM_INFERENCE_STEPS, NUM_INFERENCE_STEPS + 1);
      },
      "num_inference_steps exceeds num_train_timesteps");
}

TEST(DiffusionPolicyHparams, RejectsNoLowDimObs) {
  expectRejected(
      [](gguf_context* g) {
        setStrs(g, "obs.low_dim_keys", {});
        setU32s(g, "obs.low_dim_dims", {});
        setU32s(g, "obs.low_dim_horizons", {});
        setU32(g, "obs.global_cond_dim", RGB_HORIZON * EMBED_DIM);
        setU32(g, "unet.cond_dim", STEP_EMBED_DIM + RGB_HORIZON * EMBED_DIM);
      },
      "Diffusion Policy needs low-dim obs");
}

// Normalizers are read after the weights, past where the KV-only GGUFs above
// stop, so the size rule is checked directly with the constant the rgb call
// site passes.
TEST(DiffusionPolicyNormalizer, RejectsAPerChannelRgbNormalizer) {
  constexpr size_t perChannelElems = 3;
  EXPECT_NO_THROW(dpCheckNormalizerSize(
      "normalizer.rgb",
      DP_RGB_NORMALIZER_ELEMS,
      DP_RGB_NORMALIZER_ELEMS,
      DP_RGB_NORMALIZER_ELEMS));
  try {
    dpCheckNormalizerSize(
        "normalizer.rgb",
        perChannelElems,
        perChannelElems,
        DP_RGB_NORMALIZER_ELEMS);
    FAIL() << "a 3-entry rgb normalizer was accepted";
  } catch (const std::runtime_error& e) {
    EXPECT_NE(
        std::string(e.what()).find("diffusionPolicyLoadModel: normalizer.rgb"),
        std::string::npos)
        << e.what();
  }
}

TEST(DiffusionPolicyNormalizer, RejectsScaleAndOffsetOfDifferentLengths) {
  constexpr int64_t actionDim = 2;
  EXPECT_THROW(
      dpCheckNormalizerSize(
          "normalizer.action", actionDim, actionDim - 1, actionDim),
      std::runtime_error);
}
