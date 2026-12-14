// measureFootprint reads GGUF metadata only. These tests load each model for
// real, run one inference and require the measured sizes to equal the buffers
// the loaded model holds, byte for byte. For BridgeDepth that includes the
// host bytes the input size's slot keeps after the run.
//
// Models: MobileNet from weights/ or QVAC_CLASSIFICATION_MODEL_PATH, MegaLoc
// from QVAC_MEGALOC_F16_MODEL_PATH and QVAC_MEGALOC_MIXED_MODEL_PATH,
// BridgeDepth from QVAC_BRIDGEDEPTH_MODEL_PATH, and RTMDet from test/fixtures/.
// QVAC_FOOTPRINT_BACKEND picks the device (default CPU).

#include <algorithm>
#include <any>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <memory>
#include <numeric>
#include <random>
#include <string>
#include <string_view>
#include <vector>

#include <ggml-alloc.h>
#include <ggml.h>
#include <gguf.h>
#include <gtest/gtest.h>
#if !defined(_WIN32)
#include <sys/resource.h>
#endif

#include "model-interface/GgmlBackend.hpp"
#include "model-interface/ModelFit.hpp"
#include "model-interface/ModelFootprint.hpp"
#include "model-interface/bridgedepth/BridgeDepthGraph.hpp"
#include "model-interface/bridgedepth/BridgeDepthModel.hpp"
#include "model-interface/cleanpose/CleanPoseModel.hpp"
#include "model-interface/cleanpose/CleanPoseRgb.hpp"
#include "model-interface/megaloc/MegaLocModel.hpp"
#include "model-interface/mobilenet/ClassificationModel.hpp"
#include "model-interface/rtmdet/RtmDetModel.hpp"

namespace qcc = classification_ggml;
namespace bd = classification_ggml::bridgedepth;
namespace cp = classification_ggml::cleanpose;
namespace mega = classification_ggml::megaloc;
namespace rtm = classification_ggml::rtmdet;

