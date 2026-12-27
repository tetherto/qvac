#pragma once

// The WorldGround3D-2B bundle: a Qwen3.5 text GGUF, its mmproj GGUF and the
// detector head GGUF that convert-worldground3d.py writes. The head carries
// every constant the addon needs as worldground3d.* metadata; the three files
// carry the same worldground3d.bundle_id.

#include <array>
#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

struct gguf_context;
struct ggml_context;

namespace classification_ggml::worldground3d {

inline constexpr const char* ARCHITECTURE = "worldground3d";
inline constexpr const char* MODEL_NAME = "WorldGround3D-2B";
// The tokens around the image in the prompt. mtmd adds them itself, so the
// head's prompt prefix must end with the first and its suffix start with the
// second.
inline constexpr std::string_view VISION_START = "<|vision_start|>";
inline constexpr std::string_view VISION_END = "<|vision_end|>";

// Pixels per merged image token: 16-pixel patches, merged 2x2.
inline constexpr uint32_t TOKEN_PIXELS = 32;
// Upper bounds on the head shapes, far above WorldGround3D-2B's, that keep
// the size arithmetic of a crafted file in range.
inline constexpr uint32_t MAX_WIDTH = 16384;
inline constexpr uint32_t MAX_QUERIES = 4096;
inline constexpr uint32_t MAX_LAYERS = 64;
inline constexpr uint32_t MAX_VISUAL_PROMPTS = 100;
// Head files hold F32 and F16 tensors only; anything larger than this is not
// a WorldGround3D head.
inline constexpr uint64_t MAX_HEAD_BYTES = uint64_t{2} * 1024 * 1024 * 1024;

struct HeadConfig {
  std::string bundleId;

  // Backbone interface: llama_set_embeddings_layer_inp ids, in fusion order.
  std::vector<uint32_t> layerInpIds;
  uint32_t hiddenSize = 0;

  // Image canvas: aspect-preserving bilinear fit, centred, padded.
  uint32_t canvasWidth = 0;
  uint32_t canvasHeight = 0;
  std::array<uint8_t, 3> padRgb{};
  uint32_t imageTokens = 0;

  // Prompt layout around the image: the prefix ends with VISION_START, the
  // suffix starts with VISION_END and holds "{prompt}", the category
  // template holds "{query}".
  std::string promptPrefix;
  std::string promptSuffix;
  std::string categoryTemplate;
  std::string visualHeader;
  uint32_t maxVisualPrompts = 0;

  // Decoder.
  uint32_t width = 0;
  uint32_t layers = 0;
  uint32_t heads = 0;
  uint32_t ffnWidth = 0;
  uint32_t queries = 0;
  uint32_t pointFrequencies = 0;
  float rmsNormEps = 0;

  // Camera head.
  float cameraLayerNormEps = 0;
  float focalScale = 0;
  uint32_t cameraHidden = 0;

  // Detection heads: two hidden layers for the box heads, one for targetness.
  uint32_t boxHidden1 = 0;
  uint32_t boxHidden2 = 0;
  uint32_t targetnessHidden = 0;

  // Box decoding.
  float virtualFocal = 0;
  float initDepth = 0;
  float depthScale = 0;
  float dimScale = 0;
  std::array<float, 3> initDims{};
  float centerOffsetAsinhScale = 0;
  float centerOffsetAsinhClamp = 0;

  // Selection defaults.
  float scoreThreshold = 0;
  uint32_t topK = 0;

  // Width of the Fourier point encoding: 2 * (2 * frequencies + 1).
  [[nodiscard]] uint32_t pointEncodingWidth() const {
    return 2 * (2 * pointFrequencies + 1);
  }
};

// One tensor the addon reads from the head file.
struct HeadTensor {
  std::string name;
  int64_t ne0 = 0;
  int64_t ne1 = 0; // 0 for a vector; a matrix may have one column
};

// Reads and checks the head metadata and tensor layout. `tensors` is the
// no_alloc context gguf_init_from_file filled. Throws
// StatusError(InvalidArgument) naming the first problem.
HeadConfig readHeadConfig(gguf_context* gguf, ggml_context* tensors);

// The tensors the addon loads, with their shapes. Vectors must be F32,
// matrices F32 or F16. The file may also hold the surface head
// (query_surface_xyz.*), which the addon does not use.
std::vector<HeadTensor> headTensors(const HeadConfig& config);

// Checks that the text and mmproj GGUFs carry the head's bundle id and fit
// its backbone interface, from their metadata alone.
void checkCompanionFiles(
    const std::string& textPath, const std::string& mmprojPath,
    const HeadConfig& config);

} // namespace classification_ggml::worldground3d
