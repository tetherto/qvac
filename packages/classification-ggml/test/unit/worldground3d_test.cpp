// WorldGround3D bundle loading. Synthetic GGUFs with a small head check that
// the head metadata, its tensor layout and the companion text/mmproj files
// are validated before any weight is loaded. With QVAC_WORLDGROUND3D_HEAD,
// _TEXT and _MMPROJ set, the real bundle is loaded end to end.

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <functional>
#include <limits>
#include <memory>
#include <random>
#include <stdexcept>
#include <string>
#include <vector>

#include <ggml-backend.h>
#include <ggml.h>
#include <gguf.h>
#include <gtest/gtest.h>
#include <inference-addon-cpp/Errors.hpp>

#include "model-interface/GgmlBackend.hpp"
#include "model-interface/ModelFootprint.hpp"
#include "model-interface/worldground3d/WorldGround3DConfig.hpp"
#include "model-interface/worldground3d/WorldGround3DHead.hpp"
#include "model-interface/worldground3d/WorldGround3DHeadGraph.hpp"
#include "model-interface/worldground3d/WorldGround3DModel.hpp"

namespace wg3d = classification_ggml::worldground3d;

namespace {

const std::string BUNDLE_ID(64, 'a');

// A head small enough to write in a test, shaped like WorldGround3D-2B's.
wg3d::HeadConfig smallConfig() {
  wg3d::HeadConfig config;
  config.bundleId = BUNDLE_ID;
  config.layerInpIds = {2, 7};
  config.hiddenSize = 64;
  config.canvasWidth = 64;
  config.canvasHeight = 96;
  config.padRgb = {128, 128, 128};
  config.imageTokens = 6;
  config.promptPrefix = "<|im_start|>user\n<|vision_start|>";
  config.promptSuffix = "<|vision_end|>{prompt}<|im_end|>\n";
  config.categoryTemplate = "Detect {query}.";
  config.visualHeader = "Visual prompts:\n";
  config.maxVisualPrompts = 100;
  config.width = 32;
  config.layers = 2;
  config.heads = 4;
  config.ffnWidth = 64;
  config.queries = 8;
  config.pointFrequencies = 8;
  config.rmsNormEps = 1.1920929e-07F;
  config.cameraLayerNormEps = 1e-5F;
  config.focalScale = 0.7F;
  config.cameraHidden = 16;
  config.boxHidden1 = 16;
  config.boxHidden2 = 8;
  config.targetnessHidden = 16;
  config.virtualFocal = 900;
  config.initDepth = 10;
  config.depthScale = 2;
  config.dimScale = 2;
  config.initDims = {1, 1, 1};
  config.centerOffsetAsinhScale = 0.25F;
  config.centerOffsetAsinhClamp = 6;
  config.scoreThreshold = 0.35F;
  config.topK = 100;
  return config;
}

std::string key(const std::string& name) { return "worldground3d." + name; }

void setInts(
    gguf_context* gguf, const std::string& name,
    const std::vector<int32_t>& values) {
  gguf_set_arr_data(
      gguf, name.c_str(), GGUF_TYPE_INT32, values.data(), values.size());
}

// The metadata convert-worldground3d.py writes, from `config`.
void setHeadMetadata(gguf_context* gguf, const wg3d::HeadConfig& config) {
  gguf_set_val_str(gguf, "general.architecture", "worldground3d");
  gguf_set_val_str(gguf, key("bundle_id").c_str(), config.bundleId.c_str());
  std::vector<int32_t> layers(
      config.layerInpIds.begin(), config.layerInpIds.end());
  setInts(gguf, key("qwen.layer_inp_ids"), layers);
  gguf_set_val_u32(gguf, key("qwen.hidden_size").c_str(), config.hiddenSize);
  setInts(
      gguf,
      key("image.canvas_size"),
      {static_cast<int32_t>(config.canvasWidth),
       static_cast<int32_t>(config.canvasHeight)});
  setInts(
      gguf,
      key("image.pad_rgb"),
      {config.padRgb[0], config.padRgb[1], config.padRgb[2]});
  gguf_set_val_u32(gguf, key("image.tokens").c_str(), config.imageTokens);
  gguf_set_val_str(
      gguf, key("prompt.prefix").c_str(), config.promptPrefix.c_str());
  gguf_set_val_str(
      gguf, key("prompt.suffix").c_str(), config.promptSuffix.c_str());
  gguf_set_val_str(
      gguf,
      key("prompt.category_template").c_str(),
      config.categoryTemplate.c_str());
  gguf_set_val_str(
      gguf, key("prompt.visual_header").c_str(), config.visualHeader.c_str());
  gguf_set_val_u32(
      gguf, key("prompt.max_visual_prompts").c_str(), config.maxVisualPrompts);
  gguf_set_val_u32(gguf, key("decoder.width").c_str(), config.width);
  gguf_set_val_u32(gguf, key("decoder.layers").c_str(), config.layers);
  gguf_set_val_u32(gguf, key("decoder.heads").c_str(), config.heads);
  gguf_set_val_u32(gguf, key("decoder.ffn_width").c_str(), config.ffnWidth);
  gguf_set_val_u32(gguf, key("decoder.queries").c_str(), config.queries);
  gguf_set_val_u32(
      gguf, key("decoder.point_frequencies").c_str(), config.pointFrequencies);
  gguf_set_val_f32(
      gguf, key("decoder.rms_norm_eps").c_str(), config.rmsNormEps);
  gguf_set_val_f32(
      gguf, key("camera.layer_norm_eps").c_str(), config.cameraLayerNormEps);
  gguf_set_val_f32(gguf, key("camera.focal_scale").c_str(), config.focalScale);
  gguf_set_val_str(gguf, key("box.rotation").c_str(), "rotation_6d");
  gguf_set_val_f32(gguf, key("box.virtual_focal").c_str(), config.virtualFocal);
  gguf_set_val_f32(gguf, key("box.init_depth").c_str(), config.initDepth);
  gguf_set_val_f32(gguf, key("box.depth_scale").c_str(), config.depthScale);
  gguf_set_val_f32(gguf, key("box.dim_scale").c_str(), config.dimScale);
  gguf_set_arr_data(
      gguf,
      key("box.init_dims").c_str(),
      GGUF_TYPE_FLOAT32,
      config.initDims.data(),
      config.initDims.size());
  gguf_set_val_f32(
      gguf,
      key("box.center_offset_asinh_scale").c_str(),
      config.centerOffsetAsinhScale);
  gguf_set_val_f32(
      gguf,
      key("box.center_offset_asinh_clamp").c_str(),
      config.centerOffsetAsinhClamp);
  gguf_set_val_f32(gguf, key("score_threshold").c_str(), config.scoreThreshold);
  gguf_set_val_u32(gguf, key("top_k").c_str(), config.topK);
}

struct TensorSpec {
  std::string name;
  int64_t ne0;
  int64_t ne1; // 0 for a vector
  ggml_type type;
  float value = 0;
};

// The tensors the converter writes: F16 matrices, F32 vectors, each filled
// with a value derived from its position so a load can be checked.
std::vector<TensorSpec> headSpecs(const wg3d::HeadConfig& config) {
  std::vector<TensorSpec> specs;
  for (const auto& tensor : wg3d::headTensors(config))
    specs.push_back(
        {tensor.name,
         tensor.ne0,
         tensor.ne1,
         tensor.ne1 ? GGML_TYPE_F16 : GGML_TYPE_F32,
         static_cast<float>(specs.size() % 7) * 0.5F});
  // The surface head the addon skips.
  specs.push_back(
      {"query_surface_xyz.query.weight", config.width, 0, GGML_TYPE_F32, 1});
  specs.push_back(
      {"query_surface_xyz.head.0.weight",
       config.width + 32,
       config.width,
       GGML_TYPE_F16,
       1});
  return specs;
}

void writeGguf(
    const std::filesystem::path& path, gguf_context* gguf,
    const std::vector<TensorSpec>& specs) {
  size_t bytes = ggml_tensor_overhead() * (specs.size() + 1);
  for (const auto& spec : specs)
    bytes +=
        ggml_row_size(spec.type, spec.ne0) * std::max<int64_t>(spec.ne1, 1) +
        GGML_MEM_ALIGN;
  std::unique_ptr<ggml_context, decltype(&ggml_free)> context{
      ggml_init({bytes, nullptr, false}), ggml_free};
  ASSERT_NE(context, nullptr);
  for (const auto& spec : specs) {
    auto* tensor =
        spec.ne1
            ? ggml_new_tensor_2d(context.get(), spec.type, spec.ne0, spec.ne1)
            : ggml_new_tensor_1d(context.get(), spec.type, spec.ne0);
    if (spec.type == GGML_TYPE_F16) {
      auto* data = static_cast<ggml_fp16_t*>(tensor->data);
      for (int64_t i = 0; i < ggml_nelements(tensor); ++i)
        data[i] = ggml_fp32_to_fp16(spec.value);
    } else if (spec.type == GGML_TYPE_F32) {
      auto* data = static_cast<float*>(tensor->data);
      std::fill(data, data + ggml_nelements(tensor), spec.value);
    } else {
      std::memset(tensor->data, 0, ggml_nbytes(tensor));
    }
    ggml_set_name(tensor, spec.name.c_str());
    gguf_add_tensor(gguf, tensor);
  }
  ASSERT_TRUE(gguf_write_to_file(gguf, path.string().c_str(), false));
}

class WorldGround3DBundleTest : public ::testing::Test {
protected:
  std::filesystem::path directory_;
  wg3d::HeadConfig config_ = smallConfig();
  std::vector<TensorSpec> tensors_ = headSpecs(config_);
  // Edits applied after the regular metadata of each file.
  std::function<void(gguf_context*)> editHead_ = [](gguf_context*) {};
  std::function<void(gguf_context*)> editText_ = [](gguf_context*) {};
  std::function<void(gguf_context*)> editMmproj_ = [](gguf_context*) {};