namespace {

constexpr int TEST_THREADS = 4;
// The committed stereo fixture size, and the size assessFit assumes when the
// request names none.
constexpr uint32_t FIXTURE_WIDTH = 200;
constexpr uint32_t FIXTURE_HEIGHT = 100;
constexpr auto HD_WIDTH =
    static_cast<uint32_t>(classification_ggml::fit::DEFAULT_FIT_WIDTH);
constexpr auto HD_HEIGHT =
    static_cast<uint32_t>(classification_ggml::fit::DEFAULT_FIT_HEIGHT);
// A 16:9 size above the box, downsampled to exactly HD_WIDTH x HD_HEIGHT.
constexpr uint32_t FULL_HD_WIDTH = 1920;
constexpr uint32_t FULL_HD_HEIGHT = 1080;
// 4K height, paired with bd::MAX_SIDE for the widest accepted input.
constexpr uint32_t UHD_HEIGHT = 2160;
constexpr uint32_t RGB_CHANNELS = 3;
// syntheticRgb shifts of a stereo pair: the right view is the left one moved
// by a few pixels, so the pair has a disparity to find.
constexpr uint32_t LEFT_VIEW_SHIFT = 0;
constexpr uint32_t RIGHT_VIEW_SHIFT = 5;

std::string envOr(const char* name, const std::string& fallback) {
  const char* value = std::getenv(name);
  return value != nullptr && *value != '\0' ? value : fallback;
}

std::string backendName() { return envOr("QVAC_FOOTPRINT_BACKEND", "CPU"); }

std::string mobileNetPath() {
  const std::string env = envOr("QVAC_CLASSIFICATION_MODEL_PATH", "");
  if (!env.empty() && std::filesystem::exists(env))
    return env;
  // The binary runs from build/test/unit; weights/ is in the package root.
  constexpr int maxParents = 6;
  std::filesystem::path here = std::filesystem::current_path();
  for (int i = 0; i < maxParents; ++i) {
    const auto candidate = here / "weights" / "mobilenetv3_3class_v3_fp16.gguf";
    if (std::filesystem::exists(candidate))
      return candidate.string();
    if (!here.has_parent_path())
      break;
    here = here.parent_path();
  }
  return "";
}

// Deterministic, non-constant pixels; the values do not matter for sizes.
qcc::ImageInput syntheticRgb(uint32_t width, uint32_t height, uint32_t shift) {
  constexpr uint32_t byteRange = 256;
  qcc::ImageInput image;
  image.data.resize(static_cast<size_t>(width) * height * RGB_CHANNELS);
  for (uint32_t y = 0; y < height; ++y) {
    for (uint32_t x = 0; x < width; ++x) {
      for (uint32_t c = 0; c < RGB_CHANNELS; ++c)
        image.data[(static_cast<size_t>(y) * width + x) * RGB_CHANNELS + c] =
            static_cast<uint8_t>(((x + shift) * (c + 2) + y * 3) % byteRange);
    }
  }
  image.rawRgb = qcc::RawRgbDims{width, height, RGB_CHANNELS};
  return image;
}

void expectEqual(
    const std::string& label, const qcc::ModelFootprint& measured,
    const qcc::BufferFootprint& real) {
  std::printf(
      "FOOTPRINT %-22s %-5s weight %llu/%llu deviceCompute %llu/%llu "
      "cpuCompute %llu/%llu cpuWork %llu/%llu staging %llu "
      "(measured/real)\n",
      label.c_str(),
      measured.deviceName.c_str(),
      static_cast<unsigned long long>(
          measured.deviceWeightBytes + measured.hostWeightBytes),
      static_cast<unsigned long long>(real.weightBytes),
      static_cast<unsigned long long>(
          measured.deviceIsCpu ? measured.hostComputeBytes
                               : measured.deviceComputeBytes),
      static_cast<unsigned long long>(real.deviceComputeBytes),
      static_cast<unsigned long long>(
          measured.deviceIsCpu ? 0 : measured.hostComputeBytes),
      static_cast<unsigned long long>(real.cpuComputeBytes),
      static_cast<unsigned long long>(measured.hostWorkBytes),
      static_cast<unsigned long long>(real.cpuWorkBytes),
      static_cast<unsigned long long>(measured.hostStagingBytes));
  EXPECT_GT(real.weightBytes, 0U) << label;
  EXPECT_GT(real.deviceComputeBytes, 0U) << label;
  if (measured.deviceIsCpu) {
    EXPECT_EQ(measured.deviceWeightBytes, 0U) << label;
    EXPECT_EQ(measured.deviceComputeBytes, 0U) << label;
    EXPECT_EQ(measured.hostWeightBytes, real.weightBytes) << label;
    EXPECT_EQ(measured.hostComputeBytes, real.deviceComputeBytes) << label;
    EXPECT_EQ(real.cpuComputeBytes, 0U) << label;
  } else {
    EXPECT_EQ(measured.hostWeightBytes, 0U) << label;
    EXPECT_EQ(measured.deviceWeightBytes, real.weightBytes) << label;
    EXPECT_EQ(measured.deviceComputeBytes, real.deviceComputeBytes) << label;
    EXPECT_EQ(measured.hostComputeBytes, real.cpuComputeBytes) << label;
  }
  EXPECT_EQ(measured.hostWorkBytes, real.cpuWorkBytes) << label;
  EXPECT_GT(measured.hostStagingBytes, 0U) << label;
}

TEST(ModelFootprint, RtmDetEqualsLoadedBuffers) {
  const auto path = (std::filesystem::path(QVAC_TEST_FIXTURES_DIR) /
                     "rtmdet-ins-m-coco-f16.gguf")
                        .string();
  constexpr auto side = rtm::IMAGE_SIZE;
  constexpr uint32_t maxInstances = 3;
  const std::string backend = backendName();
  const auto measured = qcc::measureFootprint(
      path, backend, "", side, side, TEST_THREADS, maxInstances);
  EXPECT_EQ(measured.kind, qcc::ModelKind::RtmDetIns);
  rtm::RtmDetModel model({path, "", backend, TEST_THREADS});
  model.load();
  model.process(
      rtm::SegmentationInput{
          syntheticRgb(side, side, LEFT_VIEW_SHIFT), 0.05F, maxInstances});
  expectEqual("RTMDet", measured, model.allocatedBuffers());
}

void checkMegaLoc(const char* env) {
  const std::string path = envOr(env, "");
  if (path.empty())
    GTEST_SKIP() << env << " is not set";
  const auto measured =
      qcc::measureFootprint(path, backendName(), "", 0, 0, TEST_THREADS);
  EXPECT_EQ(measured.kind, qcc::ModelKind::MegaLoc);
  mega::MegaLocModel model({path, "", backendName(), TEST_THREADS});
  model.load();
  model.process(std::any(syntheticRgb(mega::IMAGE_SIZE, mega::IMAGE_SIZE, 0)));
  expectEqual(env, measured, model.allocatedBuffers());
}

bd::Config bridgeDepthConfig(const std::string& path) {
  return {path, "", backendName(), TEST_THREADS};
}

// What measure() says one size's slot holds, through the same downsampling
// and padding a real call takes.
uint64_t
measuredSlotBytes(const std::string& path, uint32_t width, uint32_t height) {
  return bd::BridgeDepthModel::measure(bridgeDepthConfig(path), width, height)
      .sizeSlotBytes;
}

void checkBridgeDepth(uint32_t width, uint32_t height) {
  const std::string path = envOr("QVAC_BRIDGEDEPTH_MODEL_PATH", "");
  if (path.empty())
    GTEST_SKIP() << "QVAC_BRIDGEDEPTH_MODEL_PATH is not set";
  const uint64_t slotBytes = measuredSlotBytes(path, width, height);
  const auto measured = qcc::measureFootprint(
      path,
      backendName(),
      "",
      static_cast<int>(width),
      static_cast<int>(height),
      TEST_THREADS);
  EXPECT_EQ(measured.kind, qcc::ModelKind::BridgeDepth);
  bd::BridgeDepthModel model({path, "", backendName(), TEST_THREADS});
  model.load();
  const auto output = std::any_cast<bd::DisparityOutput>(model.process(
      std::any(
          bd::StereoInput{
              syntheticRgb(width, height, LEFT_VIEW_SHIFT),
              syntheticRgb(width, height, RIGHT_VIEW_SHIFT)})));
  EXPECT_EQ(output.width, width);
  EXPECT_EQ(output.height, height);
  const std::string label =
      "bridgedepth " + std::to_string(width) + "x" + std::to_string(height);
  expectEqual(label, measured, model.allocatedBuffers());
  // One size ran, so the model holds exactly the one slot measure() counts.
  const uint64_t heldBytes = model.heldSizeSlotBytes();
  std::printf(
      "SIZESLOT  %-22s %-5s %llu/%llu (measured/real)\n",
      label.c_str(),
      measured.deviceName.c_str(),
      static_cast<unsigned long long>(slotBytes),
      static_cast<unsigned long long>(heldBytes));
  EXPECT_GT(slotBytes, 0U) << label;
  EXPECT_EQ(slotBytes, heldBytes) << label;
  EXPECT_LE(slotBytes, measured.hostStagingBytes) << label;
}

cp::PoseOutput checkCleanPoseFootprint(const std::filesystem::path& modelPath) {
  SCOPED_TRACE(modelPath.string());
  constexpr int gridWidth = 32;
  constexpr float gridStep = 0.005f;
  constexpr float depthStep = 0.001f;
  constexpr int depthSteps = 7;
  cp::PoseInput input{
      std::vector<float>(3 * cp::IMAGE_SIDE * cp::IMAGE_SIDE, 0.1f),
      std::vector<float>(3 * cp::POINT_COUNT),
      std::vector<int32_t>(cp::POINT_COUNT),
      std::vector<int32_t>(cp::BANK_SAMPLE_COUNT),
      0};
  std::iota(input.pixels.begin(), input.pixels.end(), 0);
  std::iota(input.bankIndices.begin(), input.bankIndices.end(), 0);
  for (int i = 0; i < cp::POINT_COUNT; ++i) {
    input.points[3 * i] = static_cast<float>(i % gridWidth) * gridStep;
    input.points[3 * i + 1] = static_cast<float>(i / gridWidth) * gridStep;
    input.points[3 * i + 2] =
        1.0f + static_cast<float>(i % depthSteps) * depthStep;
  }
  const auto path = modelPath.string();
  const auto measured =
      qcc::measureFootprint(path, backendName(), "", 0, 0, TEST_THREADS);
  EXPECT_EQ(measured.kind, qcc::ModelKind::CleanPose);
  cp::CleanPoseModel model({path, "", backendName(), TEST_THREADS});
  model.load();
  auto pose = std::any_cast<cp::PoseOutput>(model.process(input));
  expectEqual(
      modelPath.filename().string(), measured, model.allocatedBuffers());
  return pose;
}

} // namespace

