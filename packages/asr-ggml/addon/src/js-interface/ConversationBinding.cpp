#include "ConversationBinding.hpp"

#include <atomic>
#include <cmath>
#include <cstdint>
#include <filesystem>
#include <limits>
#include <optional>
#include <span>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_set>
#include <utility>

#include <conversation/adapters.h>
#include <ggml-backend.h>
#include <inference-addon-cpp/JsUtils.hpp>
#include <qvac-fabric.h>

#include "model-interface/LiveConversation.hpp"

namespace qvac::asrggml {
namespace {

namespace js = qvac_lib_inference_addon_cpp::js;
namespace conversation = qvac::conversation;
namespace fs = std::filesystem;

constexpr int MAXIMUM_REPLY_SECONDS = 120;
constexpr int DEFAULT_GPU_LAYERS = 999;
// Fabric's tool registry limits (conversation/src/tool_registry.cpp): 16
// tools, 64-character names, 32 KiB of names, descriptions and schemas
// together, and 24 KiB per result. A definition past them would otherwise
// fail during startup, after the recognizer has loaded.
constexpr size_t MAXIMUM_TOOLS = 16;
constexpr size_t MAXIMUM_TOOL_NAME_LENGTH = 64;
constexpr size_t MAXIMUM_TOOL_DEFINITION_BYTES = 32 * 1024;
constexpr size_t MAXIMUM_TOOL_RESULT_BYTES = 24 * 1024;
// Fabric's language model limits (conversation/src/adapters_llm.cpp).
constexpr int MINIMUM_CONTEXT_TOKENS = 128;
constexpr double MAXIMUM_REPEAT_PENALTY = 2.0;
// Fabric's capture limits (conversation/app/turn_detector.cpp).
constexpr int MAXIMUM_PLAYBACK_BARGE_IN_MS = 5000;
std::atomic_flag g_recordedTurnActive;
constexpr js_type_tag_t LIVE_CONVERSATION_TAG{
    0xdb29dd19bac046c5, 0x8f2e2d9f8c080c49};

struct TurnRequest {
  conversation::Audio audio;
  ConversationModels models;
};

struct RecordedTurn {
  conversation::TurnResult result;
  conversation::Audio audio{{}, 0};
};

class RecordedTurnSlot {
public:
  RecordedTurnSlot() {
    if (g_recordedTurnActive.test_and_set()) {
      throw std::runtime_error(
          "A recorded conversation turn is already running");
    }
  }
  ~RecordedTurnSlot() { g_recordedTurnActive.clear(); }
  RecordedTurnSlot(const RecordedTurnSlot&) = delete;
  auto operator=(const RecordedTurnSlot&) -> RecordedTurnSlot& = delete;
};

class LiveConversationHandle {
public:
  explicit LiveConversationHandle(js_env_t* env) : env_(env) {
    JS(js_add_teardown_callback(env_, onEnvTeardown, this));
  }

  ~LiveConversationHandle() {
    session.stop();
    if (hookRegistered_)
      js_remove_teardown_callback(env_, onEnvTeardown, this);
  }

  LiveConversation session;

private:
  static void onEnvTeardown(void* data) {
    auto& handle = *static_cast<LiveConversationHandle*>(data);
    handle.hookRegistered_ = false;
    handle.session.stop();
  }

