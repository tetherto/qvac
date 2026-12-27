#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <limits>
#include <memory>
#include <mutex>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include <ggml.h>
#include <inference-addon-cpp/Errors.hpp>
#include <inference-addon-cpp/JsInterface.hpp>
#include <inference-addon-cpp/JsUtils.hpp>
#include <inference-addon-cpp/Logger.hpp>
#include <inference-addon-cpp/ModelInterfaces.hpp>
#include <inference-addon-cpp/addon/AddonJs.hpp>
#include <inference-addon-cpp/handlers/JsOutputHandlerImplementations.hpp>
#include <inference-addon-cpp/handlers/OutputHandler.hpp>
#include <inference-addon-cpp/job/MultiJobScheduler.hpp>
#include <inference-addon-cpp/queue/OutputCallbackJs.hpp>
#include <inference-addon-cpp/queue/OutputQueue.hpp>
#include <js.h>

#include "FabricModel.hpp"
#include "VisionFit.hpp"
#include "model-interface/ImagePreprocessor.hpp"
#include "model-interface/ModelFit.hpp"
#include "model-interface/ModelFootprint.hpp"
#include "model-interface/bridgedepth/BridgeDepthModel.hpp"
#include "model-interface/cleanpose/CleanPoseModel.hpp"
#include "model-interface/cleanpose/CleanPoseRgb.hpp"
#include "model-interface/megaloc/MegaLocModel.hpp"
#include "model-interface/mobilenet/ClassificationModel.hpp"
#include "model-interface/mobilenet/MobileNetGraph.hpp"
#include "model-interface/rtmdet/RtmDetModel.hpp"
#include "model-interface/worldground3d/WorldGround3DModel.hpp"