class CleanPoseFootprintTest : public ::testing::Test {
protected:
  void SetUp() override {
    directory_ = std::filesystem::temp_directory_path() /
                 ("qvac-cleanpose-" + std::to_string(std::random_device{}()));
    ASSERT_TRUE(std::filesystem::create_directory(directory_));
  }

  void TearDown() override { std::filesystem::remove_all(directory_); }

  std::filesystem::path directory_;
};

TEST_F(CleanPoseFootprintTest, BothGgufLayoutsEqualLoadedBuffers) {
  const auto fixtures = std::filesystem::path(QVAC_TEST_FIXTURES_DIR);
  const auto legacy = fixtures / "cleanpose-real275-f16.gguf";
  if (!std::filesystem::is_regular_file(legacy) && envOr("CI", "") != "true")
    GTEST_SKIP() << "CleanPose REAL275 fixture is unavailable";
  ASSERT_TRUE(std::filesystem::is_regular_file(legacy)) << legacy;

  const auto lean = directory_ / "lean.gguf";
  {
    ggml_context* tensors = nullptr;
    const std::unique_ptr<gguf_context, decltype(&gguf_free)> source(
        gguf_init_from_file(legacy.string().c_str(), {false, &tensors}),
        gguf_free);
    const std::unique_ptr<ggml_context, decltype(&ggml_free)> weights(
        tensors, ggml_free);
    ASSERT_NE(source, nullptr);
    ASSERT_NE(weights, nullptr);
    const std::unique_ptr<gguf_context, decltype(&gguf_free)> target(
        gguf_init_empty(), gguf_free);
    ASSERT_NE(target, nullptr);
    gguf_set_kv(target.get(), source.get());
    for (int64_t i = 0; i < gguf_get_n_tensors(source.get()); ++i) {
      const auto* name = gguf_get_tensor_name(source.get(), i);
      if (!std::string_view(name).starts_with("recon.")) {
        const auto* tensor = ggml_get_tensor(weights.get(), name);
        ASSERT_NE(tensor, nullptr);
        gguf_add_tensor(target.get(), tensor);
      }
    }
    ASSERT_EQ(
        gguf_get_n_tensors(source.get()),
        cp::INFERENCE_TENSOR_COUNT + cp::RECONSTRUCTION_TENSOR_COUNT);
    ASSERT_EQ(gguf_get_n_tensors(target.get()), cp::INFERENCE_TENSOR_COUNT);
    ASSERT_TRUE(gguf_write_to_file(target.get(), lean.string().c_str(), false));
  }

  const auto reference = checkCleanPoseFootprint(legacy);
  const auto pose = checkCleanPoseFootprint(lean);
  EXPECT_EQ(pose.rotation, reference.rotation);
  EXPECT_EQ(pose.translation, reference.translation);
  EXPECT_EQ(pose.size, reference.size);
  EXPECT_EQ(pose.keypoints, reference.keypoints);
  EXPECT_EQ(pose.nocs, reference.nocs);
}

