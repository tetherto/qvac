#include <algorithm>
#include <limits>

#include <gtest/gtest.h>

#include "model-interface/Runtime.hpp"
#include "model-interface/rtmdet/RtmDetMasks.hpp"

namespace {

using namespace classification_ggml::rtmdet;

GraphOutput emptyGraph() {
  GraphOutput graph;
  graph.maskFeatures.resize(MASK_CHANNELS * MASK_SIDE * MASK_SIDE);
  for (size_t i = 0; i < STRIDES.size(); ++i) {
    const auto side = static_cast<size_t>(IMAGE_SIZE / STRIDES[i]);
    const auto area = side * side;
    graph.levels[i] = {
        std::vector<float>(CLASS_COUNT * area, -10.F),
        std::vector<float>(4 * area, 20.F),
        std::vector<float>(KERNEL_PARAMS * area),
    };
  }
  return graph;
}

TEST(RtmDetMasks, FitsAndPadsWithoutStretching) {
  const auto landscape = inputGeometry(1280, 720);
  EXPECT_EQ(landscape.resizedWidth, 640U);
  EXPECT_EQ(landscape.resizedHeight, 360U);
  const auto portrait = inputGeometry(720, 1280);
  EXPECT_EQ(portrait.resizedWidth, 360U);
  EXPECT_EQ(portrait.resizedHeight, 640U);
  EXPECT_THROW(inputGeometry(0, 1), classification_ggml::StatusError);
  EXPECT_THROW(inputGeometry(4096, 4096), classification_ggml::StatusError);
}

TEST(RtmDetMasks, EmptyOutputAndInvalidGraph) {
  auto graph = emptyGraph();
  const auto size = inputGeometry(9, 5);
  const auto result = decode(graph, size, 0.05F, MAX_INSTANCES);
  EXPECT_EQ(result.width, 9U);
  EXPECT_EQ(result.height, 5U);
  EXPECT_TRUE(result.instances.empty());
  graph.levels[1].kernels.pop_back();
  EXPECT_THROW(
      decode(graph, size, 0.05F, MAX_INSTANCES),
      classification_ggml::StatusError);
}

TEST(RtmDetMasks, SameClassNmsAndBitPacking) {
  auto graph = emptyGraph();
  constexpr size_t area = MASK_SIDE * MASK_SIDE;
  constexpr size_t anchor = 10 * MASK_SIDE + 10;
  auto& fine = graph.levels.front();
  fine.classes[anchor] = 4.F;
  fine.classes[anchor + 1] = 3.F;
  fine.classes[area + anchor + 1] = 2.F;
  fine.kernels[(KERNEL_PARAMS - 1) * area + anchor] = 1.F;
  fine.kernels[(KERNEL_PARAMS - 1) * area + anchor + 1] = -1.F;
  const auto size = inputGeometry(9, 5);
  const auto result = decode(graph, size, 0.05F, MAX_INSTANCES);
  ASSERT_EQ(result.instances.size(), 2U);
  const auto& first = result.instances.front();
  EXPECT_EQ(first.classId, 0U);
  EXPECT_NEAR(first.box[0], 60.F * 9.F / 640.F, 1e-6F);
  EXPECT_NEAR(first.box[1], 60.F * 5.F / 356.F, 1e-6F);
  EXPECT_EQ(first.mask, (std::vector<uint8_t>{255, 255, 255, 255, 255, 31}));
  EXPECT_EQ(result.instances.back().classId, 1U);
  EXPECT_EQ(result.instances.back().mask, std::vector<uint8_t>(6));
  EXPECT_EQ(decode(graph, size, 0.05F, 1).instances.size(), 1U);
}

TEST(RtmDetMasks, DynamicKernelUsesCoordinatesAndMaskFeatures) {
  auto graph = emptyGraph();
  constexpr size_t area = MASK_SIDE * MASK_SIDE;
  constexpr size_t anchor = 40 * MASK_SIDE + 40;
  auto& fine = graph.levels.front();
  fine.classes[anchor] = 3.F;
  std::fill_n(graph.maskFeatures.begin(), area, 0.25F);
  fine.kernels[anchor] = 1.F;
  fine.kernels[2 * area + anchor] = 1.F;
  fine.kernels[80 * area + anchor] = 1.F;
  fine.kernels[144 * area + anchor] = 1.F;
  fine.kernels[168 * area + anchor] = -0.5F;
  const auto result = decode(graph, inputGeometry(640, 640), 0.05F, 1);
  ASSERT_EQ(result.instances.size(), 1U);
  const auto& mask = result.instances.front().mask;
  EXPECT_EQ(mask.size(), 640U * 640U / 8U);
  EXPECT_EQ(mask.front(), 255);
  EXPECT_EQ(mask[79], 0);
  EXPECT_EQ(mask[mask.size() - 80], 255);
  EXPECT_EQ(mask.back(), 0);
}

TEST(RtmDetMasks, DynamicKernelScalesCoordinatesForCoarseAnchors) {
  constexpr size_t x = IMAGE_SIZE / 2;
  for (size_t level = 1; level < STRIDES.size(); ++level) {
    auto graph = emptyGraph();
    const auto stride = static_cast<size_t>(STRIDES[level]);
    const auto side = IMAGE_SIZE / stride;
    const auto anchor = side / 2 * side + x / stride;
    const auto cells = side * side;
    auto& head = graph.levels[level];
    head.classes[anchor] = 3.F;
    head.kernels[anchor] = 1.F;
    head.kernels[80 * cells + anchor] = 1.F;
    head.kernels[144 * cells + anchor] = 1.F;
    head.kernels[168 * cells + anchor] = -0.25F;

    const auto result =
        decode(graph, inputGeometry(IMAGE_SIZE, IMAGE_SIZE), 0.05F, 1);
    ASSERT_EQ(result.instances.size(), 1U);
    const auto& mask = result.instances.front().mask;
    // The feature-space zero is at x - 2 * stride. Bilinear upsampling
    // places that sample between pixels offset by three and four.
    const auto edge = x - 2 * stride + 4;
    EXPECT_NE(mask[(edge - 1) / 8] & (1U << ((edge - 1) % 8)), 0U);
    EXPECT_EQ(mask[edge / 8] & (1U << (edge % 8)), 0U);
  }
}

TEST(RtmDetMasks, NonFiniteMaskDoesNotSuppressAnOverlappingValidCandidate) {
  auto graph = emptyGraph();
  constexpr size_t area = MASK_SIDE * MASK_SIDE;
  constexpr size_t anchor = 10 * MASK_SIDE + 10;
  auto& fine = graph.levels.front();
  fine.classes[anchor] = 4.F;
  fine.classes[anchor + 1] = 3.F;
  fine.kernels[152 * area + anchor] = std::numeric_limits<float>::max();
  fine.kernels[80 * area + anchor] = 2.F;
  fine.kernels[144 * area + anchor] = 1.F;
  fine.kernels[168 * area + anchor + 1] = 1.F;

  const auto result = decode(graph, inputGeometry(9, 5), 0.05F, 1);
  ASSERT_EQ(result.instances.size(), 1U);
  EXPECT_NEAR(result.instances.front().score, 0.9525741F, 1e-6F);
  EXPECT_EQ(
      result.instances.front().mask,
      (std::vector<uint8_t>{255, 255, 255, 255, 255, 31}));
}

} // namespace
