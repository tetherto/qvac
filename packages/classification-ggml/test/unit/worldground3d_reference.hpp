#pragma once

// The WorldGround3D reference pack that QVAC_WORLDGROUND3D_PACK names: one
// folder per upstream reference run, written by make_m2_pack.py,
// pack_to_txt.py and make_m3_pack.py (see docs/worldground3d-conversion.md).
//
//   case.txt        source size and K, the query, the canvas transform and K,
//                   the prompt text, the token ids and the anchors
//   source.rgb      the RGB the reference received; canvas.rgb its canvas
//   detections.txt  the reference detections and output K
//   layout.txt, hidden.f32, ...  head inputs and outputs (some runs only)

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <limits>
#include <numbers>
#include <sstream>
#include <string>
#include <vector>

#include <gtest/gtest.h>

#include "model-interface/worldground3d/WorldGround3DDecode.hpp"
#include "model-interface/worldground3d/WorldGround3DQuery.hpp"

namespace worldground3d_reference {

namespace wg3d = classification_ggml::worldground3d;

inline std::string unhex(const std::string& hex) {
  std::string text;
  for (size_t i = 0; i + 1 < hex.size(); i += 2)
    text.push_back(static_cast<char>(std::stoi(hex.substr(i, 2), nullptr, 16)));
  return text;
}

inline std::vector<uint8_t> readBytes(const std::filesystem::path& path) {
  std::ifstream stream(path, std::ios::binary);
  return {std::istreambuf_iterator<char>(stream), {}};
}

inline std::vector<float> readFloats(const std::filesystem::path& path) {
  std::ifstream stream(path, std::ios::binary | std::ios::ate);
  const auto size = static_cast<size_t>(stream.tellg());
  std::vector<float> values(size / sizeof(float));
  stream.seekg(0);
  stream.read(
      reinterpret_cast<char*>(values.data()),
      static_cast<std::streamsize>(size));
  return values;
}

inline std::vector<double> doubles(std::istringstream& fields) {
  std::vector<double> values;
  std::string value;
  while (fields >> value)
    values.push_back(std::strtod(value.c_str(), nullptr));
  return values;
}

inline std::vector<float> floats(const std::vector<double>& values) {
  return {values.begin(), values.end()};
}

struct PackCase {
  std::string name;
  uint32_t width = 0;
  uint32_t height = 0;
  // Empty when the run had no K.
  std::vector<double> intrinsics;
  wg3d::Query query;
  uint32_t resizedWidth = 0;
  uint32_t resizedHeight = 0;
  std::vector<double> transform;
  std::vector<double> canvasK;
  std::string promptText;
  std::vector<int32_t> tokens;
  std::vector<double> anchors;

  [[nodiscard]] bool visual() const {
    return query.kind == wg3d::QueryKind::Visual;
  }
};

inline PackCase readCase(const std::filesystem::path& directory) {
  PackCase result;
  result.name = directory.filename().string();
  std::ifstream stream(directory / "case.txt");
  std::string line;
  while (std::getline(stream, line)) {
    std::istringstream fields(line);
    std::string key;
    fields >> key;
    if (key == "size") {
      fields >> result.width >> result.height;
    } else if (key == "intrinsics") {
      if (line != "intrinsics none")
        result.intrinsics = doubles(fields);
    } else if (key == "kind") {
      std::string kind;
      fields >> kind;
      result.query.kind = kind == "visual"      ? wg3d::QueryKind::Visual
                          : kind == "referring" ? wg3d::QueryKind::Referring
                                                : wg3d::QueryKind::Category;
    } else if (key == "text") {
      std::string hex;
      fields >> hex;
      result.query.text = unhex(hex);
    } else if (key == "units") {
      std::string units;
      fields >> units;
      result.query.units = units == "pixel" ? wg3d::PromptUnits::Pixel
                                            : wg3d::PromptUnits::Norm1000;
    } else if (key == "prompt") {
      std::string type;
      fields >> type;
      result.query.prompts.push_back(
          {type == "box" ? wg3d::VisualPrompt::Type::Box
                         : wg3d::VisualPrompt::Type::Point,
           doubles(fields)});
    } else if (key == "transform") {
      fields >> result.resizedWidth >> result.resizedHeight;
      result.transform = doubles(fields);
    } else if (key == "canvas_k") {
      result.canvasK = doubles(fields);
    } else if (key == "prompt_text") {
      std::string hex;
      fields >> hex;
      result.promptText = unhex(hex);
    } else if (key == "tokens") {
      int32_t token = 0;
      while (fields >> token)
        result.tokens.push_back(token);
    } else if (key == "anchors") {
      result.anchors = doubles(fields);
    }
  }
  return result;
}

// The runs of the pack that hold `file`, sorted; none without the pack.
inline std::vector<std::filesystem::path> packCases(const char* file) {
  const char* pack = std::getenv("QVAC_WORLDGROUND3D_PACK");
  std::vector<std::filesystem::path> cases;
  if (pack)
    for (const auto& entry : std::filesystem::directory_iterator(pack))
      if (std::filesystem::exists(entry.path() / file))
        cases.push_back(entry.path());
  std::ranges::sort(cases);
  return cases;
}

// layout.txt: the token count and the first image token of the run.
struct Layout {
  uint32_t tokens = 0;
  uint32_t imageStart = 0;
};

inline Layout readLayout(const std::filesystem::path& directory) {
  Layout layout;
  std::ifstream stream(directory / "layout.txt");
  std::string word;
  stream >> word >> layout.tokens >> word >> layout.imageStart;
  return layout;
}

struct ExpectedDetection {
  int promptIndex = -1;
  double score = 0;
  std::vector<double> box2d;
  // center 3, dimensions 3, rotation 9, rpy 3, corners 24; empty if none.
  std::vector<double> geometry;
};

struct ExpectedResult {
  std::string intrinsicsSource;
  std::vector<double> intrinsics;
  std::vector<ExpectedDetection> detections;
};

inline ExpectedResult readDetections(const std::filesystem::path& directory) {
  ExpectedResult result;
  std::ifstream stream(directory / "detections.txt");
  std::string line;
  while (std::getline(stream, line)) {
    std::istringstream fields(line);
    std::string key;
    fields >> key;
    if (key == "intrinsics") {
      fields >> result.intrinsicsSource;
      result.intrinsics = doubles(fields);
      continue;
    }
    ExpectedDetection d;
    fields >> d.promptIndex >> d.score;
    d.box2d.resize(4);
    for (double& v : d.box2d)
      fields >> v;
    std::string rest;
    std::getline(fields, rest);
    if (rest.find("none") == std::string::npos) {
      std::istringstream geometry(rest);
      d.geometry = doubles(geometry);
    }
    result.detections.push_back(d);
  }
  return result;
}

// max |a - b| and max |b| over two equally long arrays.
struct Drift {
  double maxAbs = 0;
  double scale = 0;
  [[nodiscard]] double relative() const {
    return scale > 0 ? maxAbs / scale : maxAbs;
  }
};

// A value that is not finite on either side fails the test, names its
// index, and makes the drift infinite: std::max would drop a NaN.
template <typename A, typename B>
Drift drift(const A& actual, const B& expected) {
  Drift d;
  EXPECT_EQ(actual.size(), expected.size());
  for (size_t i = 0; i < std::min(actual.size(), expected.size()); ++i) {
    const auto a = static_cast<double>(actual[i]);
    const auto e = static_cast<double>(expected[i]);
    if (!std::isfinite(a) || !std::isfinite(e)) {
      ADD_FAILURE() << "value " << i << " is not finite: " << a << ", expected "
                    << e;
      d.maxAbs = std::numeric_limits<double>::infinity();
      continue;
    }
    d.maxAbs = std::max(d.maxAbs, std::abs(a - e));
    d.scale = std::max(d.scale, std::abs(e));
  }
  return d;
}

// Largest allowed (or, from expectDetections, observed) drift of the
// detections from the reference.
struct Tolerances {
  double score = 0;
  double box2d = 0;      // source pixels
  double geometry = 0;   // centre, dimensions and corners, relative; rotation
  double angle = 0;      // radians
  double intrinsics = 0; // relative

