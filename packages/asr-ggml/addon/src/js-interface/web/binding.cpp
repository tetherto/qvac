// Browser (Emscripten) binding over the same WhisperModel and ParakeetModel the
// Bare binding drives. The build has no threads: each job runs to completion
// inside one Asyncify call, streaming events through qvac_web_emit and polling
// the JS-held cancel flag. binding.browser.js adapts it to the binding surfaces
// src/engines/whisper/whisper.ts and src/engines/parakeet/parakeet.ts expect.
// Whisper transcription of whole recordings and VAD streaming sessions, which
// the caller steps one append at a time instead of running them on a worker
// thread, Parakeet transcription and diarization of whole recordings and live
// Parakeet sessions, and MOSS-Transcribe-Diarize transcription of whole
// recordings.
#include <algorithm>
#include <any>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <functional>
#include <limits>
#include <memory>
#include <stdexcept>
#include <string>
#include <typeinfo>
#include <unordered_map>
#include <utility>
#include <variant>
#include <vector>

#include <emscripten.h>
#include <inference-addon-cpp/Errors.hpp>
#include <nlohmann/json.hpp>
#include <parakeet/fit.h>
#include <parakeet/log.h>
#include <parakeet/moss_transcribe_fit.h>
#include <qvac-fabric.h>

#include "addon/GgmlLogForwarding.hpp"
#include "inference-addon-cpp/queue/OutputQueue.hpp"
#include "model-interface/BackendIdentity.hpp"
#include "model-interface/ModuleBackendsDir.hpp"
#include "model-interface/ParakeetStreamingProcessor.hpp"
#include "model-interface/ParakeetTypes.hpp"
#include "model-interface/StreamingProcessor.hpp"
#include "model-interface/WhisperTypes.hpp"
#include "model-interface/moss/MossTranscribeModel.hpp"
#include "model-interface/parakeet/ParakeetConfig.hpp"
#include "model-interface/parakeet/ParakeetModel.hpp"
#include "model-interface/whisper/WhisperConfig.hpp"
#include "model-interface/whisper/WhisperModel.hpp"

using json = nlohmann::json;
using qvac::asrggml::whisper::EndOfTurnEvent;
using qvac::asrggml::whisper::JSValueVariant;
using qvac::asrggml::whisper::StreamingProcessor;
using qvac::asrggml::whisper::Transcript;
using qvac::asrggml::whisper::VadStateUpdate;
using qvac::asrggml::whisper::WhisperConfig;
using qvac::asrggml::whisper::WhisperModel;
namespace pk = qvac::asrggml::parakeet;
namespace moss = qvac::asrggml::moss;

// The ggml backends are linked statically and register themselves, so there
// is no backends directory to load from. Bare gets these from @qvac/fabric.
extern "C" size_t qvac_fabric_load_backends(void) { return 0; }
extern "C" const char* qvac_fabric_backends_dir(void) { return ""; }

// Delivers one event to binding.browser.js. A nonzero return asks the running
// job to stop.
EM_JS(
    int, qvac_web_emit,
    (int handle, int jobId, const char* event, const char* payload,
     int payloadSize),
    {
      return Module.qvacEmit(
                 handle,
                 jobId,
                 UTF8ToString(event),
                 UTF8ToString(payload, payloadSize, true))
                 ? 1
                 : 0;
    });

// Hands binding.browser.js a copy of @p count floats at @p values for the
// job's next Output event (speaker probabilities), which JSON would bloat.
EM_JS(
    void, qvac_web_values,
    (int handle, int jobId, const float* values, int count), {
      // Unsigned: the heap grows past 2 GiB, where pointers arrive negative.
      const first = values >>> 2;
      Module.qvacValues(handle, jobId, HEAPF32.slice(first, first + count));
    });

// Reads cancellation state owned by binding.browser.js without entering
// WebAssembly again while qvac_web_run is suspended.
EM_JS(int, qvac_web_cancelled, (int handle, int jobId), {
  return Module.qvacCancelled(handle, jobId) ? 1 : 0;
});

namespace {

using Clock = std::chrono::steady_clock;

// Upper bound on how long a job runs without handing the event loop back, so
// postMessage (cancel) is serviced even when no GPU wait yields for us.
constexpr auto K_YIELD_INTERVAL = std::chrono::milliseconds(30);

// One engine model per handle: Whisper, Parakeet or MOSS-Transcribe.
struct Instance {
  std::unique_ptr<WhisperModel> whisper;
  std::unique_ptr<pk::ParakeetModel> parakeet;
  std::unique_ptr<moss::MossTranscribeModel> moss;
};

std::unordered_map<int, Instance> instances;
std::unordered_map<int, std::unordered_map<int, std::vector<uint8_t>>>
    stagedAudio;
// Float jobs are staged straight into the vector the model runs on.
std::unordered_map<int, std::unordered_map<int, std::vector<float>>>
    stagedFloats;
int nextHandle = 1;
std::string lastResult = "{}";

// Whisper token pieces can end inside a multi-byte character. As a JS string
// conversion does natively, invalid UTF-8 becomes U+FFFD instead of failing.
std::string toJson(const json& value) {
  return value.dump(-1, ' ', false, json::error_handler_t::replace);
}

json errorJson(const std::exception& error) {
  json result{{"error", error.what()}};
  if (const auto* status =
          dynamic_cast<const qvac_errors::StatusError*>(&error)) {
    result["code"] = status->codeString();
  } else {
    result["code"] = "INTERNAL_ERROR";
  }
  return result;
}

int fail(const std::exception& error) {
  lastResult = toJson(errorJson(error));
  return -1;
}

Instance& instance(int handle) {
  auto it = instances.find(handle);
  if (it == instances.end()) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument, "Model is not loaded");
  }
  return it->second;
}

WhisperModel& whisperModel(int handle) {
  Instance& model = instance(handle);
  if (model.whisper == nullptr) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument,
        "Not supported by this engine");
  }
  return *model.whisper;
}

pk::ParakeetModel& parakeetModel(int handle) {
  Instance& model = instance(handle);
  if (model.parakeet == nullptr) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument,
        "Not supported by this engine");
  }
  return *model.parakeet;
}

moss::MossTranscribeModel& mossModel(int handle) {
  Instance& model = instance(handle);
  if (model.moss == nullptr) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument,
        "Not supported by this engine");
  }
  return *model.moss;
}

void invalidKey(const std::string& key) {
  throw qvac_errors::StatusError(
      qvac_errors::general_error::InvalidArgument,
      "Invalid type for key: " + key + " is not supported");
}

// Mirrors JSAdapter::loadMap: booleans, numbers and strings are kept, nested
// objects and arrays are skipped, anything else is rejected. binding.browser.js
// encodes `undefined` as {"$undefined": true} so it is rejected here as native
// rejects it.
void loadMap(
    const json& object, std::map<std::string, JSValueVariant>& output) {
  for (const auto& [key, value] : object.items()) {
    if ((key == "main-gpu" || key == "main_gpu") && !value.is_number() &&
        !value.is_string()) {
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InvalidArgument,
          "main-gpu must be a 32-bit integer registry index, 'dedicated', or "
          "'integrated'");
    }
    if (value.is_boolean()) {
      output.emplace(key, value.get<bool>());
    } else if (value.is_number()) {
      output.emplace(key, value.get<double>());
    } else if (value.is_string()) {
      output.emplace(key, value.get<std::string>());
    } else if (value.is_array()) {
      continue;
    } else if (value.is_object()) {
      if (value.contains("$undefined"))
        invalidKey(key);
      continue;
    } else {
      invalidKey(key);
    }
  }
}

