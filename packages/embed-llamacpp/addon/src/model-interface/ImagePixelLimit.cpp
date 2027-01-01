#include "ImagePixelLimit.hpp"

#include <algorithm>
#include <cstring>
#include <limits>
#include <string>

#include <inference-addon-cpp/Errors.hpp>
#include <llama/mtmd/mtmd-helper.h>

#include "addon/BertErrors.hpp"
#include "logging.hpp"

using namespace qvac_lib_infer_llamacpp_embed::errors;

namespace image_pixel_limit {
namespace {
constexpr uint64_t PIXELS_PER_MEGAPIXEL = 1'000'000;

[[noreturn]] void throwUnsupportedMedia(const std::string& message) {
  qvac_lib_infer_llamacpp_embed::logging::llamaLogCallback(
      GGML_LOG_LEVEL_WARN, (message + "\n").c_str(), nullptr);
  throw qvac_errors::StatusError(ADDON_ID, toString(UnsupportedMedia), message);
}

// Rejects every input. mtmd-helper calls it for an input that is neither audio
// nor an image it can decode, so ffprobe never sees that input.
void* rejectVideo(
    void* /*userData*/, const char* /*path*/, const unsigned char* /*buf*/,
    size_t /*len*/, mtmd_helper_video_stream_info* /*info*/) {
  return nullptr;
}

bool isWebp(const uint8_t* data, size_t size) {
  return size >= 12 && std::memcmp(data, "RIFF", 4) == 0 &&
         std::memcmp(data + 8, "WEBP", 4) == 0;
}

// Reads the size with the parser mtmd-helper decodes with. False for an image
// it cannot size, and for WebP, which it would hand to ffprobe.
bool readImageSize(
    const uint8_t* data, size_t size, uint32_t& width, uint32_t& height) {
  if (isWebp(data, size)) {
    return false;
  }
  mtmd_helper_video_decoder decoder{};
  decoder.open = rejectVideo;
  decoder.read_frame = [](void*, unsigned char*, uint32_t, uint32_t) {
    return false;
  };
  decoder.close = [](void*) {};
  mtmd_helper_init_opt options = mtmd_helper_init_opt_default();
  options.video_params.decoder = &decoder;
  mtmd_helper_media_meta meta{};
  if (mtmd_helper_get_media_meta(data, size, options, &meta) != 0 ||
      meta.type != MTMD_HELPER_MEDIA_TYPE_IMAGE) {
    return false;
  }
  width = meta.width;
  height = meta.height;
  return true;
}

void checkDimensions(uint32_t width, uint32_t height, uint64_t maxPixels) {
  if (width == 0 || height == 0) {
    throwUnsupportedMedia(
        "[ImagePixelLimit] Unsupported or corrupt image: cannot determine "
        "dimensions before decoding.");
  }
  const auto pixels =
      static_cast<uint64_t>(width) * static_cast<uint64_t>(height);
  if (pixels <= maxPixels) {
    return;
  }
  throwUnsupportedMedia(
      "[ImagePixelLimit] Image " + std::to_string(width) + " x " +
      std::to_string(height) + " exceeds the " +
      std::to_string(maxPixels / PIXELS_PER_MEGAPIXEL) +
      " MP limit. Increase image-max-megapixels to allow larger images.");
}
} // namespace

bool isMtmdAudio(const uint8_t* data, size_t size) {
  if (data == nullptr || size < 12) {
    return false;
  }
  const bool wav = std::memcmp(data, "RIFF", 4) == 0 &&
                   std::memcmp(data + 8, "WAVE", 4) == 0;
  const bool mp3 = std::memcmp(data, "ID3", 3) == 0 ||
                   (data[0] == 0xff && (data[1] & 0xe0) == 0xe0);
  const bool flac = std::memcmp(data, "fLaC", 4) == 0;
  return wav || mp3 || flac;
}

void checkBuffer(const uint8_t* data, size_t size, uint64_t maxPixels) {
  if (data == nullptr || size == 0) {
    throwUnsupportedMedia("[ImagePixelLimit] Media buffer is empty");
  }
  // Keep this magic check aligned with mtmd-helper's audio dispatch.
  if (isMtmdAudio(data, size)) {
    return;
  }
  uint32_t width = 0;
  uint32_t height = 0;
  if (!readImageSize(data, size, width, height)) {
    width = 0;
    height = 0;
  }
  checkDimensions(width, height, maxPixels);
}

} // namespace image_pixel_limit
