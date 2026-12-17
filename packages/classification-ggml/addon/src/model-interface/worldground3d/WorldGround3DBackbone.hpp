#pragma once

#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include <ggml-backend.h>

#include "WorldGround3DConfig.hpp"

struct llama_model;
struct llama_context;
struct mtmd_context;
struct mtmd_input_chunks;

namespace classification_ggml::worldground3d {

// Tokens the backbone context holds: the 1024 image tokens, the prompt
// template and a query or up to 100 visual prompts.
inline constexpr uint32_t CONTEXT_TOKENS = 4096;
// Tokens one llama_decode call takes; the image chunk goes in one call, so
// its rows are contiguous in the layer_inp outputs.
inline constexpr uint32_t BATCH_TOKENS = 2048;
inline constexpr uint32_t MICRO_BATCH_TOKENS = 512;

// mtmd_input_chunks with its deleter.
struct ChunksDeleter {
  void operator()(mtmd_input_chunks* chunks) const;
};
using Chunks = std::unique_ptr<mtmd_input_chunks, ChunksDeleter>;

// True once the job a call runs for is cancelled. Polled between stages and
// by the text model's graph compute; never throws.
using CancelCheck = std::function<bool()>;

// Thrown when a call stops for a cancel. The message is the one the job
// scheduler uses for a job cancelled before it starts.
[[noreturn]] void throwCancelled();

// One prompt: its mtmd chunks and the canvas its image chunk holds.
struct Prompt {
  Chunks chunks;
  std::vector<uint8_t> canvas;
};

// The selected decoder-layer inputs of every prompt token.
struct BackboneOutput {
  // [tokens][layerInpIds.size() * hiddenSize], layers in fusion order.
  std::vector<float> hidden;
  uint32_t tokens = 0;
  // The image tokens: config.imageTokens of them from here.
  uint32_t imageStart = 0;
  // True when the text up to and including the image came from the
  // previous prompt's snapshot instead of being encoded again.
  bool reusedImage = false;
};

// Buffers of one part of the backbone. Device fields are 0 on a CPU load,
// whose buffers are all host memory.
struct BackboneBuffers {
  uint64_t deviceWeightBytes = 0;
  uint64_t deviceContextBytes = 0;
  uint64_t deviceComputeBytes = 0;
  uint64_t hostWeightBytes = 0;
  uint64_t hostContextBytes = 0;
  uint64_t hostComputeBytes = 0;

  bool operator==(const BackboneBuffers&) const = default;
};

// Memory of the backbone, measured from the text and mmproj metadata with the
// parameters Backbone loads them with.
struct BackboneFootprint {
  // The text model, its context (KV cache and recurrent state) and its
  // compute buffers once the layer inputs are enabled: what
  // common_memory_breakdown_rows reports for the loaded context after a run.
  BackboneBuffers text;
  // The projector's weights and the encoder's compute buffers at the canvas
  // size; no context.
  BackboneBuffers vision;
  // llama's host output buffer once the layer inputs are enabled: their rows
  // for one batch and one row of logits.
  uint64_t outputBytes = 0;
  // The image embeddings mtmd keeps after an encode.
  uint64_t visionOutputBytes = 0;
  // Tokens every prompt has before its image tokens.
  uint32_t tokensBeforeImage = 0;
};

// The Qwen3.5 text model with the decoder-layer inputs the head reads
// enabled, and the vision projector that feeds it. Runs on `device`, the
// device the head was placed on; the CPU runs everything on the CPU.
class Backbone {
public:
  Backbone(
      const std::string& textPath, const std::string& mmprojPath,
      const HeadConfig& config, ggml_backend_dev_t device, int threads);
  ~Backbone();
  Backbone(const Backbone&) = delete;
  Backbone& operator=(const Backbone&) = delete;

  [[nodiscard]] llama_model* model() const;
  [[nodiscard]] llama_context* context() const;
  [[nodiscard]] mtmd_context* vision() const;

  // The prompt around one canvas image, as mtmd chunks: the text before the
  // image, the image, and the text after it with `promptText` in it. The
  // canvas is packed RGB of the head's canvas size.
  [[nodiscard]] Prompt
  tokenize(std::vector<uint8_t> canvas, const std::string& promptText) const;

  // Runs the prompt from position 0 and returns the layer inputs the head
  // reads. The text before the query only depends on the canvas, so after
  // each prompt the context state and layer inputs up to the end of the
  // image are kept; a prompt with the same canvas restores them and only
  // decodes its query. Throws StatusError(InvalidArgument) for a prompt
  // longer than the context, and calls throwCancelled() once `cancelled`
  // returns true; a cancel keeps a prefix only when it was already complete.
  [[nodiscard]] BackboneOutput
  run(const Prompt& prompt, const CancelCheck& cancelled = {});

  // The text model, context and compute buffers of `context`, a context on
  // `device`, from common_memory_breakdown_rows.
  static BackboneBuffers
  textBuffers(const llama_context* context, ggml_backend_dev_t device);

  // Measures what the constructor with these arguments allocates and what
  // run() adds, without reading weight data or allocating a buffer. Throws
  // StatusError(InvalidArgument) for a file that cannot be read.
  static BackboneFootprint measure(
      const std::string& textPath, const std::string& mmprojPath,
      const HeadConfig& config, ggml_backend_dev_t device, int threads);

  // Drops the kept image prefix; the next prompt encodes its image again.
  void forgetImage();

  // Host bytes the kept image prefix holds; 0 when none is kept.
  [[nodiscard]] size_t keptImageBytes() const;
  // The most keptImageBytes() reaches: the canvas, the text before the image
  // and the layer inputs up to its end, and a context snapshot, bounded by
  // the whole context memory.
  static uint64_t
  keptImageBound(const HeadConfig& config, const BackboneFootprint& footprint);

private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

} // namespace classification_ggml::worldground3d
