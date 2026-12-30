#include <cstdlib>
#include <exception>
#include <filesystem>
#include <fstream>
#include <memory>

#include <gtest/gtest.h>
#ifdef __unix__
#include <signal.h>
#endif

#include "model-interface/bergamot.hpp"

namespace fs = std::filesystem;

class BergamotValidationTest : public ::testing::Test {
protected:
  void SetUp() override {
    // Create test directory
    testDir = fs::temp_directory_path() / "bergamot_test";
    fs::create_directories(testDir);

    // Create valid test files
    validModelPath = (testDir / "model.bin").string();
    validVocabPath = (testDir / "vocab.spm").string();

    std::ofstream(validModelPath) << "dummy model data";
    std::ofstream(validVocabPath) << "dummy vocab data";

    // Create files with wrong extensions
    wrongExtModelPath = (testDir / "model.gz").string();
    wrongExtVocabPath = (testDir / "vocab.txt").string();

    std::ofstream(wrongExtModelPath) << "dummy";
    std::ofstream(wrongExtVocabPath) << "dummy";
  }

  void TearDown() override {
    // Clean up test directory
    fs::remove_all(testDir);
  }

  fs::path testDir;
  std::string validModelPath;
  std::string validVocabPath;
  std::string wrongExtModelPath;
  std::string wrongExtVocabPath;
};

TEST_F(BergamotValidationTest, ModelFileNotFound) {
  bergamot_params params;
  params.model_path = "/nonexistent/model.bin";
  params.src_vocab_path = validVocabPath;
  params.dst_vocab_path = validVocabPath;

  auto ctx = bergamotInit("", params);
  EXPECT_EQ(ctx, nullptr);
}

TEST_F(BergamotValidationTest, ModelWrongExtension) {
  bergamot_params params;
  params.model_path = wrongExtModelPath;
  params.src_vocab_path = validVocabPath;
  params.dst_vocab_path = validVocabPath;

  auto ctx = bergamotInit("", params);
  EXPECT_EQ(ctx, nullptr);
}

TEST_F(BergamotValidationTest, SrcVocabFileNotFound) {
  bergamot_params params;
  params.model_path = validModelPath;
  params.src_vocab_path = "/nonexistent/vocab.spm";
  params.dst_vocab_path = validVocabPath;

  auto ctx = bergamotInit("", params);
  EXPECT_EQ(ctx, nullptr);
}

TEST_F(BergamotValidationTest, SrcVocabWrongExtension) {
  bergamot_params params;
  params.model_path = validModelPath;
  params.src_vocab_path = wrongExtVocabPath;
  params.dst_vocab_path = validVocabPath;

  auto ctx = bergamotInit("", params);
  EXPECT_EQ(ctx, nullptr);
}

TEST_F(BergamotValidationTest, DstVocabFileNotFound) {
  bergamot_params params;
  params.model_path = validModelPath;
  params.src_vocab_path = validVocabPath;
  params.dst_vocab_path = "/nonexistent/vocab.spm";

  auto ctx = bergamotInit("", params);
  EXPECT_EQ(ctx, nullptr);
}

TEST_F(BergamotValidationTest, DstVocabWrongExtension) {
  bergamot_params params;
  params.model_path = validModelPath;
  params.src_vocab_path = validVocabPath;
  params.dst_vocab_path = wrongExtVocabPath;

  auto ctx = bergamotInit("", params);
  EXPECT_EQ(ctx, nullptr);
}

TEST_F(BergamotValidationTest, EmptyModelPath) {
  bergamot_params params;
  params.model_path = "";
  params.src_vocab_path = validVocabPath;
  params.dst_vocab_path = validVocabPath;

  auto ctx = bergamotInit("", params);
  EXPECT_EQ(ctx, nullptr);
}

TEST_F(BergamotValidationTest, EmptyVocabPaths) {
  bergamot_params params;
  params.model_path = validModelPath;
  params.src_vocab_path = "";
  params.dst_vocab_path = "";

  auto ctx = bergamotInit("", params);
  EXPECT_EQ(ctx, nullptr);
}

TEST_F(BergamotValidationTest, FilePermissionDenied) {
  // Create file with no read permissions
  std::string noReadPath = (testDir / "noread.bin").string();
  std::ofstream(noReadPath) << "data";
  fs::permissions(noReadPath, fs::perms::none);

  bergamot_params params;
  params.model_path = noReadPath;
  params.src_vocab_path = validVocabPath;
  params.dst_vocab_path = validVocabPath;

  auto ctx = bergamotInit("", params);
  EXPECT_EQ(ctx, nullptr);

  // Restore permissions for cleanup
  fs::permissions(noReadPath, fs::perms::owner_all);
}