const json* section(const json& params, const char* name) {
  const auto it = params.find(name);
  if (it == params.end() || !it->is_object() || it->contains("$undefined"))
    return nullptr;
  return &*it;
}

// Mirrors JSAdapter::buildWhisperConfig. The build is single-threaded, so
// n_threads runs as 1 (0 would ask for hardware_concurrency / 2 workers).
WhisperConfig parseConfig(const char* text) {
  const json params = json::parse(text);
  WhisperConfig config;
  if (const json* whisperConfig = section(params, "whisperConfig")) {
    loadMap(*whisperConfig, config.whisperMainCfg);
    if (const json* vadParams = section(*whisperConfig, "vadParams"))
      loadMap(*vadParams, config.vadCfg);
  }
  if (const json* miscConfig = section(params, "miscConfig"))
    loadMap(*miscConfig, config.miscConfig);
  if (const json* contextParams = section(params, "contextParams"))
    loadMap(*contextParams, config.whisperContextCfg);
  // Any other value (negative, or not a number) is kept so the model rejects
  // it at load as natively.
  const auto threads = config.whisperMainCfg.find("n_threads");
  if (threads == config.whisperMainCfg.end() ||
      (std::holds_alternative<double>(threads->second) &&
       static_cast<int>(std::get<double>(threads->second)) >= 0)) {
    config.whisperMainCfg["n_threads"] = 1.0;
  }
  return config;
}

// Reads one optional property as JsUtils' getOptionalProperty does: absent
// or null keeps the default, any other type than @p type is rejected.
// binding.browser.js encodes undefined as {"$undefined": true} and a
// non-finite number as {"$number": "NaN" | "Infinity" | "-Infinity"}.
const json* property(const json& object, const char* key, json::value_t type) {
  const auto it = object.find(key);
  if (it == object.end() || it->is_null() ||
      (it->is_object() && it->contains("$undefined")))
    return nullptr;
  const bool matches =
      type == json::value_t::number_float
          ? it->is_number() || (it->is_object() && it->contains("$number"))
      : type == json::value_t::object
          ? (it->is_object() && !it->contains("$number")) || it->is_array()
          : it->type() == type;
  if (!matches) {
    const char* name = type == json::value_t::boolean  ? "boolean"
                       : type == json::value_t::string ? "string"
                       : type == json::value_t::object ? "object"
                                                       : "number";
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument,
        std::string("Expected property ") + key + " to be of type " + name);
  }
  return &*it;
}

double toDouble(const json& value) {
  if (value.is_number())
    return value.get<double>();
  const auto text = value.at("$number").get<std::string>();
  if (text == "Infinity")
    return std::numeric_limits<double>::infinity();
  if (text == "-Infinity")
    return -std::numeric_limits<double>::infinity();
  return std::numeric_limits<double>::quiet_NaN();
}

// ECMAScript ToInt32, as js_get_value_int32 converts.
int32_t toInt32(double value) {
  if (!std::isfinite(value))
    return 0;
  const double wrapped = std::fmod(std::trunc(value), 4294967296.0);
  const double unsigned32 = wrapped < 0 ? wrapped + 4294967296.0 : wrapped;
  return static_cast<int32_t>(static_cast<uint32_t>(unsigned32));
}

void readInt(const json& object, const char* key, int& target) {
  if (const json* value = property(object, key, json::value_t::number_float)) {
    target = toInt32(toDouble(*value));
  }
}

void readFloat(const json& object, const char* key, float& target) {
  if (const json* value = property(object, key, json::value_t::number_float)) {
    target = static_cast<float>(toDouble(*value));
  }
}

void readBool(const json& object, const char* key, bool& target) {
  if (const json* value = property(object, key, json::value_t::boolean))
    target = value->get<bool>();
}

void readString(const json& object, const char* key, std::string& target) {
  if (const json* value = property(object, key, json::value_t::string))
    target = value->get<std::string>();
}

// Mirrors readAttributionDuration in addon/src/js-interface/JSAdapter.cpp.
std::optional<int>
readAttributionDuration(const json& object, const char* key) {
  const json* value = property(object, key, json::value_t::number_float);
  if (value == nullptr)
    return std::nullopt;
  const double number = toDouble(*value);
  if (!std::isfinite(number) || number < 0 || std::floor(number) != number ||
      number > std::numeric_limits<int32_t>::max()) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument,
        std::string("speakerAttribution.") + key +
            " must be a non-negative native integer");
  }
  return static_cast<int>(number);
}

// Mirrors JSAdapter::buildParakeetConfig. The build is single-threaded, so
// maxThreads is always 1 (0 would ask for hardware_concurrency).
pk::ParakeetConfig parseParakeetConfig(const json& params) {
  pk::ParakeetConfig config;
  readString(params, "modelPath", config.modelPath);
  readString(params, "path", config.modelPath);
  readInt(params, "maxThreads", config.maxThreads);
  readBool(params, "useGPU", config.useGPU);
  readString(params, "backend", config.backend);
  if (const json* object =
          property(params, "speakerAttribution", json::value_t::object)) {
    pk::SpeakerAttributionConfig attribution;
    if (object->is_object()) {
      readString(*object, "modelPath", attribution.modelPath);
      if (const json* merge =
              property(*object, "mergeSameSpeaker", json::value_t::boolean))
        attribution.mergeSameSpeaker = merge->get<bool>();
      attribution.minSegmentMs =
          readAttributionDuration(*object, "minSegmentMs");
      attribution.padSegmentMs =
          readAttributionDuration(*object, "padSegmentMs");
    }
    config.speakerAttribution = std::move(attribution);
  }
  readInt(params, "sampleRate", config.sampleRate);
  readInt(params, "channels", config.channels);
  readBool(params, "captionEnabled", config.captionEnabled);
  readBool(params, "timestampsEnabled", config.timestampsEnabled);
  readInt(params, "seed", config.seed);
  readString(params, "language", config.language);
  readBool(params, "streaming", config.streaming);
  readInt(params, "streamingChunkMs", config.streamingChunkMs);
  readInt(params, "streamingHistoryMs", config.streamingHistoryMs);
  readBool(params, "streamingEmitPartials", config.streamingEmitPartials);
  readBool(params, "streamingEnergyVad", config.streamingEnergyVad);
  readFloat(
      params,
      "streamingEnergyVadThresholdDb",
      config.streamingEnergyVadThresholdDb);
  readInt(
      params, "streamingEnergyVadWindowMs", config.streamingEnergyVadWindowMs);
  readInt(
      params,
      "streamingEnergyVadHangoverMs",
      config.streamingEnergyVadHangoverMs);
  readBool(params, "streamingSpeakerVad", config.streamingSpeakerVad);
  readInt(params, "streamingLeftContextMs", config.streamingLeftContextMs);
  readInt(
      params, "streamingRightLookaheadMs", config.streamingRightLookaheadMs);
  readBool(params, "streamingSpkCacheEnable", config.streamingSpkCacheEnable);
  readInt(params, "streamingSpkCacheLen", config.streamingSpkCacheLen);
  readInt(params, "streamingFifoLen", config.streamingFifoLen);
  readInt(
      params,
      "streamingChunkLeftContextMs",
      config.streamingChunkLeftContextMs);
  readInt(
      params,
      "streamingChunkRightContextMs",
      config.streamingChunkRightContextMs);
  readInt(
      params,
      "streamingSpkCacheUpdatePeriod",
      config.streamingSpkCacheUpdatePeriod);
  readFloat(params, "diarizationThreshold", config.diarizationThreshold);
  readInt(params, "diarizationMinSegmentMs", config.diarizationMinSegmentMs);
  readBool(params, "prewarm", config.prewarm);
  readFloat(params, "prewarmAudioSeconds", config.prewarmAudioSeconds);
  readInt(params, "longFormWindowFrames", config.longFormWindowFrames);
  readInt(params, "longFormContextFrames", config.longFormContextFrames);
  readBool(params, "cleanMode", config.cleanMode);
  readString(params, "backendsDir", config.backendsDir);
  readString(params, "openclCacheDir", config.openclCacheDir);
  if (const json* inner = property(params, "config", json::value_t::object)) {
    if (inner->is_object()) {
      readInt(*inner, "maxThreads", config.maxThreads);
      readBool(*inner, "useGPU", config.useGPU);
    }
  }
  config.maxThreads = 1;
  return config;
}

