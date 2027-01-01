#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <stdexcept>
#include <string>

#include <ggml.h>
#include <gguf.h>
#include <gtest/gtest.h>

#include "model-interface/gguf_helpers.hpp"
#include "model-interface/model_factory.hpp"
#include "molmoact2_test_util.hpp"
#include "utils/BackendSelection.hpp"

using qvac_lib_infer_vla_ggml::createVlaModelFromGguf;
using qvac_lib_infer_vla_ggml::sniffGgufArchitecture;
using qvac_lib_infer_vla_ggml::VlaEmbodimentRequest;

namespace {

// Write a tiny GGUF, optionally with one synthetic weight.
std::string
writeTempGguf(const char* archValue, ggml_tensor* weight = nullptr) {
  // gtest's TestInfo gives us a per-test unique suffix without colliding
  // when multiple tests run in parallel.
  const ::testing::TestInfo* const info =
      ::testing::UnitTest::GetInstance()->current_test_info();
  std::filesystem::path tmp =
      std::filesystem::temp_directory_path() /
      (std::string("vla_factory_") + info->test_suite_name() + "_" +
       info->name() + ".gguf");

  gguf_context* ctx = gguf_init_empty();
  if (ctx == nullptr) {
    ADD_FAILURE() << "gguf_init_empty returned NULL";
    return {};
  }
  if (archValue != nullptr) {
    gguf_set_val_str(ctx, "general.architecture", archValue);
    // Provide the tag so the loader reaches weight validation.
    if (std::string(archValue) == "groot") {
      gguf_set_val_str(ctx, "groot.embodiment_tag", "factory_test");
    }
  }
  // Also stamp a couple of generic keys to make the file look more realistic;
  // these are ignored by the sniffer.
  gguf_set_val_u32(ctx, "vla.factory_test.marker", 0xCAFEBABE);

  if (weight != nullptr) {
    gguf_add_tensor(ctx, weight);
  }
  const bool ok = gguf_write_to_file(
      ctx, tmp.string().c_str(), /*only_meta=*/weight == nullptr);
  gguf_free(ctx);
  if (!ok) {
    ADD_FAILURE() << "gguf_write_to_file failed for " << tmp;
    return {};
  }
  return tmp.string();
}

void cleanupTempFile(const std::string& path) {
  if (!path.empty()) {
    std::error_code ec;
    std::filesystem::remove(path, ec);
  }
}

} // namespace

TEST(VlaModelFactory, DimensionDefaultsApplyOnlyToAbsentKeys) {
  using qvac_lib_infer_vla_ggml::ggufDimensionOr;
  auto* g = gguf_init_empty();
  ASSERT_NE(g, nullptr);
  constexpr const char* key = "pi05.vlm.hidden_size";
  EXPECT_EQ(ggufDimensionOr(g, key, 2048), 2048);
  gguf_set_val_u32(g, key, 1024);
  EXPECT_EQ(ggufDimensionOr(g, key, 2048), 1024);
  gguf_set_val_u32(g, key, 0);
  EXPECT_THROW(ggufDimensionOr(g, key, 2048), std::runtime_error);
  gguf_set_val_u32(g, key, UINT32_MAX);
  EXPECT_THROW(ggufDimensionOr(g, key, 2048), std::runtime_error);
  gguf_set_val_str(g, key, "2048");
  EXPECT_THROW(ggufDimensionOr(g, key, 2048), std::runtime_error);
  gguf_free(g);
}

