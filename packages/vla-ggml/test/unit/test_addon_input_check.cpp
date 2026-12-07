#include <stdexcept>
#include <vector>

#include <gtest/gtest.h>

#include "addon/AddonCpp.hpp"

using qvac_lib_infer_vla_ggml::expectedImageElems;
using qvac_lib_infer_vla_ggml::validateImageBuffers;
using qvac_lib_infer_vla_ggml::VlaHparamsGeneric;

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
