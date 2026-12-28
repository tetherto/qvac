#include "ImagePixelLimit.hpp"

#include <algorithm>
#include <array>
#include <charconv>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <limits>
#include <memory>
#include <string_view>
#include <system_error>

#include <sys/stat.h>
#include <sys/types.h>
#ifdef _WIN32
#include <io.h>
#else
#include <fcntl.h>
#include <unistd.h>
#endif

#include <inference-addon-cpp/Errors.hpp>
#include <llama/mtmd/mtmd-helper.h>

#include "addon/LlmErrors.hpp"
#include "utils/LoggingMacros.hpp"

namespace image_pixel_limit {
namespace {
constexpr uint64_t PIXELS_PER_MEGAPIXEL = 1'000'000;
constexpr std::string_view CONFIG_KEY = "image-max-megapixels";

qvac_errors::StatusError
invalidFile(const std::string& path, const std::string& reason) {
  return {
      qvac_lib_inference_addon_llama::errors::ADDON_ID,
      qvac_errors::general_error::toString(
          qvac_errors::general_error::InvalidArgument),
      "[ImagePixelLimit] " + reason + ": " + path};
}

std::filesystem::path utf8FilePath(const std::string& path) {
  try {
    return std::filesystem::path(std::u8string(path.begin(), path.end()));
  } catch (const std::system_error&) {
    throw invalidFile(path, "Invalid UTF-8 file path");
  }
}

struct FileCloser {
  void operator()(FILE* file) const { std::fclose(file); }
};

struct RegularFile {
  std::unique_ptr<FILE, FileCloser> file;
  size_t size = 0;
};

// The path checks give clear errors; the type check on the opened descriptor
// is the one that counts, so a path swapped to a FIFO or device after the
// path checks cannot block the read.
RegularFile openRegularFile(const std::string& path) {
  const auto filePath = utf8FilePath(path);
  std::error_code ec;
  if (!std::filesystem::exists(filePath, ec)) {
    throw invalidFile(
        path, ec ? "Cannot inspect media file" : "Media file not found");
  }
  if (!std::filesystem::is_regular_file(filePath, ec) || ec) {
    throw invalidFile(path, "Media path is not a regular file");
  }
#ifdef _WIN32
  std::unique_ptr<FILE, FileCloser> file(_wfopen(filePath.c_str(), L"rb"));
  if (!file) {
    throw invalidFile(path, "Failed to open media file");
  }
  struct _stat64 info{};
  const bool regular = _fstat64(_fileno(file.get()), &info) == 0 &&
                       (info.st_mode & _S_IFMT) == _S_IFREG;
#else
  const int fd = ::open(filePath.c_str(), O_RDONLY | O_NONBLOCK | O_CLOEXEC);
  if (fd < 0) {
    throw invalidFile(path, "Failed to open media file");
  }
  std::unique_ptr<FILE, FileCloser> file(::fdopen(fd, "rb"));
  if (!file) {
    ::close(fd);
    throw invalidFile(path, "Failed to open media file");
  }
  struct stat info{};
  const bool regular = ::fstat(fd, &info) == 0 && S_ISREG(info.st_mode);
#endif
  if (!regular) {
    throw invalidFile(path, "Media path is not a regular file");
  }
  if (info.st_size < 0 || static_cast<uintmax_t>(info.st_size) >
                              std::numeric_limits<size_t>::max()) {
    throw invalidFile(path, "Cannot read media file size");
  }
  return {std::move(file), static_cast<size_t>(info.st_size)};
}

std::vector<uint8_t>
readAll(const RegularFile& opened, const std::string& path) {
  std::vector<uint8_t> media(opened.size);
  if (std::fread(media.data(), 1, media.size(), opened.file.get()) !=
      media.size()) {
    throw invalidFile(path, "Failed to read complete media file");
  }
  return media;
}

bool isMtmdAudio(const uint8_t* data, size_t size) {
  if (size < 12) {
    return false;
  }
  const bool wav = std::memcmp(data, "RIFF", 4) == 0 &&
                   std::memcmp(data + 8, "WAVE", 4) == 0;
  const bool mp3 = std::memcmp(data, "ID3", 3) == 0 ||
                   (data[0] == 0xff && (data[1] & 0xe0) == 0xe0);
  const bool flac = std::memcmp(data, "fLaC", 4) == 0;
  return wav || mp3 || flac;
}

[[noreturn]] void rejectUnknownDimensions(const std::string& path = {}) {
  std::string message =
      "[ImagePixelLimit] Unsupported or corrupt image: cannot determine "
      "dimensions before decoding.";
  if (!path.empty()) {
    message += " File: " + path;
  }
  QLOG_IF(qvac_lib_inference_addon_cpp::logger::Priority::WARNING, message);
  throw qvac_errors::StatusError(
      qvac_lib_inference_addon_llama::errors::ADDON_ID,
      qvac_errors::general_error::toString(
          qvac_errors::general_error::InvalidArgument),
      message);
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
    rejectUnknownDimensions();
  }
  const auto pixels =
      static_cast<uint64_t>(width) * static_cast<uint64_t>(height);
  if (pixels <= maxPixels) {
    return;
  }

