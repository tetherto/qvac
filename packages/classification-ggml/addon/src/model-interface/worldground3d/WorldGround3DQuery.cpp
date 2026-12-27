#include "WorldGround3DQuery.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <string_view>
#include <utility>

#include <inference-addon-cpp/Errors.hpp>

namespace classification_ggml::worldground3d {
namespace {

using qvac_errors::StatusError;
using qvac_errors::general_error::InvalidArgument;

// The units the prompt text and the anchors are quantized to.
constexpr double PROMPT_SCALE = 1000;
constexpr int64_t MAX_UNIT = 1000;

[[noreturn]] void fail(const std::string& detail) {
  throw StatusError(InvalidArgument, std::string(MODEL_NAME) + " " + detail);
}

// The characters Python's str.isspace() accepts: Unicode White_Space plus
// the ASCII separators \x1c-\x1f.
bool isPythonSpace(char32_t c) {
  return c == 0x20 || (c >= 0x09 && c <= 0x0d) || (c >= 0x1c && c <= 0x1f) ||
         c == 0x85 || c == 0xa0 || c == 0x1680 ||
         (c >= 0x2000 && c <= 0x200a) || c == 0x2028 || c == 0x2029 ||
         c == 0x202f || c == 0x205f || c == 0x3000;
}

// What codePointAt returns for a byte that does not start a well-formed
// sequence; not whitespace.
constexpr char32_t INVALID_CODE_POINT = 0xffffffff;

// The UTF-8 code point that starts at text[i] and its length, or
// INVALID_CODE_POINT and 1 for a byte that does not start a well-formed
// sequence: RFC 3629, so no overlong forms, surrogates or values past
// U+10FFFF.
std::pair<char32_t, size_t> codePointAt(std::string_view text, size_t i) {
  const auto lead = static_cast<unsigned char>(text[i]);
  if (lead < 0x80)
    return {lead, 1};
  size_t length = 0;
  char32_t value = 0;
  // The range of the second byte; the later ones are 0x80-0xbf.
  unsigned char low = 0x80;
  unsigned char high = 0xbf;
  if (lead >= 0xc2 && lead <= 0xdf) {
    length = 2;
    value = lead & 0x1fU;
  } else if (lead >= 0xe0 && lead <= 0xef) {
    length = 3;
    value = lead & 0x0fU;
    if (lead == 0xe0)
      low = 0xa0;
    else if (lead == 0xed)
      high = 0x9f;
  } else if (lead >= 0xf0 && lead <= 0xf4) {
    length = 4;
    value = lead & 0x07U;
    if (lead == 0xf0)
      low = 0x90;
    else if (lead == 0xf4)
      high = 0x8f;
  } else {
    return {INVALID_CODE_POINT, 1};
  }
  if (i + length > text.size())
    return {INVALID_CODE_POINT, 1};
  for (size_t k = 1; k < length; ++k) {
    const auto next = static_cast<unsigned char>(text[i + k]);
    if (next < (k == 1 ? low : 0x80) || next > (k == 1 ? high : 0xbf))
      return {INVALID_CODE_POINT, 1};
    value = (value << 6) | (next & 0x3fU);
  }
  return {value, length};
}

// Python str.strip(): whitespace as str.isspace() defines it, on UTF-8 text.
std::string strip(const std::string& text) {
  const std::string_view view(text);
  size_t begin = 0;
  while (begin < view.size()) {
    const auto [c, length] = codePointAt(view, begin);
    if (!isPythonSpace(c))
      break;
    begin += length;
  }
  size_t end = view.size();
  while (end > begin) {
    size_t start = end - 1;
    while (start > begin &&
           (static_cast<unsigned char>(view[start]) & 0xc0U) == 0x80)
      --start;
    const auto [c, length] = codePointAt(view, start);
    if (start + length != end || !isPythonSpace(c))
      break;
    end = start;
  }
  return std::string(view.substr(begin, end - begin));
}

std::string replaceOnce(
    std::string text, std::string_view token, const std::string& value) {
  text.replace(text.find(token), token.size(), value);
  return text;
}

// Prompt coordinates already on the canvas, normalized as upstream's
// normalize_visual_prompt: clipped (boxes) or bounds-checked (points),
// rounded half to even to 0-1000, and boxes kept at least one unit wide.
std::vector<int64_t> quantize(
    VisualPrompt::Type type, std::vector<double> canvas,
    const CanvasTransform& transform) {
  const std::array<double, 2> size{
      static_cast<double>(transform.canvasWidth),
      static_cast<double>(transform.canvasHeight)};
  if (type == VisualPrompt::Type::Box) {
    for (size_t i = 0; i < canvas.size(); ++i)
      canvas[i] = std::clamp(canvas[i], 0.0, size[i % 2]);
    if (canvas[2] <= canvas[0] || canvas[3] <= canvas[1])
      fail("box prompt is empty or outside the image");
  } else {
    for (size_t i = 0; i < canvas.size(); ++i)
      if (canvas[i] < 0 || canvas[i] > size[i % 2])
        fail("point prompt lies outside the image");
  }
  std::vector<int64_t> units(canvas.size());
  for (size_t i = 0; i < canvas.size(); ++i) {
    // std::nearbyint rounds half to even like numpy.rint.
    const double scaled =
        std::nearbyint(canvas[i] / size[i % 2] * PROMPT_SCALE);
    units[i] = std::clamp(static_cast<int64_t>(scaled), int64_t{0}, MAX_UNIT);
  }
  if (type == VisualPrompt::Type::Box) {
    for (size_t axis = 0; axis < 2; ++axis) {
      if (units[axis + 2] <= units[axis]) {
        units[axis] = std::min(units[axis], MAX_UNIT - 1);
        units[axis + 2] = units[axis] + 1;
      }
    }
  }
  return units;
}

std::string
formatUnits(VisualPrompt::Type type, const std::vector<int64_t>& units) {
  std::string text = type == VisualPrompt::Type::Box ? "bbox [" : "point [";
  for (size_t i = 0; i < units.size(); ++i) {
    if (i)
      text += ", ";
    text += std::to_string(units[i]);
  }
  return text + "]";
}

PreparedQuery prepareVisual(
    const Query& query, const CanvasTransform& transform,
    const HeadConfig& config) {
  if (query.prompts.empty() || query.prompts.size() > config.maxVisualPrompts)
    fail(
        "visual queries need 1-" + std::to_string(config.maxVisualPrompts) +
        " prompts");
  PreparedQuery prepared;
  prepared.kind = QueryKind::Visual;
  prepared.promptText = config.visualHeader;
  const std::array<double, 2> source{
      static_cast<double>(transform.sourceWidth),
      static_cast<double>(transform.sourceHeight)};
  const std::array<double, 2> scale{transform.scaleX, transform.scaleY};
  const std::array<double, 2> translate{
      transform.translateX, transform.translateY};
  for (size_t index = 0; index < query.prompts.size(); ++index) {
    const VisualPrompt& prompt = query.prompts[index];
    const bool box = prompt.type == VisualPrompt::Type::Box;
    if (prompt.coordinates.size() != (box ? 4U : 2U) ||
        !std::ranges::all_of(
            prompt.coordinates, [](double v) { return std::isfinite(v); }))
      fail(
          "visual prompts need finite [x, y] points or [x1, y1, x2, y2] boxes");
    std::vector<double> coordinates = prompt.coordinates;
    if (query.units == PromptUnits::Norm1000) {
      for (size_t i = 0; i < coordinates.size(); ++i) {
        if (coordinates[i] < 0 || coordinates[i] > PROMPT_SCALE)
          fail("norm1000 visual prompt coordinates must lie in [0, 1000]");
        coordinates[i] = coordinates[i] / PROMPT_SCALE * source[i % 2];
      }
    }
    if (box &&
        (coordinates[2] <= coordinates[0] || coordinates[3] <= coordinates[1]))
      fail("box prompt must have positive width and height");
    // On the source image: a point inside it, a box that overlaps it. A box
    // may overhang the image; the canvas clips it, as upstream does.
    if (box) {
      if (coordinates[2] <= 0 || coordinates[3] <= 0 ||
          coordinates[0] >= source[0] || coordinates[1] >= source[1])
        fail("box prompt lies outside the image");
    } else if (
        coordinates[0] < 0 || coordinates[0] > source[0] ||
        coordinates[1] < 0 || coordinates[1] > source[1]) {
      fail("point prompt lies outside the image");
    }
    for (size_t i = 0; i < coordinates.size(); ++i)
      coordinates[i] = coordinates[i] * scale[i % 2] + translate[i % 2];
    const auto units = quantize(prompt.type, std::move(coordinates), transform);
    if (index)
      prepared.promptText += "\n";
    prepared.promptText += formatUnits(prompt.type, units);
    if (box) {
      prepared.anchors.push_back(
          static_cast<float>(static_cast<double>(units[0] + units[2]) / 2000));
      prepared.anchors.push_back(
          static_cast<float>(static_cast<double>(units[1] + units[3]) / 2000));
    } else {
      prepared.anchors.push_back(static_cast<float>(units[0] / PROMPT_SCALE));
      prepared.anchors.push_back(static_cast<float>(units[1] / PROMPT_SCALE));
    }
  }
  return prepared;
}

} // namespace

PreparedQuery prepareQuery(
    const Query& query, const CanvasTransform& transform,
    const HeadConfig& config) {
  if (query.kind == QueryKind::Visual)
    return prepareVisual(query, transform, config);
  PreparedQuery prepared;
  prepared.kind = query.kind;
  prepared.label = strip(query.text);
  if (query.kind == QueryKind::Category) {
    // Upstream asks for "target" when the category is blank.
    prepared.promptText = replaceOnce(
        config.categoryTemplate,
        "{query}",
        prepared.label.empty() ? "target" : prepared.label);
  } else {
    if (prepared.label.empty())
      fail("referring expression must be non-empty");
    prepared.promptText = prepared.label;
  }
  return prepared;
}

std::string backboneText(
    const HeadConfig& config, const std::string& promptText,
    const std::string& marker) {
  const std::string prefix = config.promptPrefix.substr(
      0, config.promptPrefix.size() - VISION_START.size());
  const std::string suffix = replaceOnce(
      config.promptSuffix.substr(VISION_END.size()), "{prompt}", promptText);
  return prefix + marker + suffix;
}

} // namespace classification_ggml::worldground3d