namespace classification_ggml::bindings {

namespace addon_cpp = qvac_lib_inference_addon_cpp;
namespace jsu = qvac_lib_inference_addon_cpp::js;

using qvac_errors::StatusError;
using qvac_errors::general_error::InvalidArgument;

// The bounds createInstance and assessFit enforce on `threads`.
constexpr double MIN_THREADS = 1;
constexpr double MAX_THREADS = GGML_MAX_N_THREADS;

inline std::string threadsRangeMessage() {
  return "threads must be an integer between " +
         std::to_string(static_cast<int>(MIN_THREADS)) + " and " +
         std::to_string(static_cast<int>(MAX_THREADS));
}

/// `QVAC_CLASSIFICATION_TRACE=1` dumps each marshalled entry to stderr.
struct JsClassifyOutputHandler
    : addon_cpp::out_handl::JsBaseOutputHandler<ClassifyOutput> {
  JsClassifyOutputHandler()
      : JsBaseOutputHandler<ClassifyOutput>(
            [this](const ClassifyOutput& cppOut) -> js_value_t* {
              auto array = jsu::Array::create(this->env_);
              const bool trace = []() {
                const char* v = std::getenv("QVAC_CLASSIFICATION_TRACE");
                return v != nullptr && v[0] == '1';
              }();

              for (size_t i = 0; i < cppOut.results.size(); ++i) {
                const std::string& label = cppOut.results[i].label;
                const double confidence =
                    static_cast<double>(cppOut.results[i].confidence);

                if (trace) {
                  std::fprintf(
                      stderr,
                      "[qvac-classify-marshal] i=%zu label='%s' "
                      "confidence=%.9f\n",
                      i,
                      label.c_str(),
                      confidence);
                  std::fflush(stderr);
                }

                auto entry = jsu::Object::create(this->env_);
                entry.setProperty(
                    this->env_,
                    "label",
                    jsu::String::create(this->env_, label));
                entry.setProperty(
                    this->env_,
                    "confidence",
                    jsu::Number::create(this->env_, confidence));
                array.set(this->env_, i, entry);
              }
              return array;
            }) {}
};

/// Emits `[{ width, height, disparity }]`. The one-element array keeps the
/// event an `Output` for `mapAddonEvent`, which treats plain objects as stats.
struct JsDisparityOutputHandler
    : addon_cpp::out_handl::JsBaseOutputHandler<bridgedepth::DisparityOutput> {
  JsDisparityOutputHandler()
      : JsBaseOutputHandler<bridgedepth::DisparityOutput>(
            [this](const bridgedepth::DisparityOutput& out) -> js_value_t* {
              auto entry = jsu::Object::create(this->env_);
              entry.setProperty(
                  this->env_,
                  "width",
                  jsu::Number::create(this->env_, out.width));
              entry.setProperty(
                  this->env_,
                  "height",
                  jsu::Number::create(this->env_, out.height));
              std::span<const float> disparity(
                  out.disparity.data(), out.disparity.size());
              entry.setProperty(
                  this->env_,
                  "disparity",
                  jsu::TypedArray<float>::create(this->env_, disparity));
              auto array = jsu::Array::create(this->env_);
              array.set(this->env_, 0, entry);
              return array;
            }) {}
};

struct JsPoseOutputHandler
    : addon_cpp::out_handl::JsBaseOutputHandler<cleanpose::PoseOutput> {
  JsPoseOutputHandler()
      : JsBaseOutputHandler<cleanpose::PoseOutput>(
            [this](const cleanpose::PoseOutput& out) -> js_value_t* {
              auto result = jsu::Object::create(this->env_);
              auto add = [&](const char* name,
                             const std::vector<float>& values) {
                std::span<const float> data(values);
                result.setProperty(
                    this->env_,
                    name,
                    jsu::TypedArray<float>::create(this->env_, data));
              };
              add("rotation", out.rotation);
              add("translation", out.translation);
              add("size", out.size);
              add("keypoints", out.keypoints);
              add("nocs", out.nocs);
              auto array = jsu::Array::create(this->env_);
              array.set(this->env_, 0, result);
              return array;
            }) {}
};

struct JsSegmentationOutputHandler
    : addon_cpp::out_handl::JsBaseOutputHandler<rtmdet::SegmentationOutput> {
  JsSegmentationOutputHandler()
      : JsBaseOutputHandler<rtmdet::SegmentationOutput>(
            [this](const rtmdet::SegmentationOutput& out) -> js_value_t* {
              auto result = jsu::Object::create(this->env_);
              result.setProperty(
                  this->env_,
                  "width",
                  jsu::Number::create(this->env_, out.width));
              result.setProperty(
                  this->env_,
                  "height",
                  jsu::Number::create(this->env_, out.height));
              auto instances = jsu::Array::create(this->env_);
              for (size_t i = 0; i < out.instances.size(); ++i) {
                const auto& instance = out.instances[i];
                std::span<const float> box(instance.box);
                std::span<const uint8_t> mask(instance.mask);
                auto entry = jsu::Object::create(this->env_);
                entry.setProperty(
                    this->env_,
                    "classId",
                    jsu::Number::create(this->env_, instance.classId));
                entry.setProperty(
                    this->env_,
                    "score",
                    jsu::Number::create(this->env_, instance.score));
                entry.setProperty(
                    this->env_,
                    "box",
                    jsu::TypedArray<float>::create(this->env_, box));
                entry.setProperty(
                    this->env_,
                    "mask",
                    jsu::TypedArray<uint8_t>::create(this->env_, mask));
                instances.set(this->env_, static_cast<uint32_t>(i), entry);
              }
              result.setProperty(this->env_, "instances", instances);
              auto array = jsu::Array::create(this->env_);
              array.set(this->env_, 0, result);
              return array;
            }) {}
};

struct JsGround3DOutputHandler
    : addon_cpp::out_handl::JsBaseOutputHandler<worldground3d::DetectOutput> {
  JsGround3DOutputHandler()
      : JsBaseOutputHandler<worldground3d::DetectOutput>(
            [this](const worldground3d::DetectOutput& out) -> js_value_t* {
              js_env_t* env = this->env_;
              const auto doubles = [env](std::span<const double> values) {
                return jsu::TypedArray<double>::create(env, values);
              };
              auto result = jsu::Object::create(env);
              result.setProperty(
                  env, "width", jsu::Number::create(env, out.width));
              result.setProperty(
                  env, "height", jsu::Number::create(env, out.height));
              result.setProperty(
                  env, "intrinsics", doubles(out.decoded.intrinsics));
              result.setProperty(
                  env,
                  "intrinsicsSource",
                  jsu::String::create(
                      env,
                      std::string_view(
                          out.decoded.intrinsicsProvided ? "input"
                                                         : "predicted")));
              const bool visual = out.kind == worldground3d::QueryKind::Visual;
              auto detections = jsu::Array::create(env);
              for (size_t i = 0; i < out.decoded.detections.size(); ++i) {
                const auto& d = out.decoded.detections[i];
                auto entry = jsu::Object::create(env);
                entry.setProperty(
                    env,
                    "score",
                    jsu::Number::create(env, static_cast<double>(d.score)));
                if (visual)
                  entry.setProperty(
                      env,
                      "promptIndex",
                      jsu::Number::create(env, d.queryIndex));
                entry.setProperty(env, "box2d", doubles(d.box2d));
                if (d.hasBox3d) {
                  const std::array<double, 3> center{
                      d.center[0], d.center[1], d.center[2]};
                  const std::array<double, 3> dimensions{
                      d.dimensions[0], d.dimensions[1], d.dimensions[2]};
                  entry.setProperty(env, "center", doubles(center));
                  entry.setProperty(env, "dimensions", doubles(dimensions));
                  entry.setProperty(env, "rotation", doubles(d.rotation));
                  entry.setProperty(env, "rpy", doubles(d.rpy));
                  entry.setProperty(env, "corners", doubles(d.corners));
                }
                detections.set(env, static_cast<uint32_t>(i), entry);
              }
              result.setProperty(env, "detections", detections);
              auto array = jsu::Array::create(env);
              array.set(env, 0, result);
              return array;
            }) {}
};

inline js_value_t* createInstance(js_env_t* env, js_callback_info_t* info) try {
  addon_cpp::JsArgsParser args(env, info);

  auto configObj = args.getJsObject(1, "config");
  auto modelPath =
      configObj.getProperty<jsu::String>(env, "path").as<std::string>(env);
  if (modelPath.empty()) {
    throw StatusError(
        InvalidArgument,
        "Configuration 'path' is required and must be a non-empty string "
        "pointing at the FP16 GGUF weights file");
  }

  auto modelTypeOpt =
      configObj.getOptionalProperty<jsu::String>(env, "modelType");
  const std::string modelType =
      modelTypeOpt ? modelTypeOpt->as<std::string>(env) : "mobilenet";
  std::string backendsDir;
  megaloc::Config megaConfig{modelPath};
  auto innerConfig = configObj.getOptionalProperty<jsu::Object>(env, "config");
  if (innerConfig.has_value()) {
    auto backendsDirOpt =
        innerConfig->getOptionalProperty<jsu::String>(env, "backendsDir");
    if (backendsDirOpt.has_value()) {
      backendsDir = backendsDirOpt->as<std::string>(env);
    }
    if (auto backend =
            innerConfig->getOptionalProperty<jsu::String>(env, "backend")) {
      megaConfig.backend = backend->as<std::string>(env);
    }
    if (auto threads =
            innerConfig->getOptionalProperty<jsu::Number>(env, "threads")) {
      const double value = threads->as<double>(env);
      if (!std::isfinite(value) || value < MIN_THREADS || value > MAX_THREADS ||
          std::floor(value) != value)
        throw StatusError(InvalidArgument, threadsRangeMessage());
      megaConfig.threads = static_cast<int>(value);
    }
  }
  std::unique_ptr<addon_cpp::model::IModel> model;
  // Null selects the default single-job scheduler.
  std::unique_ptr<addon_cpp::IJobScheduler> scheduler;
  if (modelType == "mobilenet") {
    auto classifier =
        std::make_unique<FabricModel<ClassificationModel>>(modelPath);
    classifier->load();
    QLOG(
        addon_cpp::logger::Priority::INFO,
        std::string("ClassificationModel loaded (") +
            std::to_string(graph::NUM_CLASSES) + " classes)");
    model = std::move(classifier);
  } else if (modelType == "megaloc") {
    megaConfig.backendsDir = backendsDir;
    model = std::make_unique<FabricModel<megaloc::MegaLocModel>>(
        std::move(megaConfig));
  } else if (modelType == "bridgedepth") {
    model = std::make_unique<FabricModel<bridgedepth::BridgeDepthModel>>(
        bridgedepth::Config{
            modelPath, backendsDir, megaConfig.backend, megaConfig.threads});
  } else if (modelType == "cleanpose") {
    model = std::make_unique<FabricModel<cleanpose::CleanPoseModel>>(
        cleanpose::Config{
            modelPath, backendsDir, megaConfig.backend, megaConfig.threads});
  } else if (modelType == "rtmdet-ins") {
    model = std::make_unique<FabricModel<rtmdet::RtmDetModel>>(rtmdet::Config{
        modelPath, backendsDir, megaConfig.backend, megaConfig.threads});
  } else if (modelType == "worldground3d") {
    const auto companion = [&](const char* name) {
      auto value = configObj.getOptionalProperty<jsu::String>(env, name);
      std::string path = value ? value->as<std::string>(env) : "";
      if (path.empty())
        throw StatusError(
            InvalidArgument,
            std::string("WorldGround3D needs '") + name +
                "', a non-empty path to the bundle's GGUF");
      return path;
    };
    auto ground = std::make_unique<worldground3d::WorldGround3DModel>(
        worldground3d::Config{
            modelPath,
            companion("textModelPath"),
            companion("mmprojPath"),
            backendsDir,
            megaConfig.backend,
            megaConfig.threads});
    // One job at a time, as the single-job scheduler runs it, but the
    // scheduler announces each job through jobStarting(id) under its lock,
    // so a cancel that lands before process() starts is not lost. AddonCpp
    // owns the model for the scheduler's whole lifetime.
    scheduler = std::make_unique<addon_cpp::MultiJobScheduler>(
        ground.get(), 1, ground.get(), ground.get());
    model = std::move(ground);
  } else {
    throw StatusError(
        InvalidArgument, "Unsupported vision modelType: " + modelType);
  }

  addon_cpp::out_handl::OutputHandlers<
      addon_cpp::out_handl::JsOutputHandlerInterface>
      outHandlers;
  outHandlers.add(std::make_shared<JsClassifyOutputHandler>());
  outHandlers.add(
      std::make_shared<
          addon_cpp::out_handl::JsTypedArrayOutputHandler<float>>());
  outHandlers.add(std::make_shared<JsDisparityOutputHandler>());
  outHandlers.add(std::make_shared<JsPoseOutputHandler>());
  outHandlers.add(std::make_shared<JsSegmentationOutputHandler>());
  outHandlers.add(std::make_shared<JsGround3DOutputHandler>());

  auto callback = std::make_unique<addon_cpp::OutputCallBackJs>(
      env,
      args.get(0, "jsHandle"),
      args.getFunction(2, "outputCallback"),
      std::move(outHandlers));

  auto addon = std::make_unique<addon_cpp::AddonJs>(
      env,
      std::move(callback),
      std::unique_ptr<addon_cpp::model::IModel>(std::move(model)),
      std::move(scheduler));

  return addon_cpp::JsInterface::createInstance(env, std::move(addon));
}
JSCATCH

inline js_value_t* activate(js_env_t* env, js_callback_info_t* info) try {
  addon_cpp::JsArgsParser args(env, info);
  auto& instance =
      addon_cpp::JsInterface::getInstance(env, args.get(0, "instance"));
  auto addon = instance.addonCpp;
  if (dynamic_cast<FabricModel<megaloc::MegaLocModel>*>(&addon->model.get())) {
    return jsu::JsAsyncTask::run(env, [addon = std::move(addon)] {
      dynamic_cast<FabricModel<megaloc::MegaLocModel>&>(addon->model.get())
          .load();
    });
  }
  if (dynamic_cast<FabricModel<bridgedepth::BridgeDepthModel>*>(
          &addon->model.get())) {
    return jsu::JsAsyncTask::run(env, [addon = std::move(addon)] {
      dynamic_cast<FabricModel<bridgedepth::BridgeDepthModel>&>(
          addon->model.get())
          .load();
    });
  }
  if (dynamic_cast<FabricModel<cleanpose::CleanPoseModel>*>(
          &addon->model.get())) {
    return jsu::JsAsyncTask::run(env, [addon = std::move(addon)] {
      dynamic_cast<FabricModel<cleanpose::CleanPoseModel>&>(addon->model.get())
          .load();
    });
  }
  if (dynamic_cast<FabricModel<rtmdet::RtmDetModel>*>(&addon->model.get())) {
    return jsu::JsAsyncTask::run(env, [addon = std::move(addon)] {
      dynamic_cast<FabricModel<rtmdet::RtmDetModel>&>(addon->model.get())
          .load();
    });
  }
  if (dynamic_cast<worldground3d::WorldGround3DModel*>(&addon->model.get())) {
    return jsu::JsAsyncTask::run(env, [addon = std::move(addon)] {
      dynamic_cast<worldground3d::WorldGround3DModel&>(addon->model.get())
          .load();
    });
  }
  return addon_cpp::JsInterface::activate(env, info);
}
JSCATCH

/// The raw RGB trio `{width, height, channels}` on an input object. None
/// present means encoded JPEG/PNG and returns nullopt; all three means raw RGB.
/// `label` starts each message ("Image", "Stereo"), `maxSide` bounds width and
/// height, and `truncate` keeps MobileNet's truncation of fractional values.
inline std::optional<RawRgbDims> parseRawRgbDims(
    js_env_t* env, jsu::Object& inputObj, const std::string& label,
    double maxSide, bool truncate) {
  auto widthOpt = inputObj.getOptionalProperty<jsu::Number>(env, "width");
  auto heightOpt = inputObj.getOptionalProperty<jsu::Number>(env, "height");
  auto channelsOpt = inputObj.getOptionalProperty<jsu::Number>(env, "channels");
  const int provided = (widthOpt.has_value() ? 1 : 0) +
                       (heightOpt.has_value() ? 1 : 0) +
                       (channelsOpt.has_value() ? 1 : 0);
  if (provided == 0)
    return std::nullopt;
  if (provided != 3) {
    throw StatusError(
        InvalidArgument,
        "Raw RGB input requires all of 'width', 'height', and 'channels' "
        "to be provided together; received " +
            std::to_string(provided) + " of 3");
  }
  const auto number = [env, truncate](jsu::Number value) {
    const double raw = value.as<double>(env);
    return truncate ? std::trunc(raw) : raw;
  };
  const double w = number(*widthOpt);
  const double h = number(*heightOpt);
  const double c = number(*channelsOpt);
  for (const auto& [name, value] :
       {std::pair{"width", w}, std::pair{"height", h}}) {
    if (!std::isfinite(value) || value <= 0 || std::floor(value) != value ||
        value > maxSide) {
      throw StatusError(
          InvalidArgument,
          label + " '" + name + "' must be a positive integer up to " +
              std::to_string(static_cast<int64_t>(maxSide)) +
              " when passing raw RGB bytes; got " + std::to_string(value));
    }
  }
  if (c != 3) {
    throw StatusError(
        InvalidArgument,
        label +
            " 'channels' must be exactly 3 (RGB) when passing raw RGB bytes; "
            "got " +
            std::to_string(c));
  }
  return RawRgbDims{static_cast<uint32_t>(w), static_cast<uint32_t>(h), 3};
}

/// `{ type: 'stereo', left, right, width?, height?, channels? }`: two encoded
/// JPEG/PNG views, or two raw RGB views sharing one set of dimensions.
inline bridgedepth::StereoInput
parseStereoInput(js_env_t* env, jsu::Object& inputObj) {
  auto view = [&](const char* key) {
    auto value = inputObj.getProperty(env, key);
    if (!jsu::is<jsu::TypedArray<uint8_t>>(env, value)) {
      throw StatusError(
          InvalidArgument,
          std::string("Stereo '") + key +
              "' is required and must be a Uint8Array / Buffer of encoded "
              "JPEG/PNG bytes or raw RGB bytes");
    }
    auto span =
        jsu::TypedArray<uint8_t>(env, value).as<std::span<const uint8_t>>(env);
    if (span.empty()) {
      throw StatusError(
          InvalidArgument, std::string("Stereo '") + key + "' buffer is empty");
    }
    ImageInput image;
    image.data.assign(span.begin(), span.end());
    return image;
  };
  bridgedepth::StereoInput pair{view("left"), view("right")};
  if (auto dims = parseRawRgbDims(
          env, inputObj, "Stereo", bridgedepth::MAX_SIDE, false)) {
    pair.left.rawRgb = *dims;
    pair.right.rawRgb = *dims;
  }
  if (inputObj.getOptionalProperty<jsu::Number>(env, "topK")) {
    throw StatusError(
        InvalidArgument, "topK is not supported for stereo depth");
  }
  return pair;
}

/// `{ type: 'ground3d', content, width?, height?, channels?, queryKind,
/// text?, promptTypes?, promptCoordinates?, units?, intrinsics?,
/// scoreThreshold?, topK? }`. Visual prompts arrive flattened: one type per
/// prompt (0 point, 1 box) and its 2 or 4 coordinates in order.
inline worldground3d::DetectInput
parseGround3DInput(js_env_t* env, jsu::Object& inputObj) {
  namespace wg3d = worldground3d;
  const std::string name = wg3d::MODEL_NAME;
  wg3d::DetectInput job;
  job.image.rawRgb = parseRawRgbDims(
      env, inputObj, name, preprocess::MAX_IMAGE_DIMENSION, false);
  auto content = inputObj.getProperty(env, "content");
  if (!jsu::is<jsu::TypedArray<uint8_t>>(env, content))
    throw StatusError(
        InvalidArgument,
        name + " 'content' must be a Uint8Array of JPEG/PNG or raw RGB bytes");
  const auto data =
      jsu::TypedArray<uint8_t>(env, content).as<std::span<const uint8_t>>(env);
  job.image.data.assign(data.begin(), data.end());

  const auto kind =
      inputObj.getProperty<jsu::String>(env, "queryKind").as<std::string>(env);
  const auto text = [&] {
    auto value = inputObj.getOptionalProperty<jsu::String>(env, "text");
    if (!value)
      throw StatusError(InvalidArgument, name + " query needs 'text'");
    return value->as<std::string>(env);
  };
  if (kind == "category") {
    job.query.kind = wg3d::QueryKind::Category;
    job.query.text = text();
  } else if (kind == "referring") {
    job.query.kind = wg3d::QueryKind::Referring;
    job.query.text = text();
  } else if (kind == "visual") {
    job.query.kind = wg3d::QueryKind::Visual;
    const auto types =
        inputObj
            .getPropertyAs<jsu::TypedArray<uint8_t>, std::span<const uint8_t>>(
                env, "promptTypes");
    const auto coordinates =
        inputObj
            .getPropertyAs<jsu::TypedArray<double>, std::span<const double>>(
                env, "promptCoordinates");
    size_t offset = 0;
    for (const uint8_t type : types) {
      if (type > 1)
        throw StatusError(
            InvalidArgument,
            name + " prompt types must be 0 (point) or 1 (box)");
      const size_t count = type == 0 ? 2 : 4;
      if (coordinates.size() - offset < count)
        throw StatusError(
            InvalidArgument,
            name + " prompt coordinates do not match the types");
      job.query.prompts.push_back(
          {type == 0 ? wg3d::VisualPrompt::Type::Point
                     : wg3d::VisualPrompt::Type::Box,
           std::vector<double>(
               coordinates.begin() + static_cast<ptrdiff_t>(offset),
               coordinates.begin() + static_cast<ptrdiff_t>(offset + count))});
      offset += count;
    }
    if (offset != coordinates.size())
      throw StatusError(
          InvalidArgument, name + " prompt coordinates do not match the types");
    auto units = inputObj.getOptionalProperty<jsu::String>(env, "units");
    const std::string unitName =
        units ? units->as<std::string>(env) : "norm1000";
    if (unitName != "norm1000" && unitName != "pixel")
      throw StatusError(
          InvalidArgument, name + " units must be 'norm1000' or 'pixel'");
    job.query.units = unitName == "pixel" ? wg3d::PromptUnits::Pixel
                                          : wg3d::PromptUnits::Norm1000;
  } else {
    throw StatusError(
        InvalidArgument,
        name + " queryKind must be 'category', 'referring' or 'visual'");
  }

  if (auto value = inputObj.getOptionalProperty<jsu::TypedArray<double>>(
          env, "intrinsics")) {
    const auto values = value->as<std::span<const double>>(env);
    if (values.size() != 9)
      throw StatusError(
          InvalidArgument, name + " intrinsics must hold 9 values");
    job.intrinsics.emplace();
    std::copy(values.begin(), values.end(), job.intrinsics->begin());
  }
  if (const auto value = inputObj.getOptionalPropertyAs<jsu::Number, double>(
          env, "scoreThreshold")) {
    // Checked before the float cast, which would round a value just
    // outside [0, 1] onto an end of it.
    if (!(*value >= 0.0 && *value <= 1.0))
      throw StatusError(
          InvalidArgument, name + " scoreThreshold must be between 0 and 1");
    job.scoreThreshold = static_cast<float>(*value);
  }
  if (const auto value =
          inputObj.getOptionalPropertyAs<jsu::Number, double>(env, "topK")) {
    if (!(*value >= 1 && *value <= wg3d::MAX_QUERIES &&
          std::floor(*value) == *value))
      throw StatusError(
          InvalidArgument, name + " topK must be a positive integer");
    job.topK = static_cast<uint32_t>(*value);
  }
  return job;
}

inline js_value_t* runJob(js_env_t* env, js_callback_info_t* info) try {
  addon_cpp::JsArgsParser args(env, info);
  addon_cpp::AddonJs& instance =
      addon_cpp::JsInterface::getInstance(env, args.get(0, "instance"));

  auto inputObj = args.getJsObject(1, "inputObj");
  auto type =
      inputObj.getProperty<jsu::String>(env, "type").as<std::string>(env);
  if (type == "stereo") {
    return instance.runJob(std::any(parseStereoInput(env, inputObj)));
  }
  if (type == "ground3d") {
    return instance.runJob(std::any(parseGround3DInput(env, inputObj)));
  }
  if (type == "segment") {
    rtmdet::SegmentationInput job;
    job.image.rawRgb =
        parseRawRgbDims(env, inputObj, "RTMDet-Ins-m", rtmdet::MAX_SIDE, false);
    const auto data =
        inputObj
            .getPropertyAs<jsu::TypedArray<uint8_t>, std::span<const uint8_t>>(
                env, "content");
    if (data.empty() || data.size() > rtmdet::MAX_ENCODED_BYTES)
      throw StatusError(
          InvalidArgument,
          "RTMDet-Ins-m image buffer exceeds the supported limits");
    if (job.image.rawRgb) {
      const auto& dims = *job.image.rawRgb;
      callFabric([&] {
        rtmdet::inputGeometry(dims.width, dims.height);
        preprocess::validateRawRgb(
            data, dims.width, dims.height, dims.channels);
      });
    }
    if (const auto option = inputObj.getOptionalPropertyAs<jsu::Number, double>(
            env, "scoreThreshold")) {
      job.scoreThreshold = static_cast<float>(*option);
      if (!(job.scoreThreshold > 0.F && job.scoreThreshold < 1.F))
        throw StatusError(
            InvalidArgument,
            "RTMDet-Ins-m scoreThreshold must be between 0 and 1, exclusive");
    }
    if (const auto option = inputObj.getOptionalPropertyAs<jsu::Number, double>(
            env, "maxInstances")) {
      const auto value = *option;
      if (!(value >= 1 && value <= rtmdet::MAX_INSTANCES &&
            std::floor(value) == value))
        throw StatusError(
            InvalidArgument,
            "RTMDet-Ins-m maxInstances must be an integer from 1 to 100");
      job.maxInstances = static_cast<uint32_t>(value);
    }
    job.image.data.assign(data.begin(), data.end());
    return instance.runJob(std::any(std::move(job)));
  }
  if (type == "pose") {
    auto read = [&]<typename T>(const char* name, size_t count) {
      const auto values =
          inputObj.getPropertyAs<jsu::TypedArray<T>, std::span<const T>>(
              env, name);
      if (values.size() != count)
        throw StatusError(
            InvalidArgument,
            std::string("CleanPose: invalid length for ") + name);
      return std::vector<T>(values.begin(), values.end());
    };
    const double category =
        inputObj.getProperty<jsu::Number>(env, "category").as<double>(env);
    if (!std::isfinite(category) || category < 0 || category >= 10 ||
        std::floor(category) != category)
      throw StatusError(
          InvalidArgument,
          "CleanPose: category must be an integer between 0 and 9");
    cleanpose::PoseInput pose{
        read.operator()<float>(
            "rgb", 3 * cleanpose::IMAGE_SIDE * cleanpose::IMAGE_SIDE),
        read.operator()<float>("points", 3 * cleanpose::POINT_COUNT),
        read.operator()<int32_t>("pixels", cleanpose::POINT_COUNT),
        {},
        static_cast<int>(category)};
    if (auto bank = inputObj.getOptionalProperty<jsu::TypedArray<int32_t>>(
            env, "bankIndices")) {
      const auto values = bank->as<std::span<const int32_t>>(env);
      if (values.size() != 12)
        throw StatusError(
            InvalidArgument, "CleanPose: expected 12 feature-bank indices");
      pose.bankIndices.assign(values.begin(), values.end());
    }
    return instance.runJob(std::any(std::move(pose)));
  }
  if (type != "image" && type != "embedding") {
    throw StatusError(
        InvalidArgument,
        "Classification addon accepts 'image', 'embedding', 'stereo', "
        "'pose', 'segment', or 'ground3d' "
        "input types, got '" +
            type + "'");
  }

  ClassifyInput cppInput;

  // Error wording is a test contract: integration suite asserts on the
  // substrings "required" / "null" / "undefined" for the null-input case.
  auto bufferVal = inputObj.getProperty(env, "content");
  if (!jsu::is<jsu::TypedArray<uint8_t>>(env, bufferVal)) {
    throw StatusError(
        InvalidArgument,
        "Image 'content' is required and must be a Uint8Array / Buffer of "
        "encoded JPEG/PNG bytes or raw RGB bytes (got null, undefined, or "
        "wrong type)");
  }
  auto ta = jsu::TypedArray<uint8_t>(env, bufferVal);
  auto span = ta.as<std::span<const uint8_t>>(env);
  if (span.empty()) {
    throw StatusError(InvalidArgument, "Image 'content' buffer is empty");
  }
  cppInput.data.assign(span.begin(), span.end());

  // MobileNet keeps its truncation of fractional sizes; embedding dimensions
  // are strict and bounded by the preprocessor's limit.
  const bool embedding = type == "embedding";
  cppInput.rawRgb = parseRawRgbDims(
      env,
      inputObj,
      "Image",
      embedding ? preprocess::MAX_IMAGE_DIMENSION
                : std::numeric_limits<int32_t>::max(),
      !embedding);

  auto topKOpt = inputObj.getOptionalProperty<jsu::Number>(env, "topK");
  if (type == "embedding" && topKOpt)
    throw StatusError(
        InvalidArgument, "topK is not supported for image embeddings");
  if (topKOpt.has_value()) {
    const double topK = std::trunc(topKOpt->as<double>(env));
    if (!std::isfinite(topK) || topK <= 0 ||
        topK > std::numeric_limits<int32_t>::max()) {
      throw StatusError(
          InvalidArgument,
          "Image 'topK' must be a positive integer when provided; got " +
              std::to_string(topK));
    }
    cppInput.topK = static_cast<uint32_t>(topK);
  }

  if (type == "embedding") {
    ImageInput image;
    image.data = std::move(cppInput.data);
    image.rawRgb = cppInput.rawRgb;
    return instance.runJob(std::any(std::move(image)));
  }

  return instance.runJob(std::any(std::move(cppInput)));
}
JSCATCH

namespace fit_binding {

// Fit requests carry image dimensions as positive signed integers.
constexpr double MIN_SIDE = 1;
constexpr auto MAX_SIDE = static_cast<double>(std::numeric_limits<int>::max());

struct FitRequest {
  std::string modelPath;
  std::string backend;
  std::string backendsDir;
  int threads = DEFAULT_THREADS;
  int width = fit::DEFAULT_FIT_WIDTH;
  int height = fit::DEFAULT_FIT_HEIGHT;
  uint64_t marginBytes = fit::DEFAULT_MARGIN_BYTES;
  std::optional<uint32_t> maxInstances;
  // WorldGround3D: the bundle's text and mmproj GGUFs.
  std::string textModelPath;
  std::string mmprojPath;
};

// A whole number in [min, max]; the JS layer validates first, this guards
// direct binding callers.
inline double wholeNumber(
    js_env_t* env, jsu::Number value, double min, double max,
    const std::string& message) {
  const double number = value.as<double>(env);
  if (!std::isfinite(number) || number < min || number > max ||
      std::trunc(number) != number)
    throw StatusError(InvalidArgument, message);
  return number;
}

inline FitRequest parseFitRequest(js_env_t* env, js_callback_info_t* info) {
  addon_cpp::JsArgsParser args(env, info);
  auto request = args.getJsObject(0, "request");
  FitRequest parsed;
  parsed.modelPath =
      request.getProperty<jsu::String>(env, "modelPath").as<std::string>(env);
  if (auto backend = request.getOptionalProperty<jsu::String>(env, "backend"))
    parsed.backend = backend->as<std::string>(env);
  if (auto dir = request.getOptionalProperty<jsu::String>(env, "backendsDir"))
    parsed.backendsDir = dir->as<std::string>(env);
  if (auto text =
          request.getOptionalProperty<jsu::String>(env, "textModelPath"))
    parsed.textModelPath = text->as<std::string>(env);
  if (auto mmproj = request.getOptionalProperty<jsu::String>(env, "mmprojPath"))
    parsed.mmprojPath = mmproj->as<std::string>(env);
  if (auto threads = request.getOptionalProperty<jsu::Number>(env, "threads"))
    parsed.threads = static_cast<int>(wholeNumber(
        env, *threads, MIN_THREADS, MAX_THREADS, threadsRangeMessage()));
  if (auto margin =
          request.getOptionalProperty<jsu::Number>(env, "marginBytes"))
    parsed.marginBytes = static_cast<uint64_t>(wholeNumber(
        env,
        *margin,
        0,
        static_cast<double>(fit::MAX_JS_SAFE_INTEGER),
        "marginBytes must be a non-negative safe integer"));
  if (auto workload =
          request.getOptionalProperty<jsu::Object>(env, "workload")) {
    if (auto width = workload->getOptionalProperty<jsu::Number>(env, "width"))
      parsed.width = static_cast<int>(wholeNumber(
          env,
          *width,
          MIN_SIDE,
          MAX_SIDE,
          "workload.width must be a positive integer"));
    if (auto height = workload->getOptionalProperty<jsu::Number>(env, "height"))
      parsed.height = static_cast<int>(wholeNumber(
          env,
          *height,
          MIN_SIDE,
          MAX_SIDE,
          "workload.height must be a positive integer"));
    if (auto maxInstances =
            workload->getOptionalProperty<jsu::Number>(env, "maxInstances"))
      parsed.maxInstances = static_cast<uint32_t>(wholeNumber(
          env,
          *maxInstances,
          1,
          rtmdet::MAX_INSTANCES,
          "workload.maxInstances must be an integer from 1 to 100"));
  }
  return parsed;
}

// Serialize fit queries on the worker with owned values only.
inline fit::FitResult runFit(const FitRequest& request) {
  static std::mutex fitMutex;
  const std::lock_guard<std::mutex> lock(fitMutex);
  return fit::assessVisionFit(
      request.modelPath,
      request.backend,
      request.backendsDir,
      request.width,
      request.height,
      request.threads,
      request.marginBytes,
      request.maxInstances,
      request.textModelPath,
      request.mmprojPath);
}

inline js_value_t*
fitResultObject(js_env_t* env, const fit::FitResult& result) {
  auto bytes = [env](uint64_t value) {
    return jsu::Number::create(env, static_cast<double>(value));
  };
  auto out = jsu::Object::create(env);
  out.setProperty(env, "status", jsu::String::create(env, result.status));
  auto devices = jsu::Array::create(env);
  for (size_t i = 0; i < result.devices.size(); ++i) {
    const auto& row = result.devices[i];
    auto entry = jsu::Object::create(env);
    entry.setProperty(env, "id", jsu::String::create(env, row.id));
    entry.setProperty(env, "name", jsu::String::create(env, row.name));
    entry.setProperty(env, "unified", jsu::Boolean::create(env, row.unified));
    entry.setProperty(env, "usedBytes", bytes(row.usedBytes));
    entry.setProperty(env, "freeBytes", bytes(row.freeBytes));
    entry.setProperty(env, "totalBytes", bytes(row.totalBytes));
    devices.set(env, i, entry);
  }
  out.setProperty(env, "devices", devices);
  out.setProperty(env, "stats", jsu::Object::create(env));
  return out;
}

} // namespace fit_binding

// Resolves the fit on a worker thread. The request is parsed and the result
// marshalled on the JS thread; the worker makes no js_* calls.
inline js_value_t* assessFit(js_env_t* env, js_callback_info_t* info) try {
  return jsu::JsAsyncTask::run(
      env,
      [request = fit_binding::parseFitRequest(env, info)]() {
        return fit_binding::runFit(request);
      },
      fit_binding::fitResultObject);
}
JSCATCH

} // namespace classification_ggml::bindings
