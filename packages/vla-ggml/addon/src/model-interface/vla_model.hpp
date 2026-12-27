#pragma once

// Polymorphic VLA model interface for multi-architecture dispatch.
//
// `IVlaModel` hides the SmolVLA-specific C-style types and entry points from
// the addon layer so the same `VlaModel` shell can dispatch to any of the
// SmolVLA, π₀.₅, or GR00T implementations, keyed off the GGUF
// `general.architecture` metadata string (see `model_factory.hpp`).
//
// The generic hparams and timing structs intentionally use architecture-
// neutral field names. The SmolVLA adapter back-fills `prefill_*` from
// `smollm2_*`; the addon's runtimeStats() also re-emits the legacy SmolVLA-
// named keys until consumers migrate.

#include <cstdint>
#include <stdexcept>
#include <string>
#include <vector>

namespace qvac_lib_infer_vla_ggml {

// Architecture-neutral hyperparameters surfaced to the JS layer. Mirrors the
// subset of `smolvla_hparams` that `getVlaHparams` exposes, plus two new
// fields that capture the SmolVLA vs π₀.₅ delta (see plan §3).
struct VlaHparamsGeneric {
  // The architecture name the factory dispatched on ("smolvla", "pi05",
  // "groot", "diffusion_policy", "molmoact2"), not always the raw GGUF
  // `general.architecture` key. The two mode enums below cannot tell every
  // model apart, so the JS validator keys model-specific input rules on this.
  std::string architecture;
  int chunk_size = 0;
  int action_dim = 0;
  int max_action_dim = 0;
  int max_state_dim = 0;
  int tokenizer_max_length = 0;
  int vision_image_size = 0;
  // Number of camera views the model accepts. 2 for SmolVLA, up to 3 for
  // π₀.₅ (base_0_rgb, left_wrist_0_rgb, right_wrist_0_rgb).
  int num_cameras = 0;
  // How the consumer passes the robot state. SmolVLA takes a continuous
  // float vector projected by `state_proj`; π₀.₅ tokenizes the state into
  // digit tokens inlined into the language prompt — the `state` Float32Array
  // is ignored on the discrete path.
  enum class StateInputMode { Continuous, Discrete };
  StateInputMode state_input_mode = StateInputMode::Continuous;
  // How the consumer passes camera images. SmolVLA and π₀.₅ take raw pixel
  // planes (`3 · vision_image_size²` floats per camera); GR00T takes images
  // already resized/normalized/patchified by Gr00tPolicy (a
  // `patches · patch_flat` buffer per camera). Both are `Continuous` state
  // models, so `state_input_mode` can't distinguish the image contract — this
  // is the axis the JS validator branches on to accept groot's patch buffers.
  enum class ImageInputMode { Pixels, Patches };
  ImageInputMode image_input_mode = ImageInputMode::Pixels;
  // Exact float count of one camera's patch buffer, for the `Patches` contract
  // (0 on the `Pixels` path, where the JS validator derives `3 · w · h`
  // instead). Fixed per model — `imgWidth`/`imgHeight` must equal
  // `vision_image_size`, so the patch geometry is constant. The JS validator
  // uses this to reject a mis-sized patch buffer before the native memcpy.
  int image_patch_elems = 0;
  // GR00T and MolmoAct2 (its norm tag): the embodiment tag actually resolved
  // at load (lets a caller confirm which embodiment a '' default selected).
  // Empty for SmolVLA / π₀.₅,
  // and for a GR00T GGUF that names no embodiment at all. A single-embodiment
  // (v1) GGUF DOES report its baked tag here, so this is not a "can this model
  // switch embodiments" predicate — setEmbodiment() rejects such a model
  // unconditionally. Rank-3 embodiment tensors are what make a GGUF switchable.
  std::string selected_embodiment_tag;
  // The resolved embodiment's numeric id (the checkpoint's `cat_id`), so a
  // caller that selected by id can read back what it got — and one that
  // selected by tag can learn the id to use later. -1 when no embodiment was
  // resolved (SmolVLA / π₀.₅).
  int selected_embodiment_cat_id = -1;
  // MolmoAct2-Think: infer() decodes a depth map before the actions, read
  // back with IVlaModel::lastDepthBins().
  bool depth_reasoning = false;
  // Depth reasoning only: cells of the depth grid, one code each.
  int depth_codes = 0;
};

// A caller's embodiment selection: by tag, by numeric id (`cat_id`), or neither
// (= the GGUF's default embodiment). `num_cameras` optionally overrides the
// GGUF's stored camera count for the selected embodiment, which is what makes
// rows whose count was unknown at conversion time selectable at all (the count
// is a data-config property, not a checkpoint tensor).
//
// `tag` and `cat_id` are mutually exclusive — passing both is an error rather
// than a precedence rule, so a caller can never silently get the other one.
struct VlaEmbodimentRequest {
  std::string tag;     // empty = unset
  int cat_id = -1;     // < 0 = unset
  int num_cameras = 0; // <= 0 = unset (use the GGUF's stored count)

