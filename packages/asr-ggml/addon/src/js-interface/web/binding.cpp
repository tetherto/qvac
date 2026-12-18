// Browser (Emscripten) binding over the same WhisperModel the Bare binding
// drives. The build has no threads: each job runs to completion inside one
// Asyncify call, streaming events through qvac_web_emit and polling the JS-held
// cancel flag. binding.browser.js adapts it to the WhisperBinding surface
// src/engines/whisper/whisper.ts expects. Whisper one-shot transcription only.
#include <chrono>
#include <cmath>
#include <cstdint>
#include <memory>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <utility>
#include <variant>
#include <vector>

#include <emscripten.h>
#include <inference-addon-cpp/Errors.hpp>
#include <nlohmann/json.hpp>
#include <qvac-fabric.h>

#include "addon/GgmlLogForwarding.hpp"
#include "model-interface/BackendIdentity.hpp"
#include "model-interface/WhisperTypes.hpp"
#include "model-interface/whisper/WhisperConfig.hpp"
#include "model-interface/whisper/WhisperModel.hpp"

using json = nlohmann::json;
using qvac::asrggml::whisper::JSValueVariant;
using qvac::asrggml::whisper::Transcript;
using qvac::asrggml::whisper::WhisperConfig;
using qvac::asrggml::whisper::WhisperModel;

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

std::unordered_map<int, std::unique_ptr<WhisperModel>> instances;
std::unordered_map<int, std::unordered_map<int, std::vector<uint8_t>>>
    stagedAudio;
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

WhisperModel& instance(int handle) {
  auto it = instances.find(handle);
  if (it == instances.end() || it->second == nullptr) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument, "Model is not loaded");
  }
  return *it->second;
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

} // namespace

extern "C" {

EMSCRIPTEN_KEEPALIVE const char* qvac_web_result() {
  return lastResult.c_str();
}

// Returns a handle (> 0) or -1 with the error in qvac_web_result().
EMSCRIPTEN_KEEPALIVE int qvac_web_create(const char* config) {
  try {
    static const bool logForwarding = [] {
      whisper_log_set(&qvac::asrggml::forwardGgmlLog, nullptr);
      return true;
    }();
    (void)logForwarding;
    auto model = std::make_unique<WhisperModel>(parseConfig(config));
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
    instance(handle).waitForLoadInitialization();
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
EMSCRIPTEN_KEEPALIVE int qvac_web_reload(int handle, const char* text) {
  try {
    WhisperModel& model = instance(handle);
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

// Runs one job to completion, streaming one `Output` event per segment and
// ending with a `JobEnded` (runtime stats) or `Error` event, all tagged with
// @p jobId.
EMSCRIPTEN_KEEPALIVE int
qvac_web_run(int handle, int jobId, const char* audioFormat) {
  try {
    WhisperModel& model = instance(handle);
    WhisperModel::AnyInput input;
    {
      // Scoped so the staged bytes are freed before inference, not just
      // emptied.
      std::vector<uint8_t> bytes;
      if (auto jobs = stagedAudio.find(handle); jobs != stagedAudio.end()) {
        if (auto staged = jobs->second.find(jobId);
            staged != jobs->second.end()) {
          bytes = std::move(staged->second);
        }
        // One job runs at a time: drop anything an earlier, failed staging
        // left.
        stagedAudio.erase(jobs);
      }
      input.input = WhisperModel::preprocessAudioData(bytes, audioFormat);
    }
    auto lastYield = Clock::now();
    input.cancelRequested = [handle, jobId, &lastYield] {
      if (Clock::now() - lastYield >= K_YIELD_INTERVAL) {
        emscripten_sleep(0);
        lastYield = Clock::now();
      }
      return qvac_web_cancelled(handle, jobId) != 0;
    };
    input.outputCallback = [&model, handle, jobId](const Transcript& segment) {
      if (emit(handle, jobId, "Output", toJson(transcriptJson(segment))) != 0)
        model.cancel();
    };
    model.process(std::any(std::move(input)));
    emit(handle, jobId, "JobEnded", toJson(statsJson(model.runtimeStats())));
    return 0;
  } catch (const std::exception& error) {
    stagedAudio.erase(handle);
    emit(handle, jobId, "Error", toJson(errorJson(error)));
    return fail(error);
  }
}

// Puts the backend resolved at load() in qvac_web_result(), with the fields
// getBackendInfo returns for Whisper in addon/src/addon/AddonJs.hpp.
EMSCRIPTEN_KEEPALIVE int qvac_web_backend_info(int handle) {
  try {
    const WhisperModel& model = instance(handle);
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

EMSCRIPTEN_KEEPALIVE int qvac_web_destroy(int handle) {
  try {
    stagedAudio.erase(handle);
    instances.erase(handle);
    return 0;
  } catch (const std::exception& error) {
    return fail(error);
  }
}
}