  const std::string message =
      "[ImagePixelLimit] Image " + std::to_string(width) + " x " +
      std::to_string(height) + " exceeds the " +
      std::to_string(maxPixels / PIXELS_PER_MEGAPIXEL) +
      " MP limit. Increase image-max-megapixels to allow larger images.";
  QLOG_IF(qvac_lib_inference_addon_cpp::logger::Priority::WARNING, message);
  throw qvac_errors::StatusError(
      qvac_lib_inference_addon_llama::errors::ADDON_ID,
      qvac_errors::general_error::toString(
          qvac_errors::general_error::InvalidArgument),
      message);
}
} // namespace

uint64_t takeMaxPixels(std::unordered_map<std::string, std::string>& config) {
  const auto hyphen = config.find(std::string(CONFIG_KEY));
  const auto underscore = config.find("image_max_megapixels");
  if (hyphen != config.end() && underscore != config.end()) {
    throw qvac_errors::StatusError(
        qvac_lib_inference_addon_llama::errors::ADDON_ID,
        qvac_errors::general_error::toString(
            qvac_errors::general_error::InvalidArgument),
        "Set only one of image-max-megapixels and image_max_megapixels");
  }
  const auto it = hyphen != config.end() ? hyphen : underscore;
  if (it == config.end()) {
    return DEFAULT_MAX_PIXELS;
  }

  uint64_t megapixels = 0;
  const auto* begin = it->second.data();
  const auto* end = begin + it->second.size();
  const auto result = std::from_chars(begin, end, megapixels);
  if (result.ec != std::errc{} || result.ptr != end || megapixels == 0 ||
      megapixels >
          std::numeric_limits<uint64_t>::max() / PIXELS_PER_MEGAPIXEL) {
    throw qvac_errors::StatusError(
        qvac_lib_inference_addon_llama::errors::ADDON_ID,
        qvac_errors::general_error::toString(
            qvac_errors::general_error::InvalidArgument),
        "image-max-megapixels must be a positive integer, got: " + it->second);
  }
  config.erase(it);
  return megapixels * PIXELS_PER_MEGAPIXEL;
}

void checkBuffer(const uint8_t* data, size_t size, uint64_t maxPixels) {
  if (data == nullptr || size == 0) {
    throw qvac_errors::StatusError(
        qvac_lib_inference_addon_llama::errors::ADDON_ID,
        qvac_errors::general_error::toString(
            qvac_errors::general_error::InvalidArgument),
        "[ImagePixelLimit] Media buffer is empty");
  }
  // Keep this magic check aligned with mtmd-helper's audio dispatch.
  if (isMtmdAudio(data, size)) {
    return;
  }
  uint32_t width = 0;
  uint32_t height = 0;
  if (!readImageSize(data, size, width, height)) {
    rejectUnknownDimensions();
  }
  checkDimensions(width, height, maxPixels);
}

void checkFile(const std::string& path, uint64_t maxPixels) {
  const auto opened = openRegularFile(path);
  std::array<uint8_t, 12> magic{};
  const auto magicSize =
      std::fread(magic.data(), 1, magic.size(), opened.file.get());
  if (isMtmdAudio(magic.data(), magicSize)) {
    return;
  }
  std::rewind(opened.file.get());

  const auto media = readAll(opened, path);
  uint32_t width = 0;
  uint32_t height = 0;
  if (!readImageSize(media.data(), media.size(), width, height)) {
    rejectUnknownDimensions(path);
  }
  checkDimensions(width, height, maxPixels);
}

std::vector<uint8_t> readRegularFile(const std::string& path) {
  return readAll(openRegularFile(path), path);
}

} // namespace image_pixel_limit
