// WorldGround3D preprocessing: the canvas transform, Pillow's BILINEAR
// resampling, the camera intrinsics and the prompt text of each query kind.
// The expected values come from the upstream Python code (Pillow 13.0.0).
//
// QVAC_WORLDGROUND3D_PACK names a directory of reference runs, one folder
// each with case.txt, source.rgb (the RGB the reference received) and
// canvas.rgb; every run's canvas, canvas K, prompt text and anchors must
// match exactly. With QVAC_WORLDGROUND3D_HEAD, _TEXT and _MMPROJ also set,
// the backbone's tokens must match the reference token ids.

#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <iterator>
#include <limits>
#include <memory>
#include <sstream>
#include <string>
#include <tuple>
#include <utility>
#include <vector>

#include <gtest/gtest.h>
#include <inference-addon-cpp/Errors.hpp>
#include <llama/mtmd/mtmd.h>

#include "model-interface/GgmlBackend.hpp"
#include "model-interface/ImagePreprocessor.hpp"
#include "model-interface/worldground3d/WorldGround3DBackbone.hpp"
#include "model-interface/worldground3d/WorldGround3DCanvas.hpp"
#include "model-interface/worldground3d/WorldGround3DHead.hpp"
#include "model-interface/worldground3d/WorldGround3DQuery.hpp"
#include "worldground3d_reference.hpp"

namespace wg3d = classification_ggml::worldground3d;

