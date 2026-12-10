#include <any>
#include <cstdint>
#include <memory>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

#include <gtest/gtest.h>

#include "addon/AddonCpp.hpp"

using qvac_lib_infer_vla_ggml::expectedImageElems;
using qvac_lib_infer_vla_ggml::IVlaModel;
using qvac_lib_infer_vla_ggml::validateImageBuffers;
using qvac_lib_infer_vla_ggml::VlaDepthRequest;
using qvac_lib_infer_vla_ggml::VlaHparamsGeneric;
using qvac_lib_infer_vla_ggml::VlaInput;
using qvac_lib_infer_vla_ggml::VlaModel;
using qvac_lib_infer_vla_ggml::VlaTimingGeneric;

namespace {

// Small sizes keep the buffers tiny; the check does not depend on the values.
constexpr int WIDTH = 4;
constexpr int HEIGHT = 2;
constexpr size_t RGB_CHANNELS = 3;
constexpr size_t PIXEL_ELEMS = RGB_CHANNELS * WIDTH * HEIGHT;
constexpr int PATCH_ELEMS = 10;

VlaHparamsGeneric pixelsHparams() {
  VlaHparamsGeneric hp;
  hp.image_input_mode = VlaHparamsGeneric::ImageInputMode::Pixels;
  return hp;
}

VlaHparamsGeneric patchesHparams(int patchElems) {
  VlaHparamsGeneric hp;
  hp.image_input_mode = VlaHparamsGeneric::ImageInputMode::Patches;
  hp.image_patch_elems = patchElems;
  return hp;
}

// Stands in for a loaded model so the real VlaModel::process() path runs
// without a GGUF. Counts infer() calls: a rejected input must never reach it.
class FakeVlaModel : public IVlaModel {
public:
  FakeVlaModel(VlaHparamsGeneric hp, int* inferCalls)
      : hp_(std::move(hp)), inferCalls_(inferCalls) {}

  const VlaHparamsGeneric& hparams() const override { return hp_; }
  std::string backendName() const override { return "CPU"; }
  bool hasGpu() const override { return false; }

  bool infer(
      const float** /*images*/, int /*nImages*/, int /*imgWidth*/,
      int /*imgHeight*/, const float* /*state*/, int /*stateDim*/,
      const int32_t* /*langTokens*/, const bool* /*langMask*/, int /*langLen*/,
      const float* /*noise*/, float* /*actionsOut*/, int* nActionsOut,
      VlaTimingGeneric* /*timingOut*/) override {
    ++*inferCalls_;
    *nActionsOut = 0;
    depthBins_ = {1, 2, 3};
    return true;
  }

  // Stands in for a depth-reasoning model: every successful infer() leaves a
  // map.
  std::vector<int32_t> lastDepthBins() const override { return depthBins_; }
  void clearLastDepthBins() override { depthBins_.clear(); }
  void setDepthRequest(VlaDepthRequest request) override {
    depthRequest = std::move(request);
  }

  VlaDepthRequest depthRequest;

private:
  VlaHparamsGeneric hp_;
  int* inferCalls_;
  std::vector<int32_t> depthBins_;
};

VlaInput pixelsInput(size_t imageElems) {
  VlaInput in;
  in.images = {std::vector<float>(imageElems)};
  in.imgWidth = WIDTH;
  in.imgHeight = HEIGHT;
  return in;
}

} // namespace

TEST(AddonImageBuffers, PixelsExpectsRgbPlanes) {
  EXPECT_EQ(expectedImageElems(pixelsHparams(), WIDTH, HEIGHT), PIXEL_ELEMS);
}

TEST(AddonImageBuffers, PixelsAcceptsExactBuffers) {
  const std::vector<std::vector<float>> images(
      2, std::vector<float>(PIXEL_ELEMS));
  EXPECT_NO_THROW(validateImageBuffers(images, WIDTH, HEIGHT, pixelsHparams()));
}

TEST(AddonImageBuffers, PixelsRejectsShortAndLongBuffers) {
  const std::vector<std::vector<float>> shortSecond{
      std::vector<float>(PIXEL_ELEMS), std::vector<float>(PIXEL_ELEMS - 1)};
  EXPECT_THROW(
      validateImageBuffers(shortSecond, WIDTH, HEIGHT, pixelsHparams()),
      std::invalid_argument);
  const std::vector<std::vector<float>> longFirst{
      std::vector<float>(PIXEL_ELEMS + 1)};
  EXPECT_THROW(
      validateImageBuffers(longFirst, WIDTH, HEIGHT, pixelsHparams()),
      std::invalid_argument);
}

TEST(AddonImageBuffers, PixelsRejectsNonPositiveSize) {
  EXPECT_THROW(
      expectedImageElems(pixelsHparams(), 0, HEIGHT), std::invalid_argument);
  EXPECT_THROW(
      expectedImageElems(pixelsHparams(), WIDTH, -1), std::invalid_argument);
}

TEST(AddonImageBuffers, PatchesUsesImagePatchElems) {
  const auto hp = patchesHparams(PATCH_ELEMS);
  // The pixel size is ignored: the patch geometry is fixed per model.
  EXPECT_EQ(
      expectedImageElems(hp, WIDTH, HEIGHT), static_cast<size_t>(PATCH_ELEMS));
  const std::vector<std::vector<float>> exact{std::vector<float>(PATCH_ELEMS)};
  EXPECT_NO_THROW(validateImageBuffers(exact, WIDTH, HEIGHT, hp));
  const std::vector<std::vector<float>> shortOne{
      std::vector<float>(PATCH_ELEMS - 1)};
  EXPECT_THROW(
      validateImageBuffers(shortOne, WIDTH, HEIGHT, hp), std::invalid_argument);
}

