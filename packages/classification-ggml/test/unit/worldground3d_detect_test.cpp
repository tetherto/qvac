// WorldGround3D end to end: the model loaded from a converted bundle runs
// each reference run's image, query and K, and must give the reference
// detections. The reference ran the upstream FP32 PyTorch model, so the
// drift allowed covers the converted text model's quantization and the
// device's rounding too.
//
// Needs QVAC_WORLDGROUND3D_PACK (runs with detections.txt) and
// QVAC_WORLDGROUND3D_HEAD, _TEXT and _MMPROJ; QVAC_WORLDGROUND3D_BACKEND
// picks the device (default: the best one).

#include <algorithm>
#include <any>
#include <chrono>
#include <cstdlib>
#include <exception>
#include <iostream>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

#include <gtest/gtest.h>
#include <inference-addon-cpp/Errors.hpp>

#include "model-interface/GgmlBackend.hpp"
#include "model-interface/ModelFit.hpp"
#include "model-interface/ModelFootprint.hpp"
#include "model-interface/worldground3d/WorldGround3DBackbone.hpp"
#include "model-interface/worldground3d/WorldGround3DCanvas.hpp"
#include "model-interface/worldground3d/WorldGround3DHead.hpp"
#include "model-interface/worldground3d/WorldGround3DHeadGraph.hpp"
#include "model-interface/worldground3d/WorldGround3DModel.hpp"
#include "worldground3d_reference.hpp"

namespace wg3d = classification_ggml::worldground3d;
using namespace worldground3d_reference;

namespace {

struct Bundle {
  const char* head = std::getenv("QVAC_WORLDGROUND3D_HEAD");
  const char* text = std::getenv("QVAC_WORLDGROUND3D_TEXT");
  const char* mmproj = std::getenv("QVAC_WORLDGROUND3D_MMPROJ");
  const char* backend = std::getenv("QVAC_WORLDGROUND3D_BACKEND");

  [[nodiscard]] bool complete() const { return head && text && mmproj; }

