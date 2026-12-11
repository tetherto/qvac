#pragma once

// Shared by the MolmoAct2 parity tests: env lookup, the comparison metrics
// printed next to every stage, and for the adaptive depth tests a small JSON
// reader, the synthetic images of the reference generator and a C++ copy of
// preprocessMolmoAct2Image.

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <fstream>
#include <map>
#include <memory>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

#include "model-interface/molmoact2.hpp"
#include "utils/BackendSelection.hpp"

namespace molmoact2_test {

// Cosine floors against the PyTorch reference dump, per GGUF weight type.
constexpr double MIN_COS_F32 = 0.9999;
constexpr double MIN_COS_F16 = 0.999;
// Per-stage floor for f16 weights, where only the final actions and the last
// text layer carry MIN_COS_F16. The worst f16 stage measured is 0.99976 on
// Metal (a late text layer's V cache), 0.99997 on CPU; this floor catches a
// broken stage, not f16 rounding.
constexpr double MIN_COS_F16_STAGE = 0.99;

// End-to-end gate on the action chunk in the model's normalised [-1, 1]
// units, for every weight type. Cosine on robot units barely rejects a chunk
// that repeats the per-dim mean on every row (0.9989 on the base dump, 0.9999
// on DROID), because joint positions are large and move little within a
// chunk; in normalised units that chunk is off by 0.14 to 0.88 at its worst
// element across the base, DROID and Think-LIBERO dumps. f16 is off by at
// most 9e-4 on Metal (all three dumps) and 4e-4 on CPU (base dump).
constexpr double MAX_ABS_NORMALISED = 0.02;

inline const char* envOrNull(const char* n) {
  const char* v = std::getenv(n);
  return (v != nullptr && v[0] != '\0') ? v : nullptr;
}

// MOLMOACT2_TEST_BACKEND optionally names the GPU family, in the `backend`
// config syntax ("vulkan" forces Vulkan on an NVIDIA host, where the default
// order picks CUDA). Unset keeps the default order.
inline std::vector<std::string> backendOverride() {
  const char* env = envOrNull("MOLMOACT2_TEST_BACKEND");
  if (env == nullptr) {
    return {};
  }
  return vla_backend_selection::parseBackendRequest(env);
}

// The inverse of molmoact2UnnormalizeActions on its clipped range: an
// unnormalised [n, action_dim] chunk back to normalised units. Dims with mask
// 0 were passed through, so they stay.
inline std::vector<float> normaliseActions(
    const std::vector<float>& actions,
    const qvac_lib_infer_vla_ggml::MolmoAct2NormTag& tag) {
  const auto dim = static_cast<size_t>(tag.action_dim);
  if (dim == 0 || actions.size() % dim != 0 || tag.action_q01.size() != dim ||
      tag.action_q99.size() != dim || tag.action_mask.size() != dim) {
    throw std::invalid_argument("normaliseActions: bad shapes");
  }
  std::vector<float> out(actions.size());
  for (size_t i = 0; i < actions.size(); ++i) {
    const size_t d = i % dim;
    const float span = tag.action_q99[d] - tag.action_q01[d];
    if (tag.action_mask[d] == 0) {
      out[i] = actions[i];
    } else if (span > 0.0f) {
      out[i] = 2.0f * (actions[i] - tag.action_q01[d]) / span - 1.0f;
    } else {
      throw std::invalid_argument("normaliseActions: q99 <= q01");
    }
  }
  return out;
}

struct Cmp {
  double cos;
  double rel;
  double max_abs;
};

inline Cmp
compare(const std::vector<float>& got, const std::vector<float>& ref) {
  double dot = 0.0;
  double ng = 0.0;
  double nr = 0.0;
  double nd = 0.0;
  double maxAbs = 0.0;
  for (size_t i = 0; i < ref.size(); ++i) {
    const double g = got[i];
    const double r = ref[i];
    dot += g * r;
    ng += g * g;
    nr += r * r;
    nd += (g - r) * (g - r);
    maxAbs = std::max(maxAbs, std::fabs(g - r));
  }
  return {dot / (std::sqrt(ng) * std::sqrt(nr)), std::sqrt(nd / nr), maxAbs};
}

// ── JSON ────────────────────────────────────────────────────────────────────

// Just enough JSON for the committed reference files: objects, arrays,
// strings without escapes, numbers, booleans and null.
struct Json {
  enum class Kind { Null, Bool, Number, String, Array, Object };
  Kind kind = Kind::Null;
  bool b = false;
  double num = 0.0;
  std::string str;
  std::vector<Json> arr;
  std::map<std::string, Json> obj;