  js_env_t* env_;
  bool hookRegistered_ = true;
};

[[noreturn]] void invalidTurnRequest(const std::string& message) {
  throw qvac_errors::StatusError(
      qvac_errors::general_error::InvalidArgument, message.c_str());
}

auto resolveRecordingPath(const std::string& output) -> fs::path {
  std::error_code error;
  const auto path = fs::absolute(
      fs::path(std::u8string(output.begin(), output.end())), error);
  if (error)
    invalidTurnRequest("Could not resolve conversation recording path");
  const auto resolved = fs::weakly_canonical(path, error);
  if (error)
    invalidTurnRequest("Could not resolve conversation recording path");
  return resolved;
}

void validateRecordingPaths(
    const std::string& capture, const std::string& reply) {
  if (capture.find('\0') != std::string::npos ||
      reply.find('\0') != std::string::npos) {
    invalidTurnRequest("Conversation recording requires valid output paths");
  }
  if (capture.empty() || reply.empty())
    return;

  const auto capturePath = resolveRecordingPath(capture);
  const auto replyPath = resolveRecordingPath(reply);
  if (capturePath == replyPath)
    invalidTurnRequest("Conversation recording requires distinct output paths");

  std::error_code error;
  const auto captureExists = fs::exists(capturePath, error);
  if (error)
    invalidTurnRequest("Could not inspect conversation capture path");
  const auto replyExists = fs::exists(replyPath, error);
  if (error)
    invalidTurnRequest("Could not inspect conversation reply path");
  if (!captureExists || !replyExists)
    return;

  if (fs::equivalent(capturePath, replyPath, error))
    invalidTurnRequest("Conversation recording requires distinct output paths");
  if (error)
    invalidTurnRequest("Could not compare conversation recording paths");
}

auto readModelPath(js_env_t* env, js::Object& options, const char* name)
    -> std::string {
  auto path = options.getPropertyAs<js::String, std::string>(env, name);
  if (path.empty() || path.find('\0') != std::string::npos) {
    invalidTurnRequest(std::string(name) + " must be a valid path");
  }
  return path;
}

auto readAudio(js_env_t* env, js::Object& options) -> conversation::Audio {
  auto pcm = options.getProperty<js::TypedArray<float>>(env, "pcm");
  void* data = nullptr;
  size_t count = 0;
  js_value_t* backing = nullptr;
  JS(js_get_typedarray_info(
      env, pcm, nullptr, &data, &count, &backing, nullptr));
  bool shared = false;
  JS(js_is_sharedarraybuffer(env, backing, &shared));
  if (shared) {
    invalidTurnRequest("PCM cannot use a SharedArrayBuffer");
  }
  const auto limit = static_cast<size_t>(
      conversation::PipelineConfig{}.max_utterance_seconds *
      conversation::input_sample_rate);
  if (count == 0 || count > limit) {
    invalidTurnRequest("PCM length is outside the utterance limit");
  }
  const std::span samples{static_cast<const float*>(data), count};
  conversation::Audio audio{
      {samples.begin(), samples.end()}, conversation::input_sample_rate};
  for (float sample : audio.samples) {
    if (!std::isfinite(sample)) {
      invalidTurnRequest("PCM must contain finite samples");
    }
  }
  return audio;
}

auto readOptions(js_env_t* env, js_callback_info_t* info) -> js::Object {
  auto args = js::getArguments(env, info);
  if (args.size() != 1 || !js::is<js::Object>(env, args.front())) {
    invalidTurnRequest("Expected one conversation options object");
  }

  return js::Object::fromValue(args.front());
}

auto readOptionalString(js_env_t* env, js::Object& options, const char* name)
    -> std::optional<std::string> {
  auto value =
      options.getOptionalPropertyAs<js::String, std::string>(env, name);
  if (value && value->find('\0') != std::string::npos) {
    invalidTurnRequest(std::string(name) + " must not contain NUL");
  }
  return value;
}

auto readOptionalNumber(
    js_env_t* env, js::Object& options, const char* name, double minimum,
    double maximum) -> std::optional<double> {
  const auto value =
      options.getOptionalPropertyAs<js::Number, double>(env, name);
  if (value &&
      (!std::isfinite(*value) || *value < minimum || *value > maximum)) {
    invalidTurnRequest(std::string(name) + " is out of range");
  }
  return value;
}

// A float strictly between 0 and 1, as Fabric's probability thresholds. The
// check uses the float Fabric receives: 0.99999999 rounds to 1.
auto readOptionalFraction(js_env_t* env, js::Object& options, const char* name)
    -> std::optional<float> {
  const auto value = readOptionalNumber(env, options, name, 0, 1);
  if (!value)
    return std::nullopt;
  const auto fraction = static_cast<float>(*value);
  if (fraction <= 0 || fraction >= 1) {
    invalidTurnRequest(std::string(name) + " is out of range");
  }
  return fraction;
}

auto readOptionalInteger(
    js_env_t* env, js::Object& options, const char* name, int minimum,
    int maximum) -> std::optional<int> {
  const auto value = readOptionalNumber(env, options, name, minimum, maximum);
  if (!value)
    return std::nullopt;
  if (std::floor(*value) != *value) {
    invalidTurnRequest(std::string(name) + " must be an integer");
  }
  return static_cast<int>(*value);
}

// Fabric checks these on the effective values, defaults included, when it
// creates the language model: after the recognizer has loaded.
void validateTokenBudget(const conversation::LanguageModelConfig& llm) {
  const auto context = std::to_string(llm.context_tokens);
  if (llm.max_tokens >= llm.context_tokens) {
    invalidTurnRequest(
        "llmMaxTokens must be less than llmContextTokens (" + context + ")");
  }
  const auto reserved = static_cast<std::int64_t>(llm.reasoning_tokens) +
                        conversation::reasoning_context_reserve;
  if (llm.reasoning && llm.max_tokens + reserved >= llm.context_tokens) {
    invalidTurnRequest(
        "With llmReasoning, llmMaxTokens plus " + std::to_string(reserved) +
        " reasoning tokens must be less than llmContextTokens (" + context +
        ")");
  }
}

void readLanguageModelSettings(
    js_env_t* env, js::Object& options,
    conversation::LanguageModelConfig& llm) {
  constexpr int maximumTokens = 1 << 20;
  if (auto value = readOptionalNumber(env, options, "llmTemperature", 0, 2))
    llm.temperature = static_cast<float>(*value);
  if (auto value = readOptionalNumber(env, options, "llmTopP", 0, 1)) {
    llm.top_p = static_cast<float>(*value);
    if (llm.top_p <= 0)
      invalidTurnRequest("llmTopP is out of range");
  }
  if (auto value = readOptionalInteger(env, options, "llmTopK", 1, 1000))
    llm.top_k = *value;
  if (auto value = readOptionalNumber(
          env, options, "llmRepeatPenalty", 1, MAXIMUM_REPEAT_PENALTY))
    llm.repeat_penalty = static_cast<float>(*value);
  if (auto value =
          readOptionalInteger(env, options, "llmMaxTokens", 1, maximumTokens))
    llm.max_tokens = *value;
  if (auto value = readOptionalInteger(
          env,
          options,
          "llmContextTokens",
          MINIMUM_CONTEXT_TOKENS,
          maximumTokens))
    llm.context_tokens = *value;
  if (auto value = readOptionalInteger(
          env, options, "llmSeed", 0, std::numeric_limits<int>::max()))
    llm.seed = static_cast<uint32_t>(*value);
  if (auto value =
          options.getOptionalPropertyAs<js::Boolean, bool>(env, "llmReasoning"))
    llm.reasoning = *value;
  validateTokenBudget(llm);
}

auto readLlmGpuLayers(js_env_t* env, js::Object& options, int defaultLayers)
    -> int {
  const auto value =
      options.getOptionalPropertyAs<js::Number, double>(env, "llmGpuLayers");
  if (!value)
    return defaultLayers;
  if (!std::isfinite(*value) || std::floor(*value) != *value || *value < 0 ||
      *value > std::numeric_limits<int>::max()) {
    invalidTurnRequest("llmGpuLayers must be a non-negative integer");
  }
  return static_cast<int>(*value);
}

auto readModels(js_env_t* env, js::Object& options) -> ConversationModels {
  ConversationModels models;
  models.useGpu =
      options.getOptionalPropertyAs<js::Boolean, bool>(env, "useGpu")
          .value_or(false);
  models.asr.model_path = readModelPath(env, options, "asrModelPath");
  models.asr.backend = "cpu";
  models.llm.model_path = readModelPath(env, options, "llmModelPath");
  models.llm.gpu_layers = readLlmGpuLayers(
      env, options, models.useGpu ? DEFAULT_GPU_LAYERS : models.llm.gpu_layers);
  if (models.useGpu && models.llm.gpu_layers == 0) {
    invalidTurnRequest("useGpu requires a positive llmGpuLayers value");
  }
  models.tts.model_path = readModelPath(env, options, "ttsModelPath");
  models.tts.backend = "cpu";
  models.tts.pace =
      options.getOptionalPropertyAs<js::String, std::string>(env, "ttsPace")
          .value_or("");
  if (auto language = readOptionalString(env, options, "asrLanguage"))
    models.asr.language = *language;
  if (auto language = readOptionalString(env, options, "ttsLanguage"))
    models.tts.language = *language;
  if (auto voice = readOptionalString(env, options, "ttsVoice"))
    models.tts.voice = *voice;
  readLanguageModelSettings(env, options, models.llm);
  models.systemPrompt =
      readOptionalString(env, options, "systemPrompt").value_or("");
  return models;
}

auto validToolName(std::string_view name) -> bool {
  constexpr std::string_view allowed =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
  return name.size() <= MAXIMUM_TOOL_NAME_LENGTH &&
         name.find_first_not_of(allowed) == std::string_view::npos;
}

auto readTools(js_env_t* env, js::Object& options)
    -> std::vector<ConversationToolSpec> {
  auto list = options.getOptionalProperty<js::Array>(env, "tools");
  if (!list)
    return {};
  // Check the length before copying the elements out of the array.
  if (list->size(env) > MAXIMUM_TOOLS) {
    invalidTurnRequest("A conversation accepts at most 16 tools");
  }
  const auto values = list->as<std::vector<js_value_t*>>(env);
  std::vector<ConversationToolSpec> tools;
  tools.reserve(values.size());
  std::unordered_set<std::string> names;
  size_t definitionBytes = 0;
  for (auto* value : values) {
    if (!js::is<js::Object>(env, value)) {
      invalidTurnRequest("Each conversation tool must be an object");
    }
    auto tool = js::Object::fromValue(value);
    ConversationToolSpec spec;
    spec.name = readOptionalString(env, tool, "name").value_or("");
    if (spec.name.empty()) {
      invalidTurnRequest("Each conversation tool needs a name");
    }
    if (!validToolName(spec.name)) {
      invalidTurnRequest(
          "A conversation tool name uses at most 64 letters, digits, _ or -");
    }
    if (!names.insert(spec.name).second) {
      invalidTurnRequest("Conversation tool names must be unique");
    }
    spec.description =
        readOptionalString(env, tool, "description").value_or("");
    spec.parametersJson = readOptionalString(env, tool, "parameters")
                              .value_or(R"({"type":"object","properties":{}})");
    definitionBytes +=
        spec.name.size() + spec.description.size() + spec.parametersJson.size();
    if (definitionBytes > MAXIMUM_TOOL_DEFINITION_BYTES) {
      invalidTurnRequest(
          "Conversation tool names, descriptions and parameters are limited "
          "to 32 KiB together");
    }
    spec.readOnly =
        tool.getOptionalPropertyAs<js::Boolean, bool>(env, "readOnly")
            .value_or(false);
    tools.push_back(std::move(spec));
  }
  return tools;
}

auto readAmphionLive(js_env_t* env, js::Object& options)
    -> conversation::AmphionLiveConfig {
  conversation::AmphionLiveConfig config;
  auto encoder =
      readOptionalString(env, options, "amphionLiveEncoderModelPath");
  auto yield = readOptionalString(env, options, "amphionLiveYieldModelPath");
  if (encoder.has_value() != yield.has_value() ||
      (encoder && (encoder->empty() || yield->empty()))) {
    invalidTurnRequest(
        "AmphionLive needs both amphionLiveEncoderModelPath and "
        "amphionLiveYieldModelPath");
  }
  // Validate the tuning options even without the models, so a bad value is
  // reported instead of ignored.
  auto backend = readOptionalString(env, options, "amphionLiveBackend");
  auto threshold =
      readOptionalFraction(env, options, "amphionLiveYieldThreshold");
  if (!encoder)
    return config;
  config.encoder_path = *encoder;
  config.yield_path = *yield;
  if (backend)
    config.backend = *backend;
  if (threshold)
    config.threshold = *threshold;
  return config;
}

auto readDevice(js_env_t* env, js::Object& options, const char* name) -> int {
  auto value = options.getOptionalPropertyAs<js::Number, double>(env, name);
  if (!value)
    return -1;
  if (!std::isfinite(*value) || std::floor(*value) != *value || *value < -1 ||
      *value > std::numeric_limits<int>::max()) {
    invalidTurnRequest(std::string(name) + " must be a device index");
  }
  return static_cast<int>(*value);
}

auto liveConversationFromValue(js_env_t* env, js_value_t* value)
    -> LiveConversation& {
  bool tagged = false;
  JS(js_check_type_tag(env, value, &LIVE_CONVERSATION_TAG, &tagged));
  if (!tagged)
    invalidTurnRequest("Expected a live conversation handle");
  void* native = nullptr;
  JS(js_unwrap(env, value, &native));
  return static_cast<LiveConversationHandle*>(native)->session;
}

auto unwrapLiveConversation(js_env_t* env, js_callback_info_t* info)
    -> LiveConversation& {
  return liveConversationFromValue(env, readOptions(env, info));
}

auto appendAudio(
    conversation::Audio& output, const float* data, size_t count,
    int sampleRate) -> bool {
  if (sampleRate <= 0 ||
      (output.sample_rate != 0 && output.sample_rate != sampleRate)) {
    return false;
  }
  const auto limit = static_cast<size_t>(sampleRate) * MAXIMUM_REPLY_SECONDS;
  if (count > limit - output.samples.size()) {
    return false;
  }
  output.sample_rate = sampleRate;
  if (count != 0) {
    output.samples.insert(output.samples.end(), data, data + count);
  }
  return true;
}

auto getConversationGpuDevice() -> ggml_backend_dev_t {
  const auto discrete = ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_GPU);
  return discrete ? discrete
                  : ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_IGPU);
}

} // namespace

