#include "WorldGround3DDecode.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <span>
#include <string>

#include <inference-addon-cpp/Errors.hpp>

namespace classification_ggml::worldground3d {
namespace {

using qvac_errors::StatusError;
using qvac_errors::general_error::InternalError;

constexpr float ROTATION_EPS = 1e-6F;
// Below this ratio of the second rotation vector's residual to its length,
// float cancellation costs more than 1e-5 of orthogonality, and the
// residual is taken in double instead.
constexpr float ROTATION_CONDITIONED = 1e-2F;
// In double, a residual below this fraction of the vector's length is
// rounding noise of exactly parallel inputs, about 1e-16; any larger one,
// such as the 1e-7 of float inputs rounded off parallel, is a direction.
constexpr double ROTATION_PARALLEL = 1e-9;
// A rotation vector with a component above 2^60 is rescaled: the sum of its
// squares stays far below the float limit, about 2^128.
constexpr float ROTATION_SCALE_LIMIT = 0x1p60F;
constexpr float REFERENCE_EPS = 1e-6F;
constexpr float CAMERA_LOG_CLAMP = 10.0F;
constexpr float DEPTH_LOG_CLAMP = 20.0F;
constexpr float DIMENSION_LOG_CLAMP = 10.0F;
constexpr double GIMBAL_EPS = 1e-10;
// The upstream corner order of a unit cube, local x, y, z signs.
constexpr std::array<std::array<double, 3>, 8> CORNER_SIGNS{{
    {1, 1, 1},
    {1, -1, 1},
    {-1, -1, 1},
    {-1, 1, 1},
    {1, 1, -1},
    {1, -1, -1},
    {-1, -1, -1},
    {-1, 1, -1},
}};

float sigmoid(float value) { return 1.0F / (1.0F + std::exp(-value)); }

float inverseSigmoid(float value) {
  const float clamped =
      std::clamp(value, REFERENCE_EPS, static_cast<float>(1.0 - REFERENCE_EPS));
  return std::log(clamped / (1.0F - clamped));
}

float norm3(const float* v) {
  return std::sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
}

float dot3(const float* a, const float* b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

// The component of `second` orthogonal to the unit vector `a`, normalized
// into `b`, computed in double. False when it is double rounding noise, or
// at most `eps` long: the vectors are parallel.
bool orthogonalInDouble(
    const float* a, const float* second, double eps, float* b) {
  // `a` is unit only to float rounding, as large as the residual here.
  const double aNorm = std::hypot(double{a[0]}, double{a[1]}, double{a[2]});
  const std::array<double, 3> unit{a[0] / aNorm, a[1] / aNorm, a[2] / aNorm};
  double along = 0;
  for (int i = 0; i < 3; ++i)
    along += unit[i] * second[i];
  std::array<double, 3> orthogonal{};
  for (int i = 0; i < 3; ++i)
    orthogonal[i] = second[i] - along * unit[i];
  const double norm = std::hypot(orthogonal[0], orthogonal[1], orthogonal[2]);
  const double length =
      std::hypot(double{second[0]}, double{second[1]}, double{second[2]});
  if (norm <= eps || norm <= ROTATION_PARALLEL * length)
    return false;
  for (int i = 0; i < 3; ++i)
    b[i] = static_cast<float>(orthogonal[i] / norm);
  return true;
}

bool allFinite(std::span<const float> values) {
  return std::ranges::all_of(values, [](float v) { return std::isfinite(v); });
}

} // namespace

Intrinsics
decodeCamera(const std::array<float, 4>& raw, const HeadConfig& config) {
  const auto width = static_cast<float>(config.canvasWidth);
  const auto height = static_cast<float>(config.canvasHeight);
  const float base =
      config.focalScale * std::sqrt(width * width + height * height);
  const float fx =
      std::exp(std::clamp(raw[0], -CAMERA_LOG_CLAMP, CAMERA_LOG_CLAMP)) * base;
  const float fy =
      std::exp(std::clamp(raw[1], -CAMERA_LOG_CLAMP, CAMERA_LOG_CLAMP)) * base;
  return {
      fx, 0, sigmoid(raw[2]) * width, 0, fy, sigmoid(raw[3]) * height, 0, 0, 1};
}

std::array<float, 9> rotation6dToMatrix(std::span<const float, 6> code) {
  std::array<float, 9> r{};
  float* a = r.data();
  float* b = r.data() + 3;
  float* c = r.data() + 6;
  // A non-finite code stays non-finite, as in upstream's normalization: the
  // fallbacks below are for short vectors, and a NaN norm would reach them.
  if (!allFinite(code)) {
    r.fill(std::numeric_limits<float>::quiet_NaN());
    return r;
  }
  // The rotation depends only on the vectors' directions. One whose squares
  // would overflow float is scaled down by a power of two, which is exact,
  // and its short-vector threshold with it, so the result is the one the
  // unscaled vector gives. Others are left as they are.
  std::array<float, 6> scaled{};
  std::ranges::copy(code, scaled.begin());
  std::array<double, 2> eps{ROTATION_EPS, ROTATION_EPS};
  for (const size_t vectorIndex : {size_t{0}, size_t{1}}) {
    const auto vector = std::span(scaled).subspan(vectorIndex * 3, 3);
    const float largest =
        std::ranges::max(vector, {}, [](float v) { return std::abs(v); });
    if (std::abs(largest) > ROTATION_SCALE_LIMIT) {
      const int exponent = std::ilogb(largest);
      for (float& v : vector)
        v = std::ldexp(v, -exponent);
      eps[vectorIndex] = std::ldexp(double{ROTATION_EPS}, -exponent);
    }
  }
  const float* first = scaled.data();
  const float* second = scaled.data() + 3;

  const float firstNorm = norm3(first);
  if (firstNorm > eps[0]) {
    for (int i = 0; i < 3; ++i)
      a[i] = first[i] / firstNorm;
  } else {
    a[0] = 1;
  }

  const float along = dot3(a, second);
  std::array<float, 3> orthogonal{};
  for (int i = 0; i < 3; ++i)
    orthogonal[i] = second[i] - along * a[i];
  const float secondNorm = norm3(orthogonal.data());
  if (secondNorm > eps[1] &&
      secondNorm >= ROTATION_CONDITIONED * norm3(second)) {
    // Upstream's float Gram-Schmidt, accurate while the vectors are far
    // from parallel.
    for (int i = 0; i < 3; ++i)
      b[i] = orthogonal[i] / secondNorm;
  } else if (orthogonalInDouble(a, second, eps[1], b)) {
    // Nearly parallel: the float residual is mostly rounding noise and
    // would normalize to an axis that is not orthogonal.
  } else {
    // Parallel vectors: the axis least aligned with the first one.
    int axis = 0;
    for (int i = 1; i < 3; ++i)
      if (std::abs(a[i]) < std::abs(a[axis]))
        axis = i;
    std::array<float, 3> basis{};
    basis[axis] = 1;
    const float alongBasis = dot3(a, basis.data());
    for (int i = 0; i < 3; ++i)
      basis[i] -= alongBasis * a[i];
    const float divisor = std::max(norm3(basis.data()), ROTATION_EPS);
    for (int i = 0; i < 3; ++i)
      b[i] = basis[i] / divisor;
  }

  c[0] = a[1] * b[2] - a[2] * b[1];
  c[1] = a[2] * b[0] - a[0] * b[2];
  c[2] = a[0] * b[1] - a[1] * b[0];
  return r;
}

std::array<double, 3> matrixToRpy(const std::array<double, 9>& r) {
  const double cp = std::hypot(r[0], r[3]);
  const double pitch = std::atan2(-r[6], cp);
  const bool regular = cp > GIMBAL_EPS;
  const double roll = regular ? std::atan2(r[7], r[8]) : 0.0;
  const double yaw = regular ? std::atan2(r[3], r[0]) : std::atan2(-r[1], r[4]);
  return {roll, pitch, yaw};
}

CanvasBoxes decodeBoxes(
    const HeadOutput& output, const Intrinsics& k, const HeadConfig& config) {
  const size_t count = output.queries;
  const auto width = static_cast<float>(config.canvasWidth);
  const auto height = static_cast<float>(config.canvasHeight);
  const std::array<float, 2> size{width, height};
  const std::array<float, 2> scale{
      std::max(width, 1.0F), std::max(height, 1.0F)};
  const float depthFactor =
      std::sqrt(std::max(k[0] * k[4], MIN_FOCAL_PRODUCT)) / config.virtualFocal;
  const float asinhClamp = config.centerOffsetAsinhClamp;

  CanvasBoxes boxes;
  boxes.scores.resize(count);
  boxes.box2d.resize(count * 4);
  boxes.xyxy.resize(count * 4);
  boxes.center.resize(count * 3);
  boxes.dimensions.resize(count * 3);
  boxes.rotation.resize(count * 9);
  for (size_t q = 0; q < count; ++q) {
    const float* reference = output.references.data() + q * 2;
    const float* logits = output.boxLogits.data() + q * 4;
    const float* reg = output.reg3d.data() + q * 12;
    boxes.scores[q] = sigmoid(output.logits[q]);

    float* box = boxes.box2d.data() + q * 4;
    for (int i = 0; i < 2; ++i) {
      box[i] = sigmoid(logits[i] + inverseSigmoid(reference[i]));
      box[2 + i] = sigmoid(logits[2 + i]);
    }
    float* xyxy = boxes.xyxy.data() + q * 4;
    for (int i = 0; i < 2; ++i) {
      const float half = box[2 + i] * 0.5F;
      xyxy[i] = std::clamp(box[i] - half, 0.0F, 1.0F) * size[i];
      xyxy[2 + i] = std::clamp(box[i] + half, 0.0F, 1.0F) * size[i];
    }

    std::array<float, 2> projected{};
    for (int i = 0; i < 2; ++i) {
      const float anchor = std::clamp(reference[i], 0.0F, 1.0F) * scale[i];
      const float offset =
          std::sinh(std::clamp(reg[i], -asinhClamp, asinhClamp)) *
          config.centerOffsetAsinhScale;
      projected[i] = anchor + offset * scale[i];
    }
    const float depth = std::exp(
                            std::clamp(
                                reg[2] / config.depthScale,
                                -DEPTH_LOG_CLAMP,
                                DEPTH_LOG_CLAMP)) *
                        depthFactor;
    float* center = boxes.center.data() + q * 3;
    center[0] = (projected[0] - k[2]) / std::max(k[0], MIN_FOCAL) * depth;
    center[1] = (projected[1] - k[5]) / std::max(k[4], MIN_FOCAL) * depth;
    center[2] = depth;
    for (int i = 0; i < 3; ++i)
      boxes.dimensions[q * 3 + i] = std::exp(
          std::clamp(
              reg[3 + i] / config.dimScale,
              -DIMENSION_LOG_CLAMP,
              DIMENSION_LOG_CLAMP));
    std::ranges::copy(
        rotation6dToMatrix(std::span<const float, 6>(reg + 6, 6)),
        boxes.rotation.begin() + static_cast<ptrdiff_t>(q * 9));
  }
  return boxes;
}

Decoded decode(
    const HeadOutput& output, const CanvasTransform& transform,
    const std::optional<Intrinsics>& canvasK, bool visual,
    const DecodeOptions& options, const HeadConfig& config) {
  // The camera decode clamps and squashes its inputs, which would turn an
  // infinite output finite: check them before it.
  if (!canvasK && !allFinite(output.camera))
    throw StatusError(
        InternalError,
        std::string(MODEL_NAME) + " camera head output is not finite");
  const Intrinsics k = canvasK ? *canvasK : decodeCamera(output.camera, config);
  if (!allFinite(k))
    throw StatusError(
        InternalError,
        std::string(MODEL_NAME) + " camera head output is not finite");
  const CanvasBoxes boxes = decodeBoxes(output, k, config);

  std::vector<uint32_t> order;
  for (uint32_t q = 0; q < output.queries; ++q)
    if (std::isfinite(boxes.scores[q]))
      order.push_back(q);
  if (!visual) {
    std::ranges::stable_sort(order, [&](uint32_t a, uint32_t b) {
      return boxes.scores[a] > boxes.scores[b];
    });
    if (order.size() > options.topK)
      order.resize(options.topK);
  }

  Decoded decoded;
  decoded.intrinsicsProvided = canvasK.has_value();
  for (const uint32_t q : order) {
    Detection detection;
    detection.score = boxes.scores[q];
    detection.queryIndex = q;
    if (!visual && detection.score < options.scoreThreshold)
      continue;
    const float* xyxy = boxes.xyxy.data() + static_cast<size_t>(q) * 4;
    for (int i = 0; i < 4; ++i)
      detection.box2d[i] =
          i % 2 ? (xyxy[i] - transform.translateY) / transform.scaleY
                : (xyxy[i] - transform.translateX) / transform.scaleX;
    // Like a score that is not finite, a 2D box that is not finite drops
    // the query, visual prompts included.
    if (!std::ranges::all_of(
            detection.box2d, [](double v) { return std::isfinite(v); }))
      continue;

    // The model's local axes are width, height, length; the public boxes
    // use length, width, height: dimensions (l, w, h) and the rotation
    // columns (x, z, -y).
    const float* whl = boxes.dimensions.data() + static_cast<size_t>(q) * 3;
    const float* r = boxes.rotation.data() + static_cast<size_t>(q) * 9;
    const float* center = boxes.center.data() + static_cast<size_t>(q) * 3;
    detection.dimensions = {whl[2], whl[0], whl[1]};
    for (int row = 0; row < 3; ++row) {
      detection.rotation[row * 3 + 0] = r[row * 3 + 0];
      detection.rotation[row * 3 + 1] = r[row * 3 + 2];
      detection.rotation[row * 3 + 2] = -static_cast<double>(r[row * 3 + 1]);
    }
    std::copy_n(center, 3, detection.center.begin());
    detection.hasBox3d = allFinite(detection.dimensions) &&
                         allFinite(detection.center) &&
                         allFinite(std::span<const float>(r, 9)) &&
                         std::ranges::all_of(detection.dimensions, [](float v) {
                           return v > 0;
                         });
    if (!detection.hasBox3d) {
      if (!visual)
        continue;
      detection.center = {};
      detection.dimensions = {};
      detection.rotation = {};
    } else {
      detection.rpy = matrixToRpy(detection.rotation);
      for (size_t corner = 0; corner < CORNER_SIGNS.size(); ++corner) {
        std::array<double, 3> local{};
        for (int i = 0; i < 3; ++i)
          local[i] = CORNER_SIGNS[corner][i] * detection.dimensions[i] / 2;
        for (int row = 0; row < 3; ++row)
          detection.corners[corner * 3 + row] =
              local[0] * detection.rotation[row * 3 + 0] +
              local[1] * detection.rotation[row * 3 + 1] +
              local[2] * detection.rotation[row * 3 + 2] + center[row];
      }
    }
    decoded.detections.push_back(detection);
  }

  // Source K = inverse(canvas affine) * canvas K.
  const double sx = transform.scaleX;
  const double sy = transform.scaleY;
  const std::array<double, 9> canvasToSource{
      1.0 / sx,
      0,
      -transform.translateX / sx,
      0,
      1.0 / sy,
      -transform.translateY / sy,
      0,
      0,
      1};
  for (int row = 0; row < 3; ++row)
    for (int column = 0; column < 3; ++column) {
      double sum = 0;
      for (int i = 0; i < 3; ++i)
        sum += canvasToSource[row * 3 + i] *
               static_cast<double>(k[i * 3 + column]);
      decoded.intrinsics[row * 3 + column] = sum;
    }
  return decoded;
}

} // namespace classification_ggml::worldground3d