TEST(ModelFootprint, CleanPoseHouseCat6DEqualsLoadedBuffers) {
  const auto houseCat = std::filesystem::path(QVAC_TEST_FIXTURES_DIR) /
                        "cleanpose-housecat6d-f16.gguf";
  if (!std::filesystem::is_regular_file(houseCat) && envOr("CI", "") != "true")
    GTEST_SKIP() << "CleanPose HouseCat6D fixture is unavailable";
  ASSERT_TRUE(std::filesystem::is_regular_file(houseCat)) << houseCat;
  checkCleanPoseFootprint(houseCat);
}

TEST(ModelFootprint, MobileNetEqualsLoadedBuffers) {
  const std::string path = mobileNetPath();
  if (path.empty())
    GTEST_SKIP() << "MobileNet weights not found";
  // MobileNet loads on the CPU whatever backend is asked for.
  const auto measured = qcc::measureFootprint(path, backendName(), "", 0, 0);
  EXPECT_EQ(measured.kind, qcc::ModelKind::MobileNet);
  EXPECT_TRUE(measured.deviceIsCpu);
  qcc::ClassificationModel model(path);
  model.load();
  constexpr uint32_t side = qcc::graph::INPUT_HW;
  qcc::ClassifyInput input;
  static_cast<qcc::ImageInput&>(input) = syntheticRgb(side, side, 0);
  model.process(std::any(input));
  expectEqual("mobilenet", measured, model.allocatedBuffers());
}

TEST(ModelFootprint, MegaLocF16EqualsLoadedBuffers) {
  checkMegaLoc("QVAC_MEGALOC_F16_MODEL_PATH");
}

TEST(ModelFootprint, MegaLocMixedEqualsLoadedBuffers) {
  checkMegaLoc("QVAC_MEGALOC_MIXED_MODEL_PATH");
}

TEST(ModelFootprint, BridgeDepthFixtureSizeEqualsLoadedBuffers) {
  checkBridgeDepth(FIXTURE_WIDTH, FIXTURE_HEIGHT);
}

TEST(ModelFootprint, BridgeDepthHdEqualsLoadedBuffers) {
  checkBridgeDepth(HD_WIDTH, HD_HEIGHT);
}

// Above 1280x720 the pair is downsampled, so the loaded buffers equal the
// measure at this size and at 1280x720 alike.
TEST(ModelFootprint, BridgeDepthFullHdEqualsLoadedBuffers) {
  checkBridgeDepth(FULL_HD_WIDTH, FULL_HD_HEIGHT);
}

// A 4K-wide pair, accepted since the model runs it at 1280x675.
TEST(ModelFootprint, BridgeDepthMaxSideEqualsLoadedBuffers) {
  checkBridgeDepth(bd::MAX_SIDE, UHD_HEIGHT);
}

// The largest input, run at 720x720: the case where the resize back to the
// input can outweigh the graph run on the host.
TEST(ModelFootprint, BridgeDepthMaxSquareEqualsLoadedBuffers) {
  checkBridgeDepth(bd::MAX_SIDE, bd::MAX_SIDE);
}

// A caller that cycles through sizes holds one slot per size, up to
// SIZE_SLOT_LIMIT, the least recently used size giving its slot up first.
// Each size here pads to a different grid, so each takes a slot. The order
// reuses a slot from the middle of the list (A), evicts the least recently
// used one (B, then C) and brings an evicted size back (B). Every call must
// give the output of that size's first call, whatever the slots did between.
TEST(ModelFootprint, BridgeDepthHoldsOneSlotPerSizeUpToTheLimit) {
  const std::string path = envOr("QVAC_BRIDGEDEPTH_MODEL_PATH", "");
  if (path.empty())
    GTEST_SKIP() << "QVAC_BRIDGEDEPTH_MODEL_PATH is not set";
  static_assert(bd::SIZE_SLOT_LIMIT == 4, "the order below is written for 4");
  constexpr uint32_t side = 2 * bd::MIN_SIDE;
  constexpr size_t sizeA = 0, sizeB = 1, sizeC = 2, sizeD = 3, sizeE = 4;
  constexpr size_t sizeCount = sizeE + 1;
  const std::vector<size_t> order = {
      sizeA, sizeB, sizeA, sizeC, sizeD, sizeE, sizeB};
  std::vector<uint32_t> widths;
  std::vector<uint64_t> slotBytes;
  for (size_t i = 0; i < sizeCount; ++i) {
    widths.push_back(side + static_cast<uint32_t>(i * bd::PAD_DIVISOR));
    slotBytes.push_back(measuredSlotBytes(path, widths.back(), side));
  }
  bd::BridgeDepthModel model(bridgeDepthConfig(path));
  model.load();
  std::vector<size_t> held; // most recently used first, as the graph keeps it
  std::vector<std::vector<float>> firstOutput(sizeCount);
  for (size_t step = 0; step < order.size(); ++step) {
    const size_t size = order[step];
    const uint32_t width = widths[size];
    const auto output = std::any_cast<bd::DisparityOutput>(model.process(
        std::any(
            bd::StereoInput{
                syntheticRgb(width, side, LEFT_VIEW_SHIFT),
                syntheticRgb(width, side, RIGHT_VIEW_SHIFT)})));
    const auto it = std::find(held.begin(), held.end(), size);
    if (it != held.end())
      held.erase(it);
    else if (held.size() == bd::SIZE_SLOT_LIMIT)
      held.pop_back();
    held.insert(held.begin(), size);
    uint64_t expected = 0;
    for (const size_t h : held)
      expected += slotBytes[h];
    const std::string label =
        "step " + std::to_string(step) + " width " + std::to_string(width);
    EXPECT_EQ(model.heldSizeSlotBytes(), expected) << label;
    if (firstOutput[size].empty())
      firstOutput[size] = output.disparity;
    else
      EXPECT_EQ(output.disparity, firstOutput[size]) << label;
  }
}

