#include "WorldGround3DCanvas.hpp"

#include <algorithm>
#include <cmath>
#include <cstring>

#include <inference-addon-cpp/Errors.hpp>

#include "WorldGround3DConfig.hpp"

namespace classification_ggml::worldground3d {
namespace {

using qvac_errors::StatusError;
using qvac_errors::general_error::InvalidArgument;

constexpr size_t RGB = 3;
// Pillow Resample.c: 32 bits minus 8 for the pixel and 2 for the sign and
// the overflow headroom.
constexpr int PRECISION_BITS = 32 - 8 - 2;

[[noreturn]] void fail(const std::string& detail) {
  throw StatusError(InvalidArgument, std::string(MODEL_NAME) + " " + detail);
}

// Python's math.ceil(value - 0.5), the rounding of the upstream transform.
uint32_t roundHalfUp(double value) {
  return static_cast<uint32_t>(std::max(1.0, std::ceil(value - 0.5)));
}

// One output pixel of a resampling pass: the first source pixel and the
// fixed-point weights of the ones that follow.
struct Taps {
  int first = 0;
  std::vector<int32_t> weights;
};

// Pillow precompute_coeffs + normalize_coeffs_8bpc for the bilinear filter
// over a whole axis.
std::vector<Taps> bilinearTaps(int inSize, int outSize) {
  const double scale = static_cast<double>(inSize) / outSize;
  const double filterScale = std::max(scale, 1.0);
  const double support = 1.0 * filterScale;
  const double inverse = 1.0 / filterScale;
  std::vector<Taps> taps(outSize);
  std::vector<double> weights;
  for (int out = 0; out < outSize; ++out) {
    const double center = (out + 0.5) * scale;
    int first = static_cast<int>(center - support + 0.5);
    first = std::max(first, 0);
    int last = static_cast<int>(center + support + 0.5);
    last = std::min(last, inSize);
    weights.clear();
    double sum = 0;
    for (int x = first; x < last; ++x) {
      const double distance = std::abs((x - center + 0.5) * inverse);
      const double weight = distance < 1.0 ? 1.0 - distance : 0.0;
      weights.push_back(weight);
      sum += weight;
    }
    taps[out].first = first;
    for (double weight : weights) {
      const double normalized = sum != 0.0 ? weight / sum : weight;
      const double fixed = normalized * (1 << PRECISION_BITS);
      taps[out].weights.push_back(
          static_cast<int32_t>(fixed < 0 ? fixed - 0.5 : fixed + 0.5));
    }
  }
  return taps;
}

uint8_t clip8(int32_t value) {
  return static_cast<uint8_t>(std::clamp(value >> PRECISION_BITS, 0, 255));
}

std::vector<uint8_t> resampleHorizontal(
    std::span<const uint8_t> rgb, uint32_t width, uint32_t height,
    uint32_t outWidth) {
  const auto taps =
      bilinearTaps(static_cast<int>(width), static_cast<int>(outWidth));
  std::vector<uint8_t> out(static_cast<size_t>(outWidth) * height * RGB);
  for (size_t y = 0; y < height; ++y) {
    const uint8_t* row = rgb.data() + y * width * RGB;
    uint8_t* target = out.data() + y * outWidth * RGB;
    for (size_t x = 0; x < outWidth; ++x) {
      const Taps& tap = taps[x];
      for (size_t c = 0; c < RGB; ++c) {
        int32_t sum = 1 << (PRECISION_BITS - 1);
        for (size_t k = 0; k < tap.weights.size(); ++k)
          sum += row[(tap.first + k) * RGB + c] * tap.weights[k];
        target[x * RGB + c] = clip8(sum);
      }
    }
  }
  return out;
}

std::vector<uint8_t> resampleVertical(
    std::span<const uint8_t> rgb, uint32_t width, uint32_t height,
    uint32_t outHeight) {
  const auto taps =
      bilinearTaps(static_cast<int>(height), static_cast<int>(outHeight));
  const size_t stride = static_cast<size_t>(width) * RGB;
  std::vector<uint8_t> out(stride * outHeight);
  for (size_t y = 0; y < outHeight; ++y) {
    const Taps& tap = taps[y];
    for (size_t i = 0; i < stride; ++i) {
      int32_t sum = 1 << (PRECISION_BITS - 1);
      for (size_t k = 0; k < tap.weights.size(); ++k)
        sum += rgb[(tap.first + k) * stride + i] * tap.weights[k];
      out[y * stride + i] = clip8(sum);
    }
  }
  return out;
}

} // namespace

CanvasTransform canvasTransform(
    uint32_t width, uint32_t height, uint32_t canvasWidth,
    uint32_t canvasHeight) {
  if (width == 0 || height == 0 || canvasWidth == 0 || canvasHeight == 0)
    fail("image dimensions must be positive");
  CanvasTransform transform;
  transform.sourceWidth = width;
  transform.sourceHeight = height;
  transform.canvasWidth = canvasWidth;
  transform.canvasHeight = canvasHeight;
  const double canvasRatio = static_cast<double>(canvasWidth) / canvasHeight;
  const double inputRatio = static_cast<double>(width) / height;
  const double fit = canvasRatio > inputRatio
                         ? static_cast<double>(canvasHeight) / height
                         : static_cast<double>(canvasWidth) / width;
  transform.resizedWidth = roundHalfUp(width * fit);
  transform.resizedHeight = roundHalfUp(height * fit);
  const auto offset = [](uint32_t resized, uint32_t canvas) {
    const int64_t crop =
        resized > canvas ? (static_cast<int64_t>(resized) - canvas) / 2 : 0;
    const int64_t pad = (canvas - std::min(resized, canvas)) / 2;
    return static_cast<double>(pad - crop);
  };
  transform.scaleX = static_cast<double>(transform.resizedWidth) / width;
  transform.scaleY = static_cast<double>(transform.resizedHeight) / height;
  transform.translateX = offset(transform.resizedWidth, canvasWidth);
  transform.translateY = offset(transform.resizedHeight, canvasHeight);
  return transform;
}

std::vector<uint8_t> resizeBilinearPil(
    std::span<const uint8_t> rgb, uint32_t width, uint32_t height,
    uint32_t outWidth, uint32_t outHeight) {
  if (rgb.size() != static_cast<size_t>(width) * height * RGB || !outWidth ||
      !outHeight)
    fail("resize got a buffer that does not match its size");
  std::vector<uint8_t> out(rgb.begin(), rgb.end());
  if (outWidth != width)
    out = resampleHorizontal(out, width, height, outWidth);
  if (outHeight != height)
    out = resampleVertical(out, outWidth, height, outHeight);
  return out;
}

std::vector<uint8_t> makeCanvas(
    std::span<const uint8_t> rgb, const CanvasTransform& transform,
    std::array<uint8_t, 3> pad) {
  const auto resized = resizeBilinearPil(
      rgb,
      transform.sourceWidth,
      transform.sourceHeight,
      transform.resizedWidth,
      transform.resizedHeight);
  const uint32_t cropWidth =
      std::min(transform.resizedWidth, transform.canvasWidth);
  const uint32_t cropHeight =
      std::min(transform.resizedHeight, transform.canvasHeight);
  const uint32_t cropLeft = (transform.resizedWidth - cropWidth) / 2;
  const uint32_t cropTop = (transform.resizedHeight - cropHeight) / 2;
  const uint32_t padLeft = (transform.canvasWidth - cropWidth) / 2;
  const uint32_t padTop = (transform.canvasHeight - cropHeight) / 2;

  std::vector<uint8_t> canvas(
      static_cast<size_t>(transform.canvasWidth) * transform.canvasHeight *
      RGB);
  for (size_t i = 0; i < canvas.size(); i += RGB)
    std::memcpy(canvas.data() + i, pad.data(), RGB);
  for (size_t y = 0; y < cropHeight; ++y)
    std::memcpy(
        canvas.data() + ((padTop + y) * transform.canvasWidth + padLeft) * RGB,
        resized.data() +
            ((cropTop + y) * transform.resizedWidth + cropLeft) * RGB,
        static_cast<size_t>(cropWidth) * RGB);
  return canvas;
}

Intrinsics checkIntrinsics(std::span<const double> values) {
  if (values.size() != 9 ||
      !std::ranges::all_of(values, [](double v) { return std::isfinite(v); }))
    fail("intrinsics must be a finite 3x3 matrix");
  // The structure is checked on the given doubles: the float cast would
  // round a value next to 0 or 1 onto it.
  if (values[6] != 0 || values[7] != 0 || values[8] != 1)
    fail("intrinsics must be a pinhole K with last row [0, 0, 1]");
  // The boxes are decoded from fx, fy, cx and cy alone, as upstream does.
  if (values[1] != 0 || values[3] != 0)
    fail("intrinsics must have no skew: K[0][1] and K[1][0] must be 0");
  Intrinsics matrix{};
  std::ranges::transform(
      values, matrix.begin(), [](double v) { return static_cast<float>(v); });
  // The model runs in float32, as upstream does: a value past its range
  // would become infinite there.
  if (!std::ranges::all_of(matrix, [](float v) { return std::isfinite(v); }))
    fail("intrinsics must be finite in float32");
  if (!(matrix[0] > 0) || !(matrix[4] > 0))
    fail("intrinsics focal lengths must be positive");
  return matrix;
}

Intrinsics placeholderIntrinsics(uint32_t width, uint32_t height) {
  const auto focal = static_cast<float>(std::max(width, height));
  return {focal, 0, width / 2.0F, 0, focal, height / 2.0F, 0, 0, 1};
}

Intrinsics
canvasIntrinsics(const Intrinsics& source, const CanvasTransform& transform) {
  // diag(sx, sy, 1) @ K in float32, then the shift, as the torch code does.
  const auto scaleX = static_cast<float>(transform.scaleX);
  const auto scaleY = static_cast<float>(transform.scaleY);
  Intrinsics canvas = source;
  for (size_t column = 0; column < 3; ++column) {
    canvas[column] = scaleX * source[column];
    canvas[3 + column] = scaleY * source[3 + column];
  }
  canvas[2] += static_cast<float>(transform.translateX);
  canvas[5] += static_cast<float>(transform.translateY);
  if (!std::ranges::all_of(canvas, [](float v) { return std::isfinite(v); }))
    fail("intrinsics are too large for the canvas");
  // The box decoder scales depth by sqrt(fx * fy) in float32: a product past
  // float32's range would drop every box. A focal length below MIN_FOCAL, or
  // a product below MIN_FOCAL_PRODUCT, would be clamped, so the boxes would
  // not follow this K.
  const float focalProduct = canvas[0] * canvas[4];
  if (!(canvas[0] >= MIN_FOCAL) || !(canvas[4] >= MIN_FOCAL) ||
      !std::isfinite(focalProduct) || focalProduct < MIN_FOCAL_PRODUCT)
    fail("intrinsics focal lengths are out of range");
  return canvas;
}

} // namespace classification_ggml::worldground3d