auto prepareConversationModels(ConversationModels models)
    -> ConversationModels {
  qvac_fabric_load_backends();
  const bool offloadLlm = models.llm.gpu_layers > 0;
#ifdef _WIN32
  // Zero GPU layers still allows llama to schedule Vulkan operations.
  const auto vulkan = ggml_backend_reg_by_name("Vulkan");
  if (!offloadLlm && vulkan && ggml_backend_reg_dev_count(vulkan) != 0) {
    throw std::runtime_error(
        "The Windows conversation prototype requires Fabric without Vulkan. "
        "Set QVAC_FABRIC_BACKENDS_DIR to a CPU-only backend directory before "
        "starting Bare.");
  }
#endif
  if (offloadLlm) {
    const auto gpu = getConversationGpuDevice();
    if (!gpu)
      throw std::runtime_error(
          "Conversation GPU offload requires a Fabric GPU backend");
    if (models.useGpu) {
      models.asr.backend = ggml_backend_dev_name(gpu);
      models.asr.gpu_layers = DEFAULT_GPU_LAYERS;
      models.tts.backend = models.asr.backend;
      models.tts.gpu_layers = DEFAULT_GPU_LAYERS;
    }
  }
  if (!ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_CPU)) {
    throw std::runtime_error("Fabric did not register a CPU backend");
  }
  // The pinned adapters treat an empty path as permission to scan the
  // executable and working directories. Use the directory selected by the
  // shared runtime.
  const std::string backendsDir = qvac_fabric_backends_dir();
