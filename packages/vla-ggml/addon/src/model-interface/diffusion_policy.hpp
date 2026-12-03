#pragma once

// UMI Diffusion Policy (`DiffusionUnetTimmPolicy`): a timm CLIP ViT obs
// encoder per camera, a ConditionalUnet1D noise predictor and a DDIM loop.
// GGUF layout and KV keys: scripts/README-diffusion-policy-converter.md.
//
// Implemented: GGUF load, the ViT encoder graph and the global cond vector.
// Not yet (QVAC-29151 step 3b): the U-Net weights, its graph and the DDIM
// loop, see DiffusionPolicyModel::denoise.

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

struct DiffusionPolicyInternal;

class DiffusionPolicyModel final : public IVlaModel {
public:
  // Throws std::runtime_error on a missing KV or tensor, or a config the
  // graph does not implement.
  DiffusionPolicyModel(
      const std::string& ggufPath, bool forceCpu,
      const std::string& backendsDir,
      const std::vector<std::string>& backendOverride = {});
  ~DiffusionPolicyModel() override;

  DiffusionPolicyModel(const DiffusionPolicyModel&) = delete;
  DiffusionPolicyModel& operator=(const DiffusionPolicyModel&) = delete;

  const VlaHparamsGeneric& hparams() const override { return hparams_; }
  const DiffusionPolicyHparams& dpHparams() const;
  std::string backendName() const override;
  bool hasGpu() const override;

  // Runs the obs encoder and returns the global cond (obs.global_cond_dim
  // floats). `frames` holds obs.total_frames CHW planes of raw [0, 1] pixels,
  // camera-major in obs.rgb_keys order, oldest frame first. `lowDim` holds
  // obs.low_dim_total unnormalised floats in obs.low_dim_keys order, each key
  // (horizon, dim) row-major. Throws std::invalid_argument on a shape
  // mismatch. `trace`, when given, receives every stage output.
  std::vector<float> encodeObs(
      const float* const* frames, int nFrames, int imgWidth, int imgHeight,
      const float* lowDim, int lowDimLen, DpEncoderTrace* trace = nullptr);

  // Op names the scheduler placed off the primary GPU backend in the last
  // encodeObs call. Empty on CPU and when every op ran on the GPU.
  const std::vector<std::string>& lastFallbackOps() const;

  // images/nImages are encodeObs' frames; state/stateDim its lowDim. Language
  // inputs are ignored. Throws until step 3b implements denoise().
  bool infer(
      const float** images, int nImages, int imgWidth, int imgHeight,
      const float* state, int stateDim, const int32_t* langTokens,
      const bool* langMask, int langLen, const float* noise, float* actionsOut,
      int* nActionsOut, VlaTimingGeneric* timingOut) override;

private:
  // TODO(QVAC-29151 step 3b): load the `unet.*` tensors, build the
  // ConditionalUnet1D graph (cond = [step embedding, globalCond]) and run the
  // DDIM loop over dpHparams().scheduler from `noise` (action.horizon x
  // action.dim, row-major), then unnormalise with normalizer.action. Returns
  // action.horizon * action.dim floats.
  std::vector<float>
  denoise(const std::vector<float>& globalCond, const float* noise);

  VlaHparamsGeneric hparams_{};
  std::unique_ptr<DiffusionPolicyInternal> impl_;
};

} // namespace qvac_lib_infer_vla_ggml