namespace {

// (x * 37 + y * 91 + c * 53 + x * y * 7) % 256, packed RGB.
std::vector<uint8_t> pattern(uint32_t width, uint32_t height) {
  std::vector<uint8_t> rgb;
  for (uint32_t y = 0; y < height; ++y)
    for (uint32_t x = 0; x < width; ++x)
      for (uint32_t c = 0; c < 3; ++c)
        rgb.push_back(
            static_cast<uint8_t>((x * 37 + y * 91 + c * 53 + x * y * 7) % 256));
  return rgb;
}

wg3d::HeadConfig headConfig() {
  wg3d::HeadConfig config;
  config.canvasWidth = 1024;
  config.canvasHeight = 1024;
  config.padRgb = {128, 128, 128};
  config.promptPrefix = "<|im_start|>user\n<|vision_start|>";
  config.promptSuffix =
      "<|vision_end|>{prompt}<|im_end|>\n<|im_start|>assistant\n<think>\n\n"
      "</think>\n\n";
  config.categoryTemplate =
      "Detect all objects in 3D that match this query: {query}.";
  config.visualHeader =
      "Predict one 3D box for each visual prompt, in the given order. "
      "Coordinates are normalized to 0-1000.\n";
  config.maxVisualPrompts = 100;
  return config;
}

wg3d::Query visual(
    std::vector<wg3d::VisualPrompt> prompts,
    wg3d::PromptUnits units = wg3d::PromptUnits::Norm1000) {
  wg3d::Query query;
  query.kind = wg3d::QueryKind::Visual;
  query.prompts = std::move(prompts);
  query.units = units;
  return query;
}

wg3d::VisualPrompt box(double x1, double y1, double x2, double y2) {
  return {wg3d::VisualPrompt::Type::Box, {x1, y1, x2, y2}};
}

wg3d::VisualPrompt point(double x, double y) {
  return {wg3d::VisualPrompt::Type::Point, {x, y}};
}

void expectInvalid(
    const std::function<void()>& run, const std::string& message) {
  try {
    run();
    FAIL() << "expected InvalidArgument: " << message;
  } catch (const qvac_errors::StatusError& error) {
    EXPECT_NE(std::string(error.what()).find(message), std::string::npos)
        << error.what();
  }
}

TEST(WorldGround3DCanvas, FitsLandscapePortraitAndWideImages) {
  const auto landscape = wg3d::canvasTransform(1920, 1440, 1024, 1024);
  EXPECT_EQ(landscape.resizedWidth, 1024U);
  EXPECT_EQ(landscape.resizedHeight, 768U);
  EXPECT_DOUBLE_EQ(landscape.scaleX, 1024.0 / 1920);
  EXPECT_DOUBLE_EQ(landscape.translateX, 0);
  EXPECT_DOUBLE_EQ(landscape.translateY, 128);

  const auto portrait = wg3d::canvasTransform(1550, 2048, 1024, 1024);
  EXPECT_EQ(portrait.resizedWidth, 775U);
  EXPECT_EQ(portrait.resizedHeight, 1024U);
  EXPECT_DOUBLE_EQ(portrait.translateX, 124);
  EXPECT_DOUBLE_EQ(portrait.translateY, 0);

  const auto wide = wg3d::canvasTransform(1242, 375, 1024, 1024);
  EXPECT_EQ(wide.resizedWidth, 1024U);
  EXPECT_EQ(wide.resizedHeight, 309U);
  EXPECT_DOUBLE_EQ(wide.translateY, 357);

  const auto small = wg3d::canvasTransform(256, 186, 1024, 1024);
  EXPECT_EQ(small.resizedWidth, 1024U);
  EXPECT_EQ(small.resizedHeight, 744U);
  EXPECT_DOUBLE_EQ(small.scaleY, 744.0 / 186);

  EXPECT_THROW(
      (void)wg3d::canvasTransform(0, 10, 1024, 1024), qvac_errors::StatusError);
}

TEST(WorldGround3DCanvas, ResizesLikePillowBilinear) {
  struct Case {
    uint32_t width, height, outWidth, outHeight;
    std::vector<uint8_t> expected;
  };
  const std::vector<Case> cases{
      {13, 9, 5, 4, {106, 131, 143, 120, 135, 146, 126, 124, 134, 115,
                     130, 137, 119, 144, 118, 123, 134, 130, 140, 141,
                     132, 141, 128, 126, 127, 129, 127, 135, 144, 144,
                     115, 147, 122, 128, 130, 113, 144, 134, 127, 124,
                     132, 109, 138, 106, 128, 131, 105, 146, 132, 117,
                     138, 122, 121, 128, 128, 124, 132, 129, 100, 153}},
      {4, 3, 9, 7, {0,   53,  106, 6,   59,  112, 23,  76,  129, 39,  92,  145,
                    56,  109, 162, 72,  125, 178, 88,  141, 194, 105, 158, 211,
                    111, 164, 217, 13,  66,  119, 19,  72,  125, 37,  90,  143,
                    53,  106, 157, 70,  123, 158, 87,  140, 158, 103, 142, 173,
                    121, 143, 190, 127, 143, 196, 52,  105, 158, 59,  112, 165,
                    77,  130, 183, 95,  148, 193, 114, 167, 147, 132, 185, 100,
                    150, 146, 109, 168, 99,  128, 175, 82,  135, 91,  144, 197,
                    98,  151, 204, 118, 171, 224, 137, 190, 229, 157, 210, 135,
                    177, 230, 41,  196, 150, 46,  216, 55,  66,  223, 20,  73,
                    130, 183, 126, 138, 172, 134, 159, 145, 155, 173, 123, 168,
                    146, 144, 124, 118, 165, 80,  133, 129, 92,  153, 84,  113,
                    161, 68,  121, 169, 222, 56,  178, 194, 64,  199, 119, 86,
                    210, 55,  106, 135, 78,  113, 59,  100, 118, 69,  108, 139,
                    91,  113, 160, 100, 116, 169, 182, 235, 32,  191, 201, 41,
                    213, 110, 63,  222, 33,  86,  131, 56,  109, 39,  78,  131,
                    48,  101, 154, 70,  123, 176, 79,  132, 185}},
      // Only the height changes: one vertical pass.
      {6, 10, 6, 4, {79,  132, 127, 123, 118, 171, 109, 162, 110, 153, 101,
                     143, 92,  134, 187, 125, 178, 91,  100, 153, 124, 129,
                     131, 112, 138, 119, 162, 126, 168, 99,  175, 105, 158,
                     112, 165, 95,  115, 157, 139, 110, 112, 134, 136, 158,
                     119, 91,  133, 115, 158, 88,  141, 112, 165, 85,  135,
                     83,  136, 123, 118, 89,  158, 129, 171, 158, 106, 159,
                     146, 141, 112, 99,  152, 89}},
      // Only the width changes: one horizontal pass.
      {10, 6, 4, 6, {37,  90,  143, 120, 173, 195, 152, 113, 94,  52,  93,
                     146, 135, 176, 171, 131, 92,  94,  88,  141, 184, 187,
                     159, 107, 163, 111, 83,  101, 144, 167, 158, 119, 100,
                     90,  131, 184, 75,  128, 169, 174, 156, 116, 126, 138,
                     140, 144, 92,  87,  161, 156, 104, 124, 126, 138, 165,
                     126, 107, 128, 169, 141, 96,  149, 109, 146, 127, 88,
                     122, 144, 146, 77,  130, 125}},
  };
  for (const Case& c : cases) {
    EXPECT_EQ(
        wg3d::resizeBilinearPil(
            pattern(c.width, c.height),
            c.width,
            c.height,
            c.outWidth,
            c.outHeight),
        c.expected)
        << c.width << "x" << c.height << " -> " << c.outWidth << "x"
        << c.outHeight;
  }
}

TEST(WorldGround3DCanvas, KeepsAnImageOfTheResizedSize) {
  const auto rgb = pattern(7, 5);
  EXPECT_EQ(wg3d::resizeBilinearPil(rgb, 7, 5, 7, 5), rgb);
}

TEST(WorldGround3DCanvas, CentresTheImageOnThePad) {
  // 64x32 fills a 64x64 canvas at rows 16..47 without resampling.
  const auto rgb = pattern(64, 32);
  const auto transform = wg3d::canvasTransform(64, 32, 64, 64);
  const auto canvas = wg3d::makeCanvas(rgb, transform, {1, 2, 3});
  ASSERT_EQ(canvas.size(), 64U * 64 * 3);
  for (size_t y = 0; y < 64; ++y) {
    for (size_t x = 0; x < 64; ++x) {
      for (size_t c = 0; c < 3; ++c) {
        const uint8_t got = canvas[(y * 64 + x) * 3 + c];
        if (y < 16 || y >= 48)
          ASSERT_EQ(got, c + 1) << x << "," << y;
        else
          ASSERT_EQ(got, rgb[((y - 16) * 64 + x) * 3 + c]) << x << "," << y;
      }
    }
  }
}

TEST(WorldGround3DCanvas, MapsTheIntrinsicsOntoTheCanvas) {
  // c06_nuscenes_multi: the reference canvas K, float32-exact.
  const std::vector<double> source{
      1266.417203046554,
      0,
      816.2670197447984,
      0,
      1266.417203046554,
      491.50706579294757,
      0,
      0,
      1};
  const auto canvas = wg3d::canvasIntrinsics(
      wg3d::checkIntrinsics(source),
      wg3d::canvasTransform(1600, 900, 1024, 1024));
  const wg3d::Intrinsics expected{
      810.5070190429688F,
      0,
      522.410888671875F,
      0,
      810.5070190429688F,
      538.5645141601562F,
      0,
      0,
      1};
  EXPECT_EQ(canvas, expected);
}

TEST(WorldGround3DCanvas, PlacesThePlaceholderAtTheCentre) {
  EXPECT_EQ(
      wg3d::placeholderIntrinsics(1600, 900),
      (wg3d::Intrinsics{1600, 0, 800, 0, 1600, 450, 0, 0, 1}));
}

TEST(WorldGround3DCanvas, RejectsUnusableIntrinsics) {
  expectInvalid(
      [] { (void)wg3d::checkIntrinsics(std::vector<double>(8, 1)); },
      "finite 3x3 matrix");
  expectInvalid(
      [] {
        (void)wg3d::checkIntrinsics(
            std::vector<double>{NAN, 0, 1, 0, 1, 1, 0, 0, 1});
      },
      "finite 3x3 matrix");
  expectInvalid(
      [] {
        (void)wg3d::checkIntrinsics(
            std::vector<double>{0, 0, 1, 0, 1, 1, 0, 0, 1});
      },
      "focal lengths must be positive");
  expectInvalid(
      [] {
        (void)wg3d::checkIntrinsics(
            std::vector<double>{1, 0, 1, 0, 1, 1, 0, 1, 1});
      },
      "last row [0, 0, 1]");
  // The boxes are decoded without skew, so a K with it is refused.
  for (const int index : {1, 3}) {
    expectInvalid(
        [&] {
          std::vector<double> k{500, 0, 320, 0, 500, 240, 0, 0, 1};
          k[index] = 50;
          (void)wg3d::checkIntrinsics(k);
        },
        "no skew");
  }
  // Values next to the required 0 and 1 that float32 would round onto them.
  const std::vector<std::tuple<int, double, std::string>> neighbours{
      {8, std::nextafter(1.0, 2.0), "last row [0, 0, 1]"},
      {8, std::nextafter(1.0, 0.0), "last row [0, 0, 1]"},
      {6, -std::numeric_limits<double>::denorm_min(), "last row [0, 0, 1]"},
      {7, std::numeric_limits<double>::denorm_min(), "last row [0, 0, 1]"},
      {1, std::numeric_limits<double>::denorm_min(), "no skew"},
      {3, -std::numeric_limits<double>::denorm_min(), "no skew"}};
  for (const auto& [index, value, message] : neighbours) {
    SCOPED_TRACE(index);
    expectInvalid(
        [&] {
          std::vector<double> k{500, 0, 320, 0, 500, 240, 0, 0, 1};
          k[index] = value;
          (void)wg3d::checkIntrinsics(k);
        },
        message);
  }
  // Finite doubles that leave float32's range.
  expectInvalid(
      [] {
        (void)wg3d::checkIntrinsics(
            std::vector<double>{500, 0, 1e100, 0, 500, 256, 0, 0, 1});
      },
      "finite in float32");
  // Finite in float32 but not once mapped onto the canvas: a 100x100 image
  // scales up 10.24 times.
  const auto upscale = wg3d::canvasTransform(100, 100, 1024, 1024);
  expectInvalid(
      [&] {
        (void)wg3d::canvasIntrinsics(
            wg3d::checkIntrinsics(
                std::vector<double>{500, 0, 1e38, 0, 500, 50, 0, 0, 1}),
            upscale);
      },
      "too large for the canvas");
  // Focal lengths the decoder would clamp, or whose product overflows
  // float32. The canvas halves them here: 1e-6 gives 5e-7 against the 1e-6
  // floor, 1e-6 with 1e5 a valid product but one clamped focal, and 1e-30 a
  // product that underflows to 0.
  const auto fit = wg3d::canvasTransform(2048, 1024, 1024, 1024);
  const auto intrinsics = [](double fx, double fy) {
    return wg3d::checkIntrinsics(
        std::vector<double>{fx, 0, 512, 0, fy, 256, 0, 0, 1});
  };
  for (const auto& [fx, fy] : std::vector<std::pair<double, double>>{
           {1e20, 1e20},
           {1e-45, 1e-45},
           {1e-30, 1e-30},
           {1e-6, 1e-6},
           {1e-6, 1e5},
           {1e5, 1e-6}}) {
    expectInvalid(
        [&] { (void)wg3d::canvasIntrinsics(intrinsics(fx, fy), fit); },
        "focal lengths are out of range");
  }
  for (const auto& [fx, fy] : std::vector<std::pair<double, double>>{
           {1e15, 1e15}, {4e-6, 4e-6}, {4e-6, 1e5}}) {
    EXPECT_NO_THROW((void)wg3d::canvasIntrinsics(intrinsics(fx, fy), fit));
  }
}

TEST(WorldGround3DQuery, FormatsACategory) {
  const auto config = headConfig();
  const auto transform = wg3d::canvasTransform(640, 480, 1024, 1024);
  wg3d::Query query;
  query.text = "  chair\n";
  const auto prepared = wg3d::prepareQuery(query, transform, config);
  EXPECT_EQ(prepared.label, "chair");
  EXPECT_EQ(
      prepared.promptText,
      "Detect all objects in 3D that match this query: chair.");
  EXPECT_TRUE(prepared.anchors.empty());

  query.text = " \t";
  EXPECT_EQ(
      wg3d::prepareQuery(query, transform, config).promptText,
      "Detect all objects in 3D that match this query: target.");
  // Braces in the category are text, not template fields.
  query.text = "{query}";
  EXPECT_EQ(
      wg3d::prepareQuery(query, transform, config).promptText,
      "Detect all objects in 3D that match this query: {query}.");
}

TEST(WorldGround3DQuery, PassesAReferringExpressionVerbatim) {
  const auto config = headConfig();
  const auto transform = wg3d::canvasTransform(640, 480, 1024, 1024);
  wg3d::Query query;
  query.kind = wg3d::QueryKind::Referring;
  query.text = " the mug left of the laptop ";
  EXPECT_EQ(
      wg3d::prepareQuery(query, transform, config).promptText,
      "the mug left of the laptop");
  query.text = "\n ";
  expectInvalid(
      [&] { (void)wg3d::prepareQuery(query, transform, config); },
      "referring expression must be non-empty");
  // Python's str.strip() is Unicode-aware: a no-break space, an ideographic
  // space and a line separator are blank too.
  query.text = "\u00a0\u3000\u2028";
  expectInvalid(
      [&] { (void)wg3d::prepareQuery(query, transform, config); },
      "referring expression must be non-empty");
}

TEST(WorldGround3DQuery, StripsUnicodeWhitespaceAsPythonDoes) {
  const auto config = headConfig();
  const auto transform = wg3d::canvasTransform(640, 480, 1024, 1024);
  wg3d::Query query;
  query.kind = wg3d::QueryKind::Referring;
  // U+0085, U+00A0, U+1680, U+2009, U+202F, U+205F and U+3000 around the
  // text are stripped; the ones inside it stay.
  query.text =
      "\u0085\u00a0\u1680 the\u00a0mug\u3000cup \u2009\u202f\u205f\u3000";
  EXPECT_EQ(
      wg3d::prepareQuery(query, transform, config).promptText,
      "the\u00a0mug\u3000cup");
  // Not whitespace to Python: U+180E, U+200B and U+FEFF stay, and so does a
  // lone continuation byte.
  query.text = "\u180e\u200bx\ufeff\x80";
  EXPECT_EQ(
      wg3d::prepareQuery(query, transform, config).promptText,
      "\u180e\u200bx\ufeff\x80");
  // Malformed UTF-8 is not whitespace either: overlong spaces (E0 80 A0,
  // F0 80 80 A0), a lone 0x85 (U+0085 only as C2 85), a surrogate and a
  // truncated sequence all stay.
  for (const std::string& text :
       {std::string("\xe0\x80\xa0") + "x",
        std::string("\xf0\x80\x80\xa0") + "x",
        std::string("\x85") + "x" + "\x85",
        std::string("\xed\xa0\x80") + "x",
        std::string("x") + "\xe3\x80"}) {
    query.text = text;
    EXPECT_EQ(wg3d::prepareQuery(query, transform, config).promptText, text);
  }
  query.kind = wg3d::QueryKind::Category;
  query.text = "\u00a0\u3000";
  EXPECT_EQ(
      wg3d::prepareQuery(query, transform, config).promptText,
      "Detect all objects in 3D that match this query: target.");
}

TEST(WorldGround3DQuery, MapsNorm1000PromptsOntoTheCanvas) {
  // The upstream README example on a 1600x900 image.
  const auto prepared = wg3d::prepareQuery(
      visual({box(120, 450, 380, 900), point(640, 610)}),
      wg3d::canvasTransform(1600, 900, 1024, 1024),
      headConfig());
  EXPECT_EQ(prepared.kind, wg3d::QueryKind::Visual);
  EXPECT_EQ(
      prepared.promptText,
      "Predict one 3D box for each visual prompt, in the given order. "
      "Coordinates are normalized to 0-1000.\n"
      "bbox [120, 472, 380, 725]\npoint [640, 562]");
  EXPECT_EQ(
      prepared.anchors, (std::vector<float>{0.25F, 0.5985F, 0.64F, 0.562F}));
}

TEST(WorldGround3DQuery, RoundsHalfToEven) {
  // On a 2000-pixel canvas a pixel is half a unit: 1 -> 0.5 -> 0 and
  // 3 -> 1.5 -> 2, as numpy.rint rounds.
  const auto transform = wg3d::canvasTransform(2000, 2000, 2000, 2000);
  const auto prepared = wg3d::prepareQuery(
      visual({point(1, 3)}, wg3d::PromptUnits::Pixel), transform, headConfig());
  EXPECT_EQ(
      prepared.promptText.substr(prepared.promptText.rfind('\n') + 1),
      "point [0, 2]");
}

TEST(WorldGround3DQuery, WidensAnEmptyBoxToOneUnit) {
  // 0.2 pixels wide on the canvas: both edges quantize to 500.
  const auto transform = wg3d::canvasTransform(1024, 1024, 1024, 1024);
  const auto prepared = wg3d::prepareQuery(
      visual(
          {box(512, 512, 512.2, 512.2), box(1023.9, 0, 1024, 10)},
          wg3d::PromptUnits::Pixel),
      transform,
      headConfig());
  EXPECT_NE(
      prepared.promptText.find("bbox [500, 500, 501, 501]"), std::string::npos)
      << prepared.promptText;
  EXPECT_NE(
      prepared.promptText.find("bbox [999, 0, 1000, 10]"), std::string::npos)
      << prepared.promptText;
  EXPECT_FLOAT_EQ(prepared.anchors[0], 0.5005F);
}

TEST(WorldGround3DQuery, ClipsBoxesToTheCanvas) {
  // Pixel boxes may overhang the image, as long as they overlap it; points
  // may not. 1024x512 sits at rows 256..767 unscaled.
  const auto transform = wg3d::canvasTransform(1024, 512, 1024, 1024);
  const auto prepared = wg3d::prepareQuery(
      visual({box(-50, -50, 2000, 2000)}, wg3d::PromptUnits::Pixel),
      transform,
      headConfig());
  EXPECT_NE(
      prepared.promptText.find("bbox [0, 201, 1000, 1000]"), std::string::npos)
      << prepared.promptText;
  expectInvalid(
      [&] {
        (void)wg3d::prepareQuery(
            visual({point(1025, 10)}, wg3d::PromptUnits::Pixel),
            transform,
            headConfig());
      },
      "point prompt lies outside the image");
  // Outside the source image but on the canvas padding: still rejected.
  expectInvalid(
      [&] {
        (void)wg3d::prepareQuery(
            visual({point(50, -1)}, wg3d::PromptUnits::Pixel),
            transform,
            headConfig());
      },
      "point prompt lies outside the image");
  expectInvalid(
      [&] {
        (void)wg3d::prepareQuery(
            visual({box(10, -30, 20, -10)}, wg3d::PromptUnits::Pixel),
            transform,
            headConfig());
      },
      "box prompt lies outside the image");
  expectInvalid(
      [&] {
        (void)wg3d::prepareQuery(
            visual({box(10, 512, 20, 600)}, wg3d::PromptUnits::Pixel),
            transform,
            headConfig());
      },
      "box prompt lies outside the image");
  // The edges themselves are on the image.
  EXPECT_NO_THROW((void)wg3d::prepareQuery(
      visual({point(0, 0), point(1024, 512)}, wg3d::PromptUnits::Pixel),
      transform,
      headConfig()));
}

TEST(WorldGround3DQuery, RejectsInvalidVisualPrompts) {
  const auto config = headConfig();
  const auto transform = wg3d::canvasTransform(640, 480, 1024, 1024);
  const auto rejects = [&](wg3d::Query query, const std::string& message) {
    expectInvalid(
        [&] { (void)wg3d::prepareQuery(query, transform, config); }, message);
  };
  rejects(visual({}), "visual queries need 1-100 prompts");
  rejects(
      visual(std::vector<wg3d::VisualPrompt>(101, point(1, 1))),
      "visual queries need 1-100 prompts");
  rejects(
      visual({{wg3d::VisualPrompt::Type::Box, {1, 2}}}),
      "finite [x, y] points or [x1, y1, x2, y2] boxes");
  rejects(visual({point(NAN, 1)}), "finite [x, y] points");
  rejects(visual({point(1001, 1)}), "must lie in [0, 1000]");
  rejects(visual({box(10, 10, 10, 20)}), "positive width and height");
  rejects(
      visual({box(10, 10, 5, 20)}, wg3d::PromptUnits::Pixel),
      "positive width and height");
  rejects(
      visual({box(700, 10, 900, 20)}, wg3d::PromptUnits::Pixel),
      "box prompt lies outside the image");
}

TEST(WorldGround3DQuery, BuildsTheBackboneText) {
  EXPECT_EQ(
      wg3d::backboneText(headConfig(), "a chair", "<__media__>"),
      "<|im_start|>user\n<__media__>a chair<|im_end|>\n<|im_start|>assistant\n"
      "<think>\n\n</think>\n\n");
}

// --- Reference pack -------------------------------------------------------

using namespace worldground3d_reference;

TEST(WorldGround3DReference, MatchesTheReferenceInputs) {
  const auto cases = packCases("case.txt");
  if (cases.empty())
    GTEST_SKIP() << "QVAC_WORLDGROUND3D_PACK is not set";
  const auto config = headConfig();
  for (const auto& directory : cases) {
    SCOPED_TRACE(directory.filename().string());
    const PackCase c = readCase(directory);
    const auto transform = wg3d::canvasTransform(c.width, c.height, 1024, 1024);
    EXPECT_EQ(transform.resizedWidth, c.resizedWidth);
    EXPECT_EQ(transform.resizedHeight, c.resizedHeight);
    EXPECT_EQ(transform.scaleX, c.transform[0]);
    EXPECT_EQ(transform.scaleY, c.transform[1]);
    EXPECT_EQ(transform.translateX, c.transform[2]);
    EXPECT_EQ(transform.translateY, c.transform[3]);

    const auto canvas = wg3d::makeCanvas(
        readBytes(directory / "source.rgb"), transform, config.padRgb);
    const auto expected = readBytes(directory / "canvas.rgb");
    ASSERT_EQ(canvas.size(), expected.size());
    size_t differing = 0;
    for (size_t i = 0; i < canvas.size(); ++i)
      differing += canvas[i] != expected[i];
    EXPECT_EQ(differing, 0U) << "canvas bytes differ";

    const auto source = c.intrinsics.empty()
                            ? wg3d::placeholderIntrinsics(c.width, c.height)
                            : wg3d::checkIntrinsics(c.intrinsics);
    const auto canvasK = wg3d::canvasIntrinsics(source, transform);
    for (size_t i = 0; i < 9; ++i)
      EXPECT_EQ(canvasK[i], static_cast<float>(c.canvasK[i])) << "K " << i;

    const auto prepared = wg3d::prepareQuery(c.query, transform, config);
    EXPECT_EQ(prepared.promptText, c.promptText);
    ASSERT_EQ(prepared.anchors.size(), c.anchors.size());
    for (size_t i = 0; i < c.anchors.size(); ++i)
      EXPECT_EQ(prepared.anchors[i], static_cast<float>(c.anchors[i]));

    // The addon decodes JPEG with stb_image, the reference with libjpeg:
    // report how far the decoded pixels and canvases drift. PNG must match.
    for (const char* extension : {".png", ".jpg"}) {
      const auto encodedPath = directory / (std::string("source") + extension);
      if (!std::filesystem::exists(encodedPath))
        continue;
      uint32_t width = 0;
      uint32_t height = 0;
      const auto decoded = classification_ggml::preprocess::decodeToRgb(
          readBytes(encodedPath), width, height);
      ASSERT_EQ(width, c.width);
      ASSERT_EQ(height, c.height);
      const auto reference = readBytes(directory / "source.rgb");
      const auto decodedCanvas =
          wg3d::makeCanvas(decoded, transform, config.padRgb);
      int sourceMax = 0;
      int canvasMax = 0;
      double canvasSum = 0;
      for (size_t i = 0; i < decoded.size(); ++i)
        sourceMax = std::max(sourceMax, std::abs(decoded[i] - reference[i]));
      for (size_t i = 0; i < decodedCanvas.size(); ++i) {
        const int delta = std::abs(decodedCanvas[i] - expected[i]);
        canvasMax = std::max(canvasMax, delta);
        canvasSum += delta;
      }
      if (std::string(extension) == ".png")
        EXPECT_EQ(sourceMax, 0);
      std::cout << directory.filename().string() << " " << extension
                << " decode max |d| " << sourceMax << ", canvas max |d| "
                << canvasMax << ", canvas mean |d| "
                << canvasSum / static_cast<double>(decodedCanvas.size())
                << "\n";
    }
  }
}

TEST(WorldGround3DReference, TokenizesLikeTheReference) {
  const auto cases = packCases("case.txt");
  const char* headPath = std::getenv("QVAC_WORLDGROUND3D_HEAD");
  const char* textPath = std::getenv("QVAC_WORLDGROUND3D_TEXT");
  const char* mmprojPath = std::getenv("QVAC_WORLDGROUND3D_MMPROJ");
  if (cases.empty() || !headPath || !textPath || !mmprojPath)
    GTEST_SKIP() << "QVAC_WORLDGROUND3D_PACK, _HEAD, _TEXT and _MMPROJ are "
                    "not all set";
  const wg3d::HeadFile head(headPath);
  const auto& config = head.config();
  classification_ggml::GgmlBackends backends("CPU", "", 4, "test");
  const wg3d::Backbone backbone(
      textPath,
      mmprojPath,
      config,
      ggml_backend_get_device(backends.device()),
      4);
  for (const auto& directory : cases) {
    SCOPED_TRACE(directory.filename().string());
    const PackCase c = readCase(directory);
    const auto transform = wg3d::canvasTransform(
        c.width, c.height, config.canvasWidth, config.canvasHeight);
    const auto canvas = wg3d::makeCanvas(
        readBytes(directory / "source.rgb"), transform, config.padRgb);
    const auto prepared = wg3d::prepareQuery(c.query, transform, config);
    const auto prompt = backbone.tokenize(canvas, prepared.promptText);
    const auto& chunks = prompt.chunks;
    // Image positions are -1 here; the reference repeats its image token.
    std::vector<int32_t> tokens;
    for (size_t i = 0; i < mtmd_input_chunks_size(chunks.get()); ++i) {
      const auto* chunk = mtmd_input_chunks_get(chunks.get(), i);
      if (mtmd_input_chunk_get_type(chunk) == MTMD_INPUT_CHUNK_TYPE_TEXT) {
        size_t count = 0;
        const auto* ids = mtmd_input_chunk_get_tokens_text(chunk, &count);
        tokens.insert(tokens.end(), ids, ids + count);
      } else {
        tokens.insert(tokens.end(), mtmd_input_chunk_get_n_tokens(chunk), -1);
      }
    }
    ASSERT_EQ(tokens.size(), c.tokens.size());
    const auto first = std::ranges::find(tokens, -1) - tokens.begin();
    for (size_t i = 0; i < tokens.size(); ++i) {
      if (tokens[i] == -1)
        EXPECT_EQ(c.tokens[i], c.tokens[first]) << "image position " << i;
      else
        EXPECT_EQ(tokens[i], c.tokens[i]) << "position " << i;
    }
  }
  expectInvalid(
      [&] {
        (void)backbone.tokenize(
            std::vector<uint8_t>(
                static_cast<size_t>(config.canvasWidth) * config.canvasHeight *
                    3,
                0),
            std::string("look at ") + mtmd_default_marker());
      },
      "prompt must not contain");
}

} // namespace
