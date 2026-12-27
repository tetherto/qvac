#pragma once

// MolmoAct2 (allenai/MolmoAct2): SigLIP-class vision tower, 2x2 attention
// pooling connector, SwiGLU projector, Qwen3 text model and a flow-matching
// action expert that cross-attends to every LLM layer's K/V. The GGUF layout,
// KV schema and token protocol are specified in
// scripts/README-molmoact2-converter.md.
//
// Two phases. prefill() runs vision, connector, image-feature injection and
// the text model, ending in the per-layer K/V (MolmoAct2PrefillOutput).
// runExpert() projects those K/V once, integrates the flow with the action
// expert and unnormalises the result. infer() chains the two.

#include <cstdint>
#include <memory>
#include <mutex>
#include <set>
#include <string>
#include <unordered_map>
#include <vector>

#include "model-interface/vla_model.hpp"

namespace qvac_lib_infer_vla_ggml {

// Most cameras one request may name or one infer() may take. A sanity bound
// far above any MolmoAct2 embodiment; public so the tests can step past it.
constexpr int MOLMOACT2_MAX_CAMERAS = 16;

// Adaptive depth, as _DEPTH_REASONING_PATCH_SIZE and
// _DEPTH_REASONING_THRESHOLD in the reference: both frames are resized to
// grid side * MOLMOACT2_DEPTH_CELL_PIXELS, and a cell whose cosine similarity
// to the previous frame is below the threshold is decoded again.
constexpr int MOLMOACT2_DEPTH_CELL_PIXELS = 32;
constexpr double MOLMOACT2_DEPTH_CHANGE_THRESHOLD = 0.996;

// Every value comes from the `molmoact2.*` GGUF KVs; a missing key fails the
// load rather than falling back to a default.
struct MolmoAct2Hparams {
  // Vision tower
  int vision_image_size = 0;
  int vision_patch_size = 0;
  int vision_num_patches = 0; // per image, (image_size / patch_size)^2
  int vision_hidden_size = 0;
  int vision_num_heads = 0;
  int vision_head_dim = 0;
  int vision_ffn_length = 0;
  int vision_num_layers = 0;              // stored blocks
  std::vector<int> vision_feature_layers; // concat order, e.g. [24, 18]
  float vision_layer_norm_eps = 0.0f;
  bool vision_requantize_uint8 = false;

  // Connector
  int pool_h = 0;
  int pool_w = 0;
  int pool_input_dim = 0;
  int pool_hidden_size = 0;
  int pool_num_heads = 0;
  int pool_head_dim = 0;
  int proj_ffn_length = 0;
  int connector_out_dim = 0;
  int tokens_per_image = 0;

  // Text model
  int text_num_layers = 0;
  int text_hidden_size = 0;
  int text_num_heads = 0;
  int text_num_kv_heads = 0;
  int text_head_dim = 0;
  int text_ffn_length = 0;
  int text_embd_rows = 0;
  float text_rope_freq_base = 0.0f;
  float text_rms_norm_eps = 0.0f;

  // Tokens
  int eos_token = 0;
  int image_patch_token = 0;
  // Every id the processor flags in token_type_ids; these positions attend
  // to each other bidirectionally during prefill.
  std::vector<int> image_token_ids;
  // Cross-attention key mask for the action expert (action_mode "both").
  bool cross_mask_enabled = false;
  std::vector<int> cross_mask_token_ids;
  int cross_mask_span_start = 0;
  int cross_mask_span_end = 0;

  // Action expert
  int expert_num_layers = 0;
  int expert_context_kv_dim = 0;
  int expert_hidden_size = 0;
  int expert_num_heads = 0;
  int expert_head_dim = 0;
  int expert_ffn_length = 0;
  float expert_rms_norm_eps = 0.0f;
  float expert_qk_norm_eps = 0.0f;
  float expert_rope_freq_base = 0.0f;
  int expert_timestep_embed_dim = 0;
  float expert_timestep_max_period = 0.0f;
  int max_action_dim = 0;
  int max_action_horizon = 0;

