#include "WorldGround3DConfig.hpp"

#include <algorithm>
#include <cmath>
#include <memory>
#include <set>
#include <string_view>

#include <ggml.h>
#include <gguf.h>
#include <inference-addon-cpp/Errors.hpp>

namespace classification_ggml::worldground3d {
namespace {

using qvac_errors::StatusError;
using qvac_errors::general_error::InvalidArgument;

// 3D regression outputs for the 6D rotation: centre offset (2), depth (1),
// dimensions (3) and rotation (6).
constexpr int64_t REG3D_OUTPUTS = 12;
constexpr int64_t BOX2D_OUTPUTS = 4;
constexpr int64_t CAMERA_OUTPUTS = 4;
constexpr std::string_view SURFACE_PREFIX = "query_surface_xyz.";

[[noreturn]] void fail(const std::string& file, const std::string& detail) {
  throw StatusError(
      InvalidArgument,
      std::string(MODEL_NAME) + " " + file + " GGUF: " + detail);
}

// Typed reads of one metadata key of the head file.
class Metadata {
public:
  explicit Metadata(gguf_context* gguf, std::string file = "head")
      : gguf_(gguf), file_(std::move(file)) {}

  int64_t find(const std::string& key) const {
    const int64_t id = gguf_find_key(gguf_, key.c_str());
    if (id < 0)
      fail(file_, "missing " + key);
    return id;
  }

  bool has(const std::string& key) const {
    return gguf_find_key(gguf_, key.c_str()) >= 0;
  }

  std::string str(const std::string& key) const {
    const int64_t id = find(key);
    if (gguf_get_kv_type(gguf_, id) != GGUF_TYPE_STRING)
      fail(file_, key + " must be a string");
    return gguf_get_val_str(gguf_, id);
  }

  uint32_t u32(const std::string& key) const {
    const int64_t id = find(key);
    switch (gguf_get_kv_type(gguf_, id)) {
    case GGUF_TYPE_UINT32:
      return gguf_get_val_u32(gguf_, id);
    case GGUF_TYPE_INT32: {
      const int32_t value = gguf_get_val_i32(gguf_, id);
      if (value < 0)
        fail(file_, key + " must not be negative");
      return static_cast<uint32_t>(value);
    }
    default:
      fail(file_, key + " must be a 32-bit integer");
    }
  }

  float f32(const std::string& key) const {
    const int64_t id = find(key);
    if (gguf_get_kv_type(gguf_, id) != GGUF_TYPE_FLOAT32)
      fail(file_, key + " must be a 32-bit float");
    const float value = gguf_get_val_f32(gguf_, id);
    if (!std::isfinite(value))
      fail(file_, key + " must be finite");
    return value;
  }

  // An integer array of any signed or unsigned 32-bit element type.
  std::vector<int64_t> integers(const std::string& key) const {
    const int64_t id = find(key);
    if (gguf_get_kv_type(gguf_, id) != GGUF_TYPE_ARRAY)
      fail(file_, key + " must be an array");
    const auto type = gguf_get_arr_type(gguf_, id);
    const size_t count = gguf_get_arr_n(gguf_, id);
    const void* data = gguf_get_arr_data(gguf_, id);
    std::vector<int64_t> values(count);
    for (size_t i = 0; i < count; ++i) {
      if (type == GGUF_TYPE_INT32)
        values[i] = static_cast<const int32_t*>(data)[i];
      else if (type == GGUF_TYPE_UINT32)
        values[i] = static_cast<const uint32_t*>(data)[i];
      else
        fail(file_, key + " must hold 32-bit integers");
    }
    return values;
  }

