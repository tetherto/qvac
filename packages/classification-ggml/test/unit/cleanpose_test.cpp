#include <array>
#include <cstdlib>
#include <memory>
#include <stdexcept>

#include <ggml-alloc.h>
#include <gtest/gtest.h>

#include "model-interface/GgmlBackend.hpp"
#include "model-interface/Runtime.hpp"
#include "model-interface/cleanpose/CleanPoseModel.hpp"
#include "model-interface/cleanpose/CleanPosePoints.hpp"
#include "model-interface/cleanpose/CleanPoseRgb.hpp"

namespace {

namespace cp = classification_ggml::cleanpose;

TEST(CleanPoseTest, InterpolationUsesTheFirstThreeEquidistantPoints) {
  const char* backend = std::getenv("QVAC_FOOTPRINT_BACKEND");
  const classification_ggml::GgmlBackends backends(
      backend ? backend : "CPU", "", 4, "CleanPose interpolation test");
  auto* device = backends.device();
  constexpr int points = 64;
  constexpr int nodes = 128;
  const std::unique_ptr<ggml_context, decltype(&ggml_free)> ctx(
      ggml_init(
          {nodes * ggml_tensor_overhead() +
               ggml_graph_overhead_custom(nodes, false),
           nullptr,
           true}),
      ggml_free);
  ASSERT_NE(ctx, nullptr);
  auto* squared = ggml_new_tensor_2d(ctx.get(), GGML_TYPE_F32, points, 2);
  auto* features = ggml_new_tensor_2d(ctx.get(), GGML_TYPE_F32, 1, points);
  ggml_set_input(squared);
  ggml_set_input(features);
  auto* out = cp::interpolatePointFeatures(ctx.get(), squared, features);
  auto* graph = ggml_new_graph_custom(ctx.get(), nodes, false);
  ggml_build_forward_expand(graph, out);
  const std::unique_ptr<ggml_gallocr, decltype(&ggml_gallocr_free)> allocator(
      ggml_gallocr_new(ggml_backend_get_default_buffer_type(device)),
      ggml_gallocr_free);
  ASSERT_TRUE(ggml_gallocr_alloc_graph(allocator.get(), graph));

  std::array<float, 2 * points> distances;
  distances.fill(100.0f);
  for (const int index : {1, 16, 32, 48}) {
    distances[index] = 4.0f;
    distances[points + index] = 4.0f;
  }
  distances[points + 48] = 1.0f;
  std::array<float, points> values{};
  values[1] = 3.0f;
  values[16] = 6.0f;
  values[32] = 9.0f;
  values[48] = 30.0f;
  ggml_backend_tensor_set(squared, distances.data(), 0, sizeof(distances));
  ggml_backend_tensor_set(features, values.data(), 0, sizeof(values));
  ASSERT_EQ(ggml_backend_graph_compute(device, graph), GGML_STATUS_SUCCESS);
  std::array<float, 2> result{};
  ggml_backend_tensor_get(out, result.data(), 0, sizeof(result));
  EXPECT_FLOAT_EQ(result[0], (values[1] + values[16] + values[32]) / 3.0f);
  // Distances 1, 2 and 2 give weights 1, 1/2 and 1/2.
  EXPECT_FLOAT_EQ(
      result[1], (values[48] + 0.5f * (values[1] + values[16])) / 2.0f);
}

TEST(CleanPoseTest, AllocatedBuffersRequiresLoadedModel) {
  const cp::CleanPoseModel model({"", "", "CPU", 4});
  EXPECT_THROW(
      (void)model.allocatedBuffers(), classification_ggml::StatusError);
}

TEST(CleanPoseTest, BilinearTapsMatchClampedPixelCenters) {
  std::array<int, cp::POINT_COUNT> pixels{};
  pixels[1] = cp::IMAGE_SIDE * cp::IMAGE_SIDE - 1;
  pixels[2] = 7 * cp::IMAGE_SIDE + 7;
  std::array<int, 4 * cp::POINT_COUNT> indices{};
  std::array<float, 4 * cp::POINT_COUNT> weights{};
  cp::rgbTaps(pixels.data(), indices.data(), weights.data());
  EXPECT_EQ(indices[0], 0);
  EXPECT_FLOAT_EQ(weights[0], 1.0f);
  for (int plane = 0; plane < 4; ++plane)
    EXPECT_EQ(indices[1 + plane * cp::POINT_COUNT], 255);
  EXPECT_EQ(indices[2], 0);
  EXPECT_EQ(indices[2 + cp::POINT_COUNT], 1);
  EXPECT_EQ(indices[2 + 2 * cp::POINT_COUNT], 16);
  EXPECT_EQ(indices[2 + 3 * cp::POINT_COUNT], 17);
  float sum = 0;
  for (int plane = 0; plane < 4; ++plane)
    sum += weights[2 + plane * cp::POINT_COUNT];
  EXPECT_FLOAT_EQ(sum, 1.0f);
}

TEST(CleanPoseTest, RejectsInvalidPixelIndex) {
  std::array<int, cp::POINT_COUNT> pixels{};
  pixels.back() = cp::IMAGE_SIDE * cp::IMAGE_SIDE;
  std::array<int, 4 * cp::POINT_COUNT> indices{};
  std::array<float, 4 * cp::POINT_COUNT> weights{};
  EXPECT_THROW(
      cp::rgbTaps(pixels.data(), indices.data(), weights.data()),
      std::invalid_argument);
}

} // namespace
