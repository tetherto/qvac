#pragma once

// The text side of WorldGround3D preprocessing: a category, a referring
// expression or a list of 2D visual prompts becomes the prompt text the
// backbone reads, and visual prompts also become the query anchors of the
// detector. Mirrors the upstream data/prompts.py; the strings are part of the
// checkpoint and come from the head metadata.

#include <cstdint>
#include <string>
#include <vector>

#include "WorldGround3DCanvas.hpp"
#include "WorldGround3DConfig.hpp"

namespace classification_ggml::worldground3d {

enum class QueryKind { Category, Referring, Visual };

struct VisualPrompt {
  enum class Type { Point, Box };
  Type type = Type::Point;
  // [x, y] for a point, [x1, y1, x2, y2] for a box, in the query's units of
  // the source image.
  std::vector<double> coordinates;
};

enum class PromptUnits {
  // 0-1000 across the source image's width and height.
  Norm1000,
  // Source image pixels.
  Pixel,
};

struct Query {
  QueryKind kind = QueryKind::Category;
  // The category or the referring expression.
  std::string text;
  std::vector<VisualPrompt> prompts;
  PromptUnits units = PromptUnits::Norm1000;
};

struct PreparedQuery {
  QueryKind kind = QueryKind::Category;
  // The category or expression as given, without surrounding white space;
  // empty for visual prompts.
  std::string label;
  // The user turn the backbone reads after the image.
  std::string promptText;
  // Visual prompts only: one canvas-normalized [x, y] anchor per prompt.
  std::vector<float> anchors;
};

// Validates the query and builds its prompt text and anchors. Throws
// StatusError(InvalidArgument) for an empty expression, a prompt count
// outside 1..maxVisualPrompts, or prompts outside the image.
PreparedQuery prepareQuery(
    const Query& query, const CanvasTransform& transform,
    const HeadConfig& config);

// The text mtmd tokenizes: the head's prompt prefix and suffix around
// `marker`, without the vision start/end tokens mtmd adds around the image
// itself, and with `promptText` in the suffix.
std::string backboneText(
    const HeadConfig& config, const std::string& promptText,
    const std::string& marker);

} // namespace classification_ggml::worldground3d