  std::vector<float> floats(const std::string& key) const {
    const int64_t id = find(key);
    if (gguf_get_kv_type(gguf_, id) != GGUF_TYPE_ARRAY ||
        gguf_get_arr_type(gguf_, id) != GGUF_TYPE_FLOAT32)
      fail(file_, key + " must be an array of 32-bit floats");
    const size_t count = gguf_get_arr_n(gguf_, id);
    const auto* data = static_cast<const float*>(gguf_get_arr_data(gguf_, id));
    std::vector<float> values(data, data + count);
    if (!std::ranges::all_of(values, [](float v) { return std::isfinite(v); }))
      fail(file_, key + " must be finite");
    return values;
  }

private:
  gguf_context* gguf_;
  std::string file_;
};

std::string key(const char* name) {
  return std::string(ARCHITECTURE) + "." + name;
}

uint32_t positive(const Metadata& meta, const char* name, uint32_t max) {
  const uint32_t value = meta.u32(key(name));
  if (value == 0 || value > max)
    fail("head", key(name) + " is out of range");
  return value;
}

float positiveFloat(const Metadata& meta, const char* name) {
  const float value = meta.f32(key(name));
  if (!(value > 0))
    fail("head", key(name) + " must be positive");
  return value;
}

// ne1 of a head matrix whose ne0 is known, for the hidden widths the
// metadata does not record.
uint32_t hiddenWidth(ggml_context* tensors, const char* name) {
  const ggml_tensor* tensor = ggml_get_tensor(tensors, name);
  if (!tensor)
    fail("head", std::string("missing tensor ") + name);
  if (tensor->ne[1] <= 0 || tensor->ne[1] > MAX_WIDTH)
    fail("head", std::string(name) + " has an unsupported shape");
  return static_cast<uint32_t>(tensor->ne[1]);
}

bool isVector(const HeadTensor& tensor) { return tensor.ne1 == 0; }

std::string readBundleId(
    gguf_context* gguf, const std::string& file, const char* architecture) {
  Metadata meta(gguf, file);
  if (meta.str("general.architecture") != architecture)
    fail(file, std::string("expected architecture ") + architecture);
  if (!meta.has(key("bundle_id")))
    fail(
        file,
        "missing " + key("bundle_id") +
            "; stamp it with stamp-worldground3d-bundle.py");
  return meta.str(key("bundle_id"));
}

using GgufFile = std::unique_ptr<gguf_context, decltype(&gguf_free)>;

GgufFile openMetadata(const std::string& path, const std::string& file) {
  GgufFile gguf{gguf_init_from_file(path.c_str(), {true, nullptr}), gguf_free};
  if (!gguf)
    fail(file, "could not read " + path);
  return gguf;
}

} // namespace

HeadConfig readHeadConfig(gguf_context* gguf, ggml_context* tensors) {
  Metadata meta(gguf);
  if (meta.str("general.architecture") != ARCHITECTURE)
    fail("head", std::string("expected architecture ") + ARCHITECTURE);

  HeadConfig config;
  config.bundleId = meta.str(key("bundle_id"));
  if (config.bundleId.size() != 64 ||
      !std::ranges::all_of(config.bundleId, [](char c) {
        return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
      }))
    fail("head", key("bundle_id") + " must be 64 lowercase hex digits");

  for (const int64_t id : meta.integers(key("qwen.layer_inp_ids"))) {
    if (id <= 0 || id > MAX_LAYERS ||
        (!config.layerInpIds.empty() && id <= config.layerInpIds.back()))
      fail(
          "head",
          key("qwen.layer_inp_ids") + " must be increasing positive layer ids");
    config.layerInpIds.push_back(static_cast<uint32_t>(id));
  }
  if (config.layerInpIds.empty())
    fail("head", key("qwen.layer_inp_ids") + " is empty");
  config.hiddenSize = positive(meta, "qwen.hidden_size", MAX_WIDTH);

  const auto canvas = meta.integers(key("image.canvas_size"));
  if (canvas.size() != 2 || canvas[0] <= 0 || canvas[1] <= 0 ||
      canvas[0] % TOKEN_PIXELS || canvas[1] % TOKEN_PIXELS ||
      canvas[0] > 8192 || canvas[1] > 8192)
    fail(
        "head",
        key("image.canvas_size") + " must be two multiples of 32 up to 8192");
  config.canvasWidth = static_cast<uint32_t>(canvas[0]);
  config.canvasHeight = static_cast<uint32_t>(canvas[1]);
  const auto pad = meta.integers(key("image.pad_rgb"));
  if (pad.size() != 3 ||
      !std::ranges::all_of(pad, [](int64_t v) { return v >= 0 && v <= 255; }))
    fail("head", key("image.pad_rgb") + " must be three values in 0..255");
  for (size_t i = 0; i < 3; ++i)
    config.padRgb[i] = static_cast<uint8_t>(pad[i]);
  config.imageTokens = meta.u32(key("image.tokens"));
  if (config.imageTokens != (config.canvasWidth / TOKEN_PIXELS) *
                                (config.canvasHeight / TOKEN_PIXELS))
    fail("head", key("image.tokens") + " does not match the canvas size");

  config.promptPrefix = meta.str(key("prompt.prefix"));
  config.promptSuffix = meta.str(key("prompt.suffix"));
  config.categoryTemplate = meta.str(key("prompt.category_template"));
  config.visualHeader = meta.str(key("prompt.visual_header"));
  const auto once = [](const std::string& text, std::string_view token) {
    const size_t first = text.find(token);
    return first != std::string::npos &&
           text.find(token, first + 1) == std::string::npos;
  };
  if (!config.promptPrefix.ends_with(VISION_START))
    fail("head", key("prompt.prefix") + " must end with <|vision_start|>");
  if (!config.promptSuffix.starts_with(VISION_END))
    fail("head", key("prompt.suffix") + " must start with <|vision_end|>");
  if (!once(config.promptSuffix, "{prompt}"))
    fail("head", key("prompt.suffix") + " must hold {prompt} once");
  if (!once(config.categoryTemplate, "{query}"))
    fail("head", key("prompt.category_template") + " must hold {query} once");
  config.maxVisualPrompts =
      positive(meta, "prompt.max_visual_prompts", MAX_VISUAL_PROMPTS);

  config.width = positive(meta, "decoder.width", MAX_WIDTH);
  config.layers = positive(meta, "decoder.layers", MAX_LAYERS);
  config.heads = positive(meta, "decoder.heads", config.width);
  if (config.width % config.heads)
    fail("head", key("decoder.width") + " must be divisible by the heads");
  config.ffnWidth = positive(meta, "decoder.ffn_width", 4 * MAX_WIDTH);
  config.queries = positive(meta, "decoder.queries", MAX_QUERIES);
  config.pointFrequencies = meta.u32(key("decoder.point_frequencies"));
  if (config.pointFrequencies > 64)
    fail("head", key("decoder.point_frequencies") + " is out of range");
  config.rmsNormEps = positiveFloat(meta, "decoder.rms_norm_eps");

  config.cameraLayerNormEps = positiveFloat(meta, "camera.layer_norm_eps");
  config.focalScale = positiveFloat(meta, "camera.focal_scale");

  if (meta.str(key("box.rotation")) != "rotation_6d")
    fail("head", key("box.rotation") + " must be rotation_6d");
  config.virtualFocal = positiveFloat(meta, "box.virtual_focal");
  config.initDepth = positiveFloat(meta, "box.init_depth");
  config.depthScale = positiveFloat(meta, "box.depth_scale");
  config.dimScale = positiveFloat(meta, "box.dim_scale");
  const auto dims = meta.floats(key("box.init_dims"));
  if (dims.size() != 3 ||
      !std::ranges::all_of(dims, [](float v) { return v > 0; }))
    fail("head", key("box.init_dims") + " must be three positive values");
  std::ranges::copy(dims, config.initDims.begin());
  config.centerOffsetAsinhScale =
      positiveFloat(meta, "box.center_offset_asinh_scale");
  config.centerOffsetAsinhClamp =
      positiveFloat(meta, "box.center_offset_asinh_clamp");

  config.scoreThreshold = meta.f32(key("score_threshold"));
  if (!(config.scoreThreshold >= 0 && config.scoreThreshold <= 1))
    fail("head", key("score_threshold") + " must be in [0, 1]");
  config.topK = positive(meta, "top_k", MAX_QUERIES);

  config.cameraHidden = hiddenWidth(tensors, "camera_intrinsics_head.1.weight");
  config.boxHidden1 =
      hiddenWidth(tensors, "detection_head.box2d_head.net.0.weight");
  config.boxHidden2 =
      hiddenWidth(tensors, "detection_head.box2d_head.net.2.weight");
  config.targetnessHidden =
      hiddenWidth(tensors, "detection_head.targetness_head.net.0.weight");

  // Every tensor must be one the addon reads, with its shape and type, or one
  // of the surface head's.
  std::set<std::string> expected;
  for (const HeadTensor& want : headTensors(config)) {
    const ggml_tensor* tensor = ggml_get_tensor(tensors, want.name.c_str());
    if (!tensor)
      fail("head", "missing tensor " + want.name);
    if (tensor->ne[0] != want.ne0 ||
        tensor->ne[1] != std::max<int64_t>(want.ne1, 1) || tensor->ne[2] != 1 ||
        tensor->ne[3] != 1)
      fail("head", want.name + " has an unexpected shape");
    const bool typeOk = tensor->type == GGML_TYPE_F32 ||
                        (!isVector(want) && tensor->type == GGML_TYPE_F16);
    if (!typeOk)
      fail("head", want.name + " has an unsupported type");
    expected.insert(want.name);
  }
  const int64_t count = gguf_get_n_tensors(gguf);
  for (int64_t i = 0; i < count; ++i) {
    const std::string name = gguf_get_tensor_name(gguf, i);
    if (!expected.contains(name) && !name.starts_with(SURFACE_PREFIX))
      fail("head", "unexpected tensor " + name);
  }
  return config;
}

std::vector<HeadTensor> headTensors(const HeadConfig& config) {
  const int64_t w = config.width;
  const int64_t f = config.ffnWidth;
  const int64_t h = config.hiddenSize;
  std::vector<HeadTensor> tensors{
      {"bridge.context_fusion.projection.weight",
       h * static_cast<int64_t>(config.layerInpIds.size()),
       w},
      {"bridge.context_fusion.norm.weight", w, 0},
  };
  for (uint32_t layer = 0; layer < config.layers; ++layer) {
    const std::string prefix = "bridge.layers." + std::to_string(layer) + ".";
    for (const char* attention : {"self_attention", "cross_attention"}) {
      const std::string name = prefix + attention;
      tensors.push_back({name + ".in_proj_weight", w, 3 * w});
      tensors.push_back({name + ".in_proj_bias", 3 * w, 0});
      tensors.push_back({name + ".out_proj.weight", w, w});
      tensors.push_back({name + ".out_proj.bias", w, 0});
    }
    for (const char* norm :
         {"self_norm", "cross_norm", "memory_norm", "ffn_norm"})
      tensors.push_back({prefix + norm + ".weight", w, 0});
    tensors.push_back({prefix + "ffn.gate_proj.weight", w, f});
    tensors.push_back({prefix + "ffn.up_proj.weight", w, f});
    tensors.push_back({prefix + "ffn.down_proj.weight", f, w});
  }
  tensors.push_back({"bridge.output_norm.weight", w, 0});

  const int64_t c = config.cameraHidden;
  tensors.insert(
      tensors.end(),
      {
          {"camera_intrinsics_head.0.weight", h, 0},
          {"camera_intrinsics_head.0.bias", h, 0},
          {"camera_intrinsics_head.1.weight", h, c},
          {"camera_intrinsics_head.1.bias", c, 0},
          {"camera_intrinsics_head.3.weight", c, CAMERA_OUTPUTS},
          {"camera_intrinsics_head.3.bias", CAMERA_OUTPUTS, 0},
      });

  const int64_t b1 = config.boxHidden1;
  const int64_t b2 = config.boxHidden2;
  for (const auto& [head, outputs] :
       {std::pair{"box2d_head", BOX2D_OUTPUTS},
        std::pair{"reg3d_head", REG3D_OUTPUTS}}) {
    const std::string prefix = std::string("detection_head.") + head + ".net.";
    tensors.insert(
        tensors.end(),
        {
            {prefix + "0.weight", w, b1},
            {prefix + "0.bias", b1, 0},
            {prefix + "2.weight", b1, b2},
            {prefix + "2.bias", b2, 0},
            {prefix + "4.weight", b2, outputs},
            {prefix + "4.bias", outputs, 0},
        });
  }
  const int64_t t = config.targetnessHidden;
  tensors.insert(
      tensors.end(),
      {
          {"detection_head.targetness_head.net.0.weight", w, t},
          {"detection_head.targetness_head.net.0.bias", t, 0},
          {"detection_head.targetness_head.net.2.weight", t, 1},
          {"detection_head.targetness_head.net.2.bias", 1, 0},
      });

  const int64_t e = config.pointEncodingWidth();
  const int64_t q = config.queries;
  tensors.insert(
      tensors.end(),
      {
          {"detr_query_builder.matching_point_projection.net.0.weight", e, w},
          {"detr_query_builder.matching_point_projection.net.0.bias", w, 0},
          {"detr_query_builder.matching_point_projection.net.2.weight", w, w},
          {"detr_query_builder.matching_point_projection.net.2.bias", w, 0},
          {"detr_query_builder.matching_query_table", w, q},
          {"detr_query_builder.matching_reference_logits", 2, q},
      });
  return tensors;
}

void checkCompanionFiles(
    const std::string& textPath, const std::string& mmprojPath,
    const HeadConfig& config) {
  {
    const auto text = openMetadata(textPath, "text");
    if (readBundleId(text.get(), "text", "qwen35") != config.bundleId)
      fail("text", "belongs to another bundle than the head");
    Metadata meta(text.get(), "text");
    if (meta.u32("qwen35.embedding_length") != config.hiddenSize)
      fail("text", "embedding length does not match the head");
    uint32_t layers = meta.u32("qwen35.block_count");
    if (meta.has("qwen35.nextn_predict_layers")) {
      const uint32_t nextn = meta.u32("qwen35.nextn_predict_layers");
      if (nextn >= layers)
        fail("text", "has no decoder layers");
      layers -= nextn;
    }
    if (config.layerInpIds.back() >= layers)
      fail("text", "has fewer layers than the head reads");
  }
  {
    const auto mmproj = openMetadata(mmprojPath, "mmproj");
    if (readBundleId(mmproj.get(), "mmproj", "clip") != config.bundleId)
      fail("mmproj", "belongs to another bundle than the head");
    Metadata meta(mmproj.get(), "mmproj");
    if (meta.str("clip.projector_type") != "qwen3vl_merger")
      fail("mmproj", "expected the qwen3vl_merger projector");
    if (meta.u32("clip.vision.projection_dim") != config.hiddenSize)
      fail("mmproj", "projection width does not match the head");
  }
}

} // namespace classification_ggml::worldground3d
