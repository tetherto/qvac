#include <cstdint>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <limits>
#include <random>
#include <stdexcept>
#include <string>
#include <system_error>
#include <tuple>
#include <vector>

#include <fuzztest/fuzztest.h>
#include <gtest/gtest.h>

#include "utils/safetensors_lite.hpp"

// Property tests over the custom safetensors v1 header parser. The on-disk
// format is an attacker-controlled uint64 header length followed by a
// hand-rolled JSON-ish object — the same length-field class as the NMT
// n_dims overflow. See docs/architecture/ADDON-FUZZING.md.

namespace {

using qvac_vla_safetensors_lite::Reader;

// Atomically claim a directory so concurrent test processes never share files.
class TempDirectory {
public:
  TempDirectory() {
    std::random_device random;
    const auto root = std::filesystem::temp_directory_path();
    for (int attempt = 0; attempt < 100; ++attempt) {
      const auto candidate =
          root / ("qvac-safetensors-" + std::to_string(random()) + "-" +
                  std::to_string(random()));
      std::error_code error;
      if (std::filesystem::create_directory(candidate, error)) {
        path_ = candidate;
        return;
      }
      if (error && error != std::errc::file_exists) {
        throw std::filesystem::filesystem_error(
            "cannot create safetensors test directory", candidate, error);
      }
    }
    throw std::runtime_error(
        "cannot claim a unique safetensors test directory");
  }

  ~TempDirectory() {
    std::error_code ignored;
    std::filesystem::remove_all(path_, ignored);
  }

  TempDirectory(const TempDirectory&) = delete;
  TempDirectory& operator=(const TempDirectory&) = delete;

  std::filesystem::path write(const std::vector<uint8_t>& bytes) const {
    const auto file = path_ / "fixture.bin";
    std::ofstream out(file, std::ios::binary);
    out.write(
        reinterpret_cast<const char*>(bytes.data()),
        static_cast<std::streamsize>(bytes.size()));
    out.close();
    if (!out) {
      throw std::runtime_error("cannot write safetensors test fixture");
    }
    return file;
  }

private:
  std::filesystem::path path_;
};

std::vector<uint8_t>
makeSafetensors(const std::string& header, const std::vector<uint8_t>& blob) {
  std::vector<uint8_t> out(8 + header.size() + blob.size());
  const uint64_t headerLen = header.size();
  std::memcpy(out.data(), &headerLen, 8);
  std::memcpy(out.data() + 8, header.data(), header.size());
  if (!blob.empty()) {
    std::memcpy(out.data() + 8 + header.size(), blob.data(), blob.size());
  }
  return out;
}

std::vector<uint8_t> validOneTensorSeed() {
  const std::string header =
      R"({"w":{"dtype":"F32","shape":[1],"data_offsets":[0,4]}})";
  const std::vector<uint8_t> blob(4, 0);
  return makeSafetensors(header, blob);
}

// One tensor per integer dtype readInt() accepts, each one element wide.
std::vector<uint8_t> intTensorsSeed() {
  const std::string header =
      R"({"i32":{"dtype":"I32","shape":[1],"data_offsets":[0,4]},)"
      R"("i64":{"dtype":"I64","shape":[1],"data_offsets":[4,12]},)"
      R"("b":{"dtype":"BOOL","shape":[1],"data_offsets":[12,13]}})";
  return makeSafetensors(header, std::vector<uint8_t>(13, 1));
}

// A range that ends at INT64_MAX, the largest offset the parser accepts:
// offset + length must not wrap past the blob check.
std::vector<uint8_t> offsetNearInt64MaxSeed(const std::string& dtype) {
  constexpr int64_t maxOffset = std::numeric_limits<int64_t>::max();
  const std::string end = std::to_string(maxOffset);
  const std::string start =
      std::to_string(maxOffset - static_cast<int64_t>(sizeof(int64_t)));
  const std::string header = R"({"w":{"dtype":")" + dtype +
                             R"(","shape":[1],"data_offsets":[)" + start + "," +
                             end + "]}}";
  return makeSafetensors(header, std::vector<uint8_t>(sizeof(int64_t), 0));
}

void HeaderNeverCrashes(const std::vector<uint8_t>& bytes) {
  try {
    Reader reader;
    reader.openFromMemory(bytes.data(), bytes.size());
    // Every tensor through both readers: each indexes the blob with the
    // header's offsets. A dtype the reader does not take throws, which is
    // fine; it must not stop the other reader or tensor from running.
    for (const std::string& name : reader.names()) {
      (void)reader.record(name);
      try {
        (void)reader.readF32(name);
      } catch (const std::runtime_error&) {
      }
      try {
        (void)reader.readInt(name);
      } catch (const std::runtime_error&) {
      }
    }
  } catch (const std::runtime_error&) {
    // Rejected as invalid — not a defect.
  }
}
FUZZ_TEST(SafetensorsLiteFuzz, HeaderNeverCrashes)
    .WithDomains(fuzztest::Arbitrary<std::vector<uint8_t>>().WithMaxSize(512))
    .WithSeeds([] {
      return std::vector<std::tuple<std::vector<uint8_t>>>{
          {validOneTensorSeed()},
          {makeSafetensors("{}", {})},
          {makeSafetensors(R"({"__metadata__":{}})", {})},
          {std::vector<uint8_t>(4, 0)},
          {intTensorsSeed()},
          {offsetNearInt64MaxSeed("F32")},
          {offsetNearInt64MaxSeed("I64")},
      };
    });