// A slot keeps the graph of its padded size for the next call, but each call
// brings its own pixels: a second, different pair at the same size must give
// what a fresh model gives for it. Two widths that pad to the same grid share
// one slot and differ only in padding and cropping, so each must match a fresh
// model too.
TEST(ModelFootprint, BridgeDepthSlotReuseTakesEachCallsInput) {
  const std::string path = envOr("QVAC_BRIDGEDEPTH_MODEL_PATH", "");
  if (path.empty())
    GTEST_SKIP() << "QVAC_BRIDGEDEPTH_MODEL_PATH is not set";
  constexpr uint32_t side = 2 * bd::MIN_SIDE;
  static_assert(side % bd::PAD_DIVISOR == 0);
  // Any shift other than LEFT_VIEW_SHIFT changes every pixel of the pattern.
  constexpr uint32_t otherLeftShift = LEFT_VIEW_SHIFT + 3 * RIGHT_VIEW_SHIFT;
  constexpr uint32_t otherRightShift = otherLeftShift + RIGHT_VIEW_SHIFT;
  // Both pad up to side + PAD_DIVISOR, the grid after the one of `side`.
  constexpr uint32_t narrowWidth = side + 1;
  constexpr uint32_t wideWidth = side + bd::PAD_DIVISOR - 1;
  auto run = [&](bd::BridgeDepthModel& m,
                 uint32_t width,
                 uint32_t leftShift,
                 uint32_t rightShift) {
    return std::any_cast<bd::DisparityOutput>(
               m.process(
                   std::any(
                       bd::StereoInput{
                           syntheticRgb(width, side, leftShift),
                           syntheticRgb(width, side, rightShift)})))
        .disparity;
  };
  auto fresh = [&](uint32_t width, uint32_t leftShift, uint32_t rightShift) {
    bd::BridgeDepthModel m(bridgeDepthConfig(path));
    m.load();
    return run(m, width, leftShift, rightShift);
  };
  bd::BridgeDepthModel model(bridgeDepthConfig(path));
  model.load();

  const auto first = run(model, side, LEFT_VIEW_SHIFT, RIGHT_VIEW_SHIFT);
  const auto second = run(model, side, otherLeftShift, otherRightShift);
  EXPECT_NE(second, first) << "the second pair must give a different map";
  EXPECT_EQ(second, fresh(side, otherLeftShift, otherRightShift));

  const auto narrow =
      run(model, narrowWidth, LEFT_VIEW_SHIFT, RIGHT_VIEW_SHIFT);
  const uint64_t heldAfterNarrow = model.heldSizeSlotBytes();
  const auto wide = run(model, wideWidth, LEFT_VIEW_SHIFT, RIGHT_VIEW_SHIFT);
  EXPECT_EQ(model.heldSizeSlotBytes(), heldAfterNarrow)
      << "both widths must share one slot";
  EXPECT_EQ(narrow, fresh(narrowWidth, LEFT_VIEW_SHIFT, RIGHT_VIEW_SHIFT));
  EXPECT_EQ(wide, fresh(wideWidth, LEFT_VIEW_SHIFT, RIGHT_VIEW_SHIFT));
}

