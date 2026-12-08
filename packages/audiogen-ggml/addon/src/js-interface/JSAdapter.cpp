#include "js-interface/JSAdapter.hpp"

#include <optional>
#include <string>

#include "inference-addon-cpp/Errors.hpp"
#include "js-interface/AudiogenConfigParse.hpp"
#include "js-interface/CoremlOptionsParse.hpp"
#include "js-interface/RuntimeOptions.hpp"

namespace qvac::audiogenggml {

namespace js = qvac_lib_inference_addon_cpp::js;

namespace {

// Same bound as the per-run inferenceSteps (AddonJs.hpp).
constexpr int K_MAXIMUM_INFERENCE_STEPS = 1000;

std::optional<int>
readOptionalInteger(js::Object obj, js_env_t* env, const char* key) {
  js_value_t* raw = obj.getProperty(env, key);
  if (js::is<js::Undefined>(env, raw) || js::is<js::Null>(env, raw)) {
    return std::nullopt;
  }
  if (js::is<js::Number>(env, raw)) {
    return checkedInteger(js::Number::fromValue(raw).as<double>(env), key);
  }
  if (js::is<js::String>(env, raw)) {
    return parseInteger(js::String::fromValue(raw).as<std::string>(env), key);
  }
  throwInvalidNumber(key, "a number or numeric string");
}

std::optional<float>
readOptionalFloat(js::Object obj, js_env_t* env, const char* key) {
  js_value_t* raw = obj.getProperty(env, key);
  if (js::is<js::Undefined>(env, raw) || js::is<js::Null>(env, raw)) {
    return std::nullopt;
  }
  if (js::is<js::Number>(env, raw)) {
    return checkedFloat(js::Number::fromValue(raw).as<double>(env), key);
  }
  if (js::is<js::String>(env, raw)) {
    return parseFloat(js::String::fromValue(raw).as<std::string>(env), key);
  }
  throwInvalidNumber(key, "a number or numeric string");
}

std::string readOptionalString(js::Object obj, js_env_t* env, const char* key) {
  auto v = obj.getOptionalPropertyAs<js::String, std::string>(env, key);
  return v.value_or(std::string{});
}

[[noreturn]] void throwMissing(const char* key) {
  throw qvac_errors::StatusError(
      general_error::InvalidArgument,
      std::string("Property '") + key +
          "' is required in the configuration object");
}

int readRequiredInt(js::Object obj, js_env_t* env, const char* key) {
  auto v = readOptionalInteger(obj, env, key);
  if (!v.has_value())
    throwMissing(key);
  return *v;
}

int readRequiredNonNegativeInt(js::Object obj, js_env_t* env, const char* key) {
  const int value = readRequiredInt(obj, env, key);
  if (value < 0) {
    throw qvac_errors::StatusError(
        general_error::InvalidArgument,
        std::string("Property '") + key + "' must be non-negative");
  }
  return value;
}

float readRequiredFloat(js::Object obj, js_env_t* env, const char* key) {
  auto v = readOptionalFloat(obj, env, key);
  if (!v.has_value())
    throwMissing(key);
  return *v;
}

bool readRequiredBool(js::Object obj, js_env_t* env, const char* key) {
  js_value_t* raw = obj.getProperty(env, key);
  if (js::is<js::Undefined>(env, raw) || js::is<js::Null>(env, raw)) {
    throwMissing(key);
  }
  if (!js::is<js::Boolean>(env, raw)) {
    throw qvac_errors::StatusError(
        general_error::InvalidArgument,
        std::string("Property '") + key + "' must be a boolean");
  }
  return js::Boolean{env, raw}.as<bool>(env);
}

bool isAbsent(js_env_t* env, js_value_t* raw) {
  return js::is<js::Undefined>(env, raw) || js::is<js::Null>(env, raw);
}

std::optional<std::string>
readCoremlString(js::Object obj, js_env_t* env, const char* key) {
  js_value_t* raw = obj.getProperty(env, key);
  if (isAbsent(env, raw))
    return std::nullopt;
  if (!js::is<js::String>(env, raw))
    throwInvalidCoreml(key, "a string");
  return js::String::fromValue(raw).as<std::string>(env);
}

std::optional<double>
readCoremlNumber(js::Object obj, js_env_t* env, const char* key) {
  js_value_t* raw = obj.getProperty(env, key);
  if (isAbsent(env, raw))
    return std::nullopt;
  if (!js::is<js::Number>(env, raw))
    throwInvalidCoreml(key, "a number");
  return js::Number::fromValue(raw).as<double>(env);
}

std::optional<bool>
readCoremlBoolean(js::Object obj, js_env_t* env, const char* key) {
  js_value_t* raw = obj.getProperty(env, key);
  if (isAbsent(env, raw))
    return std::nullopt;
  if (!js::is<js::Boolean>(env, raw))
    throwInvalidCoreml(key, "a boolean");
  return js::Boolean{env, raw}.as<bool>(env);
}

} // namespace

tts_cpp::acestep::CoremlOptions
JSAdapter::readAcestepCoreml(js::Object parent, js_env_t* env) {
  js_value_t* raw = parent.getProperty(env, "coreml");
  if (isAbsent(env, raw))
    return {};
  if (!js::is<js::Object>(env, raw)) {
    throw qvac_errors::StatusError(
        general_error::InvalidArgument, "coreml must be an object");
  }
  js::Object object{env, raw};
  CoremlFields fields;
  fields.use = readCoremlString(object, env, "use");
  fields.generate = readCoremlString(object, env, "generate");
  fields.wait = readCoremlString(object, env, "wait");
  fields.prewarm = readCoremlString(object, env, "prewarm");
  fields.cacheDir = readCoremlString(object, env, "cacheDir");
  fields.computeUnits = readCoremlString(object, env, "computeUnits");
  fields.strictWaitMs = readCoremlNumber(object, env, "strictWaitMs");
  fields.memoryBudgetBytes = readCoremlNumber(object, env, "memoryBudgetBytes");
  fields.memoryDegrade = readCoremlBoolean(object, env, "memoryDegrade");
  return toCoremlOptions(fields);
}

EngineType
JSAdapter::readEngineType(js::Object configurationParams, js_env_t* env) {
  const std::string engineType =
      readOptionalString(configurationParams, env, "engineType");
  if (engineType.empty() || engineType == "acestep") {
    return EngineType::Acestep;
  }
  if (engineType == "minimax") {
    return EngineType::Minimax;
  }
  throw qvac_errors::StatusError(
      general_error::InvalidArgument,
      "engineType must be 'acestep' or 'minimax' (got '" + engineType + "')");
}

acestep::AcestepConfig
JSAdapter::buildAcestepConfig(js::Object configurationParams, js_env_t* env) {
  acestep::AcestepConfig cfg;
  cfg.modelDir = readOptionalString(configurationParams, env, "modelDir");
  cfg.textEncModelPath =
      readOptionalString(configurationParams, env, "textEncModelPath");
  cfg.lmModelPath = readOptionalString(configurationParams, env, "lmModelPath");
  cfg.ditModelPath =
      readOptionalString(configurationParams, env, "ditModelPath");
  cfg.vaeModelPath =
      readOptionalString(configurationParams, env, "vaeModelPath");
  cfg.backend = readRuntimeString(configurationParams, env, "backend");
  cfg.lmBackend = readRuntimeString(configurationParams, env, "lmBackend");
  cfg.dumpStagesDir =
      readRuntimeString(configurationParams, env, "dumpStagesDir");
  cfg.inferenceSteps =
      readRequiredInt(configurationParams, env, "inferenceSteps");
  if (cfg.inferenceSteps < 0 ||
      cfg.inferenceSteps > K_MAXIMUM_INFERENCE_STEPS) {
    throw qvac_errors::StatusError(
        general_error::InvalidArgument,
        "Property 'inferenceSteps' must be between 0 and 1000");
  }
  cfg.shift = readRequiredFloat(configurationParams, env, "shift");
  if (cfg.shift < 0.0F) {
    throw qvac_errors::StatusError(
        general_error::InvalidArgument,
        "Property 'shift' must be non-negative");
  }
  cfg.threads = readRequiredNonNegativeInt(configurationParams, env, "threads");
  cfg.useGpu = readRequiredBool(configurationParams, env, "useGPU");
  cfg.nGpuLayers = readRequiredInt(configurationParams, env, "nGpuLayers");
  // Optional directory for the dlopen'd ggml backend modules (see
  // AcestepConfig::backendsDir). Empty when the host omits it; the addon then
  // scans its own.
  cfg.backendsDir = readOptionalString(configurationParams, env, "backendsDir");
  cfg.coreml = readAcestepCoreml(configurationParams, env);
  return cfg;
}

minimax::MinimaxConfig
JSAdapter::buildMinimaxConfig(js::Object configurationParams, js_env_t* env) {
  minimax::MinimaxConfig cfg;
  cfg.modelDir = readOptionalString(configurationParams, env, "modelDir");
  cfg.lmModelPath = readOptionalString(configurationParams, env, "lmModelPath");
  cfg.synthModelPath =
      readOptionalString(configurationParams, env, "synthModelPath");
  cfg.threads = readRequiredNonNegativeInt(configurationParams, env, "threads");
  cfg.useGpu = readRequiredBool(configurationParams, env, "useGPU");
  cfg.device = readOptionalString(configurationParams, env, "device");
  if (!cfg.device.empty() && cfg.device != "cpu" && cfg.device != "gpu" &&
      cfg.device != "auto") {
    throw qvac_errors::StatusError(
        general_error::InvalidArgument,
        "device must be 'cpu', 'gpu' or 'auto' (got '" + cfg.device + "')");
  }
  cfg.coremlConditionerPath =
      readRuntimeString(configurationParams, env, "coremlConditionerPath");
  cfg.coremlProfileDir =
      readOptionalString(configurationParams, env, "coremlProfileDir");
  cfg.coremlComputeUnits =
      readOptionalString(configurationParams, env, "coremlComputeUnits");
  const bool coremlRequested =
      !cfg.coremlProfileDir.empty() || !cfg.coremlComputeUnits.empty();
  if (coremlRequested && (cfg.coremlProfileDir.empty() ||
                          (cfg.coremlComputeUnits != "CPU_ONLY" &&
                           cfg.coremlComputeUnits != "CPU_AND_GPU" &&
                           cfg.coremlComputeUnits != "CPU_AND_NE" &&
                           cfg.coremlComputeUnits != "ALL"))) {
    throw qvac_errors::StatusError(
        general_error::InvalidArgument,
        "MiniMax Core ML requires coremlProfileDir and coremlComputeUnits "
        "(CPU_ONLY, CPU_AND_GPU, CPU_AND_NE or ALL)");
  }
  cfg.backendsDir = readOptionalString(configurationParams, env, "backendsDir");
  return cfg;
}

} // namespace qvac::audiogenggml