TEST(VlaModelFactory, ChecksAllWeightAxesAndPaddedPositionRows) {
  auto* ctx = ggml_init({8 * ggml_tensor_overhead(), nullptr, true});
  ASSERT_NE(ctx, nullptr);
  const qvac_lib_infer_vla_ggml::GgufWeights weights{ctx, "test"};
  auto* bank = ggml_new_tensor_3d(ctx, GGML_TYPE_F16, 8, 4, 2);
  ggml_set_name(bank, "bank");
  EXPECT_EQ(weights("bank", 8, 4, 2), bank);
  EXPECT_THROW(weights("bank", 4, 8, 2), std::runtime_error);
  EXPECT_THROW(weights("bank", 8, 4), std::runtime_error);
  EXPECT_THROW(weights("bank", 8, 4, 2, 2), std::runtime_error);
  auto* pos = ggml_new_tensor_2d(ctx, GGML_TYPE_F32, 16, 32);
  ggml_set_name(pos, "pos");
  EXPECT_EQ(weights.matrix("pos", 16, 32), pos);
  EXPECT_EQ(weights.matrix("pos", 16, 8), pos);
  EXPECT_THROW(weights.matrix("pos", 16, 33), std::runtime_error);
  EXPECT_THROW(weights.matrix("pos", 8, 32), std::runtime_error);
  EXPECT_THROW(weights("pos", 16, 8), std::runtime_error);
  ggml_free(ctx);
}

TEST(VlaModelFactory, RejectsInconsistentPatchWeightsAtLoad) {
  auto* ctx = ggml_init({4096, nullptr, false});
  ASSERT_NE(ctx, nullptr);
  auto* patch = ggml_new_tensor_4d(ctx, GGML_TYPE_F32, 2, 2, 3, 4);
  std::memset(patch->data, 0, ggml_nbytes(patch));
  for (const std::string arch : {"pi05", "groot"}) {
    const std::string name =
        arch == "pi05" ? "vision.patch_embed.weight" : "v.patch_embd.weight";
    ggml_set_name(patch, name.c_str());
    const auto path = writeTempGguf(arch.c_str(), patch);
    try {
      (void)createVlaModelFromGguf(path, /*forceCpu=*/true, "");
      ADD_FAILURE() << arch << " accepted inconsistent patch dimensions";
    } catch (const std::runtime_error& e) {
      const std::string message = e.what();
      EXPECT_NE(
          message.find(name + " has shape [2, 2, 3, 4]"), std::string::npos)
          << message;
      EXPECT_NE(
          message.find(
              arch == "pi05" ? "[14, 14, 3, 1152]" : "[16, 16, 3, 1024]"),
          std::string::npos)
          << message;
    }
    cleanupTempFile(path);
  }
  ggml_free(ctx);
}

// ─── Sniffer ────────────────────────────────────────────────────────────────

TEST(VlaModelFactory, SniffsExplicitPi05Architecture) {
  const std::string path = writeTempGguf("pi05");
  ASSERT_FALSE(path.empty());
  EXPECT_EQ(sniffGgufArchitecture(path), "pi05");
  cleanupTempFile(path);
}

TEST(VlaModelFactory, SniffsExplicitGrootArchitecture) {
  const std::string path = writeTempGguf("groot");
  ASSERT_FALSE(path.empty());
  EXPECT_EQ(sniffGgufArchitecture(path), "groot");
  cleanupTempFile(path);
}

TEST(VlaModelFactory, SniffsExplicitSmolvlaArchitecture) {
  const std::string path = writeTempGguf("smolvla");
  ASSERT_FALSE(path.empty());
  EXPECT_EQ(sniffGgufArchitecture(path), "smolvla");
  cleanupTempFile(path);
}

TEST(VlaModelFactory, DefaultsToSmolvlaWhenArchitectureKeyMissing) {
  // Legacy GGUFs (v0.1.0) did not stamp `general.architecture`. The
  // sniffer must keep loading these as SmolVLA — no behaviour change
  // for the existing release line.
  const std::string path = writeTempGguf(nullptr);
  ASSERT_FALSE(path.empty());
  EXPECT_EQ(sniffGgufArchitecture(path), "smolvla");
  cleanupTempFile(path);
}

TEST(VlaModelFactory, SniffLowerCasesArchitectureValue) {
  const std::string path = writeTempGguf("Pi05");
  ASSERT_FALSE(path.empty());
  EXPECT_EQ(sniffGgufArchitecture(path), "pi05");
  cleanupTempFile(path);
}