// seedsOverride builds a slightly different graph, in the slot of its padded
// size: a size run with and without seeds holds one slot, and the run without
// seeds after the one with them gives the same output as before.
TEST(ModelFootprint, BridgeDepthSeedsShareTheSlotOfTheirSize) {
  const std::string path = envOr("QVAC_BRIDGEDEPTH_MODEL_PATH", "");
  if (path.empty())
    GTEST_SKIP() << "QVAC_BRIDGEDEPTH_MODEL_PATH is not set";
  // DPN proposals per pixel at 1/8, the length of one seeds row.
  uint32_t proposals = 0;
  {
    gguf_init_params params{};
    params.no_alloc = true;
    std::unique_ptr<gguf_context, decltype(&gguf_free)> file(
        gguf_init_from_file(path.c_str(), params), gguf_free);
    ASSERT_NE(file, nullptr);
    const int64_t key =
        gguf_find_key(file.get(), "bridgedepth.dpn.num_proposals");
    ASSERT_GE(key, 0);
    proposals = gguf_get_val_u32(file.get(), key);
  }
  constexpr uint32_t side = 2 * bd::MIN_SIDE;
  constexpr uint32_t seedScale = 8; // the DPN runs at 1/8 resolution
  qcc::GgmlBackends backends(backendName(), "", TEST_THREADS, "test");
  bd::BridgeDepthGraph graph(path, backends.device(), backends.cpu());
  uint32_t width = 0;
  uint32_t height = 0;
  const auto left =
      bd::toPlanarRgb(syntheticRgb(side, side, LEFT_VIEW_SHIFT), width, height);
  const auto right = bd::toPlanarRgb(
      syntheticRgb(side, side, RIGHT_VIEW_SHIFT), width, height);
  // side is a multiple of PAD_DIVISOR, so the padded grid is side / 8.
  static_assert(side % bd::PAD_DIVISOR == 0);
  const std::vector<float> seeds(
      static_cast<size_t>(side / seedScale) * (side / seedScale) * proposals,
      0.0f);
  const int h = static_cast<int>(height);
  const int w = static_cast<int>(width);
  const auto first = graph.infer(left.data(), right.data(), h, w);
  const uint64_t oneSlot = graph.heldSizeSlotBytes();
  EXPECT_GT(oneSlot, 0U);
  graph.infer(left.data(), right.data(), h, w, &seeds);
  EXPECT_EQ(graph.heldSizeSlotBytes(), oneSlot);
  EXPECT_EQ(graph.infer(left.data(), right.data(), h, w), first);
  EXPECT_EQ(graph.heldSizeSlotBytes(), oneSlot);
}

TEST(ModelFootprint, BridgeDepthAboveTheBoxIsSizedAtTheModelSize) {
  const std::string path = envOr("QVAC_BRIDGEDEPTH_MODEL_PATH", "");
  if (path.empty())
    GTEST_SKIP() << "QVAC_BRIDGEDEPTH_MODEL_PATH is not set";
  auto measure = [&](uint32_t width, uint32_t height) {
    return qcc::measureFootprint(
        path,
        backendName(),
        "",
        static_cast<int>(width),
        static_cast<int>(height),
        TEST_THREADS);
  };
  const auto hd = measure(HD_WIDTH, HD_HEIGHT);
  const auto fullHd = measure(FULL_HD_WIDTH, FULL_HD_HEIGHT);
  EXPECT_EQ(fullHd.deviceWeightBytes, hd.deviceWeightBytes);
  EXPECT_EQ(fullHd.deviceComputeBytes, hd.deviceComputeBytes);
  EXPECT_EQ(fullHd.hostWeightBytes, hd.hostWeightBytes);
  EXPECT_EQ(fullHd.hostComputeBytes, hd.hostComputeBytes);
  EXPECT_EQ(fullHd.hostWorkBytes, hd.hostWorkBytes);
}

// The host total is the graph's own host bytes plus the caller phases of
// callerHostBytes, combined as BridgeDepthGraph::measure documents. A fresh
// measure-mode graph per call gives the graph's terms: an empty caller gives
// persistent + run, and a prepare phase larger than any other gives
// persistent + that phase alone.
TEST(ModelFootprint, BridgeDepthHostStagingAddsTheCallerPhases) {
  const std::string path = envOr("QVAC_BRIDGEDEPTH_MODEL_PATH", "");
  if (path.empty())
    GTEST_SKIP() << "QVAC_BRIDGEDEPTH_MODEL_PATH is not set";
  qcc::GgmlBackends backends(backendName(), "", TEST_THREADS, "test");
  auto graphStaging = [&](bd::ImageSize model,
                          const bd::CallerHostBytes& caller) {
    bd::BridgeDepthGraph graph(
        path,
        backends.device(),
        backends.cpu(),
        bd::BridgeDepthGraph::Mode::Measure);
    return graph
        .measure(
            static_cast<int>(model.height),
            static_cast<int>(model.width),
            caller)
        .hostStagingBytes;
  };
  // Larger than any host phase of these sizes, 1 TiB.
  constexpr uint64_t probeBytes = 1ULL << 40;
  const std::vector<bd::ImageSize> inputs = {
      {HD_WIDTH, HD_HEIGHT},
      {FULL_HD_WIDTH, FULL_HD_HEIGHT},
      {HD_HEIGHT, HD_WIDTH},
      {bd::MAX_SIDE, UHD_HEIGHT},
      {bd::MAX_SIDE, bd::MAX_SIDE}};
  for (const bd::ImageSize input : inputs) {
    const std::string label =
        std::to_string(input.width) + "x" + std::to_string(input.height);
    const bd::ImageSize model = bd::modelInputSize(input.width, input.height);
    const uint64_t withRun = graphStaging(model, {});
    const uint64_t persistent =
        graphStaging(model, {.prepareBytes = probeBytes}) - probeBytes;
    const uint64_t run = withRun - persistent;
    // The run outweighs the load's read buffer, so a job byte adds one byte.
    ASSERT_EQ(graphStaging(model, {.jobBytes = 1}), withRun + 1) << label;
    const auto caller = bd::callerHostBytes(input.width, input.height);
    // The returned disparity keeps the capacity of the padded map it is cut
    // from in place.
    const bd::Padding pad = bd::computePadding(
        static_cast<int>(model.height),
        static_cast<int>(model.width),
        bd::PAD_DIVISOR);
    const uint64_t modelDisparityBytes =
        static_cast<uint64_t>(model.width + pad.right) *
        (model.height + pad.top) * sizeof(float);
    const uint64_t expected = persistent + caller.jobBytes +
                              std::max(
                                  {caller.prepareBytes,
                                   run,
                                   modelDisparityBytes + caller.afterRunBytes,
                                   caller.outputBytes});
    const auto measured = qcc::measureFootprint(
        path,
        backendName(),
        "",
        static_cast<int>(input.width),
        static_cast<int>(input.height),
        TEST_THREADS);
    EXPECT_EQ(measured.hostStagingBytes, expected) << label;
  }
}