#ifdef _WIN32
  if (backendsDir.empty()) {
    throw std::runtime_error("Fabric could not resolve its backend directory");
  }
#endif
  models.asr.backends_dir = backendsDir;
  models.llm.backends_dir = backendsDir;
  models.tts.backends_dir = backendsDir;
  return models;
}

namespace {
auto runRecordedTurn(const TurnRequest& request) -> RecordedTurn {
  const auto models = prepareConversationModels(request.models);
  auto recognizer = conversation::make_recognizer(models.asr);
  auto model = conversation::make_language_model(models.llm);
  auto synthesizer = conversation::make_synthesizer(models.tts);
  conversation::PipelineConfig config;
  if (!models.systemPrompt.empty())
    config.system_prompt = models.systemPrompt;
  conversation::Pipeline pipeline(*recognizer, *model, *synthesizer, config);
  conversation::Cancellation cancellation;
  RecordedTurn output;
  bool audioRejected = false;
  conversation::TurnCallbacks callbacks;
  callbacks.on_audio = [&](const float* data, size_t count, int rate) {
    audioRejected = !appendAudio(output.audio, data, count, rate);
    return !audioRejected;
  };
  output.result = pipeline.run_audio(request.audio, cancellation, callbacks);
  if (audioRejected) {
    throw std::runtime_error(
        "Conversation reply exceeded the PCM buffer limits");
  }
  if (output.result.speech_failed) {
    throw std::runtime_error(output.result.speech_error);
  }
  return output;
}

auto marshalTurn(js_env_t* env, const RecordedTurn& output) -> js_value_t* {
  auto result = js::Object::create(env);
  result.setProperty(
      env, "transcript", js::String::create(env, output.result.transcript));
  result.setProperty(
      env, "reply", js::String::create(env, output.result.reply));
  result.setProperty(
      env, "sampleRate", js::Number::create(env, output.audio.sample_rate));
  result.setProperty(
      env,
      "outputLimited",
      js::Boolean::create(env, output.result.output_limited));
  if (output.audio.samples.empty()) {
    js_value_t* buffer = nullptr;
    js_value_t* pcm = nullptr;
    JS(js_create_arraybuffer(env, 0, nullptr, &buffer));
    JS(js_create_typedarray(env, js_float32array, 0, buffer, 0, &pcm));
    result.setProperty(env, "pcm", pcm);
  } else {
    std::span<const float> samples{output.audio.samples};
    result.setProperty(env, "pcm", js::TypedArray<float>::create(env, samples));
  }
  return result;
}

} // namespace