TEST(VlaModelFactory, SniffThrowsOnMissingFile) {
  EXPECT_THROW(
      sniffGgufArchitecture("/nonexistent/vla_factory_test_missing.gguf"),
      std::runtime_error);
}

// ─── Dispatch ───────────────────────────────────────────────────────────────

// For the dispatch tests, the metadata-only GGUF is missing every required
// tensor, so the real load path will fail. We observe which subclass the
// factory chose by inspecting the exception message: the SmolVLA adapter
// throws "failed to load SmolVLA model …" while the Pi05Model loader
// throws "pi05LoadModel: tensor missing from GGUF: …".

TEST(VlaModelFactory, DispatchesPi05ArchitectureToPi05Loader) {
  // The metadata-only GGUF doesn't carry any of the 848 tensors pi05
  // needs, so the loader throws "tensor missing from GGUF: …" — that's
  // the signature the factory dispatch picked the Pi05Model branch and
  // got past the architecture check. Bare-metal proof of dispatch
  // without needing a real ~6 GB checkpoint in the unit-test harness.
  const std::string path = writeTempGguf("pi05");
  ASSERT_FALSE(path.empty());
  try {
    (void)createVlaModelFromGguf(path, /*forceCpu=*/true, /*backendsDir=*/"");
    FAIL() << "pi05 factory dispatch should have thrown (no tensors)";
  } catch (const std::runtime_error& e) {
    const std::string what = e.what();
    EXPECT_NE(what.find("pi05LoadModel"), std::string::npos)
        << "exception did not come from Pi05Model: " << what;
    EXPECT_NE(what.find("tensor missing"), std::string::npos) << what;
  }
  cleanupTempFile(path);
}

TEST(VlaModelFactory, DispatchesGrootArchitectureToGrootLoader) {
  // Same trick as the pi05/smolvla dispatch tests: the metadata-only GGUF
  // carries none of GrootModel's ~1032 required tensors, so the loader
  // throws — that failure message alone proves dispatch picked the
  // GrootModel branch.
  const std::string path = writeTempGguf("groot");
  ASSERT_FALSE(path.empty());
  try {
    (void)createVlaModelFromGguf(path, /*forceCpu=*/true, /*backendsDir=*/"");
    FAIL() << "groot factory dispatch should have thrown (no tensors)";
  } catch (const std::runtime_error& e) {
    const std::string what = e.what();
    EXPECT_NE(what.find("grootLoadModel"), std::string::npos)
        << "exception did not come from GrootModel: " << what;
  }
  cleanupTempFile(path);
}

TEST(VlaModelFactory, DispatchesSmolvlaArchitectureToSmolvlaAdapter) {
  const std::string path = writeTempGguf("smolvla");
  ASSERT_FALSE(path.empty());
  try {
    (void)createVlaModelFromGguf(path, /*forceCpu=*/true, /*backendsDir=*/"");
    FAIL() << "smolvla factory dispatch should have thrown (no tensors)";
  } catch (const std::runtime_error& e) {
    const std::string what = e.what();
    EXPECT_NE(what.find("SmolVLA"), std::string::npos)
        << "exception did not come from SmolvlaModelAdapter: " << what;
  }
  cleanupTempFile(path);
}

TEST(VlaModelFactory, MissingArchKeyDispatchesToSmolvlaAdapter) {
  const std::string path = writeTempGguf(nullptr);
  ASSERT_FALSE(path.empty());
  try {
    (void)createVlaModelFromGguf(path, /*forceCpu=*/true, /*backendsDir=*/"");
    FAIL() << "legacy GGUF should have dispatched to SmolVLA";
  } catch (const std::runtime_error& e) {
    const std::string what = e.what();
    EXPECT_NE(what.find("SmolVLA"), std::string::npos)
        << "exception did not come from SmolvlaModelAdapter: " << what;
  }
  cleanupTempFile(path);
}