TEST(ModelFootprint, BridgeDepthRejectsSizesInferenceRejects) {
  const std::string path = envOr("QVAC_BRIDGEDEPTH_MODEL_PATH", "");
  if (path.empty())
    GTEST_SKIP() << "QVAC_BRIDGEDEPTH_MODEL_PATH is not set";
  const int tooSmall = bd::MIN_SIDE - 1;
  const int tooLarge = static_cast<int>(bd::MAX_SIDE) + 1;
  EXPECT_THROW(
      qcc::measureFootprint(path, "CPU", "", tooSmall, bd::MIN_SIDE),
      std::exception);
  EXPECT_THROW(
      qcc::measureFootprint(path, "CPU", "", tooLarge, tooLarge),
      std::exception);
  EXPECT_THROW(qcc::measureFootprint(path, "CPU", "", 0, 0), std::exception);
}

// The real allocator splits weights at ggml_backend_buft_get_max_size, which
// no backend on a test machine makes small enough to reach with these models,
// and a buffer type cannot be built outside ggml. So the split rule is checked
// on the CPU buffer type with a small max size passed in directly.
TEST(BufferSplits, FollowTheAllocatorRuleAndGetOneEmptyBufferEach) {
  // Loads the CPU backend module where backends are dynamic.
  const qcc::GgmlBackends backends("CPU", "", 1, "split test");
  auto* type = ggml_backend_get_default_buffer_type(backends.cpu());
  const size_t alignment = ggml_backend_buft_get_alignment(type);
  // F32 tensors of whole alignment units, so a tensor's padded size is its
  // byte size: three small ones, a view and one larger than the max size.
  const int64_t smallElements =
      static_cast<int64_t>(alignment * 4 / sizeof(float));
  const size_t smallBytes = static_cast<size_t>(smallElements) * sizeof(float);
  const size_t maxSize = 2 * smallBytes;
  constexpr size_t tensorCount = 5;
  const std::unique_ptr<ggml_context, decltype(&ggml_free)> ctx(
      ggml_init(
          {tensorCount * ggml_tensor_overhead(), nullptr, /*no_alloc=*/true}),
      ggml_free);
  ASSERT_NE(ctx, nullptr);
  auto* a = ggml_new_tensor_1d(ctx.get(), GGML_TYPE_F32, smallElements);
  auto* b = ggml_new_tensor_1d(ctx.get(), GGML_TYPE_F32, smallElements);
  auto* c = ggml_new_tensor_1d(ctx.get(), GGML_TYPE_F32, smallElements);
  auto* view = ggml_view_1d(ctx.get(), c, smallElements, 0);
  auto* large = ggml_new_tensor_1d(ctx.get(), GGML_TYPE_F32, 3 * smallElements);

  // Unlimited, everything is one buffer of the size ggml reports.
  const auto whole = qcc::planBufferSplits(ctx.get(), type, SIZE_MAX);
  ASSERT_EQ(whole.size(), 1U);
  EXPECT_EQ(
      whole[0].bytes,
      ggml_backend_alloc_ctx_tensors_from_buft_size(ctx.get(), type));

  // a + b fill the first buffer, c and its view the second, and the tensor
  // larger than the max size gets a buffer of its own.
  const auto plan = qcc::planBufferSplits(ctx.get(), type, maxSize);
  ASSERT_EQ(plan.size(), 3U);
  EXPECT_EQ(plan[0].bytes, 2 * smallBytes);
  EXPECT_EQ(plan[0].first, 0);
  EXPECT_EQ(plan[0].last, 2);
  EXPECT_EQ(plan[1].bytes, smallBytes);
  EXPECT_EQ(plan[1].first, 2);
  EXPECT_EQ(plan[1].last, 4);
  EXPECT_EQ(plan[2].bytes, 3 * smallBytes);
  EXPECT_EQ(plan[2].first, 4);
  EXPECT_EQ(plan[2].last, 5);

  const qcc::EmptyWeightBuffers buffers =
      qcc::placeOnEmptyWeightBuffers(ctx.get(), type, maxSize);
  EXPECT_EQ(buffers.size(), plan.size());
  EXPECT_EQ(a->buffer, b->buffer);
  EXPECT_NE(b->buffer, c->buffer);
  EXPECT_NE(c->buffer, large->buffer);
  EXPECT_EQ(view->data, nullptr);
  // Aligned, laid out in order and never overlapping, across buffers too.
  const auto address = [](const ggml_tensor* t) {
    return reinterpret_cast<uintptr_t>(t->data);
  };
  for (const auto* t : {a, b, c, large})
    EXPECT_EQ(address(t) % alignment, 0U);
  EXPECT_GE(address(b), address(a) + smallBytes);
  EXPECT_GE(address(c), address(b) + smallBytes);
  EXPECT_GE(address(large), address(c) + smallBytes);
}