  // Flow matching
  int flow_num_steps = 0;
  bool flow_mask_action_dim_padding = false;
  int n_obs_steps = 0;

  // Depth reasoning (MolmoAct2-Think). When enabled, prefill() decodes
  // <depth_start>, the depth codes and <depth_end> after the prompt (see
  // MolmoAct2PrefillInput::adaptive_depth), and the expert reads the K/V of the
  // prompt plus those tokens with the depth positions scaled by a per-layer
  // gate. GGUFs without the `depth.enabled` key are plain MolmoAct2.
  bool depth_enabled = false;
  int text_vocab_size = 0; // lm_head rows
  int depth_start_token = 0;
  int depth_end_token = 0;
  int depth_code_token = 0; // id of depth code 0
  int depth_num_tokens = 0; // code ids [depth_code_token, + depth_num_tokens)
  int depth_num_codes = 0;  // cells of the depth grid, one code each
  // _max_depth_decode_steps(): the full mode's cap. The K/V budget also
  // covers the adaptive mode, see depthDecodeBudget.
  int depth_max_decode_steps = 0;
  // Context positions holding one of these ids get the depth gate.
  std::vector<int> depth_gate_token_ids;
};

// One `molmoact2.norm.<tag>.*` entry: the robot-specific action shape and the
// q01/q99 statistics that map the model's [-1, 1] output to robot units.
struct MolmoAct2NormTag {
  std::string tag;
  int action_horizon = 0;
  int n_action_steps = 0;
  int action_dim = 0;
  int num_cameras = 0;
  std::vector<float> action_q01;
  std::vector<float> action_q99;
  // 0 = the dim is passed through unscaled (grippers).
  std::vector<uint8_t> action_mask;
};

// Prefill request. Pixels are pre-patchified per camera, [num_patches,
// patch_size^2 * 3] row-major in [-1, 1], as the processor's `pixel_values`.
struct MolmoAct2PrefillInput {
  const float* pixel_values = nullptr;
  // The same pixels as one buffer per camera, n_cameras pointers. When set,
  // pixel_values is not read, which saves the caller joining the cameras.
  const float* const* camera_pixels = nullptr;
  int n_cameras = 0;
  const int32_t* token_ids = nullptr;
  int n_tokens = 0;
  // Optional: stage names to copy back into MolmoAct2PrefillOutput::captures,
  // spelled as in the reference dump (see molmoact2CaptureKeys()).
  std::set<std::string> capture;
  // Leave the K/V on the compute backend instead of copying them into
  // layer_k / layer_v. The output is then only good for runExpert() on the
  // same model, and only until the next prefill() or host-fed runExpert().
  // infer() runs this way.
  bool kv_on_device = false;
  // Depth reasoning only. false: greedy decode from the prompt until
  // <depth_end> is consumed (the reference's enable_adaptive_depth=False).
  // true: the reference's adaptive mode, which forces <depth_start>, takes
  // each of the depth_num_codes codes as the argmax over the code tokens
  // only, then decodes greedily until <depth_end>.
  bool adaptive_depth = false;
  // Adaptive only, and only with a cache: one entry per cell, 1 = decode the
  // cell, 0 = replay depth_previous_bins[cell] (see
  // molmoact2DepthUpdateMask). Each run of replayed cells is fed through the
  // text model as one multi-token step. Empty = decode every cell.
  std::vector<uint8_t> depth_update_mask;
  std::vector<int32_t> depth_previous_bins;
};

// What the action expert reads. Layer i's K is post qk-norm and post RoPE,
// V is the raw projection; both are row-major (n_tokens, kv_dim) with
// kv_dim = text_num_kv_heads * text_head_dim, heads contiguous in a row.
// With depth reasoning, n_tokens covers the prompt and the decoded depth
// tokens, and the depth positions are already gated.
//
// With MolmoAct2PrefillInput::kv_on_device, layer_k and layer_v stay empty:
// the K/V live in the model, ungated, and runExpert() applies the depth gate
// to the positions in depth_gate_mask.
struct MolmoAct2PrefillOutput {
  int n_tokens = 0;
  int kv_dim = 0;
  std::vector<std::vector<float>> layer_k;
  std::vector<std::vector<float>> layer_v;
  bool kv_on_device = false;
  // Which write of the model's K/V this output refers to; runExpert() rejects
  // the output once the model holds a later one.
  uint64_t kv_epoch = 0;
  // kv_on_device with depth reasoning: 1 = the position gets the depth gate.
  std::vector<uint8_t> depth_gate_mask;
  // 1 = the expert may attend to this prefix position (see
  // molmoact2BuildCrossMask).
  std::vector<uint8_t> cross_mask_valid;
  // Depth reasoning only: every decoded id, <depth_start> through
  // <depth_end>, and the code of each depth token between them (row-major
  // over the depth grid).
  std::vector<int32_t> depth_tokens;
  std::vector<int32_t> depth_bins;
  std::unordered_map<std::string, std::vector<float>> captures;
  double vision_ms = 0.0;
  double prefill_ms = 0.0;
  double depth_ms = 0.0;
};

// Action expert request. The K/V and cross mask come from a prefill; the
// reference dump's raw `kv.layer_i.{K,V}` can be loaded into a
// MolmoAct2PrefillOutput to test the expert on its own.
struct MolmoAct2ExpertInput {
  const MolmoAct2PrefillOutput* prefill = nullptr;
  // Trajectory entering `first_step`, row-major [action_horizon,
  // max_action_dim]: the Gaussian noise for a full run.
  const float* trajectory = nullptr;
  // Flow steps to integrate, [first_step, first_step + n_steps). n_steps = 0
  // runs through the last step. A single step fed a reference trajectory is
  // how the tests check each step without accumulated error.
  int first_step = 0;
  int n_steps = 0;
  // Stage names to copy back, spelled as in the reference dump:
  // `expert.ctx_<l>.{K,V}`, `expert.step_<k>.{cond,action_embed_out,
  // blk_<l>.out,final_out}`, `flow.step_<k>.{v,x_next}`. Depth reasoning
  // also has `expert.depth_gate`, the per-layer gates of a kv_on_device
  // prefill.
  std::set<std::string> capture;
};

struct MolmoAct2ExpertOutput {
  // Normalised trajectory after the last integrated step, row-major
  // [action_horizon, max_action_dim], padded dims zero.
  std::vector<float> trajectory;
  // Unnormalised chunk, row-major [n_actions, action_dim].
  std::vector<float> actions;
  int n_actions = 0;
  int action_dim = 0;
  std::unordered_map<std::string, std::vector<float>> captures;
  double expert_ms = 0.0;
};

// Throws std::runtime_error when the hparams are out of range or
// inconsistent, before any allocation is sized from them.
void molmoact2ValidateHparams(const MolmoAct2Hparams& h);

// Throws std::runtime_error when a norm tag is out of range for the hparams,
// or returns a different number of action rows than its action_horizon.
void molmoact2ValidateNormTag(
    const MolmoAct2NormTag& t, const MolmoAct2Hparams& h);

// Depth reasoning: throws std::runtime_error when <depth_start>,
// <depth_end> or the code range [depth_code_token, + depth_num_tokens) lie
// outside the lm_head rows (text_vocab_size), since greedy decode could then
// never emit them.
void molmoact2ValidateDepthTokens(const MolmoAct2Hparams& h);

// Sinusoidal timestep embedding, [sin | cos] with frequencies
// exp(-ln(maxPeriod) * i / (dim / 2 - 1)), as SinusoidalTimeEmbedding in the
// reference.
std::vector<float> molmoact2TimeEmbedding(float t, int dim, float maxPeriod);

// Slice the trajectory to the robot's chunk and map it to robot units, as
// predict_action does: rows [firstRow, firstRow + nRows) of the
// trajectoryRows rows, the first tag.action_dim columns, clipped to [-1, 1]
// then scaled by q01/q99. Dims with mask 0 keep the clipped value. Throws
// std::invalid_argument when the rows run past the trajectory.
std::vector<float> molmoact2UnnormalizeActions(
    const float* trajectory, int trajectoryRows, int rowStride, int firstRow,
    int nRows, const MolmoAct2NormTag& tag);

// Pooling windows for one image, row-major over the patch grid. Each row holds
// pool_h * pool_w patch indices into that image's own patches, -1 where the
// window runs past the odd last row or column.
std::vector<int32_t>
molmoact2BuildPoolingIndices(int gridSize, int poolH, int poolW);

// 1 where the token is one of `imageTokenIds`.
std::vector<uint8_t> molmoact2BuildImageTokenMask(
    const int32_t* tokens, int nTokens, const std::vector<int>& imageTokenIds);

// Additive [n_tokens, n_tokens] prefill mask (row = query): causal, except
// that image-token positions see each other both ways.
std::vector<float>
molmoact2BuildPrefillMask(const std::vector<uint8_t>& imageTokenMask);

// Expert cross-attention key mask, as
// MolmoAct2Model._get_encoder_attention_mask in the reference: masked at
// `maskedIds`, and from each span start through its matching span end (to the
// end of the prefix when unmatched).
std::vector<uint8_t> molmoact2BuildCrossMask(
    const int32_t* tokens, int nTokens, bool enabled,
    const std::vector<int>& maskedIds, int spanStart, int spanEnd);

// _resize_depth_reasoning_image: PIL's bilinear resize of an RGB uint8 image
// (row-major height x width x 3) to target x target, bit for bit, antialiased
// when it shrinks. Returns the input unchanged when it is already that size.
std::vector<uint8_t> molmoact2ResizeDepthImage(
    const uint8_t* rgb, int width, int height, int target);

// Per-cell cosine similarity of two RGB uint8 frames over a square grid of
// numCodes cells, as _compute_depth_update_mask computes it: both frames
// resized with molmoact2ResizeDepthImage, then each cell's pixels compared as
// one vector; 1 when either cell is all black. Summed in double where the
// reference sums in float32. Row-major over the grid. Throws
// std::invalid_argument for an empty frame or a numCodes that is not a
// square.
std::vector<double> molmoact2DepthCellSimilarity(
    const uint8_t* current, int currentWidth, int currentHeight,
    const uint8_t* previous, int previousWidth, int previousHeight,
    int numCodes);

// 1 where the similarity is below MOLMOACT2_DEPTH_CHANGE_THRESHOLD: the
// cells adaptive depth decodes again.
std::vector<uint8_t> molmoact2DepthUpdateMask(
    const uint8_t* current, int currentWidth, int currentHeight,
    const uint8_t* previous, int previousWidth, int previousHeight,
    int numCodes);

// The depth codes between the first <depth_start> and the next <depth_end>,
// as _extract_discrete_token_bins in the reference: ids outside
// [codeToken, codeToken + numCodeTokens) are skipped.
std::vector<int32_t> molmoact2DepthBins(
    const std::vector<int32_t>& tokens, int startToken, int endToken,
    int codeToken, int numCodeTokens);

// Scales K and V of the depth positions in place, as
// _apply_depth_gate_to_layer_kv_states: per layer, gate = sigmoid(w . pooled
// + b), pooled the mean V row over the valid non-depth positions (all valid
// positions when there are none). `gateWeights` holds kv_dim weights then
// the bias per layer. Returns the gates.
std::vector<float> molmoact2ApplyDepthGate(
    MolmoAct2PrefillOutput& kv, const std::vector<uint8_t>& depthMask,
    const std::vector<float>& gateWeights);

// The norm tag an embodiment request selects, and the camera limit that goes
// with it.
struct MolmoAct2NormSelection {
  size_t index = 0;
  int num_cameras = 0;
};

// Resolves `request` against the GGUF's norm tags. An empty tag keeps
// `current`; `num_cameras` > 0 overrides the tag's camera count. Throws
// std::invalid_argument for a `cat_id` (MolmoAct2 has no numeric embodiment
// id), an unknown tag, an out-of-range camera count, or a tag that stores no
// camera count when the request gives none.
MolmoAct2NormSelection molmoact2ResolveNormTag(
    const std::vector<MolmoAct2NormTag>& tags, size_t current,
    const VlaEmbodimentRequest& request);

struct MolmoAct2ModelInternal;

class MolmoAct2Model final : public IVlaModel {
public:
  MolmoAct2Model(
      const std::string& ggufPath, bool forceCpu,
      const std::string& backendsDir,
      const std::vector<std::string>& backendOverride = {},
      const VlaEmbodimentRequest& embodiment = {});
  ~MolmoAct2Model() override;