TEST(VlaModelFactory, RejectsUnknownArchitecture) {
  const std::string path = writeTempGguf("not_a_real_arch");
  ASSERT_FALSE(path.empty());
  try {
    (void)createVlaModelFromGguf(path, /*forceCpu=*/true, /*backendsDir=*/"");
    FAIL() << "unknown architecture should have been rejected";
  } catch (const std::runtime_error& e) {
    const std::string what = e.what();
    EXPECT_NE(what.find("not_a_real_arch"), std::string::npos) << what;
  }
  cleanupTempFile(path);
}

TEST(VlaModelFactory, DispatchesDiffusionPolicyArchitecture) {
  // The metadata-only GGUF has none of the diffusion_policy.* KVs, so the
  // loader stops on the first required key: proof the factory picked
  // DiffusionPolicyModel and that a missing key fails loudly.
  const std::string path = writeTempGguf("diffusion_policy");
  ASSERT_FALSE(path.empty());
  try {
    (void)createVlaModelFromGguf(path, /*forceCpu=*/true, /*backendsDir=*/"");
    FAIL() << "diffusion_policy factory dispatch should have thrown (no KVs)";
  } catch (const std::runtime_error& e) {
    const std::string what = e.what();
    EXPECT_NE(what.find("diffusionPolicyLoadModel:"), std::string::npos)
        << what;
    EXPECT_NE(what.find("required GGUF key missing"), std::string::npos)
        << what;
  }
  cleanupTempFile(path);
}

// ─── Embodiment selector per architecture ───────────────────────────────────

namespace {

// index.js maps these substrings to INVALID_CONFIG (NATIVE_ERR_MARKERS).
constexpr const char* GROOT_ONLY_MARKER = "config.embodiment is GR00T-only";
constexpr const char* MOLMOACT2_RESOLVE_MARKER = "molmoact2ResolveNormTag:";
constexpr const char* MOLMOACT2_MISSING_KEY =
    "molmoact2LoadModel: required GGUF key missing";

// What the factory throws for `arch` given `request`, on a metadata-only GGUF.
std::string
loadErrorFor(const char* arch, const VlaEmbodimentRequest& request) {
  const std::string path = writeTempGguf(arch);
  if (path.empty()) {
    return {};
  }
  std::string what;
  try {
    (void)createVlaModelFromGguf(
        path, /*forceCpu=*/true, /*backendsDir=*/"", request);
    ADD_FAILURE() << arch << ": load should have thrown (no tensors)";
  } catch (const std::exception& e) {
    what = e.what();
  }
  cleanupTempFile(path);
  return what;
}

bool contains(const std::string& text, const char* needle) {
  return text.find(needle) != std::string::npos;
}

} // namespace

TEST(VlaModelFactory, DispatchesMolmoAct2ArchitectureToMolmoAct2Loader) {
  // The metadata-only GGUF has none of the molmoact2.* keys, so the loader
  // stops on the first one it requires.
  const std::string what = loadErrorFor("molmoact2", {});
  EXPECT_TRUE(contains(what, MOLMOACT2_MISSING_KEY)) << what;
}

TEST(VlaModelFactory, EmbodimentStaysGrootOnlyForSingleEmbodimentArchs) {
  VlaEmbodimentRequest byTag;
  byTag.tag = "franka_droid";
  VlaEmbodimentRequest camerasOnly;
  camerasOnly.num_cameras = 2;
  for (const char* arch : {"smolvla", "pi05"}) {
    for (const VlaEmbodimentRequest& request : {byTag, camerasOnly}) {
      const std::string what = loadErrorFor(arch, request);
      EXPECT_TRUE(contains(what, GROOT_ONLY_MARKER)) << arch << ": " << what;
    }
  }
}