  void SetUp() override {
    // The binary runs from the build tree, so the files stay out of the
    // source tree and out of the system temp directory.
    directory_ =
        std::filesystem::current_path() /
        ("qvac-worldground3d-" + std::to_string(std::random_device{}()));
    ASSERT_TRUE(std::filesystem::create_directory(directory_));
  }

  void TearDown() override {
    std::error_code error;
    std::filesystem::remove_all(directory_, error);
  }

  [[nodiscard]] std::string head() const {
    return (directory_ / "head.gguf").string();
  }
  [[nodiscard]] std::string text() const {
    return (directory_ / "text.gguf").string();
  }
  [[nodiscard]] std::string mmproj() const {
    return (directory_ / "mmproj.gguf").string();
  }

  void write() {
    std::unique_ptr<gguf_context, decltype(&gguf_free)> gguf{
        gguf_init_empty(), gguf_free};
    setHeadMetadata(gguf.get(), config_);
    editHead_(gguf.get());
    writeGguf(head(), gguf.get(), tensors_);

    gguf.reset(gguf_init_empty());
    gguf_set_val_str(gguf.get(), "general.architecture", "qwen35");
    gguf_set_val_str(gguf.get(), key("bundle_id").c_str(), BUNDLE_ID.c_str());
    gguf_set_val_u32(gguf.get(), "qwen35.embedding_length", config_.hiddenSize);
    gguf_set_val_u32(gguf.get(), "qwen35.block_count", 25);
    gguf_set_val_u32(gguf.get(), "qwen35.nextn_predict_layers", 1);
    editText_(gguf.get());
    writeGguf(text(), gguf.get(), {});

    gguf.reset(gguf_init_empty());
    gguf_set_val_str(gguf.get(), "general.architecture", "clip");
    gguf_set_val_str(gguf.get(), key("bundle_id").c_str(), BUNDLE_ID.c_str());
    gguf_set_val_str(gguf.get(), "clip.projector_type", "qwen3vl_merger");
    gguf_set_val_u32(
        gguf.get(), "clip.vision.projection_dim", config_.hiddenSize);
    editMmproj_(gguf.get());
    writeGguf(mmproj(), gguf.get(), {});
  }