// With the real max size, the measured and the allocated physical bytes of a
// context agree.
TEST(BufferSplits, MeasuredBytesEqualAllocatedBytes) {
  const qcc::GgmlBackends backends("CPU", "", 1, "split test");
  constexpr int64_t elementCount = 1000; // not a multiple of any alignment
  constexpr size_t tensorCount = 3;
  const std::unique_ptr<ggml_context, decltype(&ggml_free)> ctx(
      ggml_init(
          {tensorCount * ggml_tensor_overhead(), nullptr, /*no_alloc=*/true}),
      ggml_free);
  ASSERT_NE(ctx, nullptr);
  for (size_t i = 0; i < tensorCount; ++i)
    ggml_new_tensor_1d(ctx.get(), GGML_TYPE_F32, elementCount);
  const uint64_t measured = qcc::ctxBufferBytes(ctx.get(), backends.cpu());
  ggml_backend_buffer_t buffer =
      ggml_backend_alloc_ctx_tensors(ctx.get(), backends.cpu());
  ASSERT_NE(buffer, nullptr);
  EXPECT_EQ(qcc::allocatedCtxBytes(ctx.get()), measured);
  ggml_backend_buffer_free(buffer);
}

TEST(ModelFootprint, RejectsUnknownFiles) {
  EXPECT_THROW(
      qcc::measureFootprint("missing.gguf", "CPU", "", 0, 0), std::exception);
}

// Report only, run alone with --gtest_also_run_disabled_tests so the process
// peak is this test's: how much resident memory a real BridgeDepth load and
// 1280x720 inference add, next to the sum of the measured terms. getrusage is
// POSIX only, so Windows does not build it.
#if !defined(_WIN32)
TEST(ModelFootprint, DISABLED_ReportBridgeDepthResidentGrowth) {
  const std::string path = envOr("QVAC_BRIDGEDEPTH_MODEL_PATH", "");
  if (path.empty())
    GTEST_SKIP() << "QVAC_BRIDGEDEPTH_MODEL_PATH is not set";
  auto peakResident = [] {
    rusage usage{};
    getrusage(RUSAGE_SELF, &usage);
#if defined(__APPLE__)
    return static_cast<uint64_t>(usage.ru_maxrss); // bytes
#else
    constexpr uint64_t kibibyte = 1024;
    return static_cast<uint64_t>(usage.ru_maxrss) * kibibyte;
#endif
  };
  const auto left = syntheticRgb(HD_WIDTH, HD_HEIGHT, LEFT_VIEW_SHIFT);
  const auto right = syntheticRgb(HD_WIDTH, HD_HEIGHT, RIGHT_VIEW_SHIFT);
  const uint64_t beforeMeasure = peakResident();
  const auto measured = qcc::measureFootprint(
      path,
      backendName(),
      "",
      static_cast<int>(HD_WIDTH),
      static_cast<int>(HD_HEIGHT),
      TEST_THREADS);
  const uint64_t afterMeasure = peakResident();
  bd::BridgeDepthModel model({path, "", backendName(), TEST_THREADS});
  model.load();
  const uint64_t afterLoad = peakResident();
  model.process(std::any(bd::StereoInput{left, right}));
  const uint64_t afterInfer = peakResident();
  const uint64_t terms = measured.deviceWeightBytes +
                         measured.deviceComputeBytes +
                         measured.hostWeightBytes + measured.hostComputeBytes +
                         measured.hostWorkBytes + measured.hostStagingBytes;
  std::printf(
      "RESIDENT %s peak before measure %llu, after measure %llu, after load "
      "%llu, after infer %llu; growth %llu; measured terms %llu (weights "
      "%llu, compute %llu, work %llu, staging %llu)\n",
      measured.deviceName.c_str(),
      static_cast<unsigned long long>(beforeMeasure),
      static_cast<unsigned long long>(afterMeasure),
      static_cast<unsigned long long>(afterLoad),
      static_cast<unsigned long long>(afterInfer),
      static_cast<unsigned long long>(afterInfer - afterMeasure),
      static_cast<unsigned long long>(terms),
      static_cast<unsigned long long>(
          measured.deviceWeightBytes + measured.hostWeightBytes),
      static_cast<unsigned long long>(
          measured.deviceComputeBytes + measured.hostComputeBytes),
      static_cast<unsigned long long>(measured.hostWorkBytes),
      static_cast<unsigned long long>(measured.hostStagingBytes));
}
#endif