TEST(VlaModelFactory, MolmoAct2TakesAnEmbodimentTagAtLoad) {
  // The request gets past the factory guard and into the MolmoAct2 loader,
  // which then stops on the missing molmoact2.* keys.
  VlaEmbodimentRequest request;
  request.tag = "franka_droid";
  request.num_cameras = 2;
  const std::string what = loadErrorFor("molmoact2", request);
  EXPECT_FALSE(contains(what, GROOT_ONLY_MARKER)) << what;
  EXPECT_FALSE(contains(what, MOLMOACT2_RESOLVE_MARKER)) << what;
  EXPECT_TRUE(contains(what, MOLMOACT2_MISSING_KEY)) << what;
}

TEST(VlaModelFactory, MolmoAct2RejectsCatIdAtLoad) {
  // Refused before the GGUF is read, so a metadata-only file shows it.
  VlaEmbodimentRequest request;
  request.cat_id = 0;
  const std::string what = loadErrorFor("molmoact2", request);
  EXPECT_TRUE(contains(what, MOLMOACT2_RESOLVE_MARKER)) << what;
  EXPECT_TRUE(contains(what, "cat_id")) << what;
}

// The two tests below need a real MolmoAct2 GGUF (MOLMOACT2_TEST_GGUF), since
// the norm tags live in its metadata.

TEST(VlaModelFactory, MolmoAct2UnknownTagAtLoadIsARequestError) {
  const char* gguf = molmoact2_test::envOrNull("MOLMOACT2_TEST_GGUF");
  if (gguf == nullptr) {
    GTEST_SKIP() << "Set MOLMOACT2_TEST_GGUF to run.";
  }
  VlaEmbodimentRequest request;
  request.tag = "no_such_robot";
  try {
    (void)createVlaModelFromGguf(
        gguf, /*forceCpu=*/true, /*backendsDir=*/"", request);
    FAIL() << "an unknown norm tag must not load";
  } catch (const std::exception& e) {
    const std::string what = e.what();
    EXPECT_TRUE(contains(what, MOLMOACT2_RESOLVE_MARKER)) << what;
    EXPECT_TRUE(contains(what, "no_such_robot")) << what;
  }
}

TEST(VlaModelFactory, MolmoAct2TagAtLoadSelectsTheNormTag) {
  const char* gguf = molmoact2_test::envOrNull("MOLMOACT2_TEST_GGUF");
  if (gguf == nullptr) {
    GTEST_SKIP() << "Set MOLMOACT2_TEST_GGUF to run.";
  }
  // Not the default tag (franka_droid), and a camera limit that is not the
  // tag's own, so both parts of the request are seen in the hparams.
  constexpr const char* normTag = "widowx_bridge";
  constexpr int cameraLimit = 2;
  VlaEmbodimentRequest request;
  request.tag = normTag;
  request.num_cameras = cameraLimit;
  const bool forceCpu =
      molmoact2_test::envOrNull("MOLMOACT2_TEST_FORCE_CPU") != nullptr;
  const auto model = createVlaModelFromGguf(
      gguf,
      forceCpu,
      /*backendsDir=*/"",
      request,
      molmoact2_test::backendOverride());
  ASSERT_NE(model, nullptr);
  EXPECT_EQ(model->hparams().architecture, "molmoact2");
  EXPECT_EQ(model->hparams().selected_embodiment_tag, normTag);
  EXPECT_EQ(model->hparams().num_cameras, cameraLimit);
}

// ─── Backend override never lands on CPU ────────────────────────────────────