  [[nodiscard]] wg3d::WorldGround3DModel model() const {
    return wg3d::WorldGround3DModel(
        {head, text, mmproj, "", backend ? backend : "", 8});
  }
};

wg3d::DetectInput
detectInput(const std::filesystem::path& directory, const PackCase& c) {
  wg3d::DetectInput input;
  input.image.data = readBytes(directory / "source.rgb");
  input.image.rawRgb = classification_ggml::RawRgbDims{c.width, c.height, 3};
  input.query = c.query;
  if (!c.intrinsics.empty()) {
    input.intrinsics.emplace();
    std::ranges::copy(c.intrinsics, input.intrinsics->begin());
  }
  return input;
}

// The median of one drift field over every detection of every run.
double median(std::vector<Tolerances> drifts, double Tolerances::* field) {
  if (drifts.empty())
    return 0;
  const auto middle =
      drifts.begin() + static_cast<ptrdiff_t>(drifts.size() / 2);
  std::ranges::nth_element(drifts, middle, {}, field);
  return (*middle).*field;
}

wg3d::DetectOutput
run(wg3d::WorldGround3DModel& model, wg3d::DetectInput input) {
  return std::any_cast<wg3d::DetectOutput>(
      model.process(std::any(std::move(input))));
}

TEST(WorldGround3DReference, DetectsLikeTheReference) {
  const auto cases = packCases("detections.txt");
  const Bundle bundle;
  if (cases.empty() || !bundle.complete())
    GTEST_SKIP() << "QVAC_WORLDGROUND3D_PACK, _HEAD, _TEXT and _MMPROJ are "
                    "not all set";
  auto model = bundle.model();
  model.load();
  // Per detection, the drift the model's own precision noise reaches. A few
  // detections are sensitive to any rounding: c03's 0.40-score chair drifts
  // by 0.03 in score and 21 px even with the F16 text model on the CPU, as
  // much as BF16 PyTorch does from the same FP32 reference; c06's grid of
  // background point prompts turns yaw by up to 0.43 rad with Q8_0 on Metal.
  const Tolerances tolerance{5e-2, 32.0, 0.2, 0.6, 1e-2};
  // Over all detections, the median drift must stay small: an error in the
  // port moves every detection, not a few. Measured with Q8_0 on Metal:
  // 1.7e-3, 0.50 px, 1.1e-2, 1.1e-2 rad; with F16 on the CPU: 2.9e-4,
  // 0.07 px, 1.3e-3, 1.4e-3 rad.
  const Tolerances typical{5e-3, 1.5, 3e-2, 3e-2, 0};
  Tolerances seen;
  std::vector<Tolerances> drifts;
  for (const auto& directory : cases) {
    SCOPED_TRACE(directory.filename().string());
    const PackCase c = readCase(directory);
    const ExpectedResult expected = readDetections(directory);
    const auto output = run(model, detectInput(directory, c));
    EXPECT_EQ(output.width, c.width);
    EXPECT_EQ(output.height, c.height);
    const Tolerances drift = expectDetections(
        output.decoded, expected, c.visual(), tolerance, &drifts);
    std::cout << c.name << ": " << output.decoded.detections.size() << "/"
              << expected.detections.size() << " detections, score "
              << drift.score << ", box2d " << drift.box2d << " px, geometry "
              << drift.geometry << ", angle " << drift.angle
              << " rad, intrinsics " << drift.intrinsics << "\n";
    seen.widen(drift);
  }
  const Tolerances middle{
      median(drifts, &Tolerances::score),
      median(drifts, &Tolerances::box2d),
      median(drifts, &Tolerances::geometry),
      median(drifts, &Tolerances::angle),
      0};
  std::cout << "worst: score " << seen.score << ", box2d " << seen.box2d
            << " px, geometry " << seen.geometry << ", angle " << seen.angle
            << " rad, intrinsics " << seen.intrinsics << "\nmedian of "
            << drifts.size() << ": score " << middle.score << ", box2d "
            << middle.box2d << " px, geometry " << middle.geometry << ", angle "
            << middle.angle << " rad\n";
  EXPECT_LE(middle.score, typical.score);
  EXPECT_LE(middle.box2d, typical.box2d);
  EXPECT_LE(middle.geometry, typical.geometry);
  EXPECT_LE(middle.angle, typical.angle);
}

TEST(WorldGround3DReference, RepeatsAQueryExactly) {
  const auto cases = packCases("detections.txt");
  const Bundle bundle;
  if (cases.empty() || !bundle.complete())
    GTEST_SKIP() << "QVAC_WORLDGROUND3D_PACK, _HEAD, _TEXT and _MMPROJ are "
                    "not all set";
  auto model = bundle.model();
  model.load();
  // A query after another one starts from an empty context.
  const PackCase first = readCase(cases.front());
  const PackCase second = readCase(cases.back());
  const auto before = run(model, detectInput(cases.back(), second));
  (void)run(model, detectInput(cases.front(), first));
  const auto after = run(model, detectInput(cases.back(), second));
  ASSERT_EQ(before.decoded.detections.size(), after.decoded.detections.size());
  for (size_t i = 0; i < before.decoded.detections.size(); ++i) {
    EXPECT_EQ(
        before.decoded.detections[i].score, after.decoded.detections[i].score);
    EXPECT_EQ(
        before.decoded.detections[i].center,
        after.decoded.detections[i].center);
  }
}

int64_t stat(const wg3d::WorldGround3DModel& model, const std::string& name) {
  for (const auto& [key, value] : model.runtimeStats())
    if (key == name)
      return std::get<int64_t>(value);
  ADD_FAILURE() << "no " << name << " stat";
  return -1;
}

double milliseconds(const wg3d::WorldGround3DModel& model) {
  for (const auto& [key, value] : model.runtimeStats())
    if (key == "total_time_ms")
      return std::get<double>(value);
  return 0;
}

void expectIdentical(
    const wg3d::DetectOutput& fresh, const wg3d::DetectOutput& reused) {
  EXPECT_EQ(fresh.decoded.intrinsics, reused.decoded.intrinsics);
  ASSERT_EQ(fresh.decoded.detections.size(), reused.decoded.detections.size());
  for (size_t i = 0; i < fresh.decoded.detections.size(); ++i) {
    SCOPED_TRACE("detection " + std::to_string(i));
    const auto& a = fresh.decoded.detections[i];
    const auto& b = reused.decoded.detections[i];
    EXPECT_EQ(a.score, b.score);
    EXPECT_EQ(a.queryIndex, b.queryIndex);
    EXPECT_EQ(a.box2d, b.box2d);
    EXPECT_EQ(a.center, b.center);
    EXPECT_EQ(a.dimensions, b.dimensions);
    EXPECT_EQ(a.rotation, b.rotation);
  }
}

TEST(WorldGround3DReference, ReusesTheImagePrefixExactly) {
  const auto cases = packCases("detections.txt");
  const Bundle bundle;
  if (cases.empty() || !bundle.complete())
    GTEST_SKIP() << "QVAC_WORLDGROUND3D_PACK, _HEAD, _TEXT and _MMPROJ are "
                    "not all set";
  // Three queries on one image (a category, a referring phrase and visual
  // prompts), and another image.
  const auto find = [&](const std::string& name) {
    const auto it = std::ranges::find_if(cases, [&](const auto& directory) {
      return directory.filename() == name;
    });
    if (it == cases.end())
      throw std::runtime_error("the pack has no " + name);
    return *it;
  };
  const std::vector<std::filesystem::path> sameImage{
      find("c03_arkitscenes_intent_multi__category_chair"),
      find("c03_arkitscenes_intent_multi__text_k"),
      find("c03_arkitscenes_intent_multi__visual_pixel")};
  const auto other = find("c06_nuscenes_multi__text_k");
  const auto input = [](const std::filesystem::path& directory) {
    return detectInput(directory, readCase(directory));
  };

  auto model = bundle.model();
  model.load();
  std::vector<wg3d::DetectOutput> fresh;
  for (const auto& directory : sameImage) {
    (void)run(model, input(other));
    EXPECT_EQ(stat(model, "image_reused"), 0);
    fresh.push_back(run(model, input(directory)));
    EXPECT_EQ(stat(model, "image_reused"), 0) << directory.filename();
    std::cout << directory.filename().string() << ": encoded in "
              << milliseconds(model) << " ms\n";
  }
  EXPECT_GT(stat(model, "kept_image_bytes"), 0);
  std::cout << "kept image prefix: " << stat(model, "kept_image_bytes")
            << " bytes\n";
  // Every query after the first one on the image reuses its prefix, in any
  // order, and gives what encoding the image again gives.
  for (const size_t index : {2, 0, 1, 1}) {
    SCOPED_TRACE(sameImage[index].filename().string());
    const auto reused = run(model, input(sameImage[index]));
    EXPECT_EQ(stat(model, "image_reused"), 1);
    std::cout << sameImage[index].filename().string() << ": reused in "
              << milliseconds(model) << " ms\n";
    expectIdentical(fresh[index], reused);
  }
  // Another image replaces the kept prefix.
  (void)run(model, input(other));
  EXPECT_EQ(stat(model, "image_reused"), 0);
}

TEST(WorldGround3DReference, CancelsTheRunningJobOnly) {
  const auto cases = packCases("detections.txt");
  const Bundle bundle;
  if (cases.empty() || !bundle.complete())
    GTEST_SKIP() << "QVAC_WORLDGROUND3D_PACK, _HEAD, _TEXT and _MMPROJ are "
                    "not all set";
  const auto input = [&](size_t index) {
    return detectInput(cases[index], readCase(cases[index]));
  };
  auto model = bundle.model();
  model.load();
  // A cancel with nothing running does not reach the next job.
  model.cancel();
  const auto first = run(model, input(0));
  EXPECT_EQ(stat(model, "image_reused"), 0);

  // Another image, so the job encodes it and the cancel lands mid-prompt.
  const size_t target = cases.size() - 1;
  std::exception_ptr error;
  std::thread worker([&] {
    try {
      (void)run(model, input(target));
    } catch (...) {
      error = std::current_exception();
    }
  });
  std::this_thread::sleep_for(std::chrono::milliseconds(300));
  const auto requested = std::chrono::steady_clock::now();
  model.cancel();
  worker.join();
  std::cout << "stopped "
            << std::chrono::duration<double, std::milli>(
                   std::chrono::steady_clock::now() - requested)
                   .count()
            << " ms after the cancel\n";
  ASSERT_TRUE(error) << "the job ended before the cancel";
  try {
    std::rethrow_exception(error);
  } catch (const std::exception& e) {
    EXPECT_STREQ(e.what(), "Job cancelled");
  }

  // The cancelled job kept no image: the next one encodes it again, the
  // one after reuses it, and neither is cancelled.
  (void)run(model, input(target));
  EXPECT_EQ(stat(model, "image_reused"), 0);
  (void)run(model, input(target));
  EXPECT_EQ(stat(model, "image_reused"), 1);
  expectIdentical(first, run(model, input(0)));
}

// The scheduler marks a job as starting under its lock before it calls
// process(input, id). A cancel in between reaches that job, which fails
// with "Job cancelled" before it checks anything else; it needs no bundle,
// as an unloaded model otherwise fails with "not loaded".
TEST(WorldGround3DCancel, ReachesAJobAdmittedButNotYetProcessing) {
  wg3d::WorldGround3DModel model(wg3d::Config{});
  const auto outcome = [&](uint64_t id) {
    try {
      (void)model.process(std::any(wg3d::DetectInput{}), id);
      return std::string("no error");
    } catch (const std::exception& e) {
      return std::string(e.what());
    }
  };
  const auto notLoaded = [](const std::string& text) {
    return text.find("not loaded") != std::string::npos;
  };

  model.jobStarting(1);
  model.cancelById(1);
  model.cancelById(1); // the scheduler may deliver a cancel twice
  EXPECT_EQ(outcome(1), "Job cancelled");

  // The cancel without an id, as at teardown, also reaches it.
  model.jobStarting(2);
  model.cancel();
  EXPECT_EQ(outcome(2), "Job cancelled");

  // A cancel for another id, or after the job ended, reaches no job.
  model.jobStarting(3);
  model.cancelById(4);
  EXPECT_TRUE(notLoaded(outcome(3)));
  model.cancelById(3);
  model.cancel();
  model.jobStarting(5);
  EXPECT_TRUE(notLoaded(outcome(5)));
  EXPECT_TRUE(notLoaded(outcome(6)));

  // A direct call would share the admitted job's cancellation state, so it
  // is refused, and a cancel after it still reaches that job.
  model.jobStarting(7);
  try {
    (void)model.process(std::any(wg3d::DetectInput{}));
    ADD_FAILURE() << "expected the direct call to be refused";
  } catch (const std::exception& e) {
    EXPECT_NE(std::string(e.what()).find("job scheduler"), std::string::npos)
        << e.what();
  }
  model.cancelById(7);
  EXPECT_EQ(outcome(7), "Job cancelled");
}

// An instance driven by process(input) refuses the scheduler's calls.
TEST(WorldGround3DCancel, RefusesASchedulerAfterDirectCalls) {
  wg3d::WorldGround3DModel model(wg3d::Config{});
  try {
    (void)model.process(std::any(wg3d::DetectInput{}));
    ADD_FAILURE() << "expected not loaded";
  } catch (const std::exception& e) {
    EXPECT_NE(std::string(e.what()).find("not loaded"), std::string::npos)
        << e.what();
  }
  EXPECT_THROW(model.jobStarting(1), qvac_errors::StatusError);
  EXPECT_THROW(
      (void)model.process(std::any(wg3d::DetectInput{}), 1),
      qvac_errors::StatusError);
}

TEST(WorldGround3DReference, RejectsInvalidJobs) {
  const auto cases = packCases("detections.txt");
  const Bundle bundle;
  if (cases.empty() || !bundle.complete())
    GTEST_SKIP() << "QVAC_WORLDGROUND3D_PACK, _HEAD, _TEXT and _MMPROJ are "
                    "not all set";
  auto model = bundle.model();
  model.load();
  const PackCase c = readCase(cases.front());
  const auto expectInvalid = [&](wg3d::DetectInput input,
                                 const std::string& text) {
    try {
      (void)run(model, std::move(input));
      ADD_FAILURE() << "expected " << text;
    } catch (const qvac_errors::StatusError& error) {
      EXPECT_NE(std::string(error.what()).find(text), std::string::npos)
          << error.what();
    }
  };
  auto threshold = detectInput(cases.front(), c);
  threshold.scoreThreshold = 1.5F;
  expectInvalid(threshold, "scoreThreshold");
  auto topK = detectInput(cases.front(), c);
  topK.topK = 0;
  expectInvalid(topK, "topK");
  auto empty = detectInput(cases.front(), c);
  empty.image.data.clear();
  expectInvalid(empty, "empty");
  auto huge = detectInput(cases.front(), c);
  huge.image.rawRgb = classification_ggml::RawRgbDims{16384, 16384, 3};
  expectInvalid(huge, "pixels");
  auto encoded = detectInput(cases.front(), c);
  encoded.image.rawRgb.reset();
  expectInvalid(encoded, "JPEG/PNG");
  auto intrinsics = detectInput(cases.front(), c);
  intrinsics.intrinsics = std::array<double, 9>{0, 0, 0, 0, 0, 0, 0, 0, 1};
  expectInvalid(intrinsics, "focal lengths");
}

// The fit's measurement against the loaded bundle after a prompt: the text
// model, its context and compute buffers equal the loaded context's, the
// head's weights and its compute buffers at the longest prompt equal a
// loaded head's after the same graphs, the kept image stays under its
// bound, and the fit rows carry the measured terms.
TEST(WorldGround3DFit, MeasuresWhatTheLoadedBundleHolds) {
  const Bundle bundle;
  const auto cases = packCases("detections.txt");
  if (!bundle.complete() || cases.empty())
    GTEST_SKIP() << "QVAC_WORLDGROUND3D_PACK, _HEAD, _TEXT and _MMPROJ are "
                    "not all set";
  const std::string backend = bundle.backend ? bundle.backend : "";
  const classification_ggml::GgmlBackends backends(
      backend,
      "",
      8,
      wg3d::MODEL_NAME,
      classification_ggml::GgmlBackends::OpenClPolicy::Disallow);
  const bool onCpu = backends.device() == backends.cpu();
  auto* device = ggml_backend_get_device(backends.device());
  const wg3d::HeadFile file(bundle.head);
  const auto& config = file.config();

  const auto measured =
      wg3d::Backbone::measure(bundle.text, bundle.mmproj, config, device, 8);
  const auto& vision = measured.vision;
  EXPECT_GT(onCpu ? vision.hostWeightBytes : vision.deviceWeightBytes, 0U);
  EXPECT_GT(onCpu ? vision.hostComputeBytes : vision.deviceComputeBytes, 0U);
  uint32_t imageStart = 0;
  {
    wg3d::Backbone backbone(bundle.text, bundle.mmproj, config, device, 8);
    const auto& directory = cases.front();
    const PackCase c = readCase(directory);
    const auto transform = wg3d::canvasTransform(
        c.width, c.height, config.canvasWidth, config.canvasHeight);
    const auto output = backbone.run(backbone.tokenize(
        wg3d::makeCanvas(
            readBytes(directory / "source.rgb"), transform, config.padRgb),
        c.promptText));
    imageStart = output.imageStart;
    EXPECT_EQ(
        wg3d::Backbone::textBuffers(backbone.context(), device), measured.text);
    EXPECT_EQ(output.imageStart, measured.tokensBeforeImage);
    EXPECT_GT(backbone.keptImageBytes(), 0U);
    EXPECT_LE(
        backbone.keptImageBytes(),
        wg3d::Backbone::keptImageBound(config, measured));
    std::cout << "kept image " << backbone.keptImageBytes() << " of "
              << wg3d::Backbone::keptImageBound(config, measured) << "\n";
  }

  const wg3d::HeadWeights measureOnly(
      file, backends.device(), wg3d::HeadWeights::MeasureOnly{});
  const auto head = wg3d::HeadGraph::measure(
      measureOnly,
      config,
      backends.device(),
      backends.cpu(),
      wg3d::CONTEXT_TOKENS);
  {
    const wg3d::HeadWeights weights(file, backends.device());
    EXPECT_EQ(measureOnly.bytes(), weights.bytes());
    wg3d::HeadGraph graph(weights, config, backends.device(), backends.cpu());
    const std::vector<float> hidden(
        size_t{wg3d::CONTEXT_TOKENS} * config.layerInpIds.size() *
            config.hiddenSize,
        0.01F);
    const std::vector<float> anchors(2 * config.maxVisualPrompts, 0.5F);
    (void)graph.run({hidden, wg3d::CONTEXT_TOKENS, imageStart, {}});
    (void)graph.run({hidden, wg3d::CONTEXT_TOKENS, imageStart, anchors});
    const auto loaded = graph.allocatedBuffers();
    EXPECT_EQ(head.deviceComputeBytes, loaded.deviceComputeBytes);
    EXPECT_EQ(head.cpuComputeBytes, loaded.cpuComputeBytes);
    EXPECT_EQ(head.cpuWorkBytes, loaded.cpuWorkBytes);
  }

  constexpr int width = 1280;
  constexpr int height = 720;
  const auto footprint = classification_ggml::measureFootprint(
      bundle.head,
      backend,
      "",
      width,
      height,
      8,
      std::nullopt,
      bundle.text,
      bundle.mmproj);
  EXPECT_EQ(footprint.kind, classification_ggml::ModelKind::WorldGround3D);
  EXPECT_EQ(footprint.deviceIsCpu, onCpu);
  const auto& text = measured.text;
  const uint64_t weights = measureOnly.bytes();
  if (onCpu) {
    EXPECT_EQ(footprint.deviceWeightBytes + footprint.deviceComputeBytes, 0U);
    EXPECT_EQ(
        footprint.hostWeightBytes,
        weights + text.hostWeightBytes + vision.hostWeightBytes);
    EXPECT_EQ(
        footprint.hostComputeBytes,
        head.deviceComputeBytes + text.hostComputeBytes +
            vision.hostComputeBytes);
  } else {
    EXPECT_EQ(
        footprint.deviceWeightBytes,
        weights + text.deviceWeightBytes + vision.deviceWeightBytes);
    EXPECT_EQ(
        footprint.deviceComputeBytes,
        head.deviceComputeBytes + text.deviceComputeBytes +
            vision.deviceComputeBytes);
    EXPECT_EQ(footprint.deviceContextBytes, text.deviceContextBytes);
    EXPECT_EQ(
        footprint.hostWeightBytes,
        text.hostWeightBytes + vision.hostWeightBytes);
    EXPECT_EQ(
        footprint.hostComputeBytes,
        head.cpuComputeBytes + text.hostComputeBytes + vision.hostComputeBytes);
  }
  EXPECT_EQ(footprint.hostContextBytes, text.hostContextBytes);
  EXPECT_EQ(footprint.hostWorkBytes, head.cpuWorkBytes);
  EXPECT_GT(
      footprint.hostStagingBytes,
      measured.outputBytes + measured.visionOutputBytes +
          wg3d::Backbone::keptImageBound(config, measured));

  namespace fit = classification_ggml::fit;
  const auto result = fit::assessModelFit(
      bundle.head,
      backend,
      "",
      width,
      height,
      8,
      fit::DEFAULT_MARGIN_BYTES,
      std::nullopt,
      bundle.text,
      bundle.mmproj);
  ASSERT_NE(result.status, "unknown");
  ASSERT_EQ(result.devices.size(), onCpu ? 1U : 2U);
  EXPECT_EQ(
      result.devices.back().usedBytes,
      footprint.hostWeightBytes + footprint.hostComputeBytes +
          footprint.hostWorkBytes + footprint.hostContextBytes +
          footprint.hostStagingBytes);
  if (!onCpu)
    EXPECT_EQ(
        result.devices.front().usedBytes,
        footprint.deviceWeightBytes + footprint.deviceComputeBytes +
            footprint.deviceContextBytes);
  for (const auto& row : result.devices)
    std::cout << row.name << " uses " << row.usedBytes << " of "
              << row.freeBytes << " free: " << result.status << "\n";
  std::cout << "device weights " << footprint.deviceWeightBytes << " compute "
            << footprint.deviceComputeBytes << " context "
            << footprint.deviceContextBytes << "; host weights "
            << footprint.hostWeightBytes << " compute "
            << footprint.hostComputeBytes << " context "
            << footprint.hostContextBytes << " work " << footprint.hostWorkBytes
            << " staging " << footprint.hostStagingBytes << "\n";
}

} // namespace
