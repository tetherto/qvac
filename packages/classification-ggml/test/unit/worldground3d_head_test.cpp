// WorldGround3D head: the position and point encodings, the box decoding and
// the query selection, against values worked out from the upstream Python
// code.
//
// QVAC_WORLDGROUND3D_PACK names a directory of reference runs (see
// worldground3d_input_test.cpp); the runs that also hold the head references
// (hidden.f32, layout.txt, detections.txt, ...) are decoded from the
// reference head outputs and must give the reference detections. With
// QVAC_WORLDGROUND3D_HEAD also set, the ggml head runs on the reference
// hidden states and must match the reference head tensors and detections;
// QVAC_WORLDGROUND3D_BACKEND picks its device (default: the best one).

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <limits>
#include <numbers>
#include <optional>
#include <sstream>
#include <string>
#include <vector>

#include <ggml.h>
#include <gtest/gtest.h>
#include <inference-addon-cpp/Errors.hpp>

#include "model-interface/GgmlBackend.hpp"
#include "model-interface/worldground3d/WorldGround3DCanvas.hpp"
#include "model-interface/worldground3d/WorldGround3DDecode.hpp"
#include "model-interface/worldground3d/WorldGround3DHead.hpp"
#include "model-interface/worldground3d/WorldGround3DHeadGraph.hpp"
#include "worldground3d_reference.hpp"

namespace wg3d = classification_ggml::worldground3d;