// Backend selection runs before every loader reads the GGUF, so a
// metadata-only file is enough to see which error comes first. An override
// that matches no family falls back to the default GPU order, so only a host
// with no usable GPU at all must refuse with "matched no usable GPU device"
// instead of quietly taking the CPU path and failing later
// on a missing tensor. On a host that does have a GPU, selection succeeds and
// that message must be absent. Both pi05 and groot report the missing
// weights as a strict weight-load refusal. smolvla stops on a
// missing tensor, and diffusion_policy and molmoact2 stop on their first
// missing KV before
// the weight load, so for them only the absence is asserted. Both
// branches are asserted so the test means something on CPU-only CI runners
// and on GPU dev boxes alike.
namespace {

constexpr const char* NO_DEVICE_MESSAGE = "matched no usable GPU device";
constexpr const char* WEIGHT_LOAD_MESSAGE = "weight load failed on";
constexpr const char* DEVICE_INIT_MESSAGE =
    "ggml_backend_dev_init returned null";

void expectOverrideStrictness(const char* arch, bool gpuReachesWeightLoad) {
  const std::vector<std::string> override{"cuda"};
  // The loaders register dynamic backends on first load. Do it here too, or
  // the probe sees no GPU when this test runs first (--gtest_filter, shuffle).
  vla_backend_selection::loadBackendsOnce("");
  const bool hostHasGpu =
      vla_backend_selection::pickBestGpuDevice(override) != nullptr;
  const std::string path = writeTempGguf(arch);
  ASSERT_FALSE(path.empty());
  try {
    (void)createVlaModelFromGguf(
        path, /*forceCpu=*/false, /*backendsDir=*/"", {}, override);
    FAIL() << arch << ": load should have thrown (no tensors)";
  } catch (const std::runtime_error& e) {
    const std::string what = e.what();
    const bool refusedForNoDevice =
        what.find(NO_DEVICE_MESSAGE) != std::string::npos;
    // "backend: " would make index.js report INVALID_CONFIG instead of
    // FAILED_TO_LOAD_WEIGHTS.
    EXPECT_EQ(what.find("backend: "), std::string::npos) << what;
    if (hostHasGpu) {
      EXPECT_FALSE(refusedForNoDevice)
          << arch << ": a usable GPU exists, so the loader must not claim "
          << "there is none: " << what;
      if (gpuReachesWeightLoad) {
        // A registered device can still fail ggml_backend_dev_init (broken
        // driver), which stops the loader before the weight load. That is
        // also a strict refusal, so accept either.
        const bool refusedStrictly =
            what.find(WEIGHT_LOAD_MESSAGE) != std::string::npos ||
            what.find(DEVICE_INIT_MESSAGE) != std::string::npos;
        EXPECT_TRUE(refusedStrictly)
            << arch << ": the device weight load must refuse the override "
            << "rather than fall back to CPU: " << what;
        EXPECT_NE(what.find("not falling back to CPU"), std::string::npos)
            << what;
      }
    } else {
      EXPECT_TRUE(refusedForNoDevice)
          << arch << ": no GPU for 'cuda', so the loader must refuse the "
          << "override rather than fall back to CPU: " << what;
      EXPECT_NE(what.find("not falling back to CPU"), std::string::npos)
          << what;
    }
  }
  cleanupTempFile(path);
}

} // namespace

TEST(VlaModelFactory, Pi05BackendOverrideNeverFallsBackToCpu) {
  expectOverrideStrictness("pi05", /*gpuReachesWeightLoad=*/true);
}

TEST(VlaModelFactory, GrootBackendOverrideNeverFallsBackToCpu) {
  expectOverrideStrictness("groot", /*gpuReachesWeightLoad=*/true);
}

TEST(VlaModelFactory, SmolvlaBackendOverrideNeverFallsBackToCpu) {
  expectOverrideStrictness("smolvla", /*gpuReachesWeightLoad=*/false);
}

TEST(VlaModelFactory, DiffusionPolicyBackendOverrideNeverFallsBackToCpu) {
  expectOverrideStrictness("diffusion_policy", /*gpuReachesWeightLoad=*/false);
}

TEST(VlaModelFactory, MolmoAct2BackendOverrideNeverFallsBackToCpu) {
  expectOverrideStrictness("molmoact2", /*gpuReachesWeightLoad=*/false);
}