  const Json& operator[](const std::string& key) const {
    auto it = obj.find(key);
    if (kind != Kind::Object || it == obj.end()) {
      throw std::runtime_error("json: missing key " + key);
    }
    return it->second;
  }
  int asInt() const { return static_cast<int>(num); }
  std::vector<int32_t> ints() const {
    std::vector<int32_t> out;
    for (const Json& v : arr) {
      out.push_back(static_cast<int32_t>(v.num));
    }
    return out;
  }
  std::vector<float> floats() const {
    std::vector<float> out;
    for (const Json& v : arr) {
      out.push_back(static_cast<float>(v.num));
    }
    return out;
  }
};

class JsonParser {
public:
  explicit JsonParser(std::string text) : t_(std::move(text)) {}

  Json parse() {
    Json v = value();
    ws();
    if (i_ != t_.size()) {
      throw std::runtime_error("json: trailing characters");
    }
    return v;
  }

private:
  void ws() {
    while (i_ < t_.size() && std::isspace(static_cast<unsigned char>(t_[i_]))) {
      ++i_;
    }
  }
  char peek() {
    ws();
    if (i_ >= t_.size()) {
      throw std::runtime_error("json: unexpected end");
    }
    return t_[i_];
  }
  void expect(char c) {
    if (peek() != c) {
      throw std::runtime_error(std::string("json: expected ") + c);
    }
    ++i_;
  }
  std::string string() {
    expect('"');
    const size_t end = t_.find('"', i_);
    if (end == std::string::npos) {
      throw std::runtime_error("json: unterminated string");
    }
    std::string out = t_.substr(i_, end - i_);
    if (out.find('\\') != std::string::npos) {
      throw std::runtime_error("json: escapes are not supported");
    }
    i_ = end + 1;
    return out;
  }
  bool literal(const char* word) {
    const std::string w(word);
    if (t_.compare(i_, w.size(), w) == 0) {
      i_ += w.size();
      return true;
    }
    return false;
  }
  Json value() {
    Json v;
    const char c = peek();
    if (c == '{') {
      v.kind = Json::Kind::Object;
      ++i_;
      if (peek() == '}') {
        ++i_;
        return v;
      }
      while (true) {
        std::string key = string();
        expect(':');
        v.obj[key] = value();
        if (peek() == ',') {
          ++i_;
          continue;
        }
        expect('}');
        return v;
      }
    }
    if (c == '[') {
      v.kind = Json::Kind::Array;
      ++i_;
      if (peek() == ']') {
        ++i_;
        return v;
      }
      while (true) {
        v.arr.push_back(value());
        if (peek() == ',') {
          ++i_;
          continue;
        }
        expect(']');
        return v;
      }
    }
    if (c == '"') {
      v.kind = Json::Kind::String;
      v.str = string();
      return v;
    }
    if (literal("true") || literal("false")) {
      v.kind = Json::Kind::Bool;
      v.b = t_[i_ - 1] == 'e' && t_[i_ - 2] == 'u';
      return v;
    }
    if (literal("null")) {
      return v;
    }
    size_t used = 0;
    v.kind = Json::Kind::Number;
    v.num = std::stod(t_.substr(i_), &used);
    i_ += used;
    return v;
  }