namespace {

wg3d::HeadConfig headConfig() {
  wg3d::HeadConfig config;
  config.canvasWidth = 1024;
  config.canvasHeight = 1024;
  config.focalScale = 0.7F;
  config.virtualFocal = 900;
  config.depthScale = 2;
  config.dimScale = 2;
  config.centerOffsetAsinhScale = 0.25F;
  config.centerOffsetAsinhClamp = 6;
  config.scoreThreshold = 0.35F;
  config.topK = 100;
  return config;
}

// R = Rz(yaw) Ry(pitch) Rx(roll), row-major.
std::array<double, 9> rpyToMatrix(double roll, double pitch, double yaw) {
  const double sr = std::sin(roll);
  const double cr = std::cos(roll);
  const double sp = std::sin(pitch);
  const double cp = std::cos(pitch);
  const double sy = std::sin(yaw);
  const double cy = std::cos(yaw);
  return {
      cy * cp,
      cy * sp * sr - sy * cr,
      cy * sp * cr + sy * sr,
      sy * cp,
      sy * sp * sr + cy * cr,
      sy * sp * cr - cy * sr,
      -sp,
      cp * sr,
      cp * cr};
}

// One query per entry of `logits`, at the canvas centre, with an identity
// rotation, depth 2 m and unit dimensions.
wg3d::HeadOutput syntheticOutput(const std::vector<float>& logits) {
  wg3d::HeadOutput output;
  output.queries = static_cast<uint32_t>(logits.size());
  output.logits = logits;
  for (size_t q = 0; q < logits.size(); ++q) {
    output.references.insert(output.references.end(), {0.5F, 0.5F});
    output.boxLogits.insert(output.boxLogits.end(), {0, 0, -2, -2});
    output.reg3d.insert(
        output.reg3d.end(),
        {0, 0, 2 * std::log(2.0F), 0, 0, 0, 1, 0, 0, 0, 1, 0});
  }
  return output;
}

wg3d::CanvasTransform identityTransform() {
  return wg3d::canvasTransform(1024, 1024, 1024, 1024);
}

const wg3d::Intrinsics CANVAS_K{900, 0, 512, 0, 900, 512, 0, 0, 1};

TEST(WorldGround3DHead, EncodesTheTokenGridLikeDetr) {
  const auto encoding = wg3d::memoryPositionEncoding(4, 2, 8);
  ASSERT_EQ(encoding.size(), 4U * 2U * 8U);
  // Token (row 1, column 2): y = 2/2 * 2pi, x = 3/4 * 2pi; dim_t is
  // 10000^(2 floor(i/2) / 4) = 1, 1, 100, 100.
  const float* token = encoding.data() + (1 * 4 + 2) * 8;
  const double y = 2.0 * std::numbers::pi;
  const double x = 0.75 * 2.0 * std::numbers::pi;
  const double expected[] = {
      std::sin(y),
      std::cos(y),
      std::sin(y / 100),
      std::cos(y / 100),
      std::sin(x),
      std::cos(x),
      std::sin(x / 100),
      std::cos(x / 100)};
  for (int i = 0; i < 8; ++i)
    EXPECT_NEAR(token[i], expected[i], 1e-6) << i;
}

TEST(WorldGround3DHead, EncodesPointsWithFourierFeatures) {
  const std::vector<float> points{0.25F, 1.5F};
  const auto encoded = wg3d::fourierEncode(points, 2);
  ASSERT_EQ(encoded.size(), 10U);
  const double pi = std::numbers::pi;
  // x = 0.25: [x, sin(x pi), sin(2 x pi), cos(x pi), cos(2 x pi)].
  const double x[] = {
      0.25,
      std::sin(0.25 * pi),
      std::sin(0.5 * pi),
      std::cos(0.25 * pi),
      std::cos(0.5 * pi)};
  // y is clamped to 1.
  const double y[] = {
      1, std::sin(pi), std::sin(2 * pi), std::cos(pi), std::cos(2 * pi)};
  for (int i = 0; i < 5; ++i) {
    EXPECT_NEAR(encoded[i], x[i], 1e-6) << i;
    EXPECT_NEAR(encoded[5 + i], y[i], 1e-6) << i;
  }
}

TEST(WorldGround3DHead, OrthonormalizesTheRotationCode) {
  const float identity[] = {2, 0, 0, 0.5F, 3, 0};
  const auto r = wg3d::rotation6dToMatrix(identity);
  const float expected[] = {1, 0, 0, 0, 1, 0, 0, 0, 1};
  for (int i = 0; i < 9; ++i)
    EXPECT_NEAR(r[i], expected[i], 1e-7) << i;

  // Parallel vectors: the second row is the axis least aligned with the
  // first, orthogonalized.
  const float parallel[] = {0, 3, 4, 0, 6, 8};
  const auto p = wg3d::rotation6dToMatrix(parallel);
  const float parallelExpected[] = {0, 0.6F, 0.8F, 1, 0, 0, 0, 0.8F, -0.6F};
  for (int i = 0; i < 9; ++i)
    EXPECT_NEAR(p[i], parallelExpected[i], 1e-6) << i;

  // A zero first vector falls back to the x axis.
  const float zero[] = {0, 0, 0, 1, 1, 0};
  const auto z = wg3d::rotation6dToMatrix(zero);
  const float zeroExpected[] = {1, 0, 0, 0, 1, 0, 0, 0, 1};
  for (int i = 0; i < 9; ++i)
    EXPECT_NEAR(z[i], zeroExpected[i], 1e-7) << i;
}

// Parallel vectors at any scale, which float rounding leaves a small
// residual, and nearly parallel ones still give a proper rotation.
TEST(WorldGround3DHead, OrthonormalizesNearlyParallelCodes) {
  const std::array<std::array<float, 6>, 5> codes{{
      {1, 2, 3, 4, 8, 12},
      {0.1F, 0.2F, 0.3F, 0.2F, 0.4F, 0.6F},
      {3, -1, 2, -6, 2, -4},
      {-0.7F, 5, 0.01F, -1.4F, 10, 0.02F},
      {1, 2, 3, 1, 2, 3.001F},
  }};
  for (const auto& code : codes) {
    for (const float scale : {1e-3F, 1.0F, 7.0F, 1e3F}) {
      std::array<float, 6> scaled{};
      for (int i = 0; i < 6; ++i)
        scaled[i] = code[i] * scale;
      SCOPED_TRACE(
          ::testing::Message()
          << "code " << scaled[0] << " " << scaled[1] << " " << scaled[2] << " "
          << scaled[3] << " " << scaled[4] << " " << scaled[5]);
      const auto r = wg3d::rotation6dToMatrix(scaled);
      for (int i = 0; i < 3; ++i) {
        for (int j = 0; j < 3; ++j) {
          double dot = 0;
          for (int k = 0; k < 3; ++k)
            dot += double{r[i * 3 + k]} * r[j * 3 + k];
          EXPECT_NEAR(dot, i == j ? 1.0 : 0.0, 1e-6) << i << " " << j;
        }
      }
      const double det =
          double{r[0]} * (double{r[4]} * r[8] - double{r[5]} * r[7]) -
          double{r[1]} * (double{r[3]} * r[8] - double{r[5]} * r[6]) +
          double{r[2]} * (double{r[3]} * r[7] - double{r[4]} * r[6]);
      EXPECT_NEAR(det, 1.0, 1e-6);
    }
  }
}

// Finite vectors whose squares overflow float give a proper rotation, the
// one their directions give.
TEST(WorldGround3DHead, OrthonormalizesHugeCodes) {
  const float big = std::numeric_limits<float>::max();
  const std::array<std::array<float, 6>, 5> codes{{
      {2e19F, 0, 0, 0, 1, 0},
      {1, 0, 0, 0, 2e19F, 0},
      {big, big, -big, -big, big, big},
      {big, 0, 0, big, big, 0},
      {3e38F, 1e38F, 0, -1e38F, 3e38F, 0},
  }};
  for (const auto& code : codes) {
    SCOPED_TRACE(
        ::testing::Message()
        << "code " << code[0] << " " << code[1] << " " << code[2] << " "
        << code[3] << " " << code[4] << " " << code[5]);
    const auto r = wg3d::rotation6dToMatrix(code);
    for (int i = 0; i < 3; ++i) {
      for (int j = 0; j < 3; ++j) {
        double dot = 0;
        for (int k = 0; k < 3; ++k)
          dot += double{r[i * 3 + k]} * r[j * 3 + k];
        EXPECT_NEAR(dot, i == j ? 1.0 : 0.0, 1e-6) << i << " " << j;
      }
    }
  }
  // Scaling keeps the short-vector threshold in the vector's own units: a
  // residual of 2^38 is a direction on either side of the cutoff.
  for (const float x : {0x1p60F, std::nextafter(0x1p60F, big)}) {
    SCOPED_TRACE(x);
    const float code[] = {1, 0, 0, x, 0, 0x1p38F};
    const auto r = wg3d::rotation6dToMatrix(code);
    const float expected[] = {1, 0, 0, 0, 0, 1, 0, -1, 0};
    for (int i = 0; i < 9; ++i)
      EXPECT_NEAR(r[i], expected[i], 1e-6) << i;
  }

  // The same directions at an ordinary scale give the same rotation.
  const float small[] = {2, 0, 0, 0, 1, 0};
  const float huge[] = {2e19F, 0, 0, 0, 1, 0};
  EXPECT_EQ(wg3d::rotation6dToMatrix(small), wg3d::rotation6dToMatrix(huge));
}

// A NaN norm fails the short-vector test too: a non-finite code must not
// take the fallback axes and come out as a valid rotation.
TEST(WorldGround3DHead, LeavesANonFiniteRotationCodeInvalid) {
  for (const int index : {0, 4}) {
    for (const float bad : {NAN, INFINITY, -INFINITY}) {
      float code[] = {1, 0, 0, 0, 1, 0};
      code[index] = bad;
      const auto r = wg3d::rotation6dToMatrix(code);
      for (int i = 0; i < 9; ++i)
        EXPECT_FALSE(std::isfinite(r[i])) << index << " " << bad << " " << i;
    }
  }
}

TEST(WorldGround3DHead, FactorsRollPitchYaw) {
  const auto rpy = wg3d::matrixToRpy(rpyToMatrix(0.3, -0.4, 2.5));
  EXPECT_NEAR(rpy[0], 0.3, 1e-12);
  EXPECT_NEAR(rpy[1], -0.4, 1e-12);
  EXPECT_NEAR(rpy[2], 2.5, 1e-12);
  // Gimbal lock: roll is 0 and yaw absorbs it.
  const auto locked =
      wg3d::matrixToRpy(rpyToMatrix(0.2, std::numbers::pi / 2, 0.5));
  EXPECT_EQ(locked[0], 0.0);
  EXPECT_NEAR(locked[1], std::numbers::pi / 2, 1e-7);
  EXPECT_NEAR(locked[2], 0.5 - 0.2, 1e-7);
}

TEST(WorldGround3DHead, DecodesTheCameraHead) {
  const auto config = headConfig();
  const auto k = wg3d::decodeCamera({0, std::log(2.0F), 0, 100}, config);
  const float base = 0.7F * std::sqrt(2.0F * 1024 * 1024);
  EXPECT_FLOAT_EQ(k[0], base);
  EXPECT_FLOAT_EQ(k[4], 2 * base);
  EXPECT_FLOAT_EQ(k[2], 512);
  EXPECT_FLOAT_EQ(k[5], 1024);
  EXPECT_EQ(k[8], 1);
  // The log focal lengths are clamped to +-10.
  const auto clamped = wg3d::decodeCamera({50, -50, 0, 0}, config);
  EXPECT_FLOAT_EQ(clamped[0], std::exp(10.0F) * base);
  EXPECT_FLOAT_EQ(clamped[4], std::exp(-10.0F) * base);
}

// The clamp and the sigmoid would make an infinite camera output finite, so
// a non-finite one fails before them. A caller's K leaves it unused.
TEST(WorldGround3DHead, RejectsANonFiniteCameraHead) {
  const auto config = headConfig();
  for (int index = 0; index < 4; ++index) {
    for (const float bad : {INFINITY, -INFINITY, NAN}) {
      auto output = syntheticOutput({3});
      output.camera = {0, 0, 0, 0};
      output.camera[index] = bad;
      try {
        (void)wg3d::decode(
            output,
            identityTransform(),
            std::nullopt,
            false,
            {0.35F, 100},
            config);
        ADD_FAILURE() << "camera " << index << " = " << bad << " accepted";
      } catch (const qvac_errors::StatusError& error) {
        EXPECT_NE(
            std::string(error.what()).find("camera head output is not finite"),
            std::string::npos)
            << error.what();
      }
      EXPECT_NO_THROW((void)wg3d::decode(
          output, identityTransform(), CANVAS_K, false, {0.35F, 100}, config));
    }
  }
}

TEST(WorldGround3DHead, DecodesABox) {
  const auto config = headConfig();
  auto output = syntheticOutput({3});
  // Shift the projected centre right by sinh(1) * 0.25 * 1024 pixels.
  output.reg3d[0] = 1;
  const auto boxes = wg3d::decodeBoxes(output, CANVAS_K, config);
  const float half = 1.0F / (1.0F + std::exp(2.0F)) / 2;
  EXPECT_NEAR(boxes.xyxy[0], (0.5F - half) * 1024, 1e-3);
  EXPECT_NEAR(boxes.xyxy[3], (0.5F + half) * 1024, 1e-3);
  // Depth 2 m scaled by sqrt(fx fy) / 900 = 1.
  EXPECT_NEAR(boxes.center[2], 2, 1e-6);
  EXPECT_NEAR(boxes.center[0], std::sinh(1.0) * 0.25 * 1024 / 900 * 2, 1e-5);
  EXPECT_NEAR(boxes.center[1], 0, 1e-6);
  for (int i = 0; i < 3; ++i)
    EXPECT_NEAR(boxes.dimensions[i], 1, 1e-6);
}

TEST(WorldGround3DHead, ConvertsToLengthWidthHeight) {
  const auto config = headConfig();
  auto output = syntheticOutput({3});
  // Model dimensions width 1, height 2, length 3.
  output.reg3d[3] = 0;
  output.reg3d[4] = 2 * std::log(2.0F);
  output.reg3d[5] = 2 * std::log(3.0F);
  const auto decoded = wg3d::decode(
      output, identityTransform(), CANVAS_K, false, {0.35F, 100}, config);
  ASSERT_EQ(decoded.detections.size(), 1U);
  const auto& d = decoded.detections[0];
  EXPECT_NEAR(d.dimensions[0], 3, 1e-5);
  EXPECT_NEAR(d.dimensions[1], 1, 1e-5);
  EXPECT_NEAR(d.dimensions[2], 2, 1e-5);
  // Columns (x, z, -y) of the identity.
  const double rotation[] = {1, 0, 0, 0, 0, -1, 0, 1, 0};
  for (int i = 0; i < 9; ++i)
    EXPECT_EQ(d.rotation[i], rotation[i]) << i;
  EXPECT_NEAR(d.rpy[0], std::numbers::pi / 2, 1e-12);
  EXPECT_NEAR(d.rpy[1], 0, 1e-12);
  EXPECT_NEAR(d.rpy[2], 0, 1e-12);
  // First corner: local (+l/2, +w/2, +h/2) = camera (1.5, -1, 0.5) + centre.
  EXPECT_NEAR(d.corners[0], d.center[0] + 1.5, 1e-5);
  EXPECT_NEAR(d.corners[1], d.center[1] - 1, 1e-5);
  EXPECT_NEAR(d.corners[2], d.center[2] + 0.5, 1e-5);
}

TEST(WorldGround3DHead, SelectsByScoreThresholdAndTopK) {
  const auto config = headConfig();
  const auto output = syntheticOutput({-1, 2, NAN, 1, 2, -3});
  auto decoded = wg3d::decode(
      output, identityTransform(), CANVAS_K, false, {0.35F, 100}, config);
  std::vector<uint32_t> indices;
  for (const auto& d : decoded.detections)
    indices.push_back(d.queryIndex);
  // sigmoid(-1) is below 0.35; ties keep the query order.
  EXPECT_EQ(indices, (std::vector<uint32_t>{1, 4, 3}));

  decoded = wg3d::decode(
      output, identityTransform(), CANVAS_K, false, {0.35F, 2}, config);
  EXPECT_EQ(decoded.detections.size(), 2U);
  // Top-k applies before the threshold, like upstream.
  decoded = wg3d::decode(
      output, identityTransform(), CANVAS_K, false, {0.0F, 1}, config);
  ASSERT_EQ(decoded.detections.size(), 1U);
  EXPECT_EQ(decoded.detections[0].queryIndex, 1U);
}

TEST(WorldGround3DHead, KeepsEveryVisualPromptInOrder) {
  const auto config = headConfig();
  auto output = syntheticOutput({-5, 2, NAN, 1});
  // A degenerate box or a NaN rotation code still yields a detection for its
  // prompt, without 3D.
  output.reg3d[3 * 12 + 4] = NAN;
  output.reg3d[1 * 12 + 6] = NAN;
  const auto decoded = wg3d::decode(
      output, identityTransform(), CANVAS_K, true, {0.35F, 1}, config);
  std::vector<uint32_t> indices;
  for (const auto& d : decoded.detections)
    indices.push_back(d.queryIndex);
  EXPECT_EQ(indices, (std::vector<uint32_t>{0, 1, 3}));
  EXPECT_TRUE(decoded.detections[0].hasBox3d);
  EXPECT_FALSE(decoded.detections[1].hasBox3d);
  EXPECT_FALSE(decoded.detections[2].hasBox3d);
}

TEST(WorldGround3DHead, MapsTheBoxesAndKToTheSource) {
  const auto config = headConfig();
  const auto transform = wg3d::canvasTransform(2048, 1024, 1024, 1024);
  const auto output = syntheticOutput({3});
  const auto decoded = wg3d::decode(
      output, transform, std::nullopt, false, {0.35F, 100}, config);
  EXPECT_FALSE(decoded.intrinsicsProvided);
  ASSERT_EQ(decoded.detections.size(), 1U);
  const auto& box = decoded.detections[0].box2d;
  const auto boxes = wg3d::decodeBoxes(
      output, wg3d::decodeCamera(output.camera, config), config);
  EXPECT_DOUBLE_EQ(
      box[0], (boxes.xyxy[0] - transform.translateX) / transform.scaleX);
  EXPECT_DOUBLE_EQ(
      box[1], (boxes.xyxy[1] - transform.translateY) / transform.scaleY);
  const auto k = wg3d::decodeCamera(output.camera, config);
  EXPECT_DOUBLE_EQ(decoded.intrinsics[0], k[0] / transform.scaleX);
  EXPECT_DOUBLE_EQ(
      decoded.intrinsics[2], (k[2] - transform.translateX) / transform.scaleX);
  EXPECT_DOUBLE_EQ(
      decoded.intrinsics[5], (k[5] - transform.translateY) / transform.scaleY);
  EXPECT_EQ(decoded.intrinsics[8], 1.0);
}

// --- Reference pack -------------------------------------------------------

using namespace worldground3d_reference;

// The canvas K of a run with a K of its own; empty otherwise.
std::optional<wg3d::Intrinsics> canvasK(const PackCase& c) {
  if (c.intrinsics.empty())
    return std::nullopt;
  wg3d::Intrinsics k{};
  std::ranges::transform(
      c.canvasK, k.begin(), [](double v) { return static_cast<float>(v); });
  return k;
}

TEST(WorldGround3DHeadReference, DecodesLikeTheReference) {
  const auto cases = packCases("hidden.f32");
  if (cases.empty())
    GTEST_SKIP() << "QVAC_WORLDGROUND3D_PACK has no head references";
  // The shipped head's decoding constants.
  const auto config = headConfig();
  for (const auto& directory : cases) {
    SCOPED_TRACE(directory.filename().string());
    const PackCase c = readCase(directory);
    const ExpectedResult expected = readDetections(directory);
    wg3d::HeadOutput output;
    output.logits = readFloats(directory / "logits.f32");
    output.queries = static_cast<uint32_t>(output.logits.size());
    output.reg3d = readFloats(directory / "reg3d.f32");
    output.references = readFloats(directory / "references.f32");
    const auto camera = readFloats(directory / "camera.f32");
    std::copy_n(camera.begin(), 4, output.camera.begin());
    // The reference keeps the box after the reference residual; undo it.
    const auto box2d = readFloats(directory / "box2d.f32");
    output.boxLogits.resize(box2d.size());
    for (size_t i = 0; i < box2d.size(); ++i) {
      const float logit = std::log(box2d[i] / (1.0F - box2d[i]));
      const float reference = std::clamp(
          output.references[(i / 4) * 2 + (i % 4) % 2], 1e-6F, 1.0F - 1e-6F);
      output.boxLogits[i] =
          i % 4 < 2 ? logit - std::log(reference / (1.0F - reference)) : logit;
    }

    const auto decodeK = readFloats(directory / "decode_k.f32");
    if (c.intrinsics.empty()) {
      const auto predicted = wg3d::decodeCamera(output.camera, config);
      EXPECT_LE(drift(predicted, decodeK).relative(), 1e-6);
    }
    wg3d::Intrinsics k{};
    std::copy_n(decodeK.begin(), 9, k.begin());
    const auto boxes = wg3d::decodeBoxes(output, k, config);
    EXPECT_LE(
        drift(boxes.center, readFloats(directory / "center.f32")).relative(),
        1e-6);
    EXPECT_LE(
        drift(boxes.dimensions, readFloats(directory / "dims.f32")).relative(),
        1e-6);
    EXPECT_LE(
        drift(boxes.rotation, readFloats(directory / "rotation.f32")).maxAbs,
        1e-6);
    EXPECT_LE(
        drift(boxes.xyxy, readFloats(directory / "xyxy.f32")).maxAbs, 1e-3);

    const auto decoded = wg3d::decode(
        output,
        wg3d::canvasTransform(
            c.width, c.height, config.canvasWidth, config.canvasHeight),
        canvasK(c),
        c.visual(),
        {config.scoreThreshold, config.topK},
        config);
    expectDetections(
        decoded, expected, c.visual(), {1e-6, 1e-3, 1e-6, 1e-5, 1e-9});
  }
}

TEST(WorldGround3DHeadReference, RunsTheHeadLikeTheReference) {
  const auto cases = packCases("hidden.f32");
  const char* headPath = std::getenv("QVAC_WORLDGROUND3D_HEAD");
  if (cases.empty() || !headPath)
    GTEST_SKIP() << "QVAC_WORLDGROUND3D_PACK and _HEAD are not both set";
  const char* backendName = std::getenv("QVAC_WORLDGROUND3D_BACKEND");
  const wg3d::HeadFile file(headPath);
  const auto& config = file.config();
  classification_ggml::GgmlBackends backends(
      backendName ? backendName : "", "", 8, "test");
  const wg3d::HeadWeights weights(file, backends.device());
  wg3d::HeadGraph graph(weights, config, backends.device(), backends.cpu());
  const bool f16 =
      weights.get("bridge.context_fusion.projection.weight")->type ==
      GGML_TYPE_F16;
  const std::string device = classification_ggml::deviceName(backends.device());
  std::cout << "head on " << device
            << (f16 ? " (F16 weights)" : " (F32 weights)") << "\n";
  // The CPU keeps F32 activations, so F16 weights cost nothing; GPU
  // matrix-matrix kernels round activations to half precision.
  const bool cpu = device == "CPU";
  const double stateTolerance = cpu ? 2e-5 : 5e-3;
  const Tolerances detectionTolerance =
      cpu ? Tolerances{2e-5, 5e-3, 5e-5, 2e-4, 1e-6}
          : Tolerances{2e-3, 1.0, 1e-2, 3e-2, 1e-5};
  Tolerances seen;

  for (const auto& directory : cases) {
    SCOPED_TRACE(directory.filename().string());
    const PackCase c = readCase(directory);
    const ExpectedResult expected = readDetections(directory);
    const Layout layout = readLayout(directory);
    const auto hidden = readFloats(directory / "hidden.f32");
    const auto anchors = floats(c.anchors);
    const auto output =
        graph.run({hidden, layout.tokens, layout.imageStart, anchors}, true);

    const Drift fused =
        drift(output.fusedMemory, readFloats(directory / "fused.f32"));
    const Drift queries =
        drift(output.initialQueries, readFloats(directory / "queries.f32"));
    const Drift states =
        drift(output.states, readFloats(directory / "states.f32"));
    const Drift logits =
        drift(output.logits, readFloats(directory / "logits.f32"));
    const Drift reg3d =
        drift(output.reg3d, readFloats(directory / "reg3d.f32"));
    const Drift camera =
        drift(output.camera, readFloats(directory / "camera.f32"));
    std::cout << c.name << ": fused " << fused.relative() << ", queries "
              << queries.relative() << ", states " << states.relative()
              << ", logits " << logits.maxAbs << " (" << logits.relative()
              << "), reg3d " << reg3d.relative() << ", camera " << camera.maxAbs
              << "\n";
    EXPECT_LE(fused.relative(), stateTolerance);
    EXPECT_LE(queries.relative(), stateTolerance);
    EXPECT_LE(states.relative(), stateTolerance);
    EXPECT_LE(logits.relative(), stateTolerance);
    EXPECT_LE(reg3d.relative(), stateTolerance);
    EXPECT_LE(camera.relative(), stateTolerance);
    EXPECT_LE(
        drift(output.references, readFloats(directory / "references.f32"))
            .maxAbs,
        1e-6);

    const auto decoded = wg3d::decode(
        output,
        wg3d::canvasTransform(
            c.width, c.height, config.canvasWidth, config.canvasHeight),
        canvasK(c),
        c.visual(),
        {config.scoreThreshold, config.topK},
        config);
    seen.widen(
        expectDetections(decoded, expected, c.visual(), detectionTolerance));
  }
  std::cout << "detections drift: score " << seen.score << ", box2d "
            << seen.box2d << " px, geometry " << seen.geometry << ", angle "
            << seen.angle << " rad, intrinsics " << seen.intrinsics << "\n";
}

} // namespace