// Mirrors JSAdapter::buildMossTranscribeConfig. The build is single-threaded,
// so a valid maxThreads (0 to 1024) becomes 1; any other is left for the model
// to reject at load, as natively.
moss::MossTranscribeConfig parseMossConfig(const json& params) {
  moss::MossTranscribeConfig config;
  readString(params, "modelPath", config.modelPath);
  readInt(params, "maxThreads", config.maxThreads);
  readBool(params, "useGPU", config.useGPU);
  readString(params, "backend", config.backend);
  readString(params, "backendsDir", config.backendsDir);
  if (config.maxThreads >= 0 && config.maxThreads <= 1024)
    config.maxThreads = 1;
  return config;
}

// Mirrors JSAdapter::readMossTranscribeRequest, with readOptionalStringArray
// for hotwords.
moss::MossTranscribeRequest parseMossRequest(const json& job) {
  moss::MossTranscribeRequest request;
  readString(job, "prompt", request.prompt);
  if (const auto it = job.find("hotwords");
      it != job.end() && !it->is_null() &&
      !(it->is_object() && it->contains("$undefined"))) {
    if (!it->is_array()) {
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InvalidArgument,
          "hotwords must be an array of strings");
    }
    for (const auto& word : *it) {
      if (!word.is_string()) {
        throw qvac_errors::StatusError(
            qvac_errors::general_error::InvalidArgument,
            "hotwords must contain only strings");
      }
      request.hotwords.push_back(word.get<std::string>());
    }
  }
  readInt(job, "maxNewTokens", request.maxNewTokens);
  readBool(job, "emitProgress", request.emitProgress);
  return request;
}

// Same fields and presence rules as whisperTranscriptToJsObject in
// addon/src/addon/AddonJs.hpp.
json transcriptJson(const Transcript& transcript) {
  json out{
      {"text", transcript.text},
      {"toAppend", transcript.toAppend},
      {"start", transcript.start},
      {"end", transcript.end},
      {"id", static_cast<uint64_t>(transcript.id)}};
  if (!transcript.language.empty())
    out["language"] = transcript.language;
  out["noSpeechProb"] = transcript.noSpeechProb;
  if (transcript.speakerTurnNext.has_value())
    out["speakerTurnNext"] = *transcript.speakerTurnNext;
  if (transcript.tokens.has_value()) {
    json tokens = json::array();
    for (const auto& token : *transcript.tokens) {
      tokens.push_back(
          {{"text", token.text},
           {"start", token.start},
           {"end", token.end},
           {"probability", token.probability}});
    }
    out["tokens"] = std::move(tokens);
  }
  return out;
}

json statsJson(const qvac_lib_inference_addon_cpp::RuntimeStats& stats) {
  json out = json::object();
  for (const auto& [key, value] : stats) {
    std::visit([&out, &key](auto number) { out[key] = number; }, value);
  }
  return out;
}

int emit(int handle, int jobId, const char* event, const std::string& payload) {
  return qvac_web_emit(
      handle, jobId, event, payload.data(), static_cast<int>(payload.size()));
}

// Polled while a run or a streaming session decodes: hands the event loop back
// at least every K_YIELD_INTERVAL and reads the JS-held cancel flag.
std::function<bool()> cancelPoll(int handle, int jobId) {
  return [handle, jobId, lastYield = Clock::now()]() mutable {
    if (Clock::now() - lastYield >= K_YIELD_INTERVAL) {
      emscripten_sleep(0);
      lastYield = Clock::now();
    }
    return qvac_web_cancelled(handle, jobId) != 0;
  };
}

// Same fields and presence rules as transcriptToJsObject in
// addon/src/addon/AddonJs.hpp. Speaker probabilities go ahead of the event
// through qvac_web_values; their "values" key is filled in by
// binding.browser.js.
json parakeetTranscriptJson(
    int handle, int jobId, const pk::Transcript& transcript) {
  json out{
      {"text", transcript.text},
      {"toAppend", transcript.toAppend},
      {"start", transcript.start},
      {"end", transcript.end},
      {"id", static_cast<uint64_t>(transcript.id)},
      {"isEndOfTurn", transcript.isEndOfTurn},
      {"startsWord", transcript.startsWord}};
  if (transcript.tokenIds)
    out["tokenIds"] = *transcript.tokenIds;
  if (transcript.isFinal)
    out["isFinal"] = *transcript.isFinal;
  if (transcript.chunkIndex)
    out["chunkIndex"] = *transcript.chunkIndex;
  if (transcript.eotConfidence)
    out["eotConfidence"] = *transcript.eotConfidence;
  if (transcript.encoderMs)
    out["encoderMs"] = *transcript.encoderMs;
  if (transcript.decoderMs)
    out["decoderMs"] = *transcript.decoderMs;
  if (transcript.encoderBackend)
    out["encoderBackend"] = *transcript.encoderBackend;
  if (transcript.speakerProbabilities) {
    const auto& probabilities = *transcript.speakerProbabilities;
    qvac_web_values(
        handle,
        jobId,
        probabilities.values.data(),
        static_cast<int>(probabilities.values.size()));
    out["speakerProbabilities"] = {
        {"values", nullptr},
        {"frames", probabilities.frames},
        {"speakers", probabilities.speakers},
        {"frameStrideSeconds", probabilities.frameStrideSeconds}};
  }
  if (transcript.speakerId >= 0)
    out["speakerId"] = transcript.speakerId;
  if (!transcript.speaker.empty())
    out["speaker"] = transcript.speaker;
  if (!transcript.speakerSegments.empty()) {
    json segments = json::array();
    for (const auto& segment : transcript.speakerSegments) {
      segments.push_back(
          {{"speakerId", segment.speakerId},
           {"start", segment.start},
           {"end", segment.end}});
    }
    out["speakerSegments"] = std::move(segments);
  }
  return out;
}

void emitParakeetOutput(
    int handle, int jobId, const std::vector<pk::Transcript>& output) {
  json out = json::array();
  for (const auto& transcript : output)
    out.push_back(parakeetTranscriptJson(handle, jobId, transcript));
  emit(handle, jobId, "Output", toJson(out));
}

// The payloads of JsParakeetVadEventHandler and JsParakeetEndOfTurnHandler.
json vadEventJson(const pk::VadEvent& event) {
  json out{
      {"type", "vad"},
      {"speaking", event.speaking},
      {"score", event.score},
      {"timestamp", event.timestamp},
      {"chunkIndex", event.chunkIndex},
      {"source",
       event.source == pk::VadSource::Sortformer ? "sortformer" : "energy"}};
  if (event.speakerId >= 0)
    out["speakerId"] = event.speakerId;
  return out;
}