TEST(AddonImageBuffers, PatchesFailsClosedWithoutPatchElems) {
  EXPECT_THROW(
      expectedImageElems(patchesHparams(0), WIDTH, HEIGHT),
      std::invalid_argument);
}

// Guards the call site in VlaModel::runInternal, not just the helper: dropping
// the validateImageBuffers call there makes this test fail.
TEST(AddonImageBuffers, ProcessRejectsShortImageBeforeInfer) {
  int inferCalls = 0;
  VlaModel model(std::make_unique<FakeVlaModel>(pixelsHparams(), &inferCalls));
  EXPECT_THROW(
      model.process(std::any{pixelsInput(PIXEL_ELEMS - 1)}),
      std::invalid_argument);
  EXPECT_EQ(inferCalls, 0);
}

// A run refused before infer() must not leave the previous run's depth map
// to be read as its own.
TEST(AddonImageBuffers, RejectedRunClearsTheLastDepthMap) {
  int inferCalls = 0;
  VlaModel model(std::make_unique<FakeVlaModel>(pixelsHparams(), &inferCalls));
  model.process(std::any{pixelsInput(PIXEL_ELEMS)});
  ASSERT_FALSE(model.lastDepthBins().empty());
  EXPECT_THROW(
      model.process(std::any{pixelsInput(PIXEL_ELEMS - 1)}),
      std::invalid_argument);
  EXPECT_EQ(inferCalls, 1);
  EXPECT_TRUE(model.lastDepthBins().empty());
}

// The depth request reaches the model before infer(); a frame or cache sent
// to a model without depth reasoning is refused before it.
TEST(AddonDepthRequest, ProcessHandsTheRequestToTheModel) {
  int inferCalls = 0;
  VlaHparamsGeneric hp = pixelsHparams();
  hp.depth_reasoning = true;
  auto fake = std::make_unique<FakeVlaModel>(hp, &inferCalls);
  FakeVlaModel* seen = fake.get();
  VlaModel model(std::move(fake));
  VlaInput in = pixelsInput(PIXEL_ELEMS);
  in.depth.adaptive = false;
  in.depth.cache_bins = {1, 2};
  model.process(std::any{in});
  EXPECT_EQ(inferCalls, 1);
  EXPECT_FALSE(seen->depthRequest.adaptive);
  EXPECT_EQ(seen->depthRequest.cache_bins, in.depth.cache_bins);
}

TEST(AddonDepthRequest, ProcessRejectsADepthFrameWithoutDepthReasoning) {
  int inferCalls = 0;
  VlaModel model(std::make_unique<FakeVlaModel>(pixelsHparams(), &inferCalls));
  VlaInput in = pixelsInput(PIXEL_ELEMS);
  in.depth.frame = {std::vector<uint8_t>(3), 1, 1};
  EXPECT_THROW(model.process(std::any{in}), std::invalid_argument);
  EXPECT_EQ(inferCalls, 0);
}

TEST(AddonImageBuffers, ProcessPassesExactImageToInfer) {
  int inferCalls = 0;
  VlaModel model(std::make_unique<FakeVlaModel>(pixelsHparams(), &inferCalls));
  EXPECT_NO_THROW(model.process(std::any{pixelsInput(PIXEL_ELEMS)}));
  EXPECT_EQ(inferCalls, 1);
}

namespace {

// Small action chunk; the check only compares lengths.
constexpr int CHUNK_SIZE = 3;
constexpr int MAX_ACTION_DIM = 2;
constexpr size_t NOISE_ELEMS = static_cast<size_t>(CHUNK_SIZE) * MAX_ACTION_DIM;

VlaInput pixelsInputWithNoise(size_t noiseElems) {
  VlaInput in = pixelsInput(PIXEL_ELEMS);
  in.noise = std::vector<float>(noiseElems);
  return in;
}

VlaHparamsGeneric noiseHparams() {
  VlaHparamsGeneric hp = pixelsHparams();
  hp.chunk_size = CHUNK_SIZE;
  hp.max_action_dim = MAX_ACTION_DIM;
  return hp;
}

} // namespace

// A direct binding caller can pass any noise length; infer() reads exactly
// chunk_size * max_action_dim floats, so both shorter and longer are rejected.
TEST(AddonNoiseBuffer, ProcessRejectsShortAndLongNoiseBeforeInfer) {
  for (const size_t elems : {NOISE_ELEMS - 1, NOISE_ELEMS + 1}) {
    int inferCalls = 0;
    VlaModel model(std::make_unique<FakeVlaModel>(noiseHparams(), &inferCalls));
    EXPECT_THROW(
        model.process(std::any{pixelsInputWithNoise(elems)}),
        std::invalid_argument)
        << elems;
    EXPECT_EQ(inferCalls, 0) << elems;
  }
}

TEST(AddonNoiseBuffer, ProcessPassesExactNoiseToInfer) {
  int inferCalls = 0;
  VlaModel model(std::make_unique<FakeVlaModel>(noiseHparams(), &inferCalls));
  EXPECT_NO_THROW(model.process(std::any{pixelsInputWithNoise(NOISE_ELEMS)}));
  EXPECT_EQ(inferCalls, 1);
}
