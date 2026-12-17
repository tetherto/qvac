#pragma once

// The image side of WorldGround3D preprocessing: the aspect-preserving resize,
// centre crop and pad of the source image onto the model canvas, and the same
// affine applied to the camera intrinsics. Mirrors the upstream
// rgb_intrinsics_resize.py, including Pillow's 8-bit BILINEAR resampling, so
// the canvas is byte-identical to the one the checkpoint was evaluated with.

#include <array>
#include <cstdint>
#include <span>
#include <vector>

namespace classification_ggml::worldground3d {

// Source pixels map to canvas pixels as canvas = source * scale + translate.
struct CanvasTransform {
  uint32_t sourceWidth = 0;
  uint32_t sourceHeight = 0;
  uint32_t resizedWidth = 0;
  uint32_t resizedHeight = 0;
  uint32_t canvasWidth = 0;
  uint32_t canvasHeight = 0;
  double scaleX = 0;
  double scaleY = 0;
  double translateX = 0;
  double translateY = 0;
};

// Row-major 3x3 pinhole K in pixels, float32 like the upstream tensors.
using Intrinsics = std::array<float, 9>;

// The box decoder clamps as upstream does: depth scales by
// sqrt(max(fx * fy, MIN_FOCAL_PRODUCT)) (metric_depth_factor), and the
// centre divides by max(f, MIN_FOCAL) (unproject_2d_points). Below them the
// K no longer sets the boxes.
constexpr float MIN_FOCAL_PRODUCT = 1e-12F;
constexpr float MIN_FOCAL = 1e-6F;

// The fit that keeps the aspect ratio and covers the canvas along the
// tighter axis, then the centre crop/pad offsets.
CanvasTransform canvasTransform(
    uint32_t width, uint32_t height, uint32_t canvasWidth,
    uint32_t canvasHeight);

// Pillow's Image.resize(size, Image.BILINEAR) of packed 8-bit RGB: a triangle
// filter widened by the downscale factor, 22-bit fixed-point weights, a
// horizontal then a vertical pass, each rounded to 8 bits. An axis whose size
// does not change is not resampled.
std::vector<uint8_t> resizeBilinearPil(
    std::span<const uint8_t> rgb, uint32_t width, uint32_t height,
    uint32_t outWidth, uint32_t outHeight);

// The canvas for packed RGB of transform.source{Width,Height}: resized,
// centre-cropped and padded with `pad`.
std::vector<uint8_t> makeCanvas(
    std::span<const uint8_t> rgb, const CanvasTransform& transform,
    std::array<uint8_t, 3> pad);

// Checks a caller's K: finite in float32, positive focal lengths, no skew,
// last row [0, 0, 1]. Throws StatusError(InvalidArgument).
Intrinsics checkIntrinsics(std::span<const double> values);

// K for an image without one: focal max(width, height), centred principal
// point. It only carries the canvas transform; the camera head predicts the K
// used for decoding.
Intrinsics placeholderIntrinsics(uint32_t width, uint32_t height);

// K of the canvas: the source K scaled and shifted by the transform.
// Throws StatusError(InvalidArgument) when a value leaves float32's range,
// or a focal length falls below MIN_FOCAL, or their product overflows
// float32 or falls below MIN_FOCAL_PRODUCT.
Intrinsics
canvasIntrinsics(const Intrinsics& source, const CanvasTransform& transform);

} // namespace classification_ggml::worldground3d
