// The fit's PNG allowance (worldground3d::INPUT_BYTES_PER_PIXEL and
// decodePeakBytes) against stb_image's real allocations. This file compiles
// its own private copy of stb_image with counting allocators, so the addon's
// decoder is unchanged; it decodes as ImagePreprocessor does, to 3 channels
// from memory. The PNGs are 16-bit RGBA, the costliest input, written with
// stored deflate blocks so they do not compress, and split in two IDAT
// chunks where stb's doubling buffer costs the most.

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <utility>
#include <vector>

namespace {

// Live and peak bytes requested through stb_image.
size_t g_liveBytes = 0;
size_t g_peakBytes = 0;
constexpr size_t HEADER = 16;

void* countedMalloc(size_t size) {
  auto* block = static_cast<unsigned char*>(std::malloc(HEADER + size));
  if (block == nullptr)
    return nullptr;
  std::memcpy(block, &size, sizeof size);
  g_liveBytes += size;
  g_peakBytes = std::max(g_peakBytes, g_liveBytes);
  return block + HEADER;
}

void countedFree(void* pointer) {
  if (pointer == nullptr)
    return;
  auto* block = static_cast<unsigned char*>(pointer) - HEADER;
  size_t size = 0;
  std::memcpy(&size, block, sizeof size);
  g_liveBytes -= size;
  std::free(block);
}

// Holds the old block next to the new one while copying, as realloc may.
void* countedRealloc(void* pointer, size_t size) {
  if (pointer == nullptr)
    return countedMalloc(size);
  void* moved = countedMalloc(size);
  if (moved == nullptr)
    return nullptr;
  size_t old = 0;
  std::memcpy(&old, static_cast<unsigned char*>(pointer) - HEADER, sizeof old);
  std::memcpy(moved, pointer, std::min(old, size));
  countedFree(pointer);
  return moved;
}

} // namespace

#define STBI_MALLOC countedMalloc
#define STBI_REALLOC countedRealloc
#define STBI_FREE countedFree
#define STB_IMAGE_STATIC
#define STB_IMAGE_IMPLEMENTATION
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wunused-function"
#include <stb_image.h>
#pragma GCC diagnostic pop

#include <gtest/gtest.h>

#include "model-interface/worldground3d/WorldGround3DModel.hpp"

namespace wg3d = classification_ggml::worldground3d;

namespace {

struct Image {
  uint32_t width;
  uint32_t height;
  bool interlaced;