TEST(VlaModelFactory, AutoBackendStillFallsBackToCpu) {
  // 'auto' keeps the fallback: with no override the only error is the missing
  // tensor, whatever the host has.
  const std::string path = writeTempGguf("pi05");
  ASSERT_FALSE(path.empty());
  try {
    (void)createVlaModelFromGguf(path, /*forceCpu=*/false, /*backendsDir=*/"");
    FAIL() << "load should have thrown (no tensors)";
  } catch (const std::runtime_error& e) {
    const std::string what = e.what();
    EXPECT_EQ(what.find("backend override"), std::string::npos) << what;
  }
  cleanupTempFile(path);
}

TEST(VlaModelFactory, DescribeOverrideJoinsFamiliesWithCommas) {
  using vla_backend_selection::describeBackendOverride;
  EXPECT_EQ(describeBackendOverride({}), "");
  EXPECT_EQ(describeBackendOverride({"cuda"}), "cuda");
  EXPECT_EQ(describeBackendOverride({"cuda", "vulkan"}), "cuda,vulkan");
}

TEST(VlaModelFactory, StrictGpuRefusalKeepsLoadErrorCode) {
  using vla_backend_selection::StrictGpuFailure;
  using vla_backend_selection::strictGpuRefusal;
  const std::vector<std::string> override{"cuda", "vulkan"};
  for (const StrictGpuFailure failure :
       {StrictGpuFailure::NoDevice,
        StrictGpuFailure::DeviceInitFailed,
        StrictGpuFailure::WeightLoadFailed}) {
    const std::string what = strictGpuRefusal(failure, override, "CUDA0");
    // "backend: " would make index.js report INVALID_CONFIG instead of
    // FAILED_TO_LOAD_WEIGHTS.
    EXPECT_EQ(what.find("backend: "), std::string::npos) << what;
    EXPECT_NE(what.find("'cuda,vulkan'"), std::string::npos) << what;
    EXPECT_NE(what.find("not falling back to CPU"), std::string::npos) << what;
  }
  EXPECT_NE(
      strictGpuRefusal(StrictGpuFailure::WeightLoadFailed, override, "CUDA0")
          .find("weight load failed on CUDA0"),
      std::string::npos);
}

TEST(VlaModelFactory, AutoInBackendListKeepsCpuFallback) {
  // 'cuda,auto' asks for CUDA first and allows the default order after it,
  // CPU included, so no loader may refuse it for lack of a GPU.
  const std::vector<std::string> override =
      vla_backend_selection::parseBackendRequest("cuda,auto");
  for (const char* arch :
       {"pi05", "groot", "smolvla", "diffusion_policy", "molmoact2"}) {
    const std::string path = writeTempGguf(arch);
    ASSERT_FALSE(path.empty());
    try {
      (void)createVlaModelFromGguf(
          path, /*forceCpu=*/false, /*backendsDir=*/"", {}, override);
      FAIL() << arch << ": load should have thrown (no tensors)";
    } catch (const std::runtime_error& e) {
      const std::string what = e.what();
      EXPECT_EQ(what.find("backend override"), std::string::npos)
          << arch << ": " << what;
    }
    cleanupTempFile(path);
  }
}

TEST(VlaModelFactory, ParseBackendRequestMarksAuto) {
  using vla_backend_selection::backendOverrideIsStrict;
  using vla_backend_selection::parseBackendRequest;
  EXPECT_EQ(parseBackendRequest("cuda"), (std::vector<std::string>{"cuda"}));
  EXPECT_EQ(
      parseBackendRequest("auto,cuda"),
      (std::vector<std::string>{"cuda", "auto"}));
  EXPECT_EQ(
      parseBackendRequest(" CUDA , Auto ,vulkan"),
      (std::vector<std::string>{"cuda", "vulkan", "auto"}));
  EXPECT_TRUE(parseBackendRequest("auto").empty());
  EXPECT_TRUE(backendOverrideIsStrict(parseBackendRequest("cuda,vulkan")));
  EXPECT_FALSE(backendOverrideIsStrict(parseBackendRequest("cuda,auto")));
  EXPECT_FALSE(backendOverrideIsStrict({}));
}