  MolmoAct2Model(const MolmoAct2Model&) = delete;
  MolmoAct2Model& operator=(const MolmoAct2Model&) = delete;

  const VlaHparamsGeneric& hparams() const override { return hparams_; }
  std::string backendName() const override;
  bool hasGpu() const override;

  const MolmoAct2Hparams& molmoHparams() const;
  // GGUF `molmoact2.outtype` ("f32" or "f16").
  std::string weightType() const;

  // Norm tags in the GGUF, and the one infer() and runExpert() use.
  std::vector<std::string> normTags() const;
  MolmoAct2NormTag activeNormTag() const;
  // Selects the norm tag as molmoact2ResolveNormTag does.
  void setEmbodiment(const VlaEmbodimentRequest& request) override;
  std::vector<int32_t> lastDepthBins() const override;
  void clearLastDepthBins() override;
  void setDepthRequest(VlaDepthRequest request) override;

  // Vision tower + connector + text prefill. Throws on invalid input or a
  // compute failure.
  MolmoAct2PrefillOutput prefill(const MolmoAct2PrefillInput& input);

  // Context projection + flow loop + unnormalisation. Throws on invalid input
  // or a compute failure.
  MolmoAct2ExpertOutput runExpert(const MolmoAct2ExpertInput& input);
  // Expert graphs built so far. A call that reuses the cached graph leaves it
  // unchanged, which is how the tests tell a cache hit from a rebuild.
  size_t expertGraphBuilds() const;