  // Checks the head and its companions the way WorldGround3DModel::load does
  // before it loads any weight.
  void check() {
    const wg3d::HeadFile file(head());
    wg3d::checkCompanionFiles(text(), mmproj(), file.config());
  }

  void expectRejected(const std::string& message) {
    write();
    try {
      check();
      FAIL() << "expected the bundle to be rejected with: " << message;
    } catch (const qvac_errors::StatusError& error) {
      EXPECT_NE(std::string(error.what()).find(message), std::string::npos)
          << error.what();
    }
  }

  TensorSpec& tensor(const std::string& name) {
    for (auto& spec : tensors_)
      if (spec.name == name)
        return spec;
    throw std::runtime_error("no tensor " + name);
  }

  void removeTensor(const std::string& name) {
    std::erase_if(
        tensors_, [&](const TensorSpec& spec) { return spec.name == name; });
  }
};

TEST_F(WorldGround3DBundleTest, ReadsTheHeadConfig) {
  write();
  const wg3d::HeadFile file(head());
  const auto& config = file.config();
  EXPECT_EQ(config.bundleId, BUNDLE_ID);
  EXPECT_EQ(config.layerInpIds, (std::vector<uint32_t>{2, 7}));
  EXPECT_EQ(config.hiddenSize, 64U);
  EXPECT_EQ(config.canvasWidth, 64U);
  EXPECT_EQ(config.canvasHeight, 96U);
  EXPECT_EQ(config.imageTokens, 6U);
  EXPECT_EQ(config.promptSuffix, smallConfig().promptSuffix);
  EXPECT_EQ(config.heads, 4U);
  EXPECT_EQ(config.queries, 8U);
  EXPECT_EQ(config.pointEncodingWidth(), 34U);
  EXPECT_EQ(config.cameraHidden, 16U);
  EXPECT_EQ(config.boxHidden1, 16U);
  EXPECT_EQ(config.boxHidden2, 8U);
  EXPECT_EQ(config.targetnessHidden, 16U);
  EXPECT_FLOAT_EQ(config.rmsNormEps, 1.1920929e-07F);
  EXPECT_FLOAT_EQ(config.scoreThreshold, 0.35F);
  EXPECT_EQ(config.topK, 100U);
  EXPECT_NO_THROW(wg3d::checkCompanionFiles(text(), mmproj(), config));
}

TEST_F(WorldGround3DBundleTest, LoadsTheUsedHeadTensors) {
  write();
  const wg3d::HeadFile file(head());
  auto* cpu = ggml_backend_init_by_type(GGML_BACKEND_DEVICE_TYPE_CPU, nullptr);
  ASSERT_NE(cpu, nullptr);
  {
    const wg3d::HeadWeights weights(file, cpu);
    const auto used = wg3d::headTensors(file.config());
    int count = 0;
    for (auto* t = ggml_get_first_tensor(weights.context()); t;
         t = ggml_get_next_tensor(weights.context(), t))
      ++count;
    EXPECT_EQ(count, static_cast<int>(used.size()));
    EXPECT_THROW(
        (void)weights.get("query_surface_xyz.query.weight"),
        qvac_errors::StatusError);
    EXPECT_GT(weights.bytes(), 0U);
    for (const auto& spec : tensors_) {
      if (spec.name.starts_with("query_surface_xyz."))
        continue;
      auto* tensor = weights.get(spec.name);
      std::vector<float> values(ggml_nelements(tensor));
      if (tensor->type == GGML_TYPE_F16) {
        std::vector<ggml_fp16_t> half(values.size());
        ggml_backend_tensor_get(tensor, half.data(), 0, ggml_nbytes(tensor));
        for (size_t i = 0; i < half.size(); ++i)
          values[i] = ggml_fp16_to_fp32(half[i]);
      } else {
        ggml_backend_tensor_get(tensor, values.data(), 0, ggml_nbytes(tensor));
      }
      EXPECT_EQ(values.front(), spec.value) << spec.name;
      EXPECT_EQ(values.back(), spec.value) << spec.name;
    }
  }
  ggml_backend_free(cpu);
}

TEST_F(WorldGround3DBundleTest, AcceptsAnF32Head) {
  for (auto& spec : tensors_)
    spec.type = GGML_TYPE_F32;
  write();
  EXPECT_NO_THROW(check());
}

TEST_F(WorldGround3DBundleTest, AcceptsUnsignedArrays) {
  editHead_ = [](gguf_context* gguf) {
    const std::vector<uint32_t> ids{2, 7};
    gguf_set_arr_data(
        gguf,
        key("qwen.layer_inp_ids").c_str(),
        GGUF_TYPE_UINT32,
        ids.data(),
        ids.size());
  };
  write();
  EXPECT_NO_THROW(check());
}

TEST_F(WorldGround3DBundleTest, RejectsAnotherArchitecture) {
  editHead_ = [](gguf_context* gguf) {
    gguf_set_val_str(gguf, "general.architecture", "rtmdet-ins");
  };
  expectRejected("expected architecture worldground3d");
}

TEST_F(WorldGround3DBundleTest, RejectsMissingMetadata) {
  editHead_ = [](gguf_context* gguf) {
    gguf_remove_key(gguf, key("decoder.queries").c_str());
  };
  expectRejected("missing worldground3d.decoder.queries");
}

TEST_F(WorldGround3DBundleTest, RejectsMistypedMetadata) {
  editHead_ = [](gguf_context* gguf) {
    gguf_set_val_str(gguf, key("decoder.width").c_str(), "32");
  };
  expectRejected("worldground3d.decoder.width must be a 32-bit integer");
}

TEST_F(WorldGround3DBundleTest, RejectsNegativeIntegers) {
  editHead_ = [](gguf_context* gguf) {
    gguf_set_val_i32(gguf, key("top_k").c_str(), -1);
  };
  expectRejected("worldground3d.top_k must not be negative");
}

TEST_F(WorldGround3DBundleTest, RejectsAMalformedBundleId) {
  editHead_ = [](gguf_context* gguf) {
    gguf_set_val_str(gguf, key("bundle_id").c_str(), "not-a-digest");
  };
  expectRejected("bundle_id must be 64 lowercase hex digits");
}

TEST_F(WorldGround3DBundleTest, RejectsUnorderedLayerIds) {
  editHead_ = [](gguf_context* gguf) {
    setInts(gguf, key("qwen.layer_inp_ids"), {7, 2});
  };
  expectRejected("layer_inp_ids must be increasing positive layer ids");
}

TEST_F(WorldGround3DBundleTest, RejectsLayerZero) {
  editHead_ = [](gguf_context* gguf) {
    setInts(gguf, key("qwen.layer_inp_ids"), {0, 7});
  };
  expectRejected("layer_inp_ids must be increasing positive layer ids");
}

TEST_F(WorldGround3DBundleTest, RejectsACanvasOffTheTokenGrid) {
  editHead_ = [](gguf_context* gguf) {
    setInts(gguf, key("image.canvas_size"), {60, 96});
  };
  expectRejected("canvas_size must be two multiples of 32");
}

TEST_F(WorldGround3DBundleTest, RejectsATokenCountUnlikeTheCanvas) {
  editHead_ = [](gguf_context* gguf) {
    gguf_set_val_u32(gguf, key("image.tokens").c_str(), 4);
  };
  expectRejected("image.tokens does not match the canvas size");
}

TEST_F(WorldGround3DBundleTest, RejectsAPadColourOutOfRange) {
  editHead_ = [](gguf_context* gguf) {
    setInts(gguf, key("image.pad_rgb"), {128, 256, 128});
  };
  expectRejected("pad_rgb must be three values in 0..255");
}

TEST_F(WorldGround3DBundleTest, RejectsASuffixWithoutThePrompt) {
  editHead_ = [](gguf_context* gguf) {
    gguf_set_val_str(gguf, key("prompt.suffix").c_str(), "<|vision_end|>");
  };
  expectRejected("prompt.suffix must hold {prompt} once");
}

TEST_F(WorldGround3DBundleTest, RejectsAPrefixWithoutTheVisionStart) {
  editHead_ = [](gguf_context* gguf) {
    gguf_set_val_str(gguf, key("prompt.prefix").c_str(), "<|im_start|>user\n");
  };
  expectRejected("prompt.prefix must end with <|vision_start|>");
}

TEST_F(WorldGround3DBundleTest, RejectsASuffixWithoutTheVisionEnd) {
  editHead_ = [](gguf_context* gguf) {
    gguf_set_val_str(gguf, key("prompt.suffix").c_str(), "{prompt}<|im_end|>");
  };
  expectRejected("prompt.suffix must start with <|vision_end|>");
}

TEST_F(WorldGround3DBundleTest, RejectsATemplateWithTwoQueries) {
  editHead_ = [](gguf_context* gguf) {
    gguf_set_val_str(
        gguf, key("prompt.category_template").c_str(), "{query} and {query}");
  };
  expectRejected("category_template must hold {query} once");
}

TEST_F(WorldGround3DBundleTest, RejectsTooManyVisualPrompts) {
  editHead_ = [](gguf_context* gguf) {
    gguf_set_val_u32(gguf, key("prompt.max_visual_prompts").c_str(), 101);
  };
  expectRejected("max_visual_prompts is out of range");
}

TEST_F(WorldGround3DBundleTest, RejectsAWidthTheHeadsDoNotDivide) {
  editHead_ = [](gguf_context* gguf) {
    gguf_set_val_u32(gguf, key("decoder.heads").c_str(), 5);
  };
  expectRejected("decoder.width must be divisible by the heads");
}

TEST_F(WorldGround3DBundleTest, RejectsANonPositiveEpsilon) {
  editHead_ = [](gguf_context* gguf) {
    gguf_set_val_f32(gguf, key("decoder.rms_norm_eps").c_str(), 0);
  };
  expectRejected("decoder.rms_norm_eps must be positive");
}

TEST_F(WorldGround3DBundleTest, RejectsANonFiniteScale) {
  editHead_ = [](gguf_context* gguf) {
    gguf_set_val_f32(
        gguf,
        key("box.depth_scale").c_str(),
        std::numeric_limits<float>::infinity());
  };
  expectRejected("box.depth_scale must be finite");
}

TEST_F(WorldGround3DBundleTest, RejectsAnotherRotation) {
  editHead_ = [](gguf_context* gguf) {
    gguf_set_val_str(gguf, key("box.rotation").c_str(), "quaternion");
  };
  expectRejected("box.rotation must be rotation_6d");
}

TEST_F(WorldGround3DBundleTest, RejectsAThresholdAboveOne) {
  editHead_ = [](gguf_context* gguf) {
    gguf_set_val_f32(gguf, key("score_threshold").c_str(), 1.5F);
  };
  expectRejected("score_threshold must be in [0, 1]");
}

TEST_F(WorldGround3DBundleTest, RejectsAMissingTensor) {
  removeTensor("bridge.layers.1.ffn.down_proj.weight");
  expectRejected("missing tensor bridge.layers.1.ffn.down_proj.weight");
}

TEST_F(WorldGround3DBundleTest, RejectsAWrongShape) {
  tensor("detr_query_builder.matching_query_table").ne1 += 1;
  expectRejected("matching_query_table has an unexpected shape");
}

TEST_F(WorldGround3DBundleTest, RejectsAMatrixForAVector) {
  auto& norm = tensor("bridge.output_norm.weight");
  norm.ne1 = 2;
  expectRejected("bridge.output_norm.weight has an unexpected shape");
}

TEST_F(WorldGround3DBundleTest, RejectsAnF16Vector) {
  tensor("bridge.output_norm.weight").type = GGML_TYPE_F16;
  expectRejected("bridge.output_norm.weight has an unsupported type");
}

TEST_F(WorldGround3DBundleTest, AcceptsAOneColumnMatrixInF16) {
  // targetness net.2 maps to one score: a matrix with a single column.
  EXPECT_EQ(
      tensor("detection_head.targetness_head.net.2.weight").type,
      GGML_TYPE_F16);
  write();
  EXPECT_NO_THROW(check());
}

TEST_F(WorldGround3DBundleTest, RejectsAQuantizedMatrix) {
  auto& matrix = tensor("bridge.layers.0.ffn.up_proj.weight");
  matrix.type = GGML_TYPE_Q8_0;
  expectRejected("up_proj.weight has an unsupported type");
}

TEST_F(WorldGround3DBundleTest, RejectsAnUnexpectedTensor) {
  tensors_.push_back({"bridge.extra.weight", 4, 0, GGML_TYPE_F32});
  expectRejected("unexpected tensor bridge.extra.weight");
}

TEST_F(WorldGround3DBundleTest, RejectsADerivedWidthThatDisagrees) {
  // The second box layer's input must be the first layer's output width.
  tensor("detection_head.box2d_head.net.2.weight").ne0 = 12;
  expectRejected("box2d_head.net.2.weight has an unexpected shape");
}

TEST_F(WorldGround3DBundleTest, RejectsATextModelOfAnotherBundle) {
  editText_ = [](gguf_context* gguf) {
    gguf_set_val_str(
        gguf, key("bundle_id").c_str(), std::string(64, 'b').c_str());
  };
  expectRejected("text GGUF: belongs to another bundle");
}

TEST_F(WorldGround3DBundleTest, RejectsAnUnstampedProjector) {
  editMmproj_ = [](gguf_context* gguf) {
    gguf_remove_key(gguf, key("bundle_id").c_str());
  };
  expectRejected("stamp it with stamp-worldground3d-bundle.py");
}

TEST_F(WorldGround3DBundleTest, RejectsSwappedCompanions) {
  write();
  const wg3d::HeadFile file(head());
  EXPECT_THROW(
      wg3d::checkCompanionFiles(mmproj(), text(), file.config()),
      qvac_errors::StatusError);
}

TEST_F(WorldGround3DBundleTest, RejectsATextModelOfAnotherWidth) {
  editText_ = [](gguf_context* gguf) {
    gguf_set_val_u32(gguf, "qwen35.embedding_length", 128);
  };
  expectRejected("embedding length does not match the head");
}

TEST_F(WorldGround3DBundleTest, RejectsATextModelWithTooFewLayers) {
  // Layer 7 is the last the head reads; 8 blocks minus the MTP block leave 7.
  editText_ = [](gguf_context* gguf) {
    gguf_set_val_u32(gguf, "qwen35.block_count", 8);
  };
  expectRejected("has fewer layers than the head reads");
}

TEST_F(WorldGround3DBundleTest, RejectsAnotherProjector) {
  editMmproj_ = [](gguf_context* gguf) {
    gguf_set_val_str(gguf, "clip.projector_type", "qwen25vl_merger");
  };
  expectRejected("expected the qwen3vl_merger projector");
}

TEST_F(WorldGround3DBundleTest, RejectsAProjectorOfAnotherWidth) {
  editMmproj_ = [](gguf_context* gguf) {
    gguf_set_val_u32(gguf, "clip.vision.projection_dim", 32);
  };
  expectRejected("projection width does not match the head");
}

TEST_F(WorldGround3DBundleTest, RejectsAMissingFile) {
  write();
  std::filesystem::remove(text());
  EXPECT_THROW(check(), qvac_errors::StatusError);
}

TEST_F(WorldGround3DBundleTest, RejectsATruncatedHead) {
  write();
  std::filesystem::resize_file(head(), std::filesystem::file_size(head()) - 64);
  EXPECT_THROW(wg3d::HeadFile{head()}, qvac_errors::StatusError);
}

TEST_F(WorldGround3DBundleTest, ModelChecksTheBundleBeforeLoading) {
  editMmproj_ = [](gguf_context* gguf) {
    gguf_set_val_str(
        gguf, key("bundle_id").c_str(), std::string(64, 'c').c_str());
  };
  write();
  wg3d::WorldGround3DModel model(
      wg3d::Config{head(), text(), mmproj(), "", "CPU", 1});
  try {
    model.load();
    FAIL() << "expected the mixed bundle to be rejected";
  } catch (const qvac_errors::StatusError& error) {
    EXPECT_NE(
        std::string(error.what()).find("another bundle"), std::string::npos)
        << error.what();
  }
  EXPECT_THROW((void)model.headConfig(), qvac_errors::StatusError);
}

// The measured head equals what a loaded head reaches once it has run the
// category and the visual graph the measurement sizes, on the CPU and on the
// default device.
TEST_F(WorldGround3DBundleTest, MeasuresTheHeadAsItRuns) {
  write();
  const wg3d::HeadFile file(head());
  const auto& config = file.config();
  constexpr uint32_t tokens = 64;
  const size_t tokenWidth = config.layerInpIds.size() * config.hiddenSize;
  const std::vector<float> hidden(tokens * tokenWidth, 0.01F);
  const std::vector<float> anchors(2 * config.maxVisualPrompts, 0.5F);
  for (const std::string backend : {"CPU", ""}) {
    const classification_ggml::GgmlBackends backends(
        backend,
        "",
        4,
        wg3d::MODEL_NAME,
        classification_ggml::GgmlBackends::OpenClPolicy::Disallow);
    const wg3d::HeadWeights measureOnly(
        file, backends.device(), wg3d::HeadWeights::MeasureOnly{});
    const auto measured = wg3d::HeadGraph::measure(
        measureOnly, config, backends.device(), backends.cpu(), tokens);

    const wg3d::HeadWeights weights(file, backends.device());
    EXPECT_EQ(measureOnly.bytes(), weights.bytes()) << backend;
    EXPECT_EQ(measureOnly.largestTensorBytes(), weights.largestTensorBytes());
    wg3d::HeadGraph graph(weights, config, backends.device(), backends.cpu());
    (void)graph.run({hidden, tokens, 0, {}});
    (void)graph.run({hidden, tokens, 0, anchors});
    const auto loaded = graph.allocatedBuffers();
    EXPECT_GT(measured.deviceComputeBytes, 0U) << backend;
    EXPECT_EQ(measured.deviceComputeBytes, loaded.deviceComputeBytes)
        << backend;
    EXPECT_EQ(measured.cpuComputeBytes, loaded.cpuComputeBytes) << backend;
    EXPECT_EQ(measured.cpuWorkBytes, loaded.cpuWorkBytes) << backend;
    EXPECT_THROW(
        (void)wg3d::HeadGraph::measure(
            measureOnly,
            config,
            backends.device(),
            backends.cpu(),
            config.imageTokens - 1),
        qvac_errors::StatusError);
  }
}

// A fit reads the same files a load reads, and throws as the load does.
TEST_F(WorldGround3DBundleTest, MeasuringNeedsTheWholeBundle) {
  write();
  const auto measure = [&](const std::string& text, const std::string& mmproj) {
    (void)wg3d::WorldGround3DModel::measure(
        {head(), text, mmproj, "", "CPU", 4}, 1280, 720);
  };
  const auto expectInvalid = [](const std::function<void()>& call,
                                const std::string& message) {
    try {
      call();
      FAIL() << "expected InvalidArgument with: " << message;
    } catch (const qvac_errors::StatusError& error) {
      EXPECT_NE(std::string(error.what()).find(message), std::string::npos)
          << error.what();
    }
  };
  expectInvalid([&] { measure("", mmproj()); }, "needs textModelPath");
  expectInvalid([&] { measure(text(), ""); }, "needs textModelPath");
  // The synthetic text GGUF has metadata only, so llama cannot read it.
  expectInvalid([&] { measure(text(), mmproj()); }, "could not read the text");
  expectInvalid(
      [&] {
        (void)wg3d::WorldGround3DModel::measure(
            {head(), text(), mmproj(), "", "CPU", 4}, 0, 720);
      },
      "images must have");
  expectInvalid(
      [&] {
        (void)classification_ggml::measureFootprint(
            head(), "CPU", "", 1280, 720);
      },
      "needs textModelPath");
}

TEST(WorldGround3DLayout, MatchesTheConvertedHead) {
  // WorldGround3D-2B's head: 133 tensors, 12 of them the unused surface head.
  wg3d::HeadConfig config = smallConfig();
  config.layers = 6;
  EXPECT_EQ(wg3d::headTensors(config).size(), 121U);
}

// The tiny head convert-worldground3d.py writes from a sidecar in upstream's
// layout; test_convert_worldground3d.py keeps the fixture current. The
// loader reads the converter's metadata and tensors, and the head runs on
// them, in category and visual mode.
TEST(WorldGround3DLayout, LoadsAndRunsAConvertedHead) {
  const auto path = std::filesystem::path(QVAC_TEST_FIXTURES_DIR) /
                    "worldground3d-head-tiny.gguf";
  const wg3d::HeadFile file(path.string());
  const auto& config = file.config();
  EXPECT_EQ(config.layerInpIds, (std::vector<uint32_t>{2, 7}));
  EXPECT_EQ(config.hiddenSize, 16U);
  EXPECT_EQ(config.canvasWidth, 1024U);
  EXPECT_EQ(config.imageTokens, 1024U);
  EXPECT_EQ(config.width, 8U);
  EXPECT_EQ(config.layers, 2U);
  EXPECT_EQ(config.heads, 2U);
  EXPECT_EQ(config.ffnWidth, 16U);
  EXPECT_EQ(config.queries, 4U);
  EXPECT_EQ(config.pointEncodingWidth(), 14U);
  EXPECT_EQ(config.cameraHidden, 8U);
  EXPECT_EQ(config.boxHidden1, 8U);
  EXPECT_EQ(config.boxHidden2, 4U);
  EXPECT_EQ(config.targetnessHidden, 8U);
  EXPECT_EQ(config.topK, 4U);
  EXPECT_EQ(wg3d::headTensors(config).size(), 61U);

  const classification_ggml::GgmlBackends backends(
      "CPU",
      "",
      2,
      wg3d::MODEL_NAME,
      classification_ggml::GgmlBackends::OpenClPolicy::Disallow);
  const wg3d::HeadWeights weights(file, backends.device());
  wg3d::HeadGraph graph(weights, config, backends.device(), backends.cpu());
  constexpr uint32_t imageStart = 3;
  const uint32_t tokens = imageStart + config.imageTokens + 5;
  const size_t tokenWidth = config.layerInpIds.size() * config.hiddenSize;
  std::vector<float> hidden(tokens * tokenWidth);
  for (size_t i = 0; i < hidden.size(); ++i)
    hidden[i] = static_cast<float>(i % 13) * 0.05F - 0.3F;
  const std::vector<float> anchors{0.25F, 0.5F, 0.75F, 0.1F};
  for (const auto& run :
       {graph.run({hidden, tokens, imageStart, {}}),
        graph.run({hidden, tokens, imageStart, anchors})}) {
    EXPECT_EQ(run.logits.size(), run.queries);
    EXPECT_EQ(run.reg3d.size(), run.queries * 12U);
    for (const auto& values : {run.logits, run.boxLogits, run.reg3d})
      EXPECT_TRUE(std::ranges::all_of(values, [](float v) {
        return std::isfinite(v);
      }));
    EXPECT_TRUE(std::ranges::all_of(run.camera, [](float v) {
      return std::isfinite(v);
    }));
  }
}

// The real bundle, from the paths in the environment.
TEST(WorldGround3DModelTest, LoadsTheBundle) {
  const char* headPath = std::getenv("QVAC_WORLDGROUND3D_HEAD");
  const char* textPath = std::getenv("QVAC_WORLDGROUND3D_TEXT");
  const char* mmprojPath = std::getenv("QVAC_WORLDGROUND3D_MMPROJ");
  if (!headPath || !textPath || !mmprojPath)
    GTEST_SKIP() << "QVAC_WORLDGROUND3D_HEAD, _TEXT and _MMPROJ are not set";
  const char* backend = std::getenv("QVAC_WORLDGROUND3D_BACKEND");
  wg3d::WorldGround3DModel model(
      wg3d::Config{
          headPath, textPath, mmprojPath, "", backend ? backend : "", 4});
  model.load();
  const auto config = model.headConfig();
  EXPECT_EQ(config.layerInpIds, (std::vector<uint32_t>{2, 7, 12, 17, 22}));
  EXPECT_EQ(config.hiddenSize, 2048U);
  EXPECT_EQ(config.imageTokens, 1024U);
  EXPECT_EQ(config.width, 1024U);
  EXPECT_EQ(config.layers, 6U);
  EXPECT_EQ(config.queries, 600U);
  EXPECT_EQ(config.pointEncodingWidth(), 34U);
  EXPECT_EQ(config.cameraHidden, 256U);
  EXPECT_EQ(config.boxHidden1, 512U);
  EXPECT_EQ(config.boxHidden2, 256U);
  EXPECT_EQ(config.targetnessHidden, 512U);
  bool reportedHead = false;
  for (const auto& [name, value] : model.runtimeStats())
    if (name == "head_weight_bytes")
      reportedHead = std::get<int64_t>(value) > 0;
  EXPECT_TRUE(reportedHead);
}

} // namespace
