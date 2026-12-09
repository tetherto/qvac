#pragma once

// UMI Diffusion Policy (`DiffusionUnetTimmPolicy`): a timm CLIP ViT obs
// encoder per camera, a ConditionalUnet1D noise predictor and a DDIM loop.
// GGUF layout and KV keys: scripts/README-diffusion-policy-converter.md.
//
// The DDIM update runs on the host; the encoder and the U-Net are ggml graphs.

#include <cstddef>
#include <cstdint>
#include <map>
#include <memory>
#include <string>
#include <vector>

#include "model-interface/vla_model.hpp"

namespace qvac_lib_infer_vla_ggml {

struct DpVitHparams {
  int image_size = 0;
  int patch_size = 0;
  int grid = 0; // patches per side
  int num_patches = 0;
  int num_tokens = 0; // num_patches + CLS
  int embed_dim = 0;
  int num_heads = 0;
  int head_dim = 0;
  int num_blocks = 0;
  int mlp_dim = 0;
  float layer_norm_eps = 0.0f;
  // obs_encoder.transforms RandomCrop ratio; 0 means the checkpoint has no
  // crop. Set from vit.crop_ratio, DP_CROP_RATIO when the GGUF predates it.
  double crop_ratio = 0.0;
};

struct DpObsHparams {
  // One ViT per rgb key, frames per key from rgb_horizons.
  std::vector<std::string> rgb_keys;
  std::vector<int> rgb_horizons;
  int image_channels = 0;
  // Cond order: every rgb frame's CLS feature, then these keys in this order,
  // each flattened (horizon, dim).
  std::vector<std::string> low_dim_keys;
  std::vector<int> low_dim_dims;
  std::vector<int> low_dim_horizons;
  int global_cond_dim = 0;
  int total_frames = 0;  // sum(rgb_horizons)
  int low_dim_total = 0; // sum(low_dim_horizons * low_dim_dims)
};

struct DpUnetHparams {
  int input_dim = 0;
  std::vector<int> down_dims;
  int kernel_size = 0;
  int n_groups = 0;
  float group_norm_eps = 0.0f;
  int step_embed_dim = 0;
  float sinusoidal_max_period = 0.0f;
  bool cond_predict_scale = false;
  int cond_dim = 0;
};

struct DpSchedulerHparams {
  int num_train_timesteps = 0;
  int num_inference_steps = 0;
  std::vector<int> timesteps;
  std::vector<float> alphas_cumprod;
  float final_alpha_cumprod = 0.0f;
  bool clip_sample = false;
  float clip_sample_range = 0.0f;
  std::string prediction_type;
  float eta = 0.0f;
};

struct DpActionHparams {
  int horizon = 0;
  int dim = 0;
  std::string rotation_rep;
};

struct DiffusionPolicyHparams {
  DpVitHparams vit;
  DpObsHparams obs;
  DpUnetHparams unet;
  DpSchedulerHparams scheduler;
  DpActionHparams action;
};

// Encoder stage outputs keyed by the step-1 dump names (`vit.patch_embed_out`,
// `vit.pos_embed_cls_norm_pre_out`, `vit.blk_<i>.out`, `vit.final_norm_out`,
// `encoder.cls_per_frame`, `norm_obs.<low-dim key>`, `encoder.global_cond`),
// each row-major like the dump. ViT stages of camera c > 0 are prefixed
// `cam<c>.`; the dumps hold one camera.
using DpEncoderTrace = std::map<std::string, std::vector<float>>;

// Denoise stage outputs keyed by the step-1 dump names. Per DDIM step k:
// `ddim.step_<k>.x_in`, `.unet_out`, `.x_next`, each (horizon, dim)
// row-major. U-Net internals of the first step only: `unet.t_sinusoidal`,
// `unet.t_embed`, `unet.down_<l>.res0|res1|downsample`, `unet.mid_<j>`,
// `unet.up_<i>.res0|res1|upsample`, `unet.final_conv_out`, each (channels, T)
// row-major. Then `action.denoised_normalized` and `action.unnormalized`.
using DpDenoiseTrace = std::map<std::string, std::vector<float>>;

// The rgb normalizer must be scalar: torch's _normalize reshapes x to
// (-1, scale.shape[0]), so a 3-entry scale would cycle along flattened W, not
// over channels.
constexpr int64_t DP_RGB_NORMALIZER_ELEMS = 1;

// Throws unless a normalizer's scale and offset both hold `wantElems`
// entries. `base` is the GGUF tensor prefix, e.g. "normalizer.rgb".
void dpCheckNormalizerSize(
    const std::string& base, size_t scaleElems, size_t offsetElems,
    int64_t wantElems);

// UMI's obs encoder crops every frame before the ViT, at eval too:
// RandomCrop(int(side * ratio)) then Resize(side, antialias=True), then
// ColorJitter (timm_obs_encoder.py). The port takes the same crop from the
// center so the result is deterministic, and skips ColorJitter, which is only
// noise. Callers pass the full frame. The converter stores the ratio as
// vit.crop_ratio, 0 for a checkpoint whose obs_encoder.transforms is null.
// Ratio of obs_encoder.transforms RandomCrop in every UMI workspace yaml, used
// for GGUFs converted before vit.crop_ratio existed.
constexpr double DP_CROP_RATIO = 0.95;
constexpr bool DP_CENTER_CROP_DEFAULT = true;

// Side of the crop taken from a side x side frame: int(side * ratio), the
// truncation timm_obs_encoder.py applies.
int dpCropSide(int side, double ratio);

// Top and left offset of a `crop` square centered in a `side` square, as
// torchvision CenterCrop computes it: round((side - crop) / 2) with Python's
// round half to even.
int dpCropOffset(int side, int crop);

// Center-crops `chw` (channels planes of side x side) to dpCropSide(side,
// ratio) and resizes it back to side x side into `out` (same layout, must not
// alias `chw`). Bilinear with half-pixel centers and edge clamp, which is what
// torchvision Resize(antialias=True) computes for an upscale: the antialias
// filter only widens when downscaling.
void dpCenterCropResize(
    const float* chw, int channels, int side, double ratio, float* out);

struct DiffusionPolicyInternal;

class DiffusionPolicyModel final : public IVlaModel {
public:
  // Throws std::runtime_error on a missing KV or tensor, or a config the
  // graph does not implement. `centerCrop` applies dpCenterCropResize at
  // vit.crop_ratio to every frame in encodeObs, a no-op for a checkpoint
  // without a crop; turn it off to feed frames that are already cropped.
  DiffusionPolicyModel(
      const std::string& ggufPath, bool forceCpu,
      const std::string& backendsDir,
      const std::vector<std::string>& backendOverride = {},
      bool centerCrop = DP_CENTER_CROP_DEFAULT);
  ~DiffusionPolicyModel() override;

