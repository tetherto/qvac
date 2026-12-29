#include "JSAdapter.hpp"

#include <cmath>
#include <cstdint>
#include <limits>
#include <optional>
#include <sstream>
#include <string>
#include <utility>

#include "inference-addon-cpp/Errors.hpp"
#include "inference-addon-cpp/JsUtils.hpp"

namespace qvac::asrggml {

namespace js = qvac_lib_inference_addon_cpp::js;
namespace general_error = qvac_errors::general_error;

using parakeet::ParakeetConfig;
using whisper::JSValueVariant;
using whisper::WhisperConfig;

namespace {

std::string
readOptionalString(js::Object& obj, js_env_t* env, const char* name) {
  auto value = obj.getOptionalPropertyAs<js::String, std::string>(env, name);
  return value.value_or(std::string{});
}

void readInt(js::Object& obj, js_env_t* env, const char* name, int& target) {
  if (auto value = obj.getOptionalPropertyAs<js::Number, int32_t>(env, name)) {
    target = *value;
  }
}

std::optional<int>
readAttributionDuration(js::Object& object, js_env_t* env, const char* name) {
  auto value = object.getOptionalPropertyAs<js::Number, double>(env, name);
  if (!value)
    return std::nullopt;
  if (!std::isfinite(*value) || *value < 0 || std::floor(*value) != *value ||
      *value > std::numeric_limits<int32_t>::max()) {
    throw qvac_errors::StatusError(
        general_error::InvalidArgument,
        std::string("speakerAttribution.") + name +
            " must be a non-negative native integer");
  }
  return static_cast<int>(*value);
}

void readBool(js::Object& obj, js_env_t* env, const char* name, bool& target) {
  if (auto value = obj.getOptionalPropertyAs<js::Boolean, bool>(env, name)) {
    target = *value;
  }
}

void readFloat(
    js::Object& obj, js_env_t* env, const char* name, float& target) {
  if (auto value = obj.getOptionalPropertyAs<js::Number, double>(env, name)) {
    target = static_cast<float>(*value);
  }
}

void readString(
    js::Object& obj, js_env_t* env, const char* name, std::string& target) {
  if (auto value =
          obj.getOptionalPropertyAs<js::String, std::string>(env, name)) {
    target = *value;
  }
}

// Nested `configurationParams.config` override block (parakeet).
void readInnerModelParams(
    js::Object& modelParamsObj, js_env_t* env, ParakeetConfig& config) {
  readInt(modelParamsObj, env, "maxThreads", config.maxThreads);
  readBool(modelParamsObj, env, "useGPU", config.useGPU);
}

auto getPropertyNames(js_env_t* env, js::Object object) -> js::Array {
  js_value_t* propertyNames;
  JS(js_get_property_names(env, object, &propertyNames));
  return js::Array::fromValue(propertyNames);
}

auto getValueType(js_env_t* env, js_value_t* value) -> js_value_type_t {
  js_value_type_t valueType;
  JS(js_typeof(env, value, &valueType));
  return valueType;
}

template <typename T>
void addConfigParam(
    std::map<std::string, JSValueVariant>& cfg, std::string&& key, T&& value) {
  if (auto e = cfg.try_emplace(std::move(key), std::forward<T>(value));
      !e.second) {
    std::ostringstream oss;
    oss << "key '" << key << "' already exists";
    throw std::runtime_error{oss.str()};
  }
}

std::string readArrayString(
    js::Array& array, js_env_t* env, uint32_t index, const char* name) {
  js_value_t* raw = nullptr;
  JS(js_get_element(env, array, index, &raw));
  if (!js::is<js::String>(env, raw)) {
    throw qvac_errors::StatusError(
        general_error::InvalidArgument,
        std::string(name) + " must contain only strings");
  }
  return js::String::fromValue(raw).as<std::string>(env);
}

std::vector<std::string>
readStringElements(js::Array array, js_env_t* env, const char* name) {
  const uint32_t count = array.size(env);
  std::vector<std::string> values;
  values.reserve(count);
  for (uint32_t i = 0; i < count; ++i) {
    values.push_back(readArrayString(array, env, i, name));
  }
  return values;
}

// Number.MAX_SAFE_INTEGER: larger doubles are not exact integers.
constexpr double MAX_SAFE_INTEGER = 9007199254740991.0;

// A non-negative integer no larger than Number.MAX_SAFE_INTEGER.
std::optional<int64_t>
readCoremlInteger(js::Object& obj, js_env_t* env, const char* name) {
  auto value = obj.getOptionalPropertyAs<js::Number, double>(env, name);
  if (!value)
    return std::nullopt;
  if (!std::isfinite(*value) || *value < 0 || std::floor(*value) != *value ||
      *value > MAX_SAFE_INTEGER) {
    throw qvac_errors::StatusError(
        general_error::InvalidArgument,
        std::string(name) + " must be a non-negative integer");
  }
  return static_cast<int64_t>(*value);
}

// The `coreml` switch, `coremlCache` and the coreml* keys (Parakeet only).
void readCoremlOptions(
    js::Object& jsObject, js_env_t* env, ParakeetConfig& config) {
  config.coreml =
      jsObject.getOptionalPropertyAs<js::Boolean, bool>(env, "coreml");
  readString(jsObject, env, "coremlCache", config.coremlCache);
  auto readEnum = [&](const char* name) {
    return jsObject.getOptionalPropertyAs<js::String, std::string>(env, name);
  };
  auto& options = config.coremlOptions;
  if (auto value = readEnum("coremlUse"))
    options.use = parakeet::parseCoremlUse(*value);
  if (auto value = readEnum("coremlGenerate"))
    options.generate = parakeet::parseCoremlGenerate(*value);
  if (auto value = readEnum("coremlWait"))
    options.wait = parakeet::parseCoremlWait(*value);
  if (auto value = readEnum("coremlPrewarm"))
    options.prewarm = parakeet::parseCoremlPrewarm(*value);
  if (auto value = readEnum("coremlComputeUnits")) {
    parakeet::validateCoremlComputeUnits(*value);
    options.compute_units = *value;
  }
  options.strict_wait_ms =
      readCoremlInteger(jsObject, env, "coremlStrictWaitMs");
  options.memory_budget_bytes =
      readCoremlInteger(jsObject, env, "coremlMemoryBudgetBytes");
}

std::vector<std::string>
readOptionalStringArray(js::Object& obj, js_env_t* env, const char* name) {
  js_value_t* raw = obj.getProperty(env, name);
  if (js::is<js::Undefined>(env, raw) || js::is<js::Null>(env, raw)) {
    return {};
  }
  if (!js::is<js::Array>(env, raw)) {
    throw qvac_errors::StatusError(
        general_error::InvalidArgument,
        std::string(name) + " must be an array of strings");
  }
  return readStringElements(js::Array::fromValue(raw), env, name);
}

} // namespace

moss::MossTranscribeConfig JSAdapter::buildMossTranscribeConfig(
    js::Object configurationParams, js_env_t* env) {
  moss::MossTranscribeConfig config;
  readString(configurationParams, env, "modelPath", config.modelPath);
  readInt(configurationParams, env, "maxThreads", config.maxThreads);
  readBool(configurationParams, env, "useGPU", config.useGPU);
  readString(configurationParams, env, "backend", config.backend);
  readString(configurationParams, env, "backendsDir", config.backendsDir);
  return config;
}

moss::MossTranscribeRequest
JSAdapter::readMossTranscribeRequest(js::Object job, js_env_t* env) {
  moss::MossTranscribeRequest request;
  readString(job, env, "prompt", request.prompt);
  request.hotwords = readOptionalStringArray(job, env, "hotwords");
  readInt(job, env, "maxNewTokens", request.maxNewTokens);
  readBool(job, env, "emitProgress", request.emitProgress);
  return request;
}

EngineType
JSAdapter::readEngineType(js::Object configurationParams, js_env_t* env) {
  const std::string explicitType =
      readOptionalString(configurationParams, env, "engineType");
  if (explicitType == "whisper") {
    return EngineType::Whisper;
  }
  if (explicitType == "parakeet") {
    return EngineType::Parakeet;
  }
  if (explicitType == "moss-transcribe") {
    return EngineType::MossTranscribe;
  }
  if (!explicitType.empty()) {
    throw qvac_errors::StatusError(
        general_error::InvalidArgument,
        "engineType must be 'whisper', 'parakeet' or 'moss-transcribe' (got '" +
            explicitType + "')");
  }

  // Inference fallback (convenience for direct-binding consumers only; the
  // JS drivers always pass engineType). Parakeet's config is the only one
  // with a top-level model path key; whisper's model arrives via
  // loadWeights and its config nests under whisperConfig / contextParams /
  // miscConfig.
  if (!readOptionalString(configurationParams, env, "modelPath").empty()) {
    return EngineType::Parakeet;
  }
  if (!readOptionalString(configurationParams, env, "path").empty()) {
    return EngineType::Parakeet;
  }

  return EngineType::Whisper; // default engine
}

auto JSAdapter::buildWhisperConfig(js::Object jsObject, js_env_t* env)
    -> WhisperConfig {

  // just a struct
  WhisperConfig config;

  // first handle whisper config params
  auto whisperConfigObj =
      jsObject.getOptionalProperty<js::Object>(env, "whisperConfig");
  if (whisperConfigObj.has_value()) {

    // just map the whisperMainCfg stuff directly.
    loadMap(whisperConfigObj.value(), env, config.whisperMainCfg);

    // then subnested see if vad params exist
    auto vadParamsObj =
        whisperConfigObj.value().getOptionalProperty<js::Object>(
            env, "vadParams");
    if (vadParamsObj.has_value()) {
      loadVadParams(vadParamsObj.value(), env, config);
    }
  }

  auto miscParamsObj =
      jsObject.getOptionalProperty<js::Object>(env, "miscConfig");
  if (miscParamsObj.has_value()) {
    loadMiscParams(miscParamsObj.value(), env, config);
  }

  // finally handle context params
  auto contextParamsObj =
      jsObject.getOptionalProperty<js::Object>(env, "contextParams");
  if (contextParamsObj.has_value()) {
    loadContextParams(contextParamsObj.value(), env, config);
  }

  // Top-level `configurationParams.backendsDir`. Read directly because
  // `loadContextParams` would route it through `WHISPER_CONTEXT_HANDLERS`
  // and throw on an unrecognised key. Consumed only on Android.
  auto backendsDirJs =
      jsObject.getOptionalProperty<js::String>(env, "backendsDir");
  if (backendsDirJs.has_value()) {
    config.backendsDir = backendsDirJs.value().as<std::string>(env);
  }

  return config;
}

auto JSAdapter::buildParakeetConfig(js::Object jsObject, js_env_t* env)
    -> ParakeetConfig {
  ParakeetConfig config;

  readString(jsObject, env, "modelPath", config.modelPath);
  readString(jsObject, env, "path", config.modelPath);
  readInt(jsObject, env, "maxThreads", config.maxThreads);
  readBool(jsObject, env, "useGPU", config.useGPU);
  readString(jsObject, env, "backend", config.backend);
  if (auto value =
          jsObject.getOptionalProperty<js::Object>(env, "speakerAttribution")) {
    parakeet::SpeakerAttributionConfig attribution;
    auto object = *value;
    readString(object, env, "modelPath", attribution.modelPath);
    attribution.mergeSameSpeaker =
        object.getOptionalPropertyAs<js::Boolean, bool>(
            env, "mergeSameSpeaker");
    attribution.minSegmentMs =
        readAttributionDuration(object, env, "minSegmentMs");
    attribution.padSegmentMs =
        readAttributionDuration(object, env, "padSegmentMs");
    config.speakerAttribution = std::move(attribution);
  }
  readInt(jsObject, env, "sampleRate", config.sampleRate);
  readInt(jsObject, env, "channels", config.channels);
  readBool(jsObject, env, "captionEnabled", config.captionEnabled);
  readBool(jsObject, env, "timestampsEnabled", config.timestampsEnabled);
  readInt(jsObject, env, "seed", config.seed);
  readString(jsObject, env, "language", config.language);

  // Streaming mode; unspecified fields keep ParakeetConfig's defaults.
  readBool(jsObject, env, "streaming", config.streaming);
  readInt(jsObject, env, "streamingChunkMs", config.streamingChunkMs);
  readInt(jsObject, env, "streamingHistoryMs", config.streamingHistoryMs);
  readBool(
      jsObject, env, "streamingEmitPartials", config.streamingEmitPartials);
  readBool(jsObject, env, "streamingEnergyVad", config.streamingEnergyVad);
  readFloat(
      jsObject,
      env,
      "streamingEnergyVadThresholdDb",
      config.streamingEnergyVadThresholdDb);
  readInt(
      jsObject,
      env,
      "streamingEnergyVadWindowMs",
      config.streamingEnergyVadWindowMs);
  readInt(
      jsObject,
      env,
      "streamingEnergyVadHangoverMs",
      config.streamingEnergyVadHangoverMs);
  readBool(jsObject, env, "streamingSpeakerVad", config.streamingSpeakerVad);
  readInt(
      jsObject, env, "streamingLeftContextMs", config.streamingLeftContextMs);
  readInt(
      jsObject,
      env,
      "streamingRightLookaheadMs",
      config.streamingRightLookaheadMs);

  // AOSC (v2.1+ Sortformer only); ignored for v1/v2/non-Sortformer engines.
  readBool(
      jsObject, env, "streamingSpkCacheEnable", config.streamingSpkCacheEnable);
  readInt(jsObject, env, "streamingSpkCacheLen", config.streamingSpkCacheLen);
  readInt(jsObject, env, "streamingFifoLen", config.streamingFifoLen);
  readInt(
      jsObject,
      env,
      "streamingChunkLeftContextMs",
      config.streamingChunkLeftContextMs);
  readInt(
      jsObject,
      env,
      "streamingChunkRightContextMs",
      config.streamingChunkRightContextMs);
  readInt(
      jsObject,
      env,
      "streamingSpkCacheUpdatePeriod",
      config.streamingSpkCacheUpdatePeriod);

  // Sortformer segmentation (offline and streaming); negative keeps the
  // addon defaults.
  readFloat(jsObject, env, "diarizationThreshold", config.diarizationThreshold);
  readInt(
      jsObject, env, "diarizationMinSegmentMs", config.diarizationMinSegmentMs);

  // Engine construction: first-call prewarm, long-form windowing and
  // Clean Mode.
  readBool(jsObject, env, "prewarm", config.prewarm);
  readFloat(jsObject, env, "prewarmAudioSeconds", config.prewarmAudioSeconds);
  readInt(jsObject, env, "longFormWindowFrames", config.longFormWindowFrames);
  readInt(jsObject, env, "longFormContextFrames", config.longFormContextFrames);
  readBool(jsObject, env, "cleanMode", config.cleanMode);

  // Dynamic-backend loading; empty -> leave the existing setting alone.
  readString(jsObject, env, "backendsDir", config.backendsDir);
  readString(jsObject, env, "openclCacheDir", config.openclCacheDir);

  // Apple Core ML sidecars; ignored by builds without Core ML.
  readCoremlOptions(jsObject, env, config);

  auto innerConfigOpt = jsObject.getOptionalProperty<js::Object>(env, "config");
  if (innerConfigOpt.has_value()) {
    readInnerModelParams(innerConfigOpt.value(), env, config);
  }

  return config;
}

void JSAdapter::loadMiscParams(
    js::Object miscParamsObj, js_env_t* env, WhisperConfig& whisperConfig) {
  loadMap(miscParamsObj, env, whisperConfig.miscConfig);
}

void JSAdapter::loadContextParams(
    js::Object contextParamsObj, js_env_t* env, WhisperConfig& whisperConfig) {
  loadMap(contextParamsObj, env, whisperConfig.whisperContextCfg);
}

void JSAdapter::loadVadParams(
    js::Object vadParamsObj, js_env_t* env, WhisperConfig& whisperConfig) {
  loadMap(vadParamsObj, env, whisperConfig.vadCfg);
}

void JSAdapter::loadMap(
    js::Object jsObject, js_env_t* env,
    std::map<std::string, JSValueVariant>& output) {
  // Get all property names from the JS object
  auto names = getPropertyNames(env, jsObject);
  auto namesSize = names.size(env);
  // Iterate through the names array and get the values
  for (auto i = 0; i < namesSize; ++i) {
    auto key = names.get<js::String>(env, i);
    auto value = jsObject.getProperty(env, key);
    const auto valueType = getValueType(env, value);
    const auto keyName = key.as<std::string>(env);
    if ((keyName == "main-gpu" || keyName == "main_gpu") &&
        valueType != js_number && valueType != js_string) {
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InvalidArgument,
          "main-gpu must be a 32-bit integer registry index, 'dedicated', or "
          "'integrated'");
    }
    switch (valueType) {
    // addConfigParam throws if the key already exists
    case js_boolean:
      addConfigParam(
          output,
          key.as<std::string>(env),
          js::Boolean::fromValue(value).as<bool>(env));
      break;
    case js_number:
      addConfigParam(
          output,
          key.as<std::string>(env),
          js::Number::fromValue(value).as<double>(env));
      break;
    case js_string:
      addConfigParam(
          output,
          key.as<std::string>(env),
          js::String::fromValue(value).as<std::string>(env));
      break;
    case js_object:
      continue;
    case js_function:
      continue;
    default:
      throw qvac_errors::StatusError(
          general_error::InvalidArgument,
          "Invalid type for key: " + key.as<std::string>(env) +
              " is not supported");
    }
  }
}

} // namespace qvac::asrggml