TEST_F(BergamotValidationTest, DirectoryInsteadOfFile) {
  // Create a directory with .bin extension
  std::string dirPath = (testDir / "notafile.bin").string();
  fs::create_directory(dirPath);

  bergamot_params params;
  params.model_path = dirPath;
  params.src_vocab_path = validVocabPath;
  params.dst_vocab_path = validVocabPath;

  auto ctx = bergamotInit("", params);
  EXPECT_EQ(ctx, nullptr);
}

TEST(BergamotValidation, DifferentDecodingParamsCanChangeOutput) {
  constexpr int kCustomBeamSize = 6;
  constexpr int kDisableNormalize = 0;
  constexpr double kShortMaxLengthFactor = 0.1;

  fs::path modelDir;
  if (fs::exists(fs::path{"models/unit-test/berg-en-it"})) {
    modelDir = fs::path{"models/unit-test/berg-en-it"};
  } else if (fs::exists(fs::path{"../../../models/unit-test/berg-en-it"})) {
    modelDir = fs::path{"../../../models/unit-test/berg-en-it"};
  } else {
    GTEST_SKIP() << "Bergamot unit-test model directory not found.";
  }

  const std::string modelPath =
      (modelDir / "model.enit.intgemm.alphas.bin").string();
  const std::string vocabPath = (modelDir / "vocab.enit.spm").string();
  if (!fs::exists(modelPath) || !fs::exists(vocabPath)) {
    GTEST_SKIP() << "Required Bergamot model files are missing in "
                 << modelDir.string();
  }

  const auto freeCtx = [](bergamot_context* ctx) {
    if (ctx != nullptr) {
      bergamotFree(ctx);
    }
  };

  bergamot_params defaultParams;
  defaultParams.model_path = modelPath;
  defaultParams.src_vocab_path = vocabPath;
  defaultParams.dst_vocab_path = vocabPath;

  bergamot_params customParams = defaultParams;
  customParams.beam_size = kCustomBeamSize;
  customParams.normalize = kDisableNormalize;
  customParams.max_length_factor = kShortMaxLengthFactor;

  std::unique_ptr<bergamot_context, decltype(freeCtx)> defaultCtx(
      bergamotInit("", defaultParams), freeCtx);
  ASSERT_NE(defaultCtx.get(), nullptr);
  std::unique_ptr<bergamot_context, decltype(freeCtx)> customCtx(
      bergamotInit("", customParams), freeCtx);
  ASSERT_NE(customCtx.get(), nullptr);

  const std::string input =
      "When the heavy rain finally stopped, everyone came outside to inspect "
      "the streets, help their neighbors, and share updates about the damage "
      "reported across the town.";

  const std::string defaultOutput =
      bergamotTranslate(defaultCtx.get(), input.c_str());
  const std::string customOutput =
      bergamotTranslate(customCtx.get(), input.c_str());

  EXPECT_FALSE(defaultOutput.empty());
  EXPECT_FALSE(customOutput.empty());

  // Compare outputs from different decode settings. With a stricter
  // max-length-factor in custom params, output is expected to change or
  // become shorter.
  EXPECT_NE(customOutput, defaultOutput);
}

TEST(BergamotValidation, FabricDecodeRejectionRetriesWithLegacyMarian) {
  fs::path modelDir{"models/unit-test/berg-en-it"};
  if (!fs::exists(modelDir)) {
    modelDir = "../../../models/unit-test/berg-en-it";
  }
  bergamot_params params;
  params.model_path = (modelDir / "model.enit.intgemm.alphas.bin").string();
  params.src_vocab_path = (modelDir / "vocab.enit.spm").string();
  params.dst_vocab_path = params.src_vocab_path;
  if (!fs::exists(params.model_path) || !fs::exists(params.src_vocab_path)) {
    GTEST_SKIP() << "Bergamot unit-test model files not found.";
  }

  constexpr int beamSizeAboveFabricLimit = 65;
  params.beam_size = beamSizeAboveFabricLimit;
  std::unique_ptr<bergamot_context, decltype(&bergamotFree)> ctx(
      bergamotInit("", params), bergamotFree);
  ASSERT_NE(ctx, nullptr);
  if (!ctx->ggmlRuntime) {
    GTEST_SKIP() << "The Bergamot test checkpoint uses legacy Marian.";
  }
  EXPECT_EQ(ctx->service, nullptr);

  const std::string input = "The weather is nice today.";
  const std::string translation = bergamotTranslate(ctx.get(), input.c_str());
  EXPECT_FALSE(translation.empty());
  EXPECT_EQ(ctx->ggmlRuntime, nullptr);
  EXPECT_NE(ctx->service, nullptr);
  EXPECT_EQ(bergamotTranslate(ctx.get(), input.c_str()), translation);
}