  [[nodiscard]] size_t pixels() const { return size_t{width} * height; }
};

uint32_t crc32(const uint8_t* data, size_t size, uint32_t crc) {
  static const auto table = [] {
    std::vector<uint32_t> values(256);
    for (uint32_t n = 0; n < 256; ++n) {
      uint32_t c = n;
      for (int k = 0; k < 8; ++k)
        c = (c & 1) != 0 ? 0xedb88320U ^ (c >> 1) : c >> 1;
      values[n] = c;
    }
    return values;
  }();
  crc = ~crc;
  for (size_t i = 0; i < size; ++i)
    crc = table[(crc ^ data[i]) & 0xff] ^ (crc >> 8);
  return ~crc;
}

void putBigEndian(std::vector<uint8_t>& out, uint32_t value) {
  for (int shift = 24; shift >= 0; shift -= 8)
    out.push_back(static_cast<uint8_t>(value >> shift));
}

void putChunk(
    std::vector<uint8_t>& out, const char* type, const uint8_t* data,
    size_t size) {
  putBigEndian(out, static_cast<uint32_t>(size));
  const size_t start = out.size();
  out.insert(out.end(), type, type + 4);
  out.insert(out.end(), data, data + size);
  putBigEndian(out, crc32(out.data() + start, out.size() - start, 0));
}

// The filtered rows of a 16-bit RGBA image, in Adam7 pass order when
// interlaced; a pass with no pixels has no rows. Filter 0 and pseudo-random
// samples.
std::vector<uint8_t> filteredRows(const Image& image) {
  struct Pass {
    uint32_t x0, y0, dx, dy;
  };
  const std::vector<Pass> passes =
      image.interlaced
          ? std::vector<
                Pass>{{0, 0, 8, 8}, {4, 0, 8, 8}, {0, 4, 4, 8}, {2, 0, 4, 4}, {0, 2, 2, 4}, {1, 0, 2, 2}, {0, 1, 1, 2}}
          : std::vector<Pass>{{0, 0, 1, 1}};
  std::vector<uint8_t> rows;
  uint32_t state = 12345;
  for (const Pass& pass : passes) {
    if (pass.x0 >= image.width || pass.y0 >= image.height)
      continue;
    const uint32_t width = (image.width - pass.x0 + pass.dx - 1) / pass.dx;
    for (uint32_t y = pass.y0; y < image.height; y += pass.dy) {
      rows.push_back(0);
      for (uint32_t i = 0; i < width * 8; ++i) {
        state = state * 1664525U + 1013904223U;
        rows.push_back(static_cast<uint8_t>(state >> 24));
      }
    }
  }
  return rows;
}

// A zlib stream of stored blocks of up to blockSize bytes, each followed by
// emptyAfterEach empty blocks, then padding more empty blocks.
std::vector<uint8_t> storedZlib(
    const std::vector<uint8_t>& data, size_t blockSize, int emptyAfterEach,
    size_t padding) {
  std::vector<uint8_t> out{0x78, 0x01};
  const auto block = [&](const uint8_t* bytes, size_t size, bool last) {
    out.push_back(last ? 1 : 0);
    const auto length = static_cast<uint16_t>(size);
    out.push_back(static_cast<uint8_t>(length));
    out.push_back(static_cast<uint8_t>(length >> 8));
    out.push_back(static_cast<uint8_t>(~length));
    out.push_back(static_cast<uint8_t>(~length >> 8));
    out.insert(out.end(), bytes, bytes + size);
  };
  for (size_t offset = 0; offset < data.size(); offset += blockSize) {
    block(
        data.data() + offset, std::min(blockSize, data.size() - offset), false);
    for (int i = 0; i < emptyAfterEach; ++i)
      block(nullptr, 0, false);
  }
  for (size_t i = 0; i < padding; ++i)
    block(nullptr, 0, false);
  block(nullptr, 0, true);
  uint32_t a = 1;
  uint32_t b = 0;
  for (const uint8_t byte : data) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  putBigEndian(out, (b << 16) | a);
  return out;
}

// Where the IDAT data splits in two chunks. Half: the first chunk holds just
// under half, so stb's doubling buffer ends at twice the data. LastByte: the
// second holds one byte, so the buffer doubles when it is nearly full and
// briefly holds the old buffer and the new one, three times the data.
enum class Split { Half, LastByte };

std::vector<uint8_t>
png(const Image& image, const std::vector<uint8_t>& zlib, Split split) {
  std::vector<uint8_t> out{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'};
  std::vector<uint8_t> header;
  putBigEndian(header, image.width);
  putBigEndian(header, image.height);
  header.insert(
      header.end(), {16, 6, 0, 0, static_cast<uint8_t>(image.interlaced)});
  putChunk(out, "IHDR", header.data(), header.size());
  const size_t first =
      split == Split::Half ? zlib.size() / 2 - 1 : zlib.size() - 1;
  putChunk(out, "IDAT", zlib.data(), first);
  putChunk(out, "IDAT", zlib.data() + first, zlib.size() - first);
  putChunk(out, "IEND", nullptr, 0);
  return out;
}

// The image in large stored blocks, padded with empty blocks to about
// bytesPerPixel of file.
std::vector<uint8_t>
paddedPng(const Image& image, double bytesPerPixel, Split split) {
  const auto rows = filteredRows(image);
  const size_t base = png(image, storedZlib(rows, 65535, 0, 0), split).size();
  const auto target = static_cast<size_t>(bytesPerPixel * image.pixels());
  EXPECT_LE(base, target);
  const size_t padding = target > base ? (target - base) / 5 : 0;
  return png(image, storedZlib(rows, 65535, 0, padding), split);
}

// stb_image's peak bytes while decoding the file, as ImagePreprocessor
// decodes it.
size_t decodePeak(const std::vector<uint8_t>& file, const Image& image) {
  g_liveBytes = 0;
  g_peakBytes = 0;
  int width = 0;
  int height = 0;
  int channels = 0;
  uint8_t* pixels = stbi_load_from_memory(
      file.data(),
      static_cast<int>(file.size()),
      &width,
      &height,
      &channels,
      3);
  EXPECT_NE(pixels, nullptr) << stbi_failure_reason();
  EXPECT_EQ(width, static_cast<int>(image.width));
  EXPECT_EQ(height, static_cast<int>(image.height));
  stbi_image_free(pixels);
  EXPECT_EQ(g_liveBytes, 0U);
  return g_peakBytes;
}

void print(const char* name, size_t file, size_t peak, const Image& image) {
  const auto perPixel = [&](size_t bytes) {
    return static_cast<double>(bytes) / static_cast<double>(image.pixels());
  };
  std::cout << name << " " << image.width << " x " << image.height << ": file "
            << perPixel(file) << " B/px, decode peak " << perPixel(peak)
            << " B/px, allowance "
            << perPixel(wg3d::decodePeakBytes(image.width, image.height))
            << " B/px\n";
}

} // namespace

// Files up to INPUT_BYTES_PER_PIXEL decode within the fit's allowance:
// plain and interlaced in large blocks; interlaced in 88-byte blocks, each
// followed by an empty one as a sync flush writes them; padded near 9 B/px
// with the buffer doubling at the last byte; and narrow images, whose
// filter byte a row counts more per pixel.
TEST(WorldGround3DDecodePeak, StaysWithinTheFitAllowance) {
  struct Case {
    const char* name;
    Image image;
    std::vector<uint8_t> file;
  };
  const Image square{1024, 1024, true};
  const auto rows = [](const Image& image) { return filteredRows(image); };
  std::vector<Case> cases;
  cases.push_back(
      {"plain",
       {1024, 1024, false},
       png({1024, 1024, false},
           storedZlib(rows({1024, 1024, false}), 65535, 0, 0),
           Split::Half)});
  cases.push_back(
      {"interlaced",
       square,
       png(square, storedZlib(rows(square), 65535, 0, 0), Split::Half)});
  cases.push_back(
      {"interlaced, flushed",
       square,
       png(square, storedZlib(rows(square), 88, 1, 0), Split::Half)});
  cases.push_back(
      {"interlaced, padded, last byte",
       square,
       paddedPng(square, 8.99, Split::LastByte)});
  for (const uint32_t width : {2U, 3U, 6U}) {
    const Image narrow{width, 1U << 18, true};
    cases.push_back(
        {"interlaced, padded, narrow",
         narrow,
         paddedPng(narrow, 8.99, Split::Half)});
  }
  for (const Case& c : cases) {
    const size_t peak = decodePeak(c.file, c.image);
    print(c.name, c.file.size(), peak, c.image);
    EXPECT_LE(c.file.size(), wg3d::INPUT_BYTES_PER_PIXEL * c.image.pixels())
        << c.name;
    EXPECT_LE(peak, wg3d::decodePeakBytes(c.image.width, c.image.height))
        << c.name << " " << c.image.width << " x " << c.image.height;
  }
}

// A file padded past INPUT_BYTES_PER_PIXEL, here with empty deflate blocks
// that leave the pixels unchanged, needs more: up to 3 more bytes for each
// extra byte of file, when the buffer doubles at the last byte.
TEST(WorldGround3DDecodePeak, LargerFilesCostUpToThriceTheirExtraBytes) {
  const Image image{512, 512, true};
  const size_t limit = wg3d::INPUT_BYTES_PER_PIXEL * image.pixels();
  const size_t allowance = wg3d::decodePeakBytes(image.width, image.height);
  for (const auto& [bytesPerPixel, split] :
       std::vector<std::pair<double, Split>>{
           {18, Split::Half}, {33, Split::LastByte}, {48, Split::LastByte}}) {
    const auto file = paddedPng(image, bytesPerPixel, split);
    ASSERT_GT(file.size(), limit);
    const size_t peak = decodePeak(file, image);
    print("padded", file.size(), peak, image);
    EXPECT_GT(peak, allowance);
    EXPECT_LE(peak, allowance + 3 * (file.size() - limit)) << bytesPerPixel;
  }
}