  std::string t_;
  size_t i_ = 0;
};

inline Json readJson(const std::string& path) {
  std::ifstream f(path);
  if (!f) {
    throw std::runtime_error("cannot open " + path);
  }
  std::stringstream ss;
  ss << f.rdbuf();
  return JsonParser(ss.str()).parse();
}

// A row-major mask string of the reference ("0110..."), 1 = changed.
inline std::vector<uint8_t> maskFromString(const std::string& s) {
  std::vector<uint8_t> out;
  for (char c : s) {
    out.push_back(c == '1' ? 1 : 0);
  }
  return out;
}

// ── Images ──────────────────────────────────────────────────────────────────

constexpr int RGB = 3;
constexpr int UINT8_MAX_LEVEL = 255;

// The generators of scripts/generate_molmoact2_adaptive_depth_reference.py
// (and of the preprocess reference): Knuth multiplicative-hash noise and a
// ramp with steps coprime to 256.
constexpr uint64_t NOISE_MULTIPLIER = 2654435761ULL;
constexpr uint64_t UINT32_MASK = 0xFFFFFFFFULL;
constexpr int NOISE_SHIFT = 24;
constexpr int RAMP_STEP_X = 3;
constexpr int RAMP_STEP_Y = 5;
constexpr int RAMP_STEP_C = 89;
constexpr int BYTE_VALUES = 256;
constexpr uint32_t FNV1A_OFFSET_BASIS = 2166136261U;
constexpr uint32_t FNV1A_PRIME = 16777619U;

struct RgbImage {
  std::vector<uint8_t> pixels;
  int width = 0;
  int height = 0;
};

inline uint32_t fnv1a32(const std::vector<uint8_t>& bytes) {
  uint32_t h = FNV1A_OFFSET_BASIS;
  for (uint8_t b : bytes) {
    h = (h ^ b) * FNV1A_PRIME;
  }
  return h;
}

// apply_edit() of the generator: "halve", "zero" or "checker" over
// [x0, x1) x [y0, y1). The checker squares are `checkerSide` pixels, the
// phase shifted by one per channel.
inline void applyEdit(RgbImage& img, const Json& edit, int checkerSide) {
  const std::string& op = edit["op"].str;
  if (op == "halve") {
    for (uint8_t& p : img.pixels) {
      p = static_cast<uint8_t>(p / 2);
    }
    return;
  }
  const int x0 = edit["x0"].asInt();
  const int y0 = edit["y0"].asInt();
  const int x1 = edit["x1"].asInt();
  const int y1 = edit["y1"].asInt();
  for (int y = y0; y < y1; ++y) {
    for (int x = x0; x < x1; ++x) {
      for (int c = 0; c < RGB; ++c) {
        uint8_t v = 0;
        if (op == "checker") {
          v = (x / checkerSide + y / checkerSide + c) % 2 == 0 ? UINT8_MAX_LEVEL
                                                               : 0;
        } else if (op != "zero") {
          throw std::runtime_error("unknown edit " + op);
        }
        img.pixels[(static_cast<size_t>(y) * img.width + x) * RGB + c] = v;
      }
    }
  }
}

// build() of the generator: a noise or ramp image, then its edits.
inline RgbImage syntheticImage(const Json& spec, int checkerSide) {
  RgbImage img;
  img.width = spec["width"].asInt();
  img.height = spec["height"].asInt();
  img.pixels.resize(static_cast<size_t>(img.width) * img.height * RGB);
  const std::string& kind = spec["kind"].str;
  const auto seed = static_cast<uint64_t>(spec["seed"].num);
  for (int y = 0; y < img.height; ++y) {
    for (int x = 0; x < img.width; ++x) {
      for (int c = 0; c < RGB; ++c) {
        const size_t i = (static_cast<size_t>(y) * img.width + x) * RGB + c;
        if (kind == "noise") {
          img.pixels[i] = static_cast<uint8_t>(
              (((i + seed) * NOISE_MULTIPLIER) & UINT32_MASK) >> NOISE_SHIFT);
        } else if (kind == "ramp") {
          img.pixels[i] = static_cast<uint8_t>(
              (x * RAMP_STEP_X + y * RAMP_STEP_Y + c * RAMP_STEP_C) %
              BYTE_VALUES);
        } else {
          throw std::runtime_error("unknown image kind " + kind);
        }
      }
    }
  }
  for (const Json& e : spec["edits"].arr) {
    applyEdit(img, e, checkerSide);
  }
  return img;
}

// preprocessMolmoAct2Image (src/addon.ts) in C++, for the tests that feed a
// frame the dump does not have. Every expression is evaluated as the JS one
// is: in double, rounded to float where the JS calls Math.fround.
inline std::vector<float>
preprocessMolmoAct2(const RgbImage& img, int size, int patch) {
  struct Axis {
    std::vector<int> lo, hi;
    std::vector<float> wLo, wHi;
  };
  auto axis = [&](int inSize) {
    Axis a;
    a.lo.resize(size);
    a.hi.resize(size);
    a.wLo.assign(size, 0.0f);
    a.wHi.assign(size, 0.0f);
    const auto scale = static_cast<float>(static_cast<double>(inSize) / size);
    for (int i = 0; i < size; ++i) {
      if (inSize == size) {
        a.lo[i] = i;
        a.hi[i] = i;
        a.wLo[i] = 1.0f;
        continue;
      }
      const double src = std::max(
          0.0,
          static_cast<double>(static_cast<float>(
              static_cast<double>(scale) *
                  static_cast<double>(static_cast<float>(i + 0.5)) -
              0.5)));
      const int idx = std::min(static_cast<int>(std::floor(src)), inSize - 1);
      const double frac = std::min(
          1.0,
          std::max(0.0, static_cast<double>(static_cast<float>(src - idx))));
      a.lo[i] = idx;
      a.hi[i] = std::min(idx + 1, inSize - 1);
      a.wHi[i] = static_cast<float>(frac);
      a.wLo[i] = static_cast<float>(1.0 - frac);
    }
    return a;
  };
  auto roundHalfToEven = [](double v) {
    const double up = std::floor(v + 0.5);
    return up - v == 0.5 && std::fmod(up, 2.0) != 0.0 ? up - 1.0 : up;
  };
  auto blend = [](float wa, double a, float wb, double b) {
    const double right = static_cast<float>(static_cast<double>(wb) * b);
    return static_cast<double>(
        static_cast<float>(static_cast<double>(wa) * a + right));
  };
  std::vector<float> levelToUnit(UINT8_MAX_LEVEL + 1);
  for (int l = 0; l <= UINT8_MAX_LEVEL; ++l) {
    const auto f = static_cast<float>(static_cast<double>(l) / UINT8_MAX_LEVEL);
    levelToUnit[l] = static_cast<float>(static_cast<double>(f) * 2 - 1);
  }
  const Axis rows = axis(img.height);
  const Axis cols = axis(img.width);
  const int grid = size / patch;
  const int patchElems = patch * patch * RGB;
  std::vector<float> out(static_cast<size_t>(grid) * grid * patchElems);
  const uint8_t* px = img.pixels.data();
  for (int y = 0; y < size; ++y) {
    const size_t top = static_cast<size_t>(rows.lo[y]) * img.width;
    const size_t bottom = static_cast<size_t>(rows.hi[y]) * img.width;
    for (int x = 0; x < size; ++x) {
      const size_t i00 = (top + cols.lo[x]) * RGB;
      const size_t i01 = (top + cols.hi[x]) * RGB;
      const size_t i10 = (bottom + cols.lo[x]) * RGB;
      const size_t i11 = (bottom + cols.hi[x]) * RGB;
      const size_t outIdx =
          static_cast<size_t>((y / patch) * grid + x / patch) * patchElems +
          static_cast<size_t>((y % patch) * patch + x % patch) * RGB;
      for (int c = 0; c < RGB; ++c) {
        const double upper =
            blend(cols.wLo[x], px[i00 + c], cols.wHi[x], px[i01 + c]);
        const double lower =
            blend(cols.wLo[x], px[i10 + c], cols.wHi[x], px[i11 + c]);
        const double value = blend(rows.wLo[y], upper, rows.wHi[y], lower);
        const int level =
            std::min(UINT8_MAX_LEVEL, static_cast<int>(roundHalfToEven(value)));
        out[outIdx + c] = levelToUnit[level];
      }
    }
  }
  return out;
}

} // namespace molmoact2_test