TEST(SafetensorsLiteFuzzSeeds, ValidSeedParsesAndReadsF32) {
  const std::vector<uint8_t> bytes = validOneTensorSeed();
  Reader reader;
  ASSERT_NO_THROW(reader.openFromMemory(bytes.data(), bytes.size()));
  ASSERT_TRUE(reader.has("w"));
  std::vector<float> values;
  EXPECT_NO_THROW(values = reader.readF32("w"));
  ASSERT_EQ(values.size(), 1U);
  EXPECT_EQ(values[0], 0.0F);
}

TEST(SafetensorsLiteFuzzSeeds, IntSeedReadsEveryIntegerDtype) {
  const std::vector<uint8_t> bytes = intTensorsSeed();
  Reader reader;
  ASSERT_NO_THROW(reader.openFromMemory(bytes.data(), bytes.size()));
  EXPECT_EQ(reader.names().size(), 3U);
  // Every byte of the blob is 1, read little-endian.
  EXPECT_EQ(reader.readInt("i32"), std::vector<int64_t>({0x01010101}));
  EXPECT_EQ(reader.readInt("i64"), std::vector<int64_t>({0x0101010101010101}));
  EXPECT_EQ(reader.readInt("b"), std::vector<int64_t>({1}));
}

TEST(SafetensorsLiteFuzzSeeds, OffsetNearInt64MaxIsRejectedOnRead) {
  for (const char* dtype : {"F32", "I64"}) {
    const std::vector<uint8_t> bytes = offsetNearInt64MaxSeed(dtype);
    Reader reader;
    ASSERT_NO_THROW(reader.openFromMemory(bytes.data(), bytes.size())) << dtype;
    EXPECT_THROW((void)reader.readF32("w"), std::runtime_error) << dtype;
    EXPECT_THROW((void)reader.readInt("w"), std::runtime_error) << dtype;
  }
}

TEST(SafetensorsLiteFuzzSeeds, FileOpenRejectsZeroHeaderWithoutReadingPayload) {
  const TempDirectory directory;
  std::vector<uint8_t> bytes(8 + 64 * 1024, 'x');
  const uint64_t headerLen = 0;
  std::memcpy(bytes.data(), &headerLen, 8);
  const auto path = directory.write(bytes);
  Reader reader;
  EXPECT_THROW(reader.open(path.string()), std::runtime_error);
}

TEST(SafetensorsLiteFuzzSeeds, FileOpenReadsValidTensor) {
  const TempDirectory directory;
  const auto path = directory.write(validOneTensorSeed());
  Reader reader;
  ASSERT_NO_THROW(reader.open(path.string()));
  EXPECT_TRUE(reader.has("w"));
}

TEST(SafetensorsLiteFuzzSeeds, HeaderLengthBeyondBufferIsRejected) {
  std::vector<uint8_t> bytes(16, 0);
  const uint64_t huge = Reader::MAX_HEADER_LENGTH + 1;
  std::memcpy(bytes.data(), &huge, 8);
  Reader reader;
  EXPECT_THROW(
      reader.openFromMemory(bytes.data(), bytes.size()), std::runtime_error);
}

class SafetensorsLiteHeaderLimit : public ::testing::TestWithParam<uint64_t> {
protected:
  std::vector<uint8_t> fixture() const {
    std::string header =
        R"({"w":{"dtype":"F32","shape":[1],"data_offsets":[0,4]}})";
    // Whitespace padding preserves a valid header and an aligned data section.
    header.resize(static_cast<size_t>(GetParam()), ' ');
    return makeSafetensors(header, std::vector<uint8_t>(4, 0));
  }
};

TEST_P(SafetensorsLiteHeaderLimit, MemoryOpenEnforcesLimit) {
  const auto bytes = fixture();
  Reader reader;
  if (GetParam() > Reader::MAX_HEADER_LENGTH) {
    EXPECT_THROW(
        reader.openFromMemory(bytes.data(), bytes.size()), std::runtime_error);
  } else {
    ASSERT_NO_THROW(reader.openFromMemory(bytes.data(), bytes.size()));
    EXPECT_EQ(reader.readF32("w"), std::vector<float>({0.0F}));
  }
}

TEST_P(SafetensorsLiteHeaderLimit, FileOpenEnforcesLimit) {
  const TempDirectory directory;
  const auto path = directory.write(fixture());
  Reader reader;
  if (GetParam() > Reader::MAX_HEADER_LENGTH) {
    EXPECT_THROW(reader.open(path.string()), std::runtime_error);
  } else {
    ASSERT_NO_THROW(reader.open(path.string()));
    EXPECT_EQ(reader.readF32("w"), std::vector<float>({0.0F}));
  }
}

INSTANTIATE_TEST_SUITE_P(
    Boundary, SafetensorsLiteHeaderLimit,
    ::testing::Values(
        Reader::MAX_HEADER_LENGTH, Reader::MAX_HEADER_LENGTH + 8));

} // namespace
