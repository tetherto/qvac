#include "RtmDetMasks.hpp"

#include <algorithm>
#include <cmath>
#include <span>
#include <utility>

#include <inference-addon-cpp/Errors.hpp>

namespace classification_ggml::rtmdet {
namespace {

using qvac_errors::StatusError;
using qvac_errors::general_error::InternalError;
using qvac_errors::general_error::InvalidArgument;

constexpr size_t MAX_CANDIDATES = 1000;
constexpr float NMS_IOU = 0.6F;
constexpr int MASK_AREA = MASK_SIDE * MASK_SIDE;

struct Candidate {
  float logit;
  uint32_t classId;
  size_t level;
  size_t anchor;
};

bool higherScore(const Candidate& lhs, const Candidate& rhs) {
  if (lhs.logit != rhs.logit)
    return lhs.logit > rhs.logit;
  if (lhs.level != rhs.level)
    return lhs.level < rhs.level;
  if (lhs.anchor != rhs.anchor)
    return lhs.anchor < rhs.anchor;
  return lhs.classId < rhs.classId;
}

float overlap(const std::array<float, 4>& a, const std::array<float, 4>& b) {
  const float width =
      std::max(0.F, std::min(a[2], b[2]) - std::max(a[0], b[0]));
  const float height =
      std::max(0.F, std::min(a[3], b[3]) - std::max(a[1], b[1]));
  const float intersection = width * height;
  return intersection / ((a[2] - a[0]) * (a[3] - a[1]) +
                         (b[2] - b[0]) * (b[3] - b[1]) - intersection);
}

struct Tap {
  size_t low;
  size_t high;
  float weight;
};

std::vector<Tap> axis(size_t from, size_t to, size_t kept) {
  std::vector<Tap> taps;
  taps.reserve(kept);
  const double scale = static_cast<double>(from) / static_cast<double>(to);
  for (size_t i = 0; i < kept; ++i) {
    const double position = std::clamp(
        (static_cast<double>(i) + 0.5) * scale - 0.5,
        0.0,
        static_cast<double>(from - 1));
    const auto low = static_cast<size_t>(position);
    taps.push_back(
        {low, std::min(low + 1, from - 1), static_cast<float>(position - low)});
  }
  return taps;
}

float sample(
    std::span<const float> data, size_t width, const Tap& x, const Tap& y) {
  return std::lerp(
      std::lerp(
          data[y.low * width + x.low], data[y.low * width + x.high], x.weight),
      std::lerp(
          data[y.high * width + x.low],
          data[y.high * width + x.high],
          x.weight),
      y.weight);
}

bool decodeMask(
    std::span<const float> features,
    const std::array<float, KERNEL_PARAMS>& kernel, int stride, float x,
    float y, std::span<float> logits) {
  constexpr int first = MASK_CHANNELS + 2;
  constexpr int second = MASK_CHANNELS;
  constexpr int offsets = (first + second + 1) * MASK_CHANNELS;
  for (int row = 0; row < MASK_SIDE; ++row) {
    for (int col = 0; col < MASK_SIDE; ++col) {
      const auto pixel = static_cast<size_t>(row * MASK_SIDE + col);
      const auto divisor = static_cast<float>(stride * STRIDES.front());
      const float dx =
          (x - static_cast<float>(col * STRIDES.front())) / divisor;
      const float dy =
          (y - static_cast<float>(row * STRIDES.front())) / divisor;
      std::array<float, MASK_CHANNELS> activated{};
      for (size_t i = 0; i < activated.size(); ++i) {
        float sum = kernel[offsets + i] + kernel[i * first] * dx +
                    kernel[i * first + 1] * dy;
        for (size_t j = 0; j < activated.size(); ++j)
          sum += kernel[i * first + j + 2] * features[j * MASK_AREA + pixel];
        activated[i] = std::max(0.F, sum);
      }
      float logit = kernel.back();
      for (size_t i = 0; i < activated.size(); ++i) {
        float sum = kernel[offsets + MASK_CHANNELS + i];
        for (size_t j = 0; j < activated.size(); ++j)
          sum += kernel[first * MASK_CHANNELS + i * second + j] * activated[j];
        logit +=
            kernel[(first + second) * MASK_CHANNELS + i] * std::max(0.F, sum);
      }
      if (!std::isfinite(logit))
        return false;
      logits[pixel] = logit;
    }
  }
  return true;
}

} // namespace

ImageGeometry inputGeometry(uint32_t width, uint32_t height) {
  if (!width || !height || width > MAX_SIDE || height > MAX_SIDE ||
      static_cast<uint64_t>(width) * height > MAX_PIXELS)
    throw StatusError(
        InvalidArgument,
        "RTMDet-Ins-m image dimensions exceed the supported limits");
  const auto side = std::max(width, height);
  const auto scale = [&](uint32_t length) {
    return std::max(1U, (length * IMAGE_SIZE + side / 2) / side);
  };
  return {width, height, scale(width), scale(height)};
}

size_t packedMaskBytes(const ImageGeometry& image) {
  const auto pixels = static_cast<size_t>(image.width) * image.height;
  return (pixels + 7) / 8;
}

size_t maskWorkspaceBytes(const ImageGeometry& image) {
  return (STRIDES.size() + 1) * MAX_CANDIDATES * sizeof(Candidate) +
         (IMAGE_SIZE + image.width + image.height) * sizeof(Tap) +
         (MASK_AREA + IMAGE_SIZE * IMAGE_SIZE + 2 * image.width) *
             sizeof(float);
}

SegmentationOutput decode(
    const GraphOutput& graph, const ImageGeometry& image, float scoreThreshold,
    uint32_t maxInstances) {
  if (!(scoreThreshold > 0.F && scoreThreshold < 1.F) || !maxInstances ||
      maxInstances > MAX_INSTANCES)
    throw StatusError(
        InvalidArgument, "Invalid RTMDet-Ins-m inference options");
  if (graph.maskFeatures.size() != MASK_CHANNELS * MASK_AREA ||
      !std::all_of(
          graph.maskFeatures.begin(),
          graph.maskFeatures.end(),
          [](float value) { return std::isfinite(value); }))
    throw StatusError(
        InternalError, "Invalid RTMDet-Ins-m mask feature tensor");
  const float threshold = std::log(scoreThreshold / (1.F - scoreThreshold));
  std::vector<Candidate> candidates;
  candidates.reserve(STRIDES.size() * MAX_CANDIDATES);
  std::vector<Candidate> top;
  top.reserve(MAX_CANDIDATES);
  for (size_t level = 0; level < STRIDES.size(); ++level) {
    const auto& head = graph.levels[level];
    const auto side = static_cast<size_t>(IMAGE_SIZE / STRIDES[level]);
    const auto cells = side * side;
    if (head.classes.size() != CLASS_COUNT * cells ||
        head.distances.size() != 4 * cells ||
        head.kernels.size() != KERNEL_PARAMS * cells)
      throw StatusError(
          InternalError, "Invalid RTMDet-Ins-m detection tensor shape");
    top.clear();
    for (uint32_t classId = 0; classId < CLASS_COUNT; ++classId) {
      for (size_t anchor = 0; anchor < cells; ++anchor) {
        const auto logit = head.classes[classId * cells + anchor];
        if (!(logit > threshold) || !std::isfinite(logit))
          continue;
        const Candidate candidate{logit, classId, level, anchor};
        if (top.size() == MAX_CANDIDATES) {
          if (!higherScore(candidate, top.front()))
            continue;
          std::pop_heap(top.begin(), top.end(), higherScore);
          top.pop_back();
        }
        top.push_back(candidate);
        std::push_heap(top.begin(), top.end(), higherScore);
      }
    }
    candidates.insert(candidates.end(), top.begin(), top.end());
  }

  SegmentationOutput result{image.width, image.height, {}};
  if (candidates.empty())
    return result;
  result.instances.reserve(maxInstances);
  std::sort(candidates.begin(), candidates.end(), higherScore);
  const auto scaleX =
      static_cast<float>(image.width) / static_cast<float>(image.resizedWidth);
  const auto scaleY = static_cast<float>(image.height) /
                      static_cast<float>(image.resizedHeight);
  const auto maskTaps = axis(MASK_SIDE, IMAGE_SIZE, IMAGE_SIZE);
  const auto xTaps = axis(
      IMAGE_SIZE,
      static_cast<size_t>(std::ceil(IMAGE_SIZE * scaleX)),
      image.width);
  const auto yTaps = axis(
      IMAGE_SIZE,
      static_cast<size_t>(std::ceil(IMAGE_SIZE * scaleY)),
      image.height);
  const auto columns = xTaps.back().high + 1;
  const auto rows = yTaps.back().high + 1;
  std::vector<float> logits(MASK_AREA);
  std::vector<float> enlarged(columns * rows);
  std::array<std::vector<float>, 2> horizontal{
      std::vector<float>(image.width), std::vector<float>(image.width)};
  for (const auto& candidate : candidates) {
    const int stride = STRIDES[candidate.level];
    const auto side = static_cast<size_t>(IMAGE_SIZE / stride);
    const auto cells = side * side;
    const auto x = static_cast<float>(
        candidate.anchor % side * static_cast<size_t>(stride));
    const auto y = static_cast<float>(
        candidate.anchor / side * static_cast<size_t>(stride));
    const auto& head = graph.levels[candidate.level];
    std::array<float, 4> box{x, y, x, y};
    for (size_t i = 0; i < box.size(); ++i)
      box[i] +=
          (i < 2 ? -1.F : 1.F) * head.distances[i * cells + candidate.anchor];
    if (!std::ranges::all_of(
            box, [](float value) { return std::isfinite(value); }))
      continue;
    for (auto& coordinate : box)
      coordinate = std::clamp(coordinate, 0.F, static_cast<float>(IMAGE_SIZE));
    if (!(box[2] > box[0] && box[3] > box[1]) ||
        box[0] >= static_cast<float>(image.resizedWidth) ||
        box[1] >= static_cast<float>(image.resizedHeight) ||
        std::any_of(
            result.instances.begin(),
            result.instances.end(),
            [&](const Instance& kept) {
              return kept.classId == candidate.classId &&
                     overlap(kept.box, box) > NMS_IOU;
            }))
      continue;
    std::array<float, KERNEL_PARAMS> kernel{};
    for (size_t i = 0; i < kernel.size(); ++i)
      kernel[i] = head.kernels[i * cells + candidate.anchor];
    if (!std::ranges::all_of(
            kernel, [](float value) { return std::isfinite(value); }))
      continue;
    if (!decodeMask(graph.maskFeatures, kernel, stride, x, y, logits))
      continue;
    for (size_t row = 0; row < rows; ++row) {
      for (size_t col = 0; col < columns; ++col)
        enlarged[row * columns + col] =
            sample(logits, MASK_SIDE, maskTaps[col], maskTaps[row]);
    }
    // Adjacent source rows use different slots and may serve several output
    // rows.
    std::array<size_t, 2> cachedRows{rows, rows};
    const auto horizontalRow = [&](size_t row) -> std::span<const float> {
      const auto slot = row % horizontal.size();
      auto& values = horizontal[slot];
      if (cachedRows[slot] != row) {
        const auto* source = enlarged.data() + row * columns;
        for (size_t col = 0; col < image.width; ++col) {
          const auto& tap = xTaps[col];
          values[col] =
              std::lerp(source[tap.low], source[tap.high], tap.weight);
        }
        cachedRows[slot] = row;
      }
      return values;
    };
    std::vector<uint8_t> mask(packedMaskBytes(image));
    for (size_t row = 0; row < image.height; ++row) {
      const auto& tap = yTaps[row];
      const auto low = horizontalRow(tap.low);
      const auto high = horizontalRow(tap.high);
      for (size_t col = 0; col < image.width; ++col) {
        const auto pixel = row * image.width + col;
        if (std::lerp(low[col], high[col], tap.weight) > 0.F)
          mask[pixel / 8] |= static_cast<uint8_t>(1U << (pixel % 8));
      }
    }
    result.instances.push_back(
        {candidate.classId,
         1.F / (1.F + std::exp(-candidate.logit)),
         box,
         std::move(mask)});
    if (result.instances.size() == maxInstances)
      break;
  }
  for (auto& instance : result.instances) {
    instance.box[0] *= scaleX;
    instance.box[1] *= scaleY;
    instance.box[2] =
        std::min(instance.box[2] * scaleX, static_cast<float>(image.width));
    instance.box[3] =
        std::min(instance.box[3] * scaleY, static_cast<float>(image.height));
  }
  return result;
}

} // namespace classification_ggml::rtmdet