  // `images` are processor patch buffers, one per camera, each
  // hparams().image_patch_elems floats in [-1, 1]. hparams().num_cameras is a
  // maximum: 1..num_cameras images are accepted, and the prompt must carry
  // exactly that many image blocks. `langTokens` is the full
  // prompt (see the converter README), which already carries the discretised
  // state, so `state` and `langMask` are not read. `noise` is required,
  // [chunk_size, max_action_dim]. Writes [n_actions, action_dim] unnormalised
  // actions. Depth reasoning follows the last setDepthRequest() (adaptive,
  // no cache, by default), which this call consumes. Returns false on a
  // compute failure and throws
  // std::invalid_argument when the images and the prompt do not fit the model,
  // so the caller sees which input was wrong.
  bool infer(
      const float** images, int nImages, int imgWidth, int imgHeight,
      const float* state, int stateDim, const int32_t* langTokens,
      const bool* langMask, int langLen, const float* noise, float* actionsOut,
      int* nActionsOut, VlaTimingGeneric* timingOut) override;

private:
  VlaHparamsGeneric hparams_{};
  std::unique_ptr<MolmoAct2ModelInternal> impl_;
  // Written by infer() on the worker thread, read from the JS thread.
  mutable std::mutex depth_bins_mutex_;
  std::vector<int32_t> last_depth_bins_;
  // Set and consumed on the worker thread, right before and inside infer().
  VlaDepthRequest depth_request_;
};

} // namespace qvac_lib_infer_vla_ggml