auto runConversationTurn(js_env_t* env, js_callback_info_t* info)
    -> js_value_t* try {
  auto options = readOptions(env, info);
  TurnRequest request{readAudio(env, options), readModels(env, options)};
  auto slot = std::make_shared<RecordedTurnSlot>();
  return js::JsAsyncTask::run(
      env,
      [request = std::move(request), slot = std::move(slot)] {
        return runRecordedTurn(request);
      },
      marshalTurn);
}
JSCATCH

auto openLiveConversation(js_env_t* env, js_callback_info_t* info)
    -> js_value_t* try {
  auto options = readOptions(env, info);
  LiveConversationOptions config;
  config.models = readModels(env, options);
  config.speechVadModelPath =
      options
          .getOptionalPropertyAs<js::String, std::string>(
              env, "speechVadModelPath")
          .value_or("");
  config.captureDevice = readDevice(env, options, "captureDevice");
  config.playbackDevice = readDevice(env, options, "playbackDevice");
  config.captureOutputPath =
      options
          .getOptionalPropertyAs<js::String, std::string>(
              env, "captureOutputPath")
          .value_or("");
  config.replyOutputPath = options
                               .getOptionalPropertyAs<js::String, std::string>(
                                   env, "replyOutputPath")
                               .value_or("");
  config.emitInputLevel =
      options.getOptionalPropertyAs<js::Boolean, bool>(env, "emitInputLevel")
          .value_or(false);
  config.tools = readTools(env, options);
  config.amphionLive = readAmphionLive(env, options);
  constexpr int maximumMilliseconds = 60000;
  if (auto value = readOptionalInteger(
          env, options, "playbackBargeInMs", 0, MAXIMUM_PLAYBACK_BARGE_IN_MS))
    config.playbackBargeInMs = *value;
  if (auto value = readOptionalInteger(
          env, options, "interruptionSpeechMs", 1, maximumMilliseconds))
    config.interruptionSpeechMs = *value;
  if (auto value = readOptionalFraction(env, options, "speechVadThreshold"))
    config.speechVadThreshold = *value;
  validateRecordingPaths(config.captureOutputPath, config.replyOutputPath);
#ifdef QVAC_ASR_CONVERSATION_TEST_HOOKS
  config.delayModelLoad =
      options
          .getOptionalPropertyAs<js::Boolean, bool>(env, "testDelayModelLoad")
          .value_or(false);
  config.waitForStop =
      options.getOptionalPropertyAs<js::Boolean, bool>(env, "testWaitForStop")
          .value_or(false);
  config.overflowEvents =
      options
          .getOptionalPropertyAs<js::Boolean, bool>(env, "testOverflowEvents")
          .value_or(false);
  config.toolCall =
      options.getOptionalPropertyAs<js::Boolean, bool>(env, "testToolCall")
          .value_or(false);
#endif
  const auto handle = js::Object::create(env);
  JS(js_add_type_tag(env, handle, &LIVE_CONVERSATION_TAG));
  auto session = std::make_unique<LiveConversationHandle>(env);
  auto work = session->session.work(std::move(config));
  JS(js_wrap(
      env,
      handle,
      session.get(),
      [](js_env_t*, void* data, void*) {
        delete static_cast<LiveConversationHandle*>(data);
      },
      nullptr,
      nullptr));
  auto* wrapped = session.release();
  try {
    js::JsAsyncTask::run(env, std::move(work));
  } catch (...) {
    wrapped->session.abandonStartup();
    throw;
  }
  return handle;
}
JSCATCH