json endOfTurnJson(const pk::EndOfTurnEvent& event) {
  return json{
      {"type", "endOfTurn"},
      {"source", "model-eou"},
      {"timestamp", event.timestamp},
      {"chunkIndex", event.chunkIndex},
      {"confidence", event.confidence}};
}

// The session's outputs are drained after each call, so there is nothing to
// wake or stop.
struct DrainedOutputs final
    : qvac_lib_inference_addon_cpp::OutputCallBackInterface {
  void initializeProcessingThread(
      std::shared_ptr<qvac_lib_inference_addon_cpp::OutputQueue>) override {}
  void notify() override {}
  void stop() override {}
};

// One streaming session per model, as the Bare session registry allows.
// Members are destroyed in reverse order: the processor before the queue it
// writes to.
struct StreamSession {
  int jobId = 0;
  DrainedOutputs outputs;
  std::shared_ptr<qvac_lib_inference_addon_cpp::OutputQueue> queue;
  // Whisper's processor, or Parakeet's with the samples fed per slice.
  std::unique_ptr<StreamingProcessor> processor;
  std::unique_ptr<pk::ParakeetStreamingProcessor> parakeet;
  size_t sliceSamples = 0;
};

std::unordered_map<int, std::unique_ptr<StreamSession>> streams;

StreamSession& stream(int handle, int jobId) {
  auto it = streams.find(handle);
  if (it == streams.end() || it->second->jobId != jobId) {
    throw std::runtime_error("No active streaming session for this instance");
  }
  return *it->second;
}

// Drops the model's session if it is @p jobId's. Returns whether it was.
bool endStream(int handle, int jobId) {
  auto it = streams.find(handle);
  if (it == streams.end() || it->second->jobId != jobId) {
    return false;
  }
  streams.erase(it);
  return true;
}

double number(const json& value, const char* key) {
  if (!value.is_number())
    invalidKey(key);
  return value.get<double>();
}

// Mirrors detail::parseWhisperStreamingConfig in addon/src/addon/AddonJs.hpp.
StreamingProcessor::Config parseStreamingConfig(const char* text) {
  const json params = json::parse(text);
  StreamingProcessor::Config config;
  if (auto it = params.find("vadModelPath");
      it != params.end() && it->is_string()) {
    config.vadModelPath = it->get<std::string>();
  }
  if (config.vadModelPath.empty()) {
    throw std::runtime_error("vadModelPath is required for streaming");
  }
  const auto jobId = params.find("jobId");
  if (jobId == params.end()) {
    throw std::runtime_error("jobId is required for streaming");
  }
  if (!(number(*jobId, "jobId") >= 1.0)) {
    throw std::runtime_error("jobId must be a positive integer");
  }
  config.jobId = static_cast<std::uint64_t>(jobId->get<double>());
  for (const auto& [key, value] : params.items()) {
    if (key == "vadThreshold") {
      config.vadThreshold = static_cast<float>(number(value, "vadThreshold"));
    } else if (key == "minSilenceDurationMs") {
      config.minSilenceDurationMs =
          static_cast<int>(number(value, key.c_str()));
    } else if (key == "minSpeechDurationMs") {
      config.minSpeechDurationMs = static_cast<int>(number(value, key.c_str()));
    } else if (key == "maxSpeechDurationS") {
      const double seconds = number(value, key.c_str());
      config.maxBufferSamples = StreamingProcessor::Config::maxSpeechSamples(
          seconds, config.sampleRate);
      config.maxSpeechDurationS = static_cast<float>(seconds);
    } else if (key == "speechPadMs") {
      config.speechPadMs = static_cast<int>(number(value, key.c_str()));
    } else if (key == "samplesOverlap") {
      config.samplesOverlap = static_cast<float>(number(value, key.c_str()));
    } else if (key == "emitVadEvents") {
      if (!value.is_boolean())
        invalidKey(key);
      config.emitVadEvents = value.get<bool>();
    } else if (key == "endOfTurnSilenceMs") {
      config.endOfTurnSilenceMs = static_cast<int>(number(value, key.c_str()));
    } else if (key == "vadRunIntervalMs") {
      const double intervalMs = number(value, key.c_str());
      if (intervalMs > 0.0) {
        config.vadRunIntervalSamples = std::max(
            1,
            static_cast<int>(
                intervalMs * static_cast<double>(config.sampleRate) / 1000.0));
      }
    }
  }
  return config;
}

// A streaming override as readIntOverride reads it: absent or null keeps the
// default, a non-number is rejected, and NaN, Infinity or a value outside the
// int range is ignored.
std::optional<int> intOverride(const json& object, const char* key) {
  const json* value = property(object, key, json::value_t::number_float);
  if (value == nullptr)
    return std::nullopt;
  const double number = toDouble(*value);
  if (!std::isfinite(number) ||
      number < static_cast<double>(std::numeric_limits<int>::min()) ||
      number > static_cast<double>(std::numeric_limits<int>::max()))
    return std::nullopt;
  return static_cast<int>(number);
}

// Mirrors detail::streamingConfigFromModel and applyStreamingOverrides in
// addon/src/addon/AddonJs.hpp.
pk::ParakeetStreamingProcessor::Config
parseParakeetStreamingConfig(pk::ParakeetModel& model, const json& options) {
  pk::ParakeetStreamingProcessor::Config config;
  config.sampleRate = model.getSampleRate();
  config.chunkMs = model.getStreamingChunkMs();
  config.historyMs = model.getStreamingHistoryMs();
  config.emitPartials = model.getStreamingEmitPartials();
  config.emitEnergyVad = model.getStreamingEnergyVad();
  config.energyVadThresholdDb = model.getStreamingEnergyVadThresholdDb();
  config.energyVadWindowMs = model.getStreamingEnergyVadWindowMs();
  config.energyVadHangoverMs = model.getStreamingEnergyVadHangoverMs();
  config.emitSpeakerVad = model.getStreamingSpeakerVad();
  config.diarizationThreshold = model.getDiarizationThreshold();
  config.diarizationMinSegmentMs = model.getDiarizationMinSegmentMs();
  config.leftContextMs = model.getStreamingLeftContextMs();
  config.rightLookaheadMs = model.getStreamingRightLookaheadMs();
  config.spkCacheEnable = model.getStreamingSpkCacheEnable();
  config.spkCacheLen = model.getStreamingSpkCacheLen();
  config.fifoLen = model.getStreamingFifoLen();
  config.chunkLeftContextMs = model.getStreamingChunkLeftContextMs();
  config.chunkRightContextMs = model.getStreamingChunkRightContextMs();
  config.spkCacheUpdatePeriod = model.getStreamingSpkCacheUpdatePeriod();

  const auto positive = [&options](const char* key, int& target) {
    if (auto value = intOverride(options, key); value && *value > 0)
      target = *value;
  };
  const auto nonNegative = [&options](const char* key, int& target) {
    if (auto value = intOverride(options, key); value && *value >= 0)
      target = *value;
  };
  const auto boolean = [&options](const char* key, bool& target) {
    if (const json* value = property(options, key, json::value_t::boolean))
      target = value->get<bool>();
  };
  const auto finite = [&options](const char* key, float& target) {
    if (const json* value =
            property(options, key, json::value_t::number_float)) {
      const double number = toDouble(*value);
      if (std::isfinite(number))
        target = static_cast<float>(number);
    }
  };
  const auto unitInterval = [&options](const char* key, float& target) {
    if (const json* value =
            property(options, key, json::value_t::number_float)) {
      const double number = toDouble(*value);
      if (number >= 0.0 && number <= 1.0)
        target = static_cast<float>(number);
    }
  };
  positive("chunkMs", config.chunkMs);
  positive("historyMs", config.historyMs);
  positive("leftContextMs", config.leftContextMs);
  nonNegative("rightLookaheadMs", config.rightLookaheadMs);
  boolean("emitPartials", config.emitPartials);
  boolean("emitEnergyVad", config.emitEnergyVad);
  finite("energyVadThresholdDb", config.energyVadThresholdDb);
  positive("energyVadWindowMs", config.energyVadWindowMs);
  nonNegative("energyVadHangoverMs", config.energyVadHangoverMs);
  boolean("emitSpeakerVad", config.emitSpeakerVad);
  unitInterval("diarizationThreshold", config.diarizationThreshold);
  nonNegative("diarizationMinSegmentMs", config.diarizationMinSegmentMs);
  boolean("spkCacheEnable", config.spkCacheEnable);
  positive("spkCacheLen", config.spkCacheLen);
  positive("fifoLen", config.fifoLen);
  nonNegative("chunkLeftContextMs", config.chunkLeftContextMs);
  nonNegative("chunkRightContextMs", config.chunkRightContextMs);
  positive("spkCacheUpdatePeriod", config.spkCacheUpdatePeriod);
  return config;
}