  bool unset() const { return tag.empty() && cat_id < 0; }
};

// Architecture-neutral wall-clock timings (milliseconds). The SmolVLA-named
// `smollm2_compute_ms`/`smollm2_total_ms` keys live one level up (in the
// addon's runtimeStats()) for back-compat with existing JS tests.
struct VlaTimingGeneric {
  double vision_ms = 0.0;
  double prefill_compute_ms = 0.0; // was smollm2_compute_ms in SmolVLA
  double prefill_total_ms = 0.0;   // was smollm2_total_ms
  double ode_ms = 0.0;
  // Depth-token decode between the prefill and the expert
  // (MolmoAct2-Think); 0 elsewhere.
  double depth_ms = 0.0;
  double total_ms = 0.0;
};

// An RGB frame, row-major height x width x 3 bytes.
struct VlaRgbFrame {
  std::vector<uint8_t> pixels;
  int width = 0;
  int height = 0;

  bool empty() const { return pixels.empty(); }
};

// How the next infer() of a depth reasoning model (MolmoAct2-Think) decodes
// its depth map. Mirrors predict_action's enable_adaptive_depth and
// depth_cache: the cache is the frame and depth codes of an earlier run of
// the same stream, owned by the caller.
struct VlaDepthRequest {
  bool adaptive = true;
  // The first camera of this run, before preprocessing. Needed to use a
  // cache; without one every cell is decoded.
  VlaRgbFrame frame;
  // The cache: an earlier run's frame and its depth codes. Empty = none.
  VlaRgbFrame cache_frame;
  std::vector<int32_t> cache_bins;
};

// Common interface every backend model implementation must conform to.
// `infer()` mirrors `smolvla_inference_with_timing` exactly so existing
// callers (AddonCpp.hpp's `runInternal`) can stay shape-for-shape identical.
// Pointer-to-pointer for `images` matches the existing pipeline; the
// addon wraps a `std::vector<std::vector<float>>` into an array of raw
// pointers before calling in.
class IVlaModel {
public:
  virtual ~IVlaModel() = default;

  virtual const VlaHparamsGeneric& hparams() const = 0;
  virtual std::string backendName() const = 0;
  virtual bool hasGpu() const = 0;

  // Switch the active embodiment on an already-loaded model, so one load can
  // serve any embodiment the checkpoint ships (multi-embodiment GR00T only —
  // see GrootModel::setEmbodiment). Not pure: SmolVLA and π₀.₅ are
  // single-embodiment architectures, and so is a v1 GR00T GGUF, and reporting
  // that as an error is the whole implementation.
  virtual void setEmbodiment(const VlaEmbodimentRequest& /*request*/) {
    throw std::runtime_error(
        "setEmbodiment: this model does not support embodiment selection");
  }

  // Depth codes the last infer() decoded, row-major over the depth grid.
  // Empty for models without depth reasoning (hparams().depth_reasoning),
  // before the first run and after a run that failed.
  virtual std::vector<int32_t> lastDepthBins() const { return {}; }

  // Drops the last run's depth codes. VlaModel::runInternal calls it before
  // validating the input, so a run refused there leaves no stale map.
  virtual void clearLastDepthBins() {}

  // Depth decode settings for the next infer(), which consumes them, so a
  // later infer() without a new request runs with the defaults. VlaModel
  // calls it before every infer(). Ignored by models without depth reasoning.
  virtual void setDepthRequest(VlaDepthRequest /*request*/) {}

  // Run a single inference. Returns true on success. On failure, the
  // implementation should leave `actions_out`/`n_actions_out`/`timing_out`
  // unspecified — the caller treats the return value as authoritative.
  virtual bool infer(
      const float** images, int nImages, int imgWidth, int imgHeight,
      const float* state, int stateDim, const int32_t* langTokens,
      const bool* langMask, int langLen, const float* noise, float* actionsOut,
      int* nActionsOut, VlaTimingGeneric* timingOut) = 0;
};

} // namespace qvac_lib_infer_vla_ggml
