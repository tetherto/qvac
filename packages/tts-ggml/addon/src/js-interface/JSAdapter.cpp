#include "js-interface/JSAdapter.hpp"

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <optional>
#include <string>
#include <vector>

#include "inference-addon-cpp/Errors.hpp"
#include "js-interface/CoremlOptionsParse.hpp"
#include "js-interface/FabricOptionParse.hpp"
#include "js-interface/NumberConversion.hpp"
#include "js-interface/TtsConfigParse.hpp"
#include "model-interface/supertonic/SupertonicEngineOptions.hpp"

namespace qvac::ttsggml {

namespace js = qvac_lib_inference_addon_cpp::js;
namespace general_error = qvac_errors::general_error;

namespace {

// Compact %g rendering for error messages; std::to_string would print 1e300 in
// full fixed-point notation.
std::string formatJsNumber(double value) {
  char buf[32];
  std::snprintf(buf, sizeof(buf), "%g", value);
  return buf;
}

std::optional<int> readOptionalInt(
    js::Object obj, js_env_t* env, const char* key) {
  js_value_t* raw = obj.getProperty(env, key);
  if (js::is<js::Undefined>(env, raw) || js::is<js::Null>(env, raw)) {
    return std::nullopt;
  }
  if (js::is<js::Number>(env, raw)) {
    const double value = js::Number::fromValue(raw).as<double>(env);
    if (const auto converted = intFromJsNumber(value)) {
      return converted;
    }
    throw qvac_errors::StatusError(
        general_error::InvalidArgument,
        std::string("Property '") + key + "' must be a finite integer in the " +
            "32-bit range (got " + formatJsNumber(value) + ")");
  }
  if (js::is<js::String>(env, raw)) {
    const std::string str = js::String::fromValue(raw).as<std::string>(env);
    return parseIntString(str, key);
  }
  throw qvac_errors::StatusError(
      general_error::InvalidArgument,
      std::string("Property '") + key + "' must be a number or numeric string");
}

std::optional<float> readOptionalFloat(
    js::Object obj, js_env_t* env, const char* key) {
  js_value_t* raw = obj.getProperty(env, key);
  if (js::is<js::Undefined>(env, raw) || js::is<js::Null>(env, raw)) {
    return std::nullopt;
  }
  if (js::is<js::Number>(env, raw)) {
    const double value = js::Number::fromValue(raw).as<double>(env);
    if (const auto converted = floatFromJsNumber(value)) {
      return converted;
    }
    throw qvac_errors::StatusError(
        general_error::InvalidArgument,
        std::string("Property '") + key +
            "' is outside the 32-bit float range (got " +
            formatJsNumber(value) + ")");
  }
  if (js::is<js::String>(env, raw)) {
    const std::string str = js::String::fromValue(raw).as<std::string>(env);
    return parseFloatString(str, key);
  }
  throw qvac_errors::StatusError(
      general_error::InvalidArgument,
      std::string("Property '") + key + "' must be a number or numeric string");
}

std::optional<double>
readOptionalFiniteDouble(js::Object obj, js_env_t* env, const char* key) {
  js_value_t* raw = obj.getProperty(env, key);
  if (js::is<js::Undefined>(env, raw) || js::is<js::Null>(env, raw)) {
    return std::nullopt;
  }
  if (js::is<js::Number>(env, raw)) {
    const double value = js::Number::fromValue(raw).as<double>(env);
    if (std::isfinite(value)) {
      return value;
    }
    throw qvac_errors::StatusError(
        general_error::InvalidArgument,
        std::string("Property '") + key + "' must be a finite number (got " +
            formatJsNumber(value) + ")");
  }
  throw qvac_errors::StatusError(
      general_error::InvalidArgument,
      std::string("Property '") + key + "' must be a number");
}

std::optional<float>
readOptionalFiniteFloat(js::Object obj, js_env_t* env, const char* key) {
  const auto value = readOptionalFiniteDouble(obj, env, key);
  if (!value.has_value()) {
    return std::nullopt;
  }
  if (const auto converted = finiteFloatFromJsNumber(*value)) {
    return converted;
  }
  throw qvac_errors::StatusError(
      general_error::InvalidArgument,
      std::string("Property '") + key +
          "' is outside the 32-bit float range (got " + formatJsNumber(*value) +
          ")");
}

std::string readOptionalString(
    js::Object obj, js_env_t* env, const char* key) {
  auto v = obj.getOptionalPropertyAs<js::String, std::string>(env, key);
  return v.value_or(std::string{});
}

std::optional<bool> readOptionalBool(
    js::Object obj, js_env_t* env, const char* key) {
  return obj.getOptionalPropertyAs<js::Boolean, bool>(env, key);
}

std::optional<bool>
readOptionalStrictBool(js::Object obj, js_env_t* env, const char* key) {
  js_value_t* raw = obj.getProperty(env, key);
  if (js::is<js::Undefined>(env, raw))
    return std::nullopt;
  if (js::is<js::Boolean>(env, raw))
    return js::Boolean::fromValue(raw).as<bool>(env);
  throw qvac_errors::StatusError(
      general_error::InvalidArgument,
      std::string("Property '") + key + "' must be a boolean");
}

std::optional<std::string>
readCoremlString(js::Object obj, js_env_t* env, const char* key) {
  js_value_t* raw = obj.getProperty(env, key);
  if (js::is<js::Undefined>(env, raw))
    return std::nullopt;
  if (!js::is<js::String>(env, raw)) {
    throw qvac_errors::StatusError(
        general_error::InvalidArgument, std::string(key) + " must be a string");
  }
  return js::String::fromValue(raw).as<std::string>(env);
}

std::optional<double>
readCoremlNumber(js::Object obj, js_env_t* env, const char* key) {
  js_value_t* raw = obj.getProperty(env, key);
  if (js::is<js::Undefined>(env, raw))
    return std::nullopt;
  if (!js::is<js::Number>(env, raw)) {
    throw qvac_errors::StatusError(
        general_error::InvalidArgument, std::string(key) + " must be a number");
  }
  return js::Number::fromValue(raw).as<double>(env);
}

// The coreml* keys the JS wrapper resolves from the `coreml` switch and the
// caller's coreml* options; an absent key leaves its field unset.
tts_cpp::CoremlOptions readCoremlOptions(js::Object params, js_env_t* env) {
  CoremlOptionFields fields;
  fields.use = readCoremlString(params, env, "coremlUse");
  fields.generate = readCoremlString(params, env, "coremlGenerate");
  fields.wait = readCoremlString(params, env, "coremlWait");
  fields.prewarm = readCoremlString(params, env, "coremlPrewarm");
  fields.cacheDir = readCoremlString(params, env, "coremlCache");
  fields.computeUnits = readCoremlString(params, env, "coremlComputeUnits");
  fields.strictWaitMs = readCoremlNumber(params, env, "coremlStrictWaitMs");
  fields.memoryBudgetBytes =
      readCoremlNumber(params, env, "coremlMemoryBudgetBytes");
  return toCoremlOptions(fields);
}

void assertNoCoreml(js::Object obj, js_env_t* env, const char* message) {
  for (const char* key : COREML_OPTION_KEYS) {
    if (!js::is<js::Undefined>(env, obj.getProperty(env, key))) {
      throw qvac_errors::StatusError(
          general_error::InvalidArgument, std::string(key) + message);
    }
  }
}

void assertNoParlerCoreml(js::Object obj, js_env_t* env, const char* message) {
  for (const char* key : {"coremlDecoder", "coremlStrict"}) {
    if (!js::is<js::Undefined>(env, obj.getProperty(env, key))) {
      throw qvac_errors::StatusError(
          general_error::InvalidArgument, std::string(key) + message);
    }
  }
}

std::string readArrayString(
    js::Array array, js_env_t* env, uint32_t index, const char* key) {
  js_value_t* raw = nullptr;
  if (js_get_element(env, array, index, &raw) != 0 ||
      !js::is<js::String>(env, raw)) {
    throw qvac_errors::StatusError(
        general_error::InvalidArgument,
        std::string("Property '") + key + "' must contain only strings");
  }
  return js::String::fromValue(raw).as<std::string>(env);
}

std::vector<std::string>
readStringElements(js::Array array, js_env_t* env, const char* key) {
  const uint32_t count = array.size(env);
  std::vector<std::string> values;
  values.reserve(count);
  for (uint32_t i = 0; i < count; ++i) {
    values.push_back(readArrayString(array, env, i, key));
  }
  return values;
}

constexpr float INT16_PCM_SCALE = 32768.0f;

std::vector<float> int16PcmToFloat(const std::vector<int16_t>& pcm) {
  std::vector<float> samples;
  samples.reserve(pcm.size());
  for (const int16_t sample : pcm) {
    samples.push_back(static_cast<float>(sample) / INT16_PCM_SCALE);
  }
  return samples;
}

std::vector<float> readPcm(js_value_t* raw, js_env_t* env, const char* key) {
  if (js::is<js::TypedArray<float>>(env, raw)) {
    return js::TypedArray<float>::fromValue(raw).as<std::vector<float>>(env);
  }
  if (js::is<js::TypedArray<int16_t>>(env, raw)) {
    return int16PcmToFloat(
        js::TypedArray<int16_t>::fromValue(raw).as<std::vector<int16_t>>(env));
  }
  throw qvac_errors::StatusError(
      general_error::InvalidArgument,
      std::string("Property '") + key +
          "' must be an Int16Array or a Float32Array of mono PCM");
}

moss::MossSpeechAudio readOptionalSpeechAudio(
    js::Object obj, js_env_t* env, const char* pcmKey, const char* rateKey) {
  js_value_t* raw = obj.getProperty(env, pcmKey);
  if (js::is<js::Undefined>(env, raw) || js::is<js::Null>(env, raw)) {
    return {};
  }
  moss::MossSpeechAudio audio;
  audio.pcm = readPcm(raw, env, pcmKey);
  audio.sampleRate = readOptionalInt(obj, env, rateKey).value_or(0);
  return audio;
}

moss::MossSpeechTurn readSpeechTurn(js_value_t* raw, js_env_t* env) {
  if (!js::is<js::Object>(env, raw)) {
    throw qvac_errors::StatusError(
        general_error::InvalidArgument,
        "Property 'messages' must contain only message objects");
  }
  auto obj = js::Object::fromValue(raw);
  moss::MossSpeechTurn turn;
  turn.role = readOptionalString(obj, env, "role");
  turn.text = readOptionalString(obj, env, "text");
  turn.audio = readOptionalSpeechAudio(obj, env, "audio", "sampleRate");
  return turn;
}

std::vector<moss::MossSpeechTurn>
readSpeechTurns(js::Array array, js_env_t* env) {
  const uint32_t count = array.size(env);
  std::vector<moss::MossSpeechTurn> turns;
  turns.reserve(count);
  for (uint32_t i = 0; i < count; ++i) {
    js_value_t* raw = nullptr;
    if (js_get_element(env, array, i, &raw) != 0) {
      throw qvac_errors::StatusError(
          general_error::InvalidArgument, "cannot read a 'messages' entry");
    }
    turns.push_back(readSpeechTurn(raw, env));
  }
  return turns;
}

std::vector<moss::MossSpeechTurn>
readRequiredSpeechTurns(js::Object job, js_env_t* env) {
  js_value_t* raw = job.getProperty(env, "messages");
  if (!js::is<js::Array>(env, raw)) {
    throw qvac_errors::StatusError(
        general_error::InvalidArgument,
        "moss-speech jobs need a 'messages' array");
  }
  return readSpeechTurns(js::Array::fromValue(raw), env);
}

std::vector<std::string>
readOptionalStringArray(js::Object obj, js_env_t* env, const char* key) {
  js_value_t* raw = obj.getProperty(env, key);
  if (js::is<js::Undefined>(env, raw) || js::is<js::Null>(env, raw)) {
    return {};
  }
  if (!js::is<js::Array>(env, raw)) {
    throw qvac_errors::StatusError(
        general_error::InvalidArgument,
        std::string("Property '") + key + "' must be an array of strings");
  }
  return readStringElements(js::Array::fromValue(raw), env, key);
}
}

EngineType JSAdapter::readEngineType(
    js::Object configurationParams, js_env_t* env) {
  const std::string explicitType =
      readOptionalString(configurationParams, env, "engineType");
  if (explicitType == "pocket")
    return EngineType::Pocket;
  if (explicitType == "chatterbox") return EngineType::Chatterbox;
  if (explicitType == "supertonic") return EngineType::Supertonic;
  if (explicitType == "cosyvoice3")
    return EngineType::Cosyvoice;
  if (explicitType == "parler")
    return EngineType::Parler;
  if (explicitType == "audio8")
    return EngineType::Audio8;
  if (explicitType == "moss")
    return EngineType::Moss;
  if (explicitType == "moss-sfx")
    return EngineType::MossSoundEffect;
  if (explicitType == "moss-speech")
    return EngineType::MossSpeech;
  if (explicitType == "qwen3-tts")
    return EngineType::Qwen3Tts;
  if (!explicitType.empty()) {
    throw qvac_errors::StatusError(
        general_error::InvalidArgument,
        "engineType must be 'chatterbox', 'supertonic', 'cosyvoice3', "
        "'parler', 'audio8', 'moss', 'moss-sfx', 'moss-speech', 'pocket' or "
        "'qwen3-tts' (got '" +
            explicitType + "')");
  }

  const std::string cosyvoiceDir =
      readOptionalString(configurationParams, env, "cosyvoiceModelDir");
  if (!cosyvoiceDir.empty())
    return EngineType::Cosyvoice;

  const std::string cosyvoiceLlm =
      readOptionalString(configurationParams, env, "cosyvoiceLlmModelPath");
  if (!cosyvoiceLlm.empty())
    return EngineType::Cosyvoice;

  const std::string supertonicPath =
      readOptionalString(configurationParams, env, "supertonicModelPath");
  if (!supertonicPath.empty()) return EngineType::Supertonic;

  const std::string parlerPath =
      readOptionalString(configurationParams, env, "parlerModelPath");
  if (!parlerPath.empty())
    return EngineType::Parler;

  const std::string audio8Path =
      readOptionalString(configurationParams, env, "audio8LmPath");
  if (!audio8Path.empty())
    return EngineType::Audio8;

  const std::string mossPath =
      readOptionalString(configurationParams, env, "mossBackbonePath");
  if (!mossPath.empty())
    return EngineType::Moss;

  const std::string mossSoundEffectPath =
      readOptionalString(configurationParams, env, "mossSoundEffectPath");
  if (!mossSoundEffectPath.empty())
    return EngineType::MossSoundEffect;

  const std::string mossSpeechPath =
      readOptionalString(configurationParams, env, "mossSpeechModelPath");
  if (!mossSpeechPath.empty())
    return EngineType::MossSpeech;

  const std::string qwen3TtsPath =
      readOptionalString(configurationParams, env, "qwen3TtsModelPath");
  if (!qwen3TtsPath.empty())
    return EngineType::Qwen3Tts;

  const std::string t3Path =
      readOptionalString(configurationParams, env, "t3ModelPath");
  if (!t3Path.empty()) return EngineType::Chatterbox;

  return EngineType::Chatterbox;
}

chatterbox::ChatterboxConfig JSAdapter::buildChatterboxConfig(
    js::Object configurationParams, js_env_t* env) {
  assertNoParlerCoreml(configurationParams, env, " is a parler-only option");
  chatterbox::ChatterboxConfig cfg;
  cfg.coreml = readCoremlOptions(configurationParams, env);
  cfg.t3ModelPath    = readOptionalString(configurationParams, env, "t3ModelPath");
  cfg.s3genModelPath = readOptionalString(configurationParams, env, "s3genModelPath");
  {
    auto lang = readOptionalString(configurationParams, env, "language");
    if (!lang.empty()) cfg.language = std::move(lang);
  }
  cfg.referenceAudio = readOptionalString(configurationParams, env, "referenceAudio");
  cfg.voiceDir       = readOptionalString(configurationParams, env, "voiceDir");
  cfg.seed                    = readOptionalInt(configurationParams, env, "seed");
  cfg.threads                 = readOptionalInt(configurationParams, env, "threads");
  cfg.nGpuLayers              = readOptionalInt(configurationParams, env, "nGpuLayers");
  cfg.nCtx                    = readOptionalInt(configurationParams, env, "nCtx");
  cfg.kvCacheType             = readOptionalString(configurationParams, env, "kvCacheType");
  cfg.outputSampleRate        = readOptionalInt(configurationParams, env, "outputSampleRate");
  cfg.speed = readOptionalFloat(configurationParams, env, "speed");
  cfg.streamChunkTokens       = readOptionalInt(configurationParams, env, "streamChunkTokens");
  cfg.streamFirstChunkTokens  = readOptionalInt(configurationParams, env, "streamFirstChunkTokens");
  cfg.streamCfmSteps          = readOptionalInt(configurationParams, env, "cfmSteps");
  cfg.cfgRate                 = readOptionalFloat(configurationParams, env, "cfgRate");
  cfg.batchCfmSteps =
      readOptionalInt(configurationParams, env, "batchCfmSteps");
  cfg.streamLeftContextTokens =
      readOptionalInt(configurationParams, env, "streamLeftContextTokens");
  cfg.nPredict = readOptionalInt(configurationParams, env, "nPredict");
  cfg.maxSentenceChars =
      readOptionalInt(configurationParams, env, "maxSentenceChars");
  cfg.crossfadeMs = readOptionalInt(configurationParams, env, "crossfadeMs");
  cfg.topK = readOptionalInt(configurationParams, env, "topK");
  cfg.topP = readOptionalFloat(configurationParams, env, "topP");
  cfg.temperature = readOptionalFloat(configurationParams, env, "temperature");
  cfg.repeatPenalty =
      readOptionalFloat(configurationParams, env, "repeatPenalty");
  cfg.exaggeration =
      readOptionalFloat(configurationParams, env, "exaggeration");
  cfg.cfgWeight = readOptionalFloat(configurationParams, env, "cfgWeight");
  cfg.minP = readOptionalFloat(configurationParams, env, "minP");
  // useGPU is tri-state on the C++ side: std::nullopt means "unspecified"
  // (let the engine pick its default); true/false are explicit user
  // intent.  ChatterboxModel::validateConfig rejects useGPU/nGpuLayers
  // conflicts, and toEngineOptions translates explicit-false into
  // n_gpu_layers=0 so CPU is actually forced.
  cfg.useGpu                  = readOptionalBool(configurationParams, env, "useGPU");
  cfg.backend = readOptionalString(configurationParams, env, "backend");
  cfg.backendsDir    = readOptionalString(configurationParams, env, "backendsDir");
  cfg.openclCacheDir = readOptionalString(configurationParams, env, "openclCacheDir");
  cfg.mecabDictPath  = readOptionalString(configurationParams, env, "mecabDictPath");
  cfg.cangjieTsvPath = readOptionalString(configurationParams, env, "cangjieTsvPath");
  // LavaSR neural enhancement: a non-empty GGUF path turns it on.
  cfg.enhancerGgufPath =
      readOptionalString(configurationParams, env, "lavasrEnhancerPath");
  // LavaSR neural denoiser (runs before the enhancer): a non-empty GGUF path
  // turns it on. The tts-cpp UL-UNAS forward is implemented in
  // qvac-fabric-speech.cpp PR #78 (activates once the pinned tts-cpp has it).
  cfg.denoiserGgufPath =
      readOptionalString(configurationParams, env, "lavasrDenoiserPath");
  cfg.enhancerCoreml.model_path = readOptionalString(
      configurationParams, env, "lavasrEnhancerCoremlModelPath");
  cfg.enhancerCoreml.compute_units = readOptionalString(
      configurationParams, env, "lavasrEnhancerCoremlComputeUnits");
  cfg.denoiserCoreml.model_path = readOptionalString(
      configurationParams, env, "lavasrDenoiserCoremlModelPath");
  cfg.denoiserCoreml.compute_units = readOptionalString(
      configurationParams, env, "lavasrDenoiserCoremlComputeUnits");
  return cfg;
}

parler::ParlerDescriptionFields
JSAdapter::readParlerDescriptionFields(js::Object obj, js_env_t* env) {
  parler::ParlerDescriptionFields desc;
  desc.description = readOptionalString(obj, env, "description");
  // voiceDescription is the documented alias; description wins when both set.
  if (desc.description.empty()) {
    desc.description = readOptionalString(obj, env, "voiceDescription");
  }
  desc.voice = readOptionalString(obj, env, "voice");
  desc.emotion = readOptionalString(obj, env, "emotion");
  desc.pitch = readOptionalString(obj, env, "pitch");
  desc.pace = readOptionalString(obj, env, "pace");
  desc.expressivity = readOptionalString(obj, env, "expressivity");
  desc.noise = readOptionalString(obj, env, "noise");
  desc.reverb = readOptionalString(obj, env, "reverb");
  desc.quality = readOptionalString(obj, env, "quality");
  return desc;
}

tts_cpp::cosyvoice::VoiceControls
JSAdapter::readVoiceControls(js::Object obj, js_env_t* env) {
  tts_cpp::cosyvoice::VoiceControls controls;
  controls.emotion = readOptionalString(obj, env, "emotion");
  controls.pace = readOptionalString(obj, env, "pace");
  controls.instruct_text = readOptionalString(obj, env, "instruct");
  return controls;
}

void JSAdapter::assertNoPerCallSupertonicControls(
    js::Object obj, js_env_t* env) {
  supertonic::detail::validateNoPerCallControls(
      readOptionalString(obj, env, "emotion"),
      readOptionalString(obj, env, "pace"));
}

void JSAdapter::assertNoPerCallCoreml(js::Object obj, js_env_t* env) {
  constexpr const char* message =
      " must be set in the constructor or reload(), not per call";
  assertNoParlerCoreml(obj, env, message);
  assertNoCoreml(obj, env, message);
}

parler::ParlerConfig
JSAdapter::buildParlerConfig(js::Object configurationParams, js_env_t* env) {
  parler::ParlerConfig cfg;
  cfg.coreml = readCoremlOptions(configurationParams, env);
  cfg.coremlDecoder =
      readOptionalStrictBool(configurationParams, env, "coremlDecoder");
  cfg.coremlStrict =
      readOptionalStrictBool(configurationParams, env, "coremlStrict");
  js_value_t* units =
      configurationParams.getProperty(env, "coremlComputeUnits");
  if (!js::is<js::Undefined>(env, units)) {
    if (!js::is<js::String>(env, units)) {
      throw qvac_errors::StatusError(
          general_error::InvalidArgument,
          "coremlComputeUnits must be a string");
    }
    cfg.coremlComputeUnits = js::String::fromValue(units).as<std::string>(env);
    if (cfg.coremlComputeUnits.empty()) {
      throw qvac_errors::StatusError(
          general_error::InvalidArgument,
          "coremlComputeUnits must not be empty");
    }
    parler::validateCoremlComputeUnits(cfg.coremlComputeUnits);
  }
  cfg.modelGgufPath =
      readOptionalString(configurationParams, env, "parlerModelPath");
  cfg.desc = readParlerDescriptionFields(configurationParams, env);
  cfg.seed = readOptionalInt(configurationParams, env, "seed");
  cfg.threads = readOptionalInt(configurationParams, env, "threads");
  cfg.temperature = readOptionalFloat(configurationParams, env, "temperature");
  cfg.topK = readOptionalInt(configurationParams, env, "topK");
  cfg.topP = readOptionalFloat(configurationParams, env, "topP");
  cfg.maxFrames = readOptionalInt(configurationParams, env, "maxFrames");
  cfg.minNewTokens = readOptionalInt(configurationParams, env, "minNewTokens");
  cfg.outputSampleRate =
      readOptionalInt(configurationParams, env, "outputSampleRate");
  cfg.normalizeNumbers =
      readOptionalBool(configurationParams, env, "normalizeNumbers");
  cfg.streamChunkTokens =
      readOptionalInt(configurationParams, env, "streamChunkTokens");
  cfg.streamFirstChunkTokens =
      readOptionalInt(configurationParams, env, "streamFirstChunkTokens");
  cfg.nGpuLayers = readOptionalInt(configurationParams, env, "nGpuLayers");
  cfg.useGpu = readOptionalBool(configurationParams, env, "useGPU");
  cfg.backend = readOptionalString(configurationParams, env, "backend");
  cfg.backendsDir = readOptionalString(configurationParams, env, "backendsDir");
  cfg.enhancerGgufPath =
      readOptionalString(configurationParams, env, "lavasrEnhancerPath");
  cfg.denoiserGgufPath =
      readOptionalString(configurationParams, env, "lavasrDenoiserPath");
  cfg.enhancerCoreml.model_path = readOptionalString(
      configurationParams, env, "lavasrEnhancerCoremlModelPath");
  cfg.enhancerCoreml.compute_units = readOptionalString(
      configurationParams, env, "lavasrEnhancerCoremlComputeUnits");
  cfg.denoiserCoreml.model_path = readOptionalString(
      configurationParams, env, "lavasrDenoiserCoremlModelPath");
  cfg.denoiserCoreml.compute_units = readOptionalString(
      configurationParams, env, "lavasrDenoiserCoremlComputeUnits");
  return cfg;
}

audio8::Audio8Model::VoiceOverride
JSAdapter::readAudio8Voice(js::Object obj, js_env_t* env) {
  audio8::Audio8Model::VoiceOverride voice;
  voice.referenceAudio = readOptionalString(obj, env, "referenceAudio");
  voice.referenceText = readOptionalString(obj, env, "referenceText");
  return voice;
}

audio8::Audio8Config
JSAdapter::buildAudio8Config(js::Object configurationParams, js_env_t* env) {
  assertNoParlerCoreml(configurationParams, env, " is a parler-only option");
  audio8::Audio8Config cfg;
  cfg.coreml = readCoremlOptions(configurationParams, env);
  cfg.lmModelPath =
      readOptionalString(configurationParams, env, "audio8LmPath");
  cfg.codecDecoderPath =
      readOptionalString(configurationParams, env, "audio8CodecDecoderPath");
  cfg.codecEncoderPath =
      readOptionalString(configurationParams, env, "audio8CodecEncoderPath");
  const auto voice = readAudio8Voice(configurationParams, env);
  cfg.referenceAudio = voice.referenceAudio;
  cfg.referenceText = voice.referenceText;
  cfg.greedy = readOptionalBool(configurationParams, env, "greedy");
  cfg.seed = readOptionalInt(configurationParams, env, "seed");
  cfg.threads = readOptionalInt(configurationParams, env, "threads");
  cfg.temperature = readOptionalFloat(configurationParams, env, "temperature");
  cfg.topK = readOptionalInt(configurationParams, env, "topK");
  cfg.topP = readOptionalFloat(configurationParams, env, "topP");
  cfg.maxFrames = readOptionalInt(configurationParams, env, "maxFrames");
  cfg.outputSampleRate =
      readOptionalInt(configurationParams, env, "outputSampleRate");
  cfg.nGpuLayers = readOptionalInt(configurationParams, env, "nGpuLayers");
  cfg.useGpu = readOptionalBool(configurationParams, env, "useGPU");
  cfg.backend = readOptionalString(configurationParams, env, "backend");
  cfg.backendsDir = readOptionalString(configurationParams, env, "backendsDir");
  return cfg;
}

moss::MossConfig
JSAdapter::buildMossConfig(js::Object configurationParams, js_env_t* env) {
  assertNoParlerCoreml(configurationParams, env, " is a parler-only option");
  // The MOSS engine's codec sidecar follows only its environment variables.
  assertNoCoreml(configurationParams, env, " is not supported by MOSS");
  moss::MossConfig cfg;
  cfg.backbonePath =
      readOptionalString(configurationParams, env, "mossBackbonePath");
  cfg.codecDecoderPath =
      readOptionalString(configurationParams, env, "mossCodecDecoderPath");
  cfg.codecEncoderPath =
      readOptionalString(configurationParams, env, "mossCodecEncoderPath");
  cfg.referenceAudio =
      readOptionalString(configurationParams, env, "referenceAudio");
  cfg.dialogueReferences =
      readOptionalStringArray(configurationParams, env, "dialogueReferences");
  cfg.language = readOptionalString(configurationParams, env, "language");
  cfg.durationTokens =
      readOptionalInt(configurationParams, env, "durationTokens");
  cfg.nCtx = readOptionalInt(configurationParams, env, "nCtx");
  cfg.maxNewTokens =
      detail::readExactInt(configurationParams, env, "maxNewTokens");
  cfg.textTemperature =
      readOptionalFiniteFloat(configurationParams, env, "textTemperature");
  cfg.textTopP = readOptionalFiniteFloat(configurationParams, env, "textTopP");
  cfg.textTopK = detail::readExactInt(configurationParams, env, "textTopK");
  cfg.audioTemperature =
      readOptionalFiniteFloat(configurationParams, env, "audioTemperature");
  cfg.audioTopP =
      readOptionalFiniteFloat(configurationParams, env, "audioTopP");
  cfg.audioTopK = detail::readExactInt(configurationParams, env, "audioTopK");
  cfg.audioRepetitionPenalty = readOptionalFiniteFloat(
      configurationParams, env, "audioRepetitionPenalty");
  cfg.seed = readOptionalInt(configurationParams, env, "seed");
  cfg.threads = readOptionalInt(configurationParams, env, "threads");
  cfg.streamChunkFrames =
      readOptionalInt(configurationParams, env, "streamChunkTokens");
  cfg.nGpuLayers = readOptionalInt(configurationParams, env, "nGpuLayers");
  cfg.useGpu = readOptionalBool(configurationParams, env, "useGPU");
  cfg.backend = readOptionalString(configurationParams, env, "backend");
  cfg.backendsDir = readOptionalString(configurationParams, env, "backendsDir");
  return cfg;
}

moss::MossSoundEffectConfig JSAdapter::buildMossSoundEffectConfig(
    js::Object configurationParams, js_env_t* env) {
  assertNoParlerCoreml(configurationParams, env, " is a parler-only option");
  moss::MossSoundEffectConfig cfg;
  cfg.coreml = readCoremlOptions(configurationParams, env);
  cfg.modelPath =
      readOptionalString(configurationParams, env, "mossSoundEffectPath");
  cfg.seed = readOptionalInt(configurationParams, env, "seed");
  cfg.threads = readOptionalInt(configurationParams, env, "threads");
  cfg.nGpuLayers = readOptionalInt(configurationParams, env, "nGpuLayers");
  cfg.useGpu = readOptionalBool(configurationParams, env, "useGPU");
  cfg.backend = readOptionalString(configurationParams, env, "backend");
  cfg.backendsDir = readOptionalString(configurationParams, env, "backendsDir");
  return cfg;
}

moss::MossSoundEffectCall
JSAdapter::readMossSoundEffectCall(js::Object job, js_env_t* env) {
  moss::MossSoundEffectCall call;
  call.seconds = readOptionalFiniteDouble(job, env, "seconds");
  call.steps = readOptionalInt(job, env, "steps");
  call.guidance = readOptionalFiniteFloat(job, env, "guidance");
  call.shift = readOptionalFiniteFloat(job, env, "shift");
  call.negativePrompt = readOptionalString(job, env, "negativePrompt");
  return call;
}

moss::MossSpeechConfig JSAdapter::buildMossSpeechConfig(
    js::Object configurationParams, js_env_t* env) {
  assertNoParlerCoreml(configurationParams, env, " is a parler-only option");
  moss::MossSpeechConfig cfg;
  cfg.coreml = readCoremlOptions(configurationParams, env);
  cfg.modelPath =
      readOptionalString(configurationParams, env, "mossSpeechModelPath");
  cfg.codecPath =
      readOptionalString(configurationParams, env, "mossSpeechCodecPath");
  cfg.seed = readOptionalInt(configurationParams, env, "seed");
  cfg.threads = readOptionalInt(configurationParams, env, "threads");
  cfg.nGpuLayers = readOptionalInt(configurationParams, env, "nGpuLayers");
  cfg.useGpu = readOptionalBool(configurationParams, env, "useGPU");
  cfg.backend = readOptionalString(configurationParams, env, "backend");
  cfg.backendsDir = readOptionalString(configurationParams, env, "backendsDir");
  return cfg;
}

moss::MossSpeechCall
JSAdapter::readMossSpeechCall(js::Object job, js_env_t* env) {
  moss::MossSpeechCall call;
  call.messages = readRequiredSpeechTurns(job, env);
  call.voice =
      readOptionalSpeechAudio(job, env, "replyVoice", "replyVoiceSampleRate");
  call.textReply = readOptionalBool(job, env, "textReply").value_or(false);
  call.greedy = readOptionalBool(job, env, "greedy").value_or(false);
  call.maxReplySeconds = readOptionalFloat(job, env, "maxReplySeconds");
  call.maxNewTokens = readOptionalInt(job, env, "maxNewTokens");
  call.temperature = readOptionalFloat(job, env, "temperature");
  call.topP = readOptionalFloat(job, env, "topP");
  call.topK = readOptionalInt(job, env, "topK");
  return call;
}

qwen3tts::Qwen3TtsVoice
JSAdapter::readQwen3TtsVoice(js::Object obj, js_env_t* env) {
  qwen3tts::Qwen3TtsVoice voice;
  voice.voice = readOptionalString(obj, env, "voice");
  voice.instruct = readOptionalString(obj, env, "instruct");
  voice.referenceAudio = readOptionalString(obj, env, "referenceAudio");
  voice.referenceText = readOptionalString(obj, env, "referenceText");
  return voice;
}

qwen3tts::Qwen3TtsConfig
JSAdapter::buildQwen3TtsConfig(js::Object configurationParams, js_env_t* env) {
  // Qwen3-TTS has its own Core ML predictor (coremlStrict) outside the shared
  // Core ML runtime the coreml* keys configure.
  if (!js::is<js::Undefined>(
          env, configurationParams.getProperty(env, "coremlDecoder"))) {
    throw qvac_errors::StatusError(
        general_error::InvalidArgument,
        "coremlDecoder is a parler-only option");
  }
  assertNoCoreml(configurationParams, env, " is not supported by Qwen3-TTS");
  qwen3tts::Qwen3TtsConfig cfg;
  cfg.modelPath =
      readOptionalString(configurationParams, env, "qwen3TtsModelPath");
  cfg.codecPath =
      readOptionalString(configurationParams, env, "qwen3TtsCodecPath");
  cfg.coremlModelPath =
      readOptionalString(configurationParams, env, "qwen3TtsCoremlModelPath");
  cfg.coremlStrict =
      readOptionalStrictBool(configurationParams, env, "coremlStrict");
  cfg.voice = readQwen3TtsVoice(configurationParams, env);
  cfg.language = readOptionalString(configurationParams, env, "language");
  cfg.interleaveText =
      readOptionalStrictBool(configurationParams, env, "interleaveText");
  cfg.maxFrames = readOptionalInt(configurationParams, env, "maxFrames");
  cfg.maxReferenceSeconds =
      readOptionalInt(configurationParams, env, "maxReferenceSeconds");
  cfg.seed = readOptionalInt(configurationParams, env, "seed");
  cfg.temperature =
      readOptionalFiniteFloat(configurationParams, env, "temperature");
  cfg.topK = readOptionalInt(configurationParams, env, "topK");
  cfg.topP = readOptionalFiniteFloat(configurationParams, env, "topP");
  cfg.repeatPenalty =
      readOptionalFiniteFloat(configurationParams, env, "repeatPenalty");
  cfg.threads = readOptionalInt(configurationParams, env, "threads");
  cfg.nCtx = readOptionalInt(configurationParams, env, "nCtx");
  cfg.outputSampleRate =
      readOptionalInt(configurationParams, env, "outputSampleRate");
  cfg.nGpuLayers = readOptionalInt(configurationParams, env, "nGpuLayers");
  cfg.useGpu = readOptionalBool(configurationParams, env, "useGPU");
  cfg.backend = readOptionalString(configurationParams, env, "backend");
  cfg.backendsDir = readOptionalString(configurationParams, env, "backendsDir");
  return cfg;
}

supertonic::SupertonicConfig JSAdapter::buildSupertonicConfig(
    js::Object configurationParams, js_env_t* env) {
  assertNoParlerCoreml(configurationParams, env, " is a parler-only option");
  supertonic::SupertonicConfig cfg;
  cfg.coreml = readCoremlOptions(configurationParams, env);
  cfg.modelGgufPath = readOptionalString(configurationParams, env, "supertonicModelPath");
  cfg.voice         = readOptionalString(configurationParams, env, "voice");
  cfg.voiceJsonPath =
      readOptionalString(configurationParams, env, "voiceJsonPath");
  cfg.voiceStyleTtl =
      detail::readOptionArray<float>(configurationParams, env, "voiceStyleTtl");
  cfg.voiceStyleDp =
      detail::readOptionArray<float>(configurationParams, env, "voiceStyleDp");
  cfg.precision = readOptionalString(configurationParams, env, "precision");
  cfg.f16Attn = detail::readExactInt(configurationParams, env, "f16Attn");
  cfg.f16Weights = detail::readExactInt(configurationParams, env, "f16Weights");
  cfg.f16WeightsDenyList =
      readOptionalStringArray(configurationParams, env, "f16WeightsDenyList");
  cfg.kvAttnType = detail::readExactInt(configurationParams, env, "kvAttnType");
  cfg.vulkanEnvOverrides =
      detail::readStringMap(configurationParams, env, "vulkanEnvOverrides");
  {
    auto lang = readOptionalString(configurationParams, env, "language");
    if (!lang.empty()) cfg.language = std::move(lang);
  }
  cfg.steps             = readOptionalInt(configurationParams, env, "steps");
  cfg.speed             = readOptionalFloat(configurationParams, env, "speed");
  cfg.pace = readOptionalString(configurationParams, env, "pace");
  cfg.seed              = readOptionalInt(configurationParams, env, "seed");
  cfg.threads           = readOptionalInt(configurationParams, env, "threads");
  cfg.nGpuLayers        = readOptionalInt(configurationParams, env, "nGpuLayers");
  cfg.outputSampleRate  = readOptionalInt(configurationParams, env, "outputSampleRate");
  cfg.useGpu            = readOptionalBool(configurationParams, env, "useGPU");
  cfg.noiseNpyPath      = readOptionalString(configurationParams, env, "noiseNpyPath");
  cfg.backend = readOptionalString(configurationParams, env, "backend");
  cfg.backendsDir       = readOptionalString(configurationParams, env, "backendsDir");
  cfg.openclCacheDir    = readOptionalString(configurationParams, env, "openclCacheDir");
  cfg.vulkanCacheDir =
      readOptionalString(configurationParams, env, "vulkanCacheDir");
  cfg.vulkanDevice = readOptionalInt(configurationParams, env, "vulkanDevice");
  cfg.prewarmText = readOptionalString(configurationParams, env, "prewarmText");
  cfg.streamChunkTokens =
      readOptionalInt(configurationParams, env, "streamChunkTokens");
  cfg.streamFirstChunkTokens =
      readOptionalInt(configurationParams, env, "streamFirstChunkTokens");
  cfg.streamChunkTolerancePct =
      readOptionalInt(configurationParams, env, "streamChunkTolerancePct");
  cfg.streamMinChunkTokens =
      readOptionalInt(configurationParams, env, "streamMinChunkTokens");
  // LavaSR neural enhancement: a non-empty GGUF path turns it on.
  cfg.enhancerGgufPath =
      readOptionalString(configurationParams, env, "lavasrEnhancerPath");
  // LavaSR neural denoiser (runs before the enhancer): a non-empty GGUF path
  // turns it on. The tts-cpp UL-UNAS forward is implemented in
  // qvac-fabric-speech.cpp PR #78 (activates once the pinned tts-cpp has it).
  cfg.denoiserGgufPath =
      readOptionalString(configurationParams, env, "lavasrDenoiserPath");
  cfg.enhancerCoreml.model_path = readOptionalString(
      configurationParams, env, "lavasrEnhancerCoremlModelPath");
  cfg.enhancerCoreml.compute_units = readOptionalString(
      configurationParams, env, "lavasrEnhancerCoremlComputeUnits");
  cfg.denoiserCoreml.model_path = readOptionalString(
      configurationParams, env, "lavasrDenoiserCoremlModelPath");
  cfg.denoiserCoreml.compute_units = readOptionalString(
      configurationParams, env, "lavasrDenoiserCoremlComputeUnits");
  return cfg;
}

cosyvoice::CosyvoiceConfig
JSAdapter::buildCosyvoiceConfig(js::Object configurationParams, js_env_t* env) {
  assertNoParlerCoreml(configurationParams, env, " is a parler-only option");
  cosyvoice::CosyvoiceConfig cfg;
  cfg.coreml = readCoremlOptions(configurationParams, env);
  cfg.greedy = readOptionalBool(configurationParams, env, "greedy");
  cfg.forceSpeechTokens = detail::readOptionArray<int>(
      configurationParams, env, "forceSpeechTokens");
  cfg.modelDir =
      readOptionalString(configurationParams, env, "cosyvoiceModelDir");
  cfg.llmModelPath =
      readOptionalString(configurationParams, env, "cosyvoiceLlmModelPath");
  cfg.flowModelPath =
      readOptionalString(configurationParams, env, "cosyvoiceFlowModelPath");
  cfg.hiftModelPath =
      readOptionalString(configurationParams, env, "cosyvoiceHiftModelPath");
  cfg.s3tokModelPath =
      readOptionalString(configurationParams, env, "cosyvoiceS3tokModelPath");
  cfg.campplusModelPath = readOptionalString(
      configurationParams, env, "cosyvoiceCampplusModelPath");
  cfg.vocabPath =
      readOptionalString(configurationParams, env, "cosyvoiceVocabPath");
  cfg.mergesPath =
      readOptionalString(configurationParams, env, "cosyvoiceMergesPath");
  cfg.voiceModelPath =
      readOptionalString(configurationParams, env, "cosyvoiceVoiceModelPath");
  cfg.referenceAudio =
      readOptionalString(configurationParams, env, "referenceAudio");
  cfg.promptText = readOptionalString(configurationParams, env, "promptText");
  cfg.voice = readOptionalString(configurationParams, env, "voice");
  cfg.instruct = readOptionalString(configurationParams, env, "instruct");
  cfg.emotion = readOptionalString(configurationParams, env, "emotion");
  cfg.pace = readOptionalString(configurationParams, env, "pace");
  {
    auto lang = readOptionalString(configurationParams, env, "language");
    if (!lang.empty())
      cfg.language = std::move(lang);
  }
  cfg.seed = readOptionalInt(configurationParams, env, "seed");
  cfg.threads = readOptionalInt(configurationParams, env, "threads");
  cfg.nGpuLayers = readOptionalInt(configurationParams, env, "nGpuLayers");
  cfg.useGpu = readOptionalBool(configurationParams, env, "useGPU");
  cfg.vulkanDevice = readOptionalInt(configurationParams, env, "vulkanDevice");
  cfg.flowCutPrompt =
      readOptionalBool(configurationParams, env, "flowCutPrompt");
  cfg.outputSampleRate =
      readOptionalInt(configurationParams, env, "outputSampleRate");
  cfg.cfmSteps = readOptionalInt(configurationParams, env, "cfmSteps");
  cfg.streamChunkTokens =
      readOptionalInt(configurationParams, env, "streamChunkTokens");
  cfg.streamFirstChunkTokens =
      readOptionalInt(configurationParams, env, "streamFirstChunkTokens");
  cfg.streamLeftContextTokens =
      readOptionalInt(configurationParams, env, "streamLeftContextTokens");
  cfg.backend = readOptionalString(configurationParams, env, "backend");
  cfg.backendsDir = readOptionalString(configurationParams, env, "backendsDir");
  cfg.openclCacheDir =
      readOptionalString(configurationParams, env, "openclCacheDir");
  cfg.enhancerGgufPath =
      readOptionalString(configurationParams, env, "lavasrEnhancerPath");
  cfg.denoiserGgufPath =
      readOptionalString(configurationParams, env, "lavasrDenoiserPath");
  cfg.enhancerCoreml.model_path = readOptionalString(
      configurationParams, env, "lavasrEnhancerCoremlModelPath");
  cfg.enhancerCoreml.compute_units = readOptionalString(
      configurationParams, env, "lavasrEnhancerCoremlComputeUnits");
  cfg.denoiserCoreml.model_path = readOptionalString(
      configurationParams, env, "lavasrDenoiserCoremlModelPath");
  cfg.denoiserCoreml.compute_units = readOptionalString(
      configurationParams, env, "lavasrDenoiserCoremlComputeUnits");
  return cfg;
}

pocket::PocketConfig
JSAdapter::buildPocketConfig(js::Object params, js_env_t* env) {
  assertNoParlerCoreml(params, env, " is a parler-only option");
  assertNoCoreml(params, env, " is not supported by Pocket");
  pocket::PocketConfig cfg;
  auto& o = cfg.options;
  o.flow_lm_path = readOptionalString(params, env, "pocketFlowModelPath");
  o.mimi_path = readOptionalString(params, env, "pocketMimiModelPath");
  o.frontend_path = readOptionalString(params, env, "pocketFrontendPath");
  o.voice_path = readOptionalString(params, env, "pocketVoicePath");
  o.reference_audio_path = readOptionalString(params, env, "referenceAudio");
  // Validate before narrowing JS doubles to C++ integers/floats. Numeric
  // strings and fractional/out-of-range integers are deliberately not coerced.
  const auto number = [&](const char* key,
                          double fallback,
                          double min,
                          double max,
                          bool integer = true) {
    auto* value = params.getProperty(env, key);
    if (js::is<js::Undefined>(env, value))
      return fallback;
    if (!js::is<js::Number>(env, value))
      throw qvac_errors::StatusError(
          general_error::InvalidArgument,
          std::string(key) + " must be a number");
    const double n = js::Number::fromValue(value).as<double>(env);
    if (!std::isfinite(n) || n < min || n > max ||
        (integer && std::floor(n) != n))
      throw qvac_errors::StatusError(
          general_error::InvalidArgument, std::string("invalid Pocket ") + key);
    return n;
  };
  o.n_threads = number("threads", o.n_threads, 1, 1024);
  o.context = number("nCtx", o.context, 1, 8192);
  o.max_tokens = number("maxTokens", o.max_tokens, 1, 1024);
  o.steps = number("steps", o.steps, 1, 64);
  o.frames_after_eos = number("framesAfterEos", o.frames_after_eos, -1, 100);
  o.seed = number("seed", o.seed, 0, 4294967295.0);
  o.output_sample_rate =
      number("outputSampleRate", o.output_sample_rate, 8000, 192000);
  o.temperature = number("temperature", o.temperature, 0, 10, false);
  o.noise_clamp = number("noiseClamp", o.noise_clamp, 0, 3.402823466e38, false);
  o.eos_threshold = number(
      "eosThreshold", o.eos_threshold, -3.402823466e38, 3.402823466e38, false);
  const auto language = readOptionalString(params, env, "language");
  if (!language.empty() && language != "en")
    throw qvac_errors::StatusError(
        general_error::InvalidArgument,
        "Pocket currently supports English only");
  const auto layers = detail::readExactInt(params, env, "nGpuLayers");
  const auto useGpu = readOptionalBool(params, env, "useGPU");
  if (layers && useGpu && (*useGpu != (*layers != 0))) {
    throw qvac_errors::StatusError(
        general_error::InvalidArgument,
        "Pocket useGPU conflicts with nGpuLayers");
  }
  o.use_gpu = layers ? *layers != 0 : useGpu.value_or(false);
  o.backend = readOptionalString(params, env, "backend");
  o.backends_dir = readOptionalString(params, env, "backendsDir");
  return cfg;
}
}