// Samples fed between two cancel checks: one decode window, or one second
// where the engine picks the window (TDT).
size_t
streamSliceSamples(const pk::ParakeetStreamingProcessor::Config& config) {
  const int chunkMs = config.chunkMs > 0 ? config.chunkMs : 1000;
  return std::max<size_t>(
      1,
      static_cast<size_t>(
          static_cast<double>(chunkMs) * config.sampleRate / 1000.0));
}

// Ends a cancelled Parakeet session: what it queued is dropped and it ends
// with Job cancelled, as a cancelled Whisper session does. (The Bare binding
// queues no terminal event for a cancelled Parakeet session.)
void cancelParakeetStream(int handle, StreamSession& session) {
  session.parakeet->cancel();
  session.queue->clear();
  emit(
      handle,
      session.jobId,
      "Error",
      toJson(json{{"error", "Job cancelled"}, {"code", "INTERNAL_ERROR"}}));
}

// Delivers what the session queued, in order, with the payloads the Bare
// output handlers in addon/src/addon/AddonJs.hpp build.
void drain(int handle, StreamSession& session) {
  for (auto& [id, item] : session.queue->clear()) {
    (void)id;
    if (const auto* segments =
            std::any_cast<std::vector<pk::Transcript>>(&item)) {
      emitParakeetOutput(handle, session.jobId, *segments);
    } else if (const auto* event = std::any_cast<pk::VadEvent>(&item)) {
      emit(handle, session.jobId, "Output", toJson(vadEventJson(*event)));
    } else if (const auto* event = std::any_cast<pk::EndOfTurnEvent>(&item)) {
      emit(handle, session.jobId, "Output", toJson(endOfTurnJson(*event)));
    } else if (
        const auto* transcripts =
            std::any_cast<std::vector<Transcript>>(&item)) {
      json out = json::array();
      for (const auto& transcript : *transcripts)
        out.push_back(transcriptJson(transcript));
      emit(handle, session.jobId, "Output", toJson(out));
    } else if (const auto* vad = std::any_cast<VadStateUpdate>(&item)) {
      emit(
          handle,
          session.jobId,
          "Output",
          toJson(
              json{
                  {"type", "vad"},
                  {"speaking", vad->speaking},
                  {"probability", vad->probability}}));
    } else if (const auto* turn = std::any_cast<EndOfTurnEvent>(&item)) {
      emit(
          handle,
          session.jobId,
          "Output",
          toJson(
              json{
                  {"type", "endOfTurn"},
                  {"silenceDurationMs", turn->silenceDurationMs}}));
    } else if (
        const auto* stats =
            std::any_cast<qvac_lib_inference_addon_cpp::RuntimeStats>(&item)) {
      emit(handle, session.jobId, "JobEnded", toJson(statsJson(*stats)));
    } else if (
        const auto* error =
            std::any_cast<qvac_lib_inference_addon_cpp::Output::Error>(&item)) {
      emit(
          handle,
          session.jobId,
          "Error",
          toJson(json{{"error", *error}, {"code", "INTERNAL_ERROR"}}));
    }
  }
}

// Takes the bytes staged for @p jobId. One job runs at a time, so anything an
// earlier, failed staging left is dropped with them.
std::vector<uint8_t> takeStagedBytes(int handle, int jobId) {
  std::vector<uint8_t> bytes;
  if (auto jobs = stagedAudio.find(handle); jobs != stagedAudio.end()) {
    if (auto staged = jobs->second.find(jobId); staged != jobs->second.end()) {
      bytes = std::move(staged->second);
    }
    stagedAudio.erase(jobs);
  }
  return bytes;
}

std::vector<float> takeStagedSamples(int handle, int jobId) {
  return WhisperModel::preprocessAudioData(
      takeStagedBytes(handle, jobId), "f32le");
}

// Parakeet takes the samples as they are, like the Bare binding reads its
// Float32Array: the staged vector itself, moved, not a copy.
std::vector<float> takeStagedFloats(int handle, int jobId) {
  std::vector<float> samples;
  if (auto jobs = stagedFloats.find(handle); jobs != stagedFloats.end()) {
    if (auto staged = jobs->second.find(jobId); staged != jobs->second.end()) {
      samples = std::move(staged->second);
    }
    stagedFloats.erase(jobs);
  }
  return samples;
}

void eraseStaged(int handle) {
  stagedAudio.erase(handle);
  stagedFloats.erase(handle);
}

// The run's hooks report to its job id, so none outlives the run.
struct ParakeetRunHooks {
  pk::ParakeetModel& model;
  ParakeetRunHooks(pk::ParakeetModel& model, int handle, int jobId)
      : model(model) {
    model.setCancelRequestedHook(cancelPoll(handle, jobId));
    model.setOnStreamingSegmentCallback(
        [handle, jobId](const pk::Transcript& segment) {
          emitParakeetOutput(handle, jobId, {segment});
        });
    model.setOnVadEventCallback([handle, jobId](const pk::VadEvent& event) {
      emit(handle, jobId, "Output", toJson(vadEventJson(event)));
    });
    model.setOnEndOfTurnCallback(
        [handle, jobId](const pk::EndOfTurnEvent& event) {
          emit(handle, jobId, "Output", toJson(endOfTurnJson(event)));
        });
  }
  ~ParakeetRunHooks() {
    model.setCancelRequestedHook(nullptr);
    model.setOnStreamingSegmentCallback(nullptr);
    model.setOnVadEventCallback(nullptr);
    model.setOnEndOfTurnCallback(nullptr);
  }
  ParakeetRunHooks(const ParakeetRunHooks&) = delete;
  ParakeetRunHooks& operator=(const ParakeetRunHooks&) = delete;
};

// The run's hooks report to its job id, so none outlives the run. Progress
// goes out under the event name the Bare binding gives it (the C++ type name),
// which the interface routes to onProgress by its "progress" type.
struct MossRunHooks {
  moss::MossTranscribeModel& model;
  MossRunHooks(moss::MossTranscribeModel& model, int handle, int jobId)
      : model(model) {
    model.setCancelRequestedHook(cancelPoll(handle, jobId));
    model.setOnProgressCallback(
        [handle, jobId](const moss::MossTranscribeModel::Progress& progress) {
          emit(
              handle,
              jobId,
              typeid(moss::MossTranscribeModel::Progress).name(),
              toJson(
                  json{
                      {"type", "progress"},
                      {"generatedTokens", progress.generatedTokens},
                      {"maxNewTokens", progress.maxNewTokens}}));
        });
  }
  ~MossRunHooks() {
    model.setCancelRequestedHook(nullptr);
    model.setOnProgressCallback(nullptr);
  }
  MossRunHooks(const MossRunHooks&) = delete;
  MossRunHooks& operator=(const MossRunHooks&) = delete;
};