  DiffusionPolicyModel(const DiffusionPolicyModel&) = delete;
  DiffusionPolicyModel& operator=(const DiffusionPolicyModel&) = delete;

  const VlaHparamsGeneric& hparams() const override { return hparams_; }
  const DiffusionPolicyHparams& dpHparams() const;
  std::string backendName() const override;
  bool hasGpu() const override;

  bool centerCrop() const;

  // Runs the obs encoder and returns the global cond (obs.global_cond_dim
  // floats). `frames` holds obs.total_frames CHW planes of raw [0, 1] pixels,
  // camera-major in obs.rgb_keys order, oldest frame first, center-cropped
  // first when centerCrop() is on. `lowDim` holds
  // obs.low_dim_total unnormalised floats in obs.low_dim_keys order, each key
  // (horizon, dim) row-major. Throws std::invalid_argument on a shape
  // mismatch. `trace`, when given, receives every stage output.
  std::vector<float> encodeObs(
      const float* const* frames, int nFrames, int imgWidth, int imgHeight,
      const float* lowDim, int lowDimLen, DpEncoderTrace* trace = nullptr);

  // Op names the scheduler placed off the primary GPU backend in the last
  // encodeObs call. Empty on CPU and when every op ran on the GPU.
  const std::vector<std::string>& lastFallbackOps() const;
  // Same for the U-Net graph of the last denoise or predictNoise call.
  const std::vector<std::string>& lastDenoiseFallbackOps() const;

  // Runs the DDIM loop over dpHparams().scheduler from `noise` and returns
  // the unnormalised action. `globalCond` is encodeObs' result; `noise` and
  // the result are action.horizon x action.dim row-major. Throws
  // std::invalid_argument on a size mismatch or null noise.
  std::vector<float> denoise(
      const std::vector<float>& globalCond, const float* noise,
      DpDenoiseTrace* trace = nullptr);

  // One U-Net evaluation at DDIM timestep `timestep`: the predicted noise
  // for `sample`, both action.horizon x action.dim row-major. `trace`
  // receives the `unet.*` stages.
  std::vector<float> predictNoise(
      const std::vector<float>& globalCond, const float* sample, int timestep,
      DpDenoiseTrace* trace = nullptr);

  // One DDIM update from `timestep` to the previous inference timestep, given
  // the U-Net output for `sample`. Throws std::invalid_argument when
  // `timestep` is outside the training schedule.
  std::vector<float>
  ddimStep(int timestep, const float* sample, const float* modelOut) const;

  // images/nImages are encodeObs' frames; state/stateDim its lowDim. Language
  // inputs are ignored. `noise` is denoise's. Fills vision_ms (encoder),
  // ode_ms (DDIM loop) and total_ms.
  bool infer(
      const float** images, int nImages, int imgWidth, int imgHeight,
      const float* state, int stateDim, const int32_t* langTokens,
      const bool* langMask, int langLen, const float* noise, float* actionsOut,
      int* nActionsOut, VlaTimingGeneric* timingOut) override;

private:
  VlaHparamsGeneric hparams_{};
  std::unique_ptr<DiffusionPolicyInternal> impl_;
};

} // namespace qvac_lib_infer_vla_ggml
