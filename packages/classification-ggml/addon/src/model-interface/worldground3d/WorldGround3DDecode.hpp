#pragma once

// Host-side decoding of the WorldGround3D head outputs into detections:
// the camera head's K, the box coder, query selection and the conversion to
// the public LWH box convention in source-image pixels. Mirrors the upstream
// modeling.py camera decode, geometry/box_coder.py, inference.py and
// predictor.py, in the same float32/float64 precision.

#include <array>
#include <cstdint>
#include <optional>
#include <span>
#include <vector>

#include "WorldGround3DCanvas.hpp"
#include "WorldGround3DConfig.hpp"
#include "WorldGround3DHeadGraph.hpp"

namespace classification_ggml::worldground3d {

// The box coder's output for every query, on the canvas, in the model's own
// conventions: dimensions are width/height/length and the rotation rows come
// from the 6D code.
struct CanvasBoxes {
  std::vector<float> scores;     // [queries], sigmoid of the targetness logit
  std::vector<float> box2d;      // [queries][4], normalized cx, cy, w, h
  std::vector<float> xyxy;       // [queries][4], canvas pixels
  std::vector<float> center;     // [queries][3], camera metres
  std::vector<float> dimensions; // [queries][3], width, height, length
  std::vector<float> rotation;   // [queries][9], row-major
};

struct Detection {
  float score = 0;
  uint32_t queryIndex = 0;
  // Source-image pixels, x1, y1, x2, y2.
  std::array<double, 4> box2d{};
  // False only for a visual prompt whose 3D box is not finite.
  bool hasBox3d = false;
  // Camera frame: x right, y down, z forward, metres.
  std::array<float, 3> center{};
  // Length, width, height along the box's local x, y, z axes.
  std::array<float, 3> dimensions{};
  // Row-major R mapping local box axes to camera axes.
  std::array<double, 9> rotation{};
  // Roll, pitch, yaw of R = Rz(yaw) Ry(pitch) Rx(roll), radians.
  std::array<double, 3> rpy{};
  // Eight [x, y, z] corners in the upstream order.
  std::array<double, 24> corners{};
};

struct Decoded {
  // By descending score for a category or referring query, in prompt order
  // for visual prompts.
  std::vector<Detection> detections;
  // The K the boxes were decoded with, in source-image pixels, row-major.
  std::array<double, 9> intrinsics{};
  // True when the caller's K was used, false when the camera head's was.
  bool intrinsicsProvided = false;
};

struct DecodeOptions {
  // Category and referring queries only: detections below this score are
  // dropped, and at most topK are kept.
  float scoreThreshold = 0;
  uint32_t topK = 0;
};

// The camera head's K for the canvas from its raw [log fx, log fy, cx logit,
// cy logit].
Intrinsics
decodeCamera(const std::array<float, 4>& raw, const HeadConfig& config);

// Gram-Schmidt of the 6D rotation code into a row-major rotation whose rows
// are the two orthonormalized vectors and their cross product: a proper
// rotation for any finite code, parallel vectors included; all NaN when the
// code is not finite.
std::array<float, 9> rotation6dToMatrix(std::span<const float, 6> code);

// ZYX roll, pitch, yaw of a row-major rotation; roll is 0 at gimbal lock.
std::array<double, 3> matrixToRpy(const std::array<double, 9>& rotation);

// The box coder over every query with the canvas K `k`.
CanvasBoxes decodeBoxes(
    const HeadOutput& output, const Intrinsics& k, const HeadConfig& config);

// The detections of one query. `canvasK` is the caller's K mapped onto the
// canvas, or empty to decode with the camera head's K. A query whose score
// or 2D box is not finite is left out, visual prompts included; a camera
// head output that is not finite throws StatusError(InternalError).
Decoded decode(
    const HeadOutput& output, const CanvasTransform& transform,
    const std::optional<Intrinsics>& canvasK, bool visual,
    const DecodeOptions& options, const HeadConfig& config);

} // namespace classification_ggml::worldground3d