// Routes the engines' logs through qvac's log levels, once.
void installLogForwarding() {
  static const bool installed = [] {
    parakeet_log_set(&qvac::asrggml::forwardGgmlLog, nullptr);
    whisper_log_set(&qvac::asrggml::forwardGgmlLog, nullptr);
    return true;
  }();
  (void)installed;
}

} // namespace

extern "C" {

EMSCRIPTEN_KEEPALIVE const char* qvac_web_result() {
  return lastResult.c_str();
}

// Returns a handle (> 0) or -1 with the error in qvac_web_result(). An
// `engineType` of "parakeet" creates a Parakeet model, "moss-transcribe" a
// MOSS-Transcribe model, anything else Whisper (binding.browser.js resolves
// the engine type as natively).
EMSCRIPTEN_KEEPALIVE int qvac_web_create(const char* config) {
  try {
    installLogForwarding();
    Instance model;
    const json params = json::parse(config);
    const auto engineType = params.find("engineType");
    if (engineType != params.end() && *engineType == "parakeet") {
      model.parakeet =
          std::make_unique<pk::ParakeetModel>(parseParakeetConfig(params));
    } else if (engineType != params.end() && *engineType == "moss-transcribe") {
      model.moss =
          std::make_unique<moss::MossTranscribeModel>(parseMossConfig(params));
    } else {
      model.whisper = std::make_unique<WhisperModel>(parseConfig(config));
    }
    const int handle = nextHandle++;
    instances.emplace(handle, std::move(model));
    return handle;
  } catch (const std::exception& error) {
    return fail(error);
  }
}

// Loads and warms the model. Idempotent once loaded.
EMSCRIPTEN_KEEPALIVE int qvac_web_activate(int handle) {
  try {
    Instance& model = instance(handle);
    if (model.parakeet != nullptr) {
      model.parakeet->waitForLoadInitialization();
    } else if (model.moss != nullptr) {
      model.moss->waitForLoadInitialization();
    } else {
      model.whisper->waitForLoadInitialization();
    }
    return 0;
  } catch (const std::exception& error) {
    return fail(error);
  }
}

// Mirrors the Bare reload: the model reloads only when a context key or the
// VAD model changes.
// setConfig stores the new config before it reloads the model, so a failure
// there returns -2: the engine then holds the new file paths. Any other failure
// (-1) leaves the previous config in place (barring allocation failure).
// binding.browser.js rejects a Parakeet reload itself, as natively.
EMSCRIPTEN_KEEPALIVE int qvac_web_reload(int handle, const char* text) {
  try {
    WhisperModel& model = whisperModel(handle);
    const WhisperConfig config = parseConfig(text);
    try {
      model.setConfig(config);
    } catch (const std::exception& error) {
      fail(error);
      return -2;
    }
    return 0;
  } catch (const std::exception& error) {
    return fail(error);
  }
}

// Appends one chunk of a job's audio bytes. binding.browser.js sends chunks no
// larger than 1 MiB, so ccall's stack copy of the array stays small.
EMSCRIPTEN_KEEPALIVE int
qvac_web_stage_audio(int handle, int jobId, const uint8_t* bytes, int size) {
  try {
    instance(handle);
    if (size < 0) {
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InvalidArgument,
          "Audio chunk size must not be negative");
    }
    auto& staged = stagedAudio[handle][jobId];
    staged.insert(staged.end(), bytes, bytes + size);
    return 0;
  } catch (const std::exception& error) {
    // The job never runs, so nothing else would free what it staged so far.
    if (auto jobs = stagedAudio.find(handle); jobs != stagedAudio.end()) {
      jobs->second.erase(jobId);
      if (jobs->second.empty())
        stagedAudio.erase(jobs);
    }
    return fail(error);
  }
}

// Appends one chunk of a float job's samples, as little-endian f32 bytes, to
// the vector the model will run on; the first chunk reserves @p totalSamples
// so the vector is never reallocated while it grows.
EMSCRIPTEN_KEEPALIVE int qvac_web_stage_floats(
    int handle, int jobId, const uint8_t* bytes, int size, int totalSamples) {
  try {
    instance(handle);
    if (size < 0 || size % static_cast<int>(sizeof(float)) != 0 ||
        totalSamples < 0) {
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InvalidArgument,
          "Audio chunk must be a whole number of f32 samples");
    }
    auto& staged = stagedFloats[handle][jobId];
    if (staged.empty())
      staged.reserve(static_cast<std::size_t>(totalSamples));
    const std::size_t offset = staged.size();
    staged.resize(offset + static_cast<std::size_t>(size) / sizeof(float));
    if (size > 0)
      std::memcpy(
          staged.data() + offset, bytes, static_cast<std::size_t>(size));
    return 0;
  } catch (const std::exception& error) {
    // The job never runs, so nothing else would free what it staged so far.
    if (auto jobs = stagedFloats.find(handle); jobs != stagedFloats.end()) {
      jobs->second.erase(jobId);
      if (jobs->second.empty())
        stagedFloats.erase(jobs);
    }
    return fail(error);
  }
}

// Runs one job to completion, streaming one `Output` event per segment and
// ending with a `JobEnded` (runtime stats) or `Error` event, all tagged with
// @p jobId.
EMSCRIPTEN_KEEPALIVE int
qvac_web_run(int handle, int jobId, const char* audioFormat) {
  try {
    WhisperModel& model = whisperModel(handle);
    WhisperModel::AnyInput input;
    // The staged bytes are a temporary, freed before inference.
    input.input = WhisperModel::preprocessAudioData(
        takeStagedBytes(handle, jobId), audioFormat);
    input.cancelRequested = cancelPoll(handle, jobId);
    input.outputCallback = [&model, handle, jobId](const Transcript& segment) {
      if (emit(handle, jobId, "Output", toJson(transcriptJson(segment))) != 0)
        model.cancel();
    };
    model.process(std::any(std::move(input)));
    emit(handle, jobId, "JobEnded", toJson(statsJson(model.runtimeStats())));
    return 0;
  } catch (const std::exception& error) {
    eraseStaged(handle);
    emit(handle, jobId, "Error", toJson(errorJson(error)));
    return fail(error);
  }
}

// Runs one Parakeet job over the float samples staged for it, as the Bare
// job runner does: the transcripts process() returns in one `Output` event
// (streamed segments, VAD and end-of-turn events arrive while it runs), then
// `JobEnded` with the runtime stats, or `Error`.
EMSCRIPTEN_KEEPALIVE int
qvac_web_run_parakeet(int handle, int jobId, int includeSpeakerProbabilities) {
  try {
    pk::ParakeetModel& model = parakeetModel(handle);
    pk::ParakeetModel::AnyInput input;
    input.input = takeStagedFloats(handle, jobId);
    input.includeSpeakerProbabilities = includeSpeakerProbabilities != 0;
    std::any output;
    {
      const ParakeetRunHooks hooks(model, handle, jobId);
      output = model.process(std::any(std::move(input)));
    }
    emitParakeetOutput(
        handle, jobId, std::any_cast<const pk::ParakeetModel::Output&>(output));
    emit(handle, jobId, "JobEnded", toJson(statsJson(model.runtimeStats())));
    return 0;
  } catch (const std::exception& error) {
    eraseStaged(handle);
    emit(handle, jobId, "Error", toJson(errorJson(error)));
    return fail(error);
  }
}