namespace {

// The handlers the host-handler test installs, and the ones they replaced.
// Each handler hands a real failure to what it replaced, so a crash while the
// test runs is reported by the runner (or the default disposition) instead of
// returning into the fault. That forwarding also gives each handler a body of
// its own, so no other function can share its address.
std::terminate_handler savedTerminate = nullptr;

[[noreturn]] void hostTerminate() {
  if (savedTerminate != nullptr) {
    savedTerminate();
  }
  std::abort();
}

#ifdef __unix__
struct sigaction savedSegv = {};
struct sigaction savedFpe = {};

void hostSignalHandler(int signal, siginfo_t* info, void*) {
  sigaction(signal, signal == SIGSEGV ? &savedSegv : &savedFpe, nullptr);
  // A hardware fault re-executes the faulting instruction on return, now under
  // the restored disposition. A sent signal has to be sent again.
  if (info == nullptr || info->si_code <= 0) {
    raise(signal);
  }
}

bool isHostSignalHandler(int signal) {
  struct sigaction current = {};
  sigaction(signal, nullptr, &current);
  return (current.sa_flags & SA_SIGINFO) &&
         current.sa_sigaction == hostSignalHandler;
}
#endif

} // namespace

// Loading a Bergamot model used to replace the process's std::terminate and
// SIGSEGV/SIGFPE handlers with Marian's. In sdk-kotlin on Linux, the JVM's own
// SIGSEGV (an implicit null check in JIT code) then became a Marian abort that
// killed the process.
TEST(BergamotValidation, LoadingAModelKeepsTheHostErrorHandlers) {
  fs::path modelDir;
  if (fs::exists(fs::path{"models/unit-test/berg-en-it"})) {
    modelDir = fs::path{"models/unit-test/berg-en-it"};
  } else if (fs::exists(fs::path{"../../../models/unit-test/berg-en-it"})) {
    modelDir = fs::path{"../../../models/unit-test/berg-en-it"};
  } else {
    GTEST_SKIP() << "Bergamot unit-test model directory not found.";
  }

  const std::string modelPath =
      (modelDir / "model.enit.intgemm.alphas.bin").string();
  const std::string vocabPath = (modelDir / "vocab.enit.spm").string();
  if (!fs::exists(modelPath) || !fs::exists(vocabPath)) {
    GTEST_SKIP() << "Required Bergamot model files are missing in "
                 << modelDir.string();
  }

  // Install handlers the way a host process such as a JVM would.
  savedTerminate = std::set_terminate(hostTerminate);
#ifdef __unix__
  struct sigaction host = {};
  sigemptyset(&host.sa_mask);
  host.sa_flags = SA_SIGINFO;
  host.sa_sigaction = hostSignalHandler;
  sigaction(SIGSEGV, &host, &savedSegv);
  sigaction(SIGFPE, &host, &savedFpe);
#endif

  bergamot_params params;
  params.model_path = modelPath;
  params.src_vocab_path = vocabPath;
  params.dst_vocab_path = vocabPath;
  bergamot_context* ctx = bergamotInit("", params);
  const bool loaded = ctx != nullptr;
  std::string output;
  if (loaded) {
    output = bergamotTranslate(ctx, "The weather is nice today.");
    bergamotFree(ctx);
  }

  const bool terminateKept = std::get_terminate() == hostTerminate;
#ifdef __unix__
  const bool segvKept = isHostSignalHandler(SIGSEGV);
  const bool fpeKept = isHostSignalHandler(SIGFPE);
  sigaction(SIGSEGV, &savedSegv, nullptr);
  sigaction(SIGFPE, &savedFpe, nullptr);
#endif
  std::set_terminate(savedTerminate);

  ASSERT_TRUE(loaded);
  EXPECT_FALSE(output.empty());
  EXPECT_TRUE(terminateKept)
      << "Marian replaced the host's std::terminate handler";
#ifdef __unix__
  EXPECT_TRUE(segvKept) << "Marian replaced the host's SIGSEGV handler";
  EXPECT_TRUE(fpeKept) << "Marian replaced the host's SIGFPE handler";
#endif
}
