#pragma once

// The WorldGround3D detector head on ggml: the fusion of the selected Qwen
// layer inputs into one memory, the query builder, the DETR decoder and the
// detection and camera heads. Mirrors the upstream direct_detector.py,
// detr_queries.py, detection_head.py and the camera context of modeling.py.
// Box decoding is host-side, in WorldGround3DDecode.

#include <array>
#include <cstdint>
#include <memory>
#include <span>
#include <vector>

#include <ggml-backend.h>

#include "WorldGround3DConfig.hpp"
#include "model-interface/ModelFootprint.hpp"

namespace classification_ggml::worldground3d {

class HeadWeights;

struct HeadInput {
  // The selected layer inputs per token, concatenated in fusion order:
  // [tokens][layerInpIds.size() * hiddenSize].
  std::span<const float> hidden;
  uint32_t tokens = 0;
  // The image tokens: config.imageTokens of them from here, row-major over
  // the canvas token grid.
  uint32_t imageStart = 0;
  // Visual prompts: one canvas-normalized [x, y] anchor per query. Empty for
  // a category or referring query, which uses the learned queries.
  std::span<const float> anchors;
};

struct HeadOutput {
  uint32_t queries = 0;
  // [queries][2]: the normalized point each query regresses from.
  std::vector<float> references;
  // [queries]: targetness logits.
  std::vector<float> logits;
  // [queries][4]: the box head's raw output, before the reference residual.
  std::vector<float> boxLogits;
  // [queries][12]: centre offset, log depth, log dimensions, 6D rotation.
  std::vector<float> reg3d;
  // [log fx, log fy, cx logit, cy logit] of the canvas camera.
  std::array<float, 4> camera{};

  // Filled only when run() is asked for them, for parity checks.
  std::vector<float> fusedMemory;    // [tokens][width]
  std::vector<float> initialQueries; // [queries][width]
  std::vector<float> states;         // [queries][width], the decoder output
};

// DETR sine/cosine 2D encoding of the canvas token grid, row-major:
// [gridHeight * gridWidth][width], (y features, x features) per token.
std::vector<float>
memoryPositionEncoding(uint32_t gridWidth, uint32_t gridHeight, uint32_t width);

// Fourier encoding of normalized 2D points, per point [x, sin(x * 2^k * pi),
// cos(x * 2^k * pi), then the same for y], k < frequencies, after clamping to
// [0, 1]: [points][2 * (2 * frequencies + 1)].
std::vector<float>
fourierEncode(std::span<const float> points, uint32_t frequencies);

class HeadGraph {
public:
  // `device` holds the weights; `cpu` is the scheduler's fallback.
  HeadGraph(
      const HeadWeights& weights, const HeadConfig& config,
      ggml_backend_t device, ggml_backend_t cpu);
  ~HeadGraph();
  HeadGraph(const HeadGraph&) = delete;
  HeadGraph& operator=(const HeadGraph&) = delete;

  // Builds and computes the graph for one query. Throws
  // StatusError(InvalidArgument) for inputs that do not fit the head.
  HeadOutput run(const HeadInput& input, bool intermediates = false);

  // The scheduler's compute buffers, which keep the size of the largest
  // graph run so far, and the CPU workspace.
  [[nodiscard]] BufferFootprint allocatedBuffers() const;

  // The buffers a HeadGraph on `device` reaches once it has run a category
  // query and a visual query of maxVisualPrompts prompts over `tokens`
  // tokens, the largest graphs it builds for that many, without allocating
  // them. `weights` may be measure-only. weightBytes is left 0.
  // Host memory of the ggml context each run builds its graph in.
  static uint64_t graphMetadataBytes();

  static BufferFootprint measure(
      const HeadWeights& weights, const HeadConfig& config,
      ggml_backend_t device, ggml_backend_t cpu, uint32_t tokens);

private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

} // namespace classification_ggml::worldground3d