  void widen(const Tolerances& other) {
    score = std::max(score, other.score);
    box2d = std::max(box2d, other.box2d);
    geometry = std::max(geometry, other.geometry);
    angle = std::max(angle, other.angle);
    intrinsics = std::max(intrinsics, other.intrinsics);
  }
};

// Checks decoded detections against the reference ones, in order, and
// returns the largest drift seen; each detection's drift is appended to
// `perDetection` when given.
inline Tolerances expectDetections(
    const wg3d::Decoded& decoded, const ExpectedResult& expected, bool visual,
    const Tolerances& tol, std::vector<Tolerances>* perDetection = nullptr) {
  Tolerances seen;
  EXPECT_EQ(decoded.detections.size(), expected.detections.size());
  EXPECT_EQ(decoded.intrinsicsProvided, expected.intrinsicsSource == "input");
  seen.intrinsics = drift(decoded.intrinsics, expected.intrinsics).relative();
  const size_t count =
      std::min(decoded.detections.size(), expected.detections.size());
  for (size_t i = 0; i < count; ++i) {
    SCOPED_TRACE("detection " + std::to_string(i));
    const auto& actual = decoded.detections[i];
    const auto& reference = expected.detections[i];
    if (visual)
      EXPECT_EQ(static_cast<int>(actual.queryIndex), reference.promptIndex);
    Tolerances one;
    one.score = std::abs(actual.score - reference.score);
    one.box2d = drift(actual.box2d, reference.box2d).maxAbs;
    EXPECT_EQ(actual.hasBox3d, !reference.geometry.empty());
    if (actual.hasBox3d && !reference.geometry.empty()) {
      const auto field = [&](size_t offset, size_t size) {
        return std::vector<double>(
            reference.geometry.begin() + static_cast<ptrdiff_t>(offset),
            reference.geometry.begin() + static_cast<ptrdiff_t>(offset + size));
      };
      one.geometry = std::max(
          {drift(actual.center, field(0, 3)).relative(),
           drift(actual.dimensions, field(3, 3)).relative(),
           drift(actual.rotation, field(6, 9)).maxAbs,
           drift(actual.corners, field(18, 24)).relative()});
      const auto rpy = field(15, 3);
      for (int a = 0; a < 3; ++a) {
        // std::max would drop a NaN, as in drift().
        if (!std::isfinite(actual.rpy[a]) || !std::isfinite(rpy[a])) {
          ADD_FAILURE() << "rpy " << a << " is not finite: " << actual.rpy[a]
                        << ", expected " << rpy[a];
          one.angle = std::numeric_limits<double>::infinity();
          continue;
        }
        one.angle = std::max(
            one.angle,
            std::abs(
                std::remainder(actual.rpy[a] - rpy[a], 2 * std::numbers::pi)));
      }
    }
    EXPECT_LE(one.score, tol.score);
    EXPECT_LE(one.box2d, tol.box2d);
    EXPECT_LE(one.geometry, tol.geometry);
    EXPECT_LE(one.angle, tol.angle);
    seen.widen(one);
    if (perDetection)
      perDetection->push_back(one);
  }
  EXPECT_LE(seen.intrinsics, tol.intrinsics);
  return seen;
}

} // namespace worldground3d_reference