// Runs one MOSS-Transcribe job over the float samples staged for it, as the
// Bare job runner does: `progress` events while it decodes when the request
// asks for them, the transcripts in one `Output` event, then `JobEnded` with
// the runtime stats, or `Error`. @p request is the job object as
// readMossTranscribeRequest reads it.
EMSCRIPTEN_KEEPALIVE int
qvac_web_run_moss(int handle, int jobId, const char* request) {
  try {
    moss::MossTranscribeModel& model = mossModel(handle);
    moss::MossTranscribeModel::AnyInput input;
    input.request = parseMossRequest(json::parse(request));
    input.samples = takeStagedFloats(handle, jobId);
    std::any output;
    {
      const MossRunHooks hooks(model, handle, jobId);
      output = model.process(std::any(std::move(input)));
    }
    emitParakeetOutput(
        handle,
        jobId,
        std::any_cast<const moss::MossTranscribeModel::Output&>(output));
    emit(handle, jobId, "JobEnded", toJson(statsJson(model.runtimeStats())));
    return 0;
  } catch (const std::exception& error) {
    eraseStaged(handle);
    emit(handle, jobId, "Error", toJson(errorJson(error)));
    return fail(error);
  }
}

// Opens the model's streaming session (the jobId in @p config tags its events).
// For Whisper it puts {"maxBufferSamples"} in qvac_web_result(): the backlog
// cap the session applies, which binding.browser.js also applies before audio
// enters WebAssembly. A Parakeet session needs no reply.
EMSCRIPTEN_KEEPALIVE int qvac_web_stream_start(int handle, const char* config) {
  try {
    if (instance(handle).parakeet != nullptr) {
      pk::ParakeetModel& model = parakeetModel(handle);
      if (streams.count(handle) != 0) {
        throw std::runtime_error(
            "Streaming session already active for this instance");
      }
      const json options = json::parse(config);
      pk::ParakeetStreamingProcessor::Config parsed =
          parseParakeetStreamingConfig(model, options);
      parsed.threadless = true;
      auto session = std::make_unique<StreamSession>();
      session->jobId = options.at("jobId").get<int>();
      session->queue =
          std::make_shared<qvac_lib_inference_addon_cpp::OutputQueue>(
              session->outputs, model);
      session->sliceSamples = streamSliceSamples(parsed);
      session->parakeet = std::make_unique<pk::ParakeetStreamingProcessor>(
          model, session->queue, parsed);
      streams.emplace(handle, std::move(session));
      return 0;
    }
    WhisperModel& model = whisperModel(handle);
    if (streams.count(handle) != 0) {
      throw std::runtime_error(
          "Streaming session already active for this instance");
    }
    StreamingProcessor::Config parsed = parseStreamingConfig(config);
    const int jobId = static_cast<int>(parsed.jobId);
    parsed.threadless = true;
    parsed.cancelRequested = cancelPoll(handle, jobId);
    auto session = std::make_unique<StreamSession>();
    session->jobId = jobId;
    session->queue =
        std::make_shared<qvac_lib_inference_addon_cpp::OutputQueue>(
            session->outputs, model);
    const int maxBufferSamples = parsed.maxBufferSamples;
    session->processor = std::make_unique<StreamingProcessor>(
        model, session->queue, std::move(parsed));
    streams.emplace(handle, std::move(session));
    lastResult = toJson(json{{"maxBufferSamples", maxBufferSamples}});
    return 0;
  } catch (const std::exception& error) {
    return fail(error);
  }
}

// Appends the audio staged for the session, after @p droppedBefore samples
// binding.browser.js dropped under backpressure, and transcribes every speech
// segment that is complete. With @p end, also flushes the rest and ends the
// session with its JobEnded or Error event (Job cancelled if the session was
// cancelled meanwhile).
EMSCRIPTEN_KEEPALIVE int
qvac_web_stream_step(int handle, int jobId, double droppedBefore, int end) {
  try {
    StreamSession& session = stream(handle, jobId);
    if (session.parakeet != nullptr) {
      // Fed one decode window at a time. A cancel is checked before and after
      // each window, and the check hands the event loop back once a window
      // has taken a while, so a posted cancel is seen even on the CPU, where
      // nothing else yields. What a window completes is delivered at once.
      const std::vector<float> samples = takeStagedFloats(handle, jobId);
      std::function<bool()> cancelled = cancelPoll(handle, jobId);
      bool fed = true;
      bool stopped = cancelled();
      for (size_t at = 0; fed && !stopped && at < samples.size();
           at += session.sliceSamples) {
        fed = session.parakeet->feed(
            samples.data() + at,
            std::min(session.sliceSamples, samples.size() - at));
        if (fed) {
          drain(handle, session);
          stopped = cancelled();
        }
      }
      if (!fed) {
        // The failed feed queued its error, which ends the session.
        drain(handle, session);
        streams.erase(handle);
        return 0;
      }
      if (!stopped && end != 0) {
        // A cancel during the flush wins over its result. The flush does not
        // yield, so a stop posted to the worker meanwhile is still queued:
        // yield once so it reaches the cancel flag before the result is chosen.
        session.parakeet->finish();
        emscripten_sleep(0);
        stopped = qvac_web_cancelled(handle, jobId) != 0;
      }
      if (stopped) {
        cancelParakeetStream(handle, session);
        streams.erase(handle);
        return 0;
      }
      drain(handle, session);
      if (end != 0) {
        streams.erase(handle);
      }
      return 0;
    }
    session.processor->appendAudio(
        takeStagedSamples(handle, jobId),
        static_cast<std::int64_t>(droppedBefore));
    if (end != 0) {
      session.processor->end();
    }
    session.processor->step();
    if (end != 0) {
      if (qvac_web_cancelled(handle, jobId) != 0) {
        session.processor->cancel();
      }
      session.processor->finish();
    }
    drain(handle, session);
    if (end != 0) {
      streams.erase(handle);
    }
    return 0;
  } catch (const std::exception& error) {
    eraseStaged(handle);
    if (endStream(handle, jobId)) {
      emit(handle, jobId, "Error", toJson(errorJson(error)));
    }
    return fail(error);
  }
}

// Ends a cancelled session: queued audio is dropped and its Error event is
// Job cancelled, as natively.
EMSCRIPTEN_KEEPALIVE int qvac_web_stream_cancel(int handle, int jobId) {
  try {
    StreamSession& session = stream(handle, jobId);
    eraseStaged(handle);
    if (session.parakeet != nullptr) {
      cancelParakeetStream(handle, session);
      streams.erase(handle);
      return 0;
    }
    session.processor->cancel();
    session.processor->finish();
    drain(handle, session);
    streams.erase(handle);
    return 0;
  } catch (const std::exception& error) {
    endStream(handle, jobId);
    return fail(error);
  }
}