auto listLiveConversationDevices(js_env_t* env, js_callback_info_t*)
    -> js_value_t* try {
  return js::String::create(env, liveConversationDevices());
}
JSCATCH

auto pollLiveConversation(js_env_t* env, js_callback_info_t* info)
    -> js_value_t* try {
  auto update = unwrapLiveConversation(env, info).poll();
  auto events = js::Array::create(env, update.events.size());
  for (size_t index = 0; index < update.events.size(); ++index) {
    events.set(env, index, js::String::create(env, update.events[index]));
  }
  auto result = js::Object::create(env);
  result.setProperty(env, "events", events);
  result.setProperty(env, "done", js::Boolean::create(env, update.done));
  return result;
}
JSCATCH

auto respondLiveConversationTool(js_env_t* env, js_callback_info_t* info)
    -> js_value_t* try {
  auto args = js::getArguments(env, info);
  if (args.size() != 3 || !js::is<js::Object>(env, args[0]) ||
      !js::is<js::String>(env, args[1]) || !js::is<js::String>(env, args[2])) {
    invalidTurnRequest(
        "Expected a live conversation handle, a tool call id and a result");
  }
  auto& session = liveConversationFromValue(env, args[0]);
  const auto id = js::String::fromValue(args[1]).as<std::string>(env);
  auto result = js::String::fromValue(args[2]).as<std::string>(env);
  if (result.size() > MAXIMUM_TOOL_RESULT_BYTES) {
    invalidTurnRequest("A tool result is limited to 24 KiB");
  }
  return js::Boolean::create(env, session.respondToTool(id, std::move(result)));
}
JSCATCH

auto stopLiveConversation(js_env_t* env, js_callback_info_t* info)
    -> js_value_t* try {
  unwrapLiveConversation(env, info).stop();
  js_value_t* undefined = nullptr;
  JS(js_get_undefined(env, &undefined));
  return undefined;
}
JSCATCH

#ifdef QVAC_ASR_CONVERSATION_TEST_HOOKS
auto testLiveConversationFinished(js_env_t* env, js_callback_info_t* info)
    -> js_value_t* try {
  return js::Boolean::create(
      env, unwrapLiveConversation(env, info).finishedForTest());
}
JSCATCH

auto testLiveConversationPendingTools(js_env_t* env, js_callback_info_t* info)
    -> js_value_t* try {
  return js::Number::create(
      env,
      static_cast<double>(
          unwrapLiveConversation(env, info).pendingToolCallsForTest()));
}
JSCATCH
#endif

} // namespace qvac::asrggml