// Puts the backend resolved at load() in qvac_web_result(), with the fields
// getBackendInfo returns in addon/src/addon/AddonJs.hpp.
EMSCRIPTEN_KEEPALIVE int qvac_web_backend_info(int handle) {
  try {
    if (const auto* parakeetModel = instance(handle).parakeet.get()) {
      const int deviceClass = parakeetModel->getBackendDeviceClass();
      lastResult = toJson(
          json{
              {"backendDevice",
               deviceClass == 2   ? "NPU"
               : deviceClass == 1 ? "GPU"
                                  : "CPU"},
              {"backendId", parakeetModel->getBackendId()},
              {"backendName", parakeetModel->getBackendName()},
              {"backendDescription", parakeetModel->getBackendDescription()},
              {"encoderBackend", parakeetModel->getEncoderBackend()},
              {"encoderOnCoreml", parakeetModel->getEncoderOnCoreml() != 0},
              {"modelType", parakeetModel->getModelTypeName()},
              {"supportsCacheAwareStreaming",
               parakeetModel->supportsCacheAwareStreaming()}});
      return 0;
    }
    if (const auto* model = instance(handle).moss.get()) {
      lastResult = toJson(
          json{
              {"backendDevice",
               qvac::asrggml::backendDeviceLabel(
                   model->getBackendDeviceClass())},
              {"backendId", model->getBackendId()},
              {"backendName", model->getBackendName()},
              {"backendDescription", model->getBackendDescription()},
              {"encoderBackend", model->getEncoderBackend()},
              {"encoderOnCoreml", model->getEncoderOnCoreml()},
              {"modelType", "moss-transcribe"}});
      return 0;
    }
    const WhisperModel& model = whisperModel(handle);
    lastResult = toJson(
        json{
            {"backendDevice",
             qvac::asrggml::backendDeviceLabel(
                 static_cast<int>(model.getBackendDeviceClass()))},
            {"backendId", model.getBackendId()},
            {"backendName", model.getBackendName()},
            {"backendDescription", model.getBackendDescription()},
            {"encoderBackend",
             model.getEncoderOnCoreml() ? std::string("coreml")
                                        : model.getBackendName()},
            {"encoderOnCoreml", model.getEncoderOnCoreml()},
            {"modelType", "whisper"},
            {"gpuMemTotalMb", model.getGpuMemTotalMb()},
            {"gpuMemFreeMb", model.getGpuMemFreeMb()}});
    return 0;
  } catch (const std::exception& error) {
    return fail(error);
  }
}

// Runs the engine's own fitter on a mounted model, as the Bare assessFit
// does: it reads only model metadata. binding.browser.js validated the
// request as parseFitRequest does and passes it with the counts as numbers.
// Puts {"sized", "reason"} in qvac_web_result(): whether the fitter produced
// a verdict, and its reason.
EMSCRIPTEN_KEEPALIVE int qvac_web_fit(const char* text) {
  try {
    installLogForwarding();
    const json request = json::parse(text);
    // A count is cast as natively; clamped so an out-of-range one cannot trap.
    const auto count = [&request](const char* key, double limit) {
      return std::min(request.at(key).get<double>(), limit);
    };
    const auto has = [&request](const char* key) {
      return request.contains(key);
    };
    bool sized = false;
    std::string reason;
    if (request.at("engine") == "whisper") {
      const std::string model = request.at("modelPath").get<std::string>();
      const std::string vad = request.value("vadModelPath", std::string());
      whisper_fit_options options = whisper_fit_default_options();
      options.model_path = model.c_str();
      options.vad_model_path = vad.empty() ? nullptr : vad.c_str();
      constexpr double intMax = std::numeric_limits<int>::max();
      if (has("flashAttn"))
        options.flash_attn = request.at("flashAttn").get<bool>();
      if (has("gpuDevice"))
        options.gpu_device = static_cast<int>(count("gpuDevice", intMax));
      if (has("decoders"))
        options.n_decoders = static_cast<int>(count("decoders", intMax));
      if (has("audioSeconds"))
        options.audio_seconds =
            static_cast<float>(request.at("audioSeconds").get<double>());
      if (has("marginBytes"))
        options.margin_bytes =
            static_cast<uint64_t>(count("marginBytes", 1.8e19));
      // The browser has no device memory to project against, and measuring
      // on the WebGPU device aborts in ggml-webgpu (GGML_ASSERT(aligned >=
      // alignment)), so the projection reads the model on the CPU device.
      options.use_gpu = false;
      whisper_fit_result fit{};
      whisper_fit_params(&options, &fit);
      sized = fit.status == WHISPER_FIT_SUCCESS ||
              fit.status == WHISPER_FIT_FAILURE;
      reason = fit.reason;
    } else if (request.at("engine") == "moss-transcribe") {
      // Mirrors parseMossTranscribeFit and runEngineFit(MossFitRequest).
      moss::MossTranscribeConfig config;
      config.modelPath = request.at("modelPath").get<std::string>();
      config.maxThreads = static_cast<int>(request.value("threads", 0.0));
      // As for Whisper: no device memory to project against, so the
      // projection reads the model on the CPU device. An explicit backend
      // would override useGPU, so the CPU is selected by name too: a worker
      // with no compatible GPU adapter still reads a valid model, and the
      // measurement never runs on WebGPU.
      config.useGPU = false;
      config.backend = "cpu";
      config.backendsDir = request.value("backendsDir", config.backendsDir);
      const moss::MossTranscribeRequest call =
          parseMossRequest(request.at("call"));
      const ::parakeet::FitResult fit = ::parakeet::moss::fit_params(
          moss::MossTranscribeModel::toEngineOptions(config),
          moss::MossTranscribeModel::toEngineRequest(call),
          request.at("audioSeconds").get<double>(),
          static_cast<uint64_t>(count("marginBytes", 1.8e19)));
      sized = fit.status == ::parakeet::FitStatus::Success ||
              fit.status == ::parakeet::FitStatus::Failure;
      reason = fit.reason;
    } else {
      ::parakeet::FitOptions options;
      options.model_gguf_path = request.at("modelPath").get<std::string>();
      constexpr double intMax = std::numeric_limits<int>::max();
      if (has("backend"))
        options.backend = request.at("backend").get<std::string>();
      if (has("audioSeconds"))
        options.audio_seconds =
            static_cast<float>(request.at("audioSeconds").get<double>());
      if (has("gpuLayers"))
        options.n_gpu_layers = static_cast<int>(count("gpuLayers", intMax));
      if (has("threads"))
        options.n_threads = static_cast<int>(count("threads", intMax));
      if (has("longFormWindowFrames"))
        options.long_form_window_frames =
            static_cast<int>(count("longFormWindowFrames", intMax));
      if (has("cleanMode"))
        options.clean_mode = request.at("cleanMode").get<bool>();
      if (has("longFormContextFrames"))
        options.long_form_context_frames =
            static_cast<int>(count("longFormContextFrames", intMax));
      if (has("nemotronChunkMs"))
        options.nemotron_chunk_ms =
            static_cast<int>(count("nemotronChunkMs", intMax));
      if (has("marginBytes"))
        options.margin_bytes =
            static_cast<uint64_t>(count("marginBytes", 1.8e19));
      options.backends_dir = qvac::asrggml::resolveBackendsDir("").string();
      const ::parakeet::FitResult fit = ::parakeet::fit_params(options);
      sized = fit.status == ::parakeet::FitStatus::Success ||
              fit.status == ::parakeet::FitStatus::Failure;
      reason = fit.reason;
    }
    lastResult = toJson(json{{"sized", sized}, {"reason", reason}});
    return 0;
  } catch (const std::exception& error) {
    return fail(error);
  }
}

EMSCRIPTEN_KEEPALIVE int qvac_web_destroy(int handle) {
  try {
    streams.erase(handle);
    eraseStaged(handle);
    instances.erase(handle);
    return 0;
  } catch (const std::exception& error) {
    return fail(error);
  }
}
}
