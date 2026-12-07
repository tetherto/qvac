// Browser (Emscripten) binding over the same LlamaModel the Bare binding
// drives. The build has no threads, so concurrent jobs use the model's
// continuous-batching scheduler in cooperative mode: one decode quantum runs
// per Asyncify call, then binding.browser.js returns to the worker event loop
// before driving the next quantum. Single-slot models keep the direct path.
// binding.browser.js adapts both paths to the LlamaBinding surface `addon.js`
// expects.
#include <any>
#include <chrono>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <filesystem>
#include <future>
#include <iterator>
#include <limits>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <system_error>
#include <type_traits>
#include <unordered_map>
#include <unordered_set>
#include <variant>
#include <vector>

#include <emscripten.h>
#include <inference-addon-cpp/Errors.hpp>
#include <nlohmann/json.hpp>
#include <qvac-fabric.h>

#include "addon/LlmErrors.hpp"
#include "handlers/GenerationParamHandlers.hpp"
#include "model-interface/ImagePixelLimit.hpp"
#include "model-interface/LlamaModel.hpp"
#include "model-interface/LoadFitNormalization.hpp"
#include "model-interface/SpeculativeRuntime.hpp"

using json = nlohmann::json;
using qvac_lib_inference_addon_llama::GenerationParamSource;
using qvac_lib_inference_addon_llama::LlamaFinetuningParams;

// The ggml backends are linked statically and register themselves, so there
// is no backends directory to load from. Bare gets these from @qvac/fabric.
extern "C" size_t qvac_fabric_load_backends(void) { return 0; }
extern "C" const char* qvac_fabric_backends_dir(void) { return ""; }

// Delivers one event to binding.browser.js. A nonzero return asks the running
// job to stop. Pointers arrive as BigInt in the Memory64 build, hence Number().
EM_JS(
    int, qvac_web_emit,
    (int handle, int jobId, const char* event, int eventSize,
     const char* payload, int payloadSize),
    {
      return Module.qvacEmit(
                 handle,
                 jobId,
                 UTF8ToString(Number(event), Number(eventSize), true),
                 UTF8ToString(Number(payload), Number(payloadSize), true))
                 ? 1
                 : 0;
    });

// Reads cancellation state owned by binding.browser.js without entering
// WebAssembly again while qvac_web_run is suspended.
EM_JS(int, qvac_web_cancelled, (int handle, int jobId), {
  return Module.qvacCancelled(handle, jobId) ? 1 : 0;
});

EM_JS(int, qvac_web_cancel_mode, (int handle, int jobId), {
  return Module.qvacCancelMode(handle, jobId) | 0;
});

EM_ASYNC_JS(
    int, qvac_web_persist_path, (int handle, const char* path, int pathSize), {
      try {
        await Module.qvacPersistPath(
            handle, UTF8ToString(Number(path), Number(pathSize), true));
        return 0;
      } catch {
        return -1;
      }
    });

namespace {

using Clock = std::chrono::steady_clock;

// Upper bound on how long a job runs without handing the event loop back, so
// postMessage (cancel) is serviced even when no GPU wait yields for us.
constexpr auto K_YIELD_INTERVAL = std::chrono::milliseconds(30);

std::unordered_map<int, std::unique_ptr<LlamaModel>> instances;
using StagedPromptMedia = std::vector<std::vector<uint8_t>>;
using StagedJobMedia = std::vector<StagedPromptMedia>;
std::unordered_map<int, std::unordered_map<int, StagedJobMedia>> stagedMedia;
struct BrowserJob {
  bool batch = false;
};
std::unordered_map<int, std::unordered_map<int, BrowserJob>> browserJobs;
std::unordered_set<int> browserFinetuneJobs;
struct BrowserCacheJob {
  std::string cacheKey;
  bool discard = false;
  std::future<LlamaModel::CooperativeCacheOutcome> done;
};
std::unordered_map<int, std::unordered_map<int, BrowserCacheJob>>
    browserCacheJobs;
int nextHandle = 1;
std::string lastResult = "{}";

bool hasLiveCacheOps(int handle) {
  const auto jobs = browserCacheJobs.find(handle);
  return jobs != browserCacheJobs.end() && !jobs->second.empty();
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
  lastResult = errorJson(error).dump();
  return -1;
}

LlamaModel& instance(int handle) {
  auto it = instances.find(handle);
  if (it == instances.end() || it->second == nullptr) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument, "Model is not loaded");
  }
  return *it->second;
}

StagedJobMedia takeStagedMedia(int handle, int jobId) {
  auto handleIt = stagedMedia.find(handle);
  if (handleIt == stagedMedia.end())
    return {};
  auto jobIt = handleIt->second.find(jobId);
  if (jobIt == handleIt->second.end())
    return {};
  StagedJobMedia job = std::move(jobIt->second);
  handleIt->second.erase(jobIt);
  if (handleIt->second.empty())
    stagedMedia.erase(handleIt);
  return job;
}

[[noreturn]] void wrongType(const char* key, const char* expected) {
  throw qvac_errors::StatusError(
      qvac_errors::general_error::InvalidArgument,
      std::string("Expected property ") + key + " to be of type " + expected);
}

// Mirrors JsArgsParser::getOptionalProperty: null and absent read as unset,
// any other type mismatch is an InvalidArgument.
GenerationParamSource jsonSource(const json& obj) {
  auto lookup = [&obj](const char* key) -> const json* {
    auto it = obj.find(key);
    return it == obj.end() || it->is_null() ? nullptr : &*it;
  };
  return GenerationParamSource{
      .number = [lookup](const char* key) -> std::optional<double> {
        const json* value = lookup(key);
        if (value == nullptr)
          return std::nullopt;
        if (!value->is_number())
          wrongType(key, "number");
        return value->get<double>();
      },
      .string = [lookup](const char* key) -> std::optional<std::string> {
        const json* value = lookup(key);
        if (value == nullptr)
          return std::nullopt;
        if (!value->is_string())
          wrongType(key, "string");
        return value->get<std::string>();
      },
      .boolean = [lookup](const char* key) -> std::optional<bool> {
        const json* value = lookup(key);
        if (value == nullptr)
          return std::nullopt;
        if (!value->is_boolean())
          wrongType(key, "boolean");
        return value->get<bool>();
      }};
}

// Same rules as parsePromptInputs in AddonJs.hpp; media arrives as a byte
// array because JSON has no binary type.
LlamaModel::Prompt
parsePrompt(const json& messages, bool hasExternalMedia = false) {
  using qvac_errors::StatusError;
  namespace general_error = qvac_errors::general_error;
  if (!messages.is_array()) {
    throw StatusError(
        general_error::InvalidArgument, "Expected an array of messages");
  }
  LlamaModel::Prompt prompt;
  for (const auto& message : messages) {
    const std::string type = message.value("type", "");
    if (type == "text") {
      if (!prompt.input.empty()) {
        throw StatusError(
            general_error::InvalidArgument, "Only one text input is allowed");
      }
      prompt.input = message.at("input").get<std::string>();
      prompt.prefill = message.value("prefill", false);
      if (auto it = message.find("generationParams");
          it != message.end() && !it->is_null()) {
        if (!it->is_object())
          wrongType("generationParams", "object");
        applyGenerationParamHandlers(jsonSource(*it), prompt.generationParams);
      }
      prompt.cacheKey = message.value("cacheKey", "");
      prompt.ephemeral = message.value("ephemeral", false);
      prompt.baseCacheKey = message.value("baseCacheKey", "");
    } else if (type == "media") {
      prompt.media.push_back(message.at("content").get<std::vector<uint8_t>>());
    } else {
      throw StatusError(
          general_error::InvalidArgument, "Unknown input type: " + type);
    }
  }
  if (prompt.input.empty() && prompt.media.empty() && !hasExternalMedia) {
    throw StatusError(
        general_error::InvalidArgument,
        "At least one of text or media input is required");
  }
  return prompt;
}

json statsJson(const qvac_lib_inference_addon_cpp::RuntimeStats& stats) {
  json out = json::object();
  for (const auto& [key, value] : stats) {
    std::visit([&out, &key](auto number) { out[key] = number; }, value);
  }
  return out;
}

void prependMedia(
    LlamaModel::Prompt& prompt, StagedPromptMedia&& stagedPromptMedia) {
  prompt.media.insert(
      prompt.media.begin(),
      std::make_move_iterator(stagedPromptMedia.begin()),
      std::make_move_iterator(stagedPromptMedia.end()));
}

std::function<void(const std::string&)> outputCallback(
    int handle, int jobId, std::optional<std::string> promptId = std::nullopt) {
  return
      [handle, jobId, promptId = std::move(promptId)](const std::string& text) {
        int stop = 0;
        if (promptId.has_value()) {
          const std::string payload = json{
              {"type", "batch_output"},
              {"id", *promptId},
              {"output", text}}.dump();
          stop = qvac_web_emit(
              handle,
              jobId,
              "BatchOutput",
              sizeof("BatchOutput") - 1,
              payload.data(),
              static_cast<int>(payload.size()));
        } else {
          stop = qvac_web_emit(
              handle,
              jobId,
              "Output",
              sizeof("Output") - 1,
              text.data(),
              static_cast<int>(text.size()));
        }
        if (stop != 0) {
          instance(handle).cancelById(
              static_cast<qvac_lib_inference_addon_cpp::JobId>(jobId));
        }
      };
}

void emitError(int handle, int jobId, const std::exception& error) {
  const std::string payload = errorJson(error).dump();
  qvac_web_emit(
      handle,
      jobId,
      "Error",
      sizeof("Error") - 1,
      payload.data(),
      static_cast<int>(payload.size()));
}

// Integers as the Bare binding reads them: an int64 (non-finite as 0, out of
// range saturated), then narrowed to the field.
int64_t toInt64(double value) {
  if (!std::isfinite(value))
    return 0;
  if (value <= static_cast<double>(std::numeric_limits<int64_t>::min()))
    return std::numeric_limits<int64_t>::min();
  if (value >= static_cast<double>(std::numeric_limits<int64_t>::max()))
    return std::numeric_limits<int64_t>::max();
  return static_cast<int64_t>(value);
}

// The keys FinetuneParamHandlers reads natively, through the same lookups the
// generation params use here: null and absent leave the default, another type
// is an InvalidArgument.
LlamaFinetuningParams parseFinetuneParams(const json& source) {
  if (!source.is_object())
    wrongType("params", "object");
  const GenerationParamSource lookup = jsonSource(source);
  const auto required = [&lookup](const char* key) {
    std::optional<std::string> value = lookup.string(key);
    if (!value.has_value())
      wrongType(key, "string");
    return std::move(*value);
  };
  const auto integer = [&lookup](const char* key, auto& field) {
    if (const auto value = lookup.number(key); value.has_value())
      field = static_cast<std::decay_t<decltype(field)>>(toInt64(*value));
  };
  const auto real = [&lookup](const char* key, auto& field) {
    if (const auto value = lookup.number(key); value.has_value())
      field = static_cast<std::decay_t<decltype(field)>>(*value);
  };
  const auto text = [&lookup](const char* key, std::string& field) {
    if (auto value = lookup.string(key); value.has_value())
      field = std::move(*value);
  };
  const auto flag = [&lookup](const char* key, bool& field) {
    if (const auto value = lookup.boolean(key); value.has_value())
      field = *value;
  };
  LlamaFinetuningParams params;
  params.outputParametersDir = required("outputParametersDir");
  params.trainDatasetDir = required("trainDatasetDir");
  integer("numberOfEpochs", params.numberOfEpochs);
  real("learningRate", params.learningRate);
  text("evalDatasetPath", params.evalDatasetPath);
  integer("contextLength", params.contextLength);
  integer("microBatchSize", params.microBatchSize);
  flag("assistantLossOnly", params.assistantLossOnly);
  text("checkpointSaveDir", params.checkpointSaveDir);
  text("loraModules", params.loraModules);
  integer("loraRank", params.loraRank);
  real("loraAlpha", params.loraAlpha);
  real("loraInitStd", params.loraInitStd);
  integer("loraSeed", params.loraSeed);
  text("chatTemplatePath", params.chatTemplatePath);
  integer("checkpointSaveSteps", params.checkpointSaveSteps);
  real("lrMin", params.lrMin);
  text("lrScheduler", params.lrScheduler);
  real("warmupRatio", params.warmupRatio);
  integer("batchSize", params.batchSize);
  real("weightDecay", params.weightDecay);
  flag("warmupStepsSet", params.warmupStepsSet);
  integer("warmupSteps", params.warmupSteps);
  flag("warmupRatioSet", params.warmupRatioSet);
  real("validationSplit", params.validationSplit);
  flag("useEvalDatasetForValidation", params.useEvalDatasetForValidation);
  return params;
}

json finetuneProgressJson(
    const llama_finetuning_helpers::FinetuneProgressStats& stats) {
  return json{
      {"type", "finetune_progress"},
      {"stats",
       {{"is_train", stats.isTrain},
        {"loss", stats.loss},
        {"loss_uncertainty", stats.lossUncertainty},
        {"accuracy", stats.accuracy},
        {"accuracy_uncertainty", stats.accuracyUncertainty},
        {"global_steps", stats.globalSteps},
        {"current_epoch", stats.currentEpoch},
        {"current_batch", stats.currentBatch},
        {"total_batches", stats.totalBatches},
        {"elapsed_ms", stats.elapsedMs},
        {"eta_ms", stats.etaMs}}}};
}

json finetuneTerminalJson(const FinetuneTerminalResult& result) {
  json payload{{"op", result.op}, {"status", result.status}};
  if (result.stats.has_value()) {
    const auto& stats = *result.stats;
    payload["stats"] = {
        {"train_loss", stats.trainLoss},
        {"train_loss_uncertainty", stats.trainLossUncertainty},
        {"val_loss", stats.valLoss},
        {"val_loss_uncertainty", stats.valLossUncertainty},
        {"train_accuracy", stats.trainAccuracy},
        {"train_accuracy_uncertainty", stats.trainAccuracyUncertainty},
        {"val_accuracy", stats.valAccuracy},
        {"val_accuracy_uncertainty", stats.valAccuracyUncertainty},
        {"learning_rate", stats.learningRate},
        {"global_steps", stats.globalSteps},
        {"epochs_completed", stats.epochsCompleted}};
  }
  return payload;
}

load_fit_normalization::ConfigMap parseConfig(const char* serialized) {
  load_fit_normalization::ConfigMap map;
  const json parsed = json::parse(serialized);
  if (!parsed.is_object())
    throw std::invalid_argument("Model config must be an object");
  for (const auto& [key, value] : parsed.items()) {
    if (!value.is_string())
      wrongType(key.c_str(), "string");
    map[key] = value.get<std::string>();
  }
  return map;
}

} // namespace

extern "C" {

EMSCRIPTEN_KEEPALIVE const char* qvac_web_result() {
  return lastResult.c_str();
}

// Returns a handle (> 0) or -1 with the error in qvac_web_result().
EMSCRIPTEN_KEEPALIVE int qvac_web_create(
    const char* path, const char* projectionPath, const char* config) {
  try {
    auto map = parseConfig(config);
    auto model = std::make_unique<LlamaModel>(
        std::string(path), std::string(projectionPath), std::move(map));
    const int handle = nextHandle++;
    instances.emplace(handle, std::move(model));
    return handle;
  } catch (const std::exception& error) {
    return fail(error);
  }
}

// Returns why the fit is unknown, checked in the native order (runFit in
// AddonJs.hpp): 0 no device memory reading, 2 LoRA adapter, 3 projector, 4 fit
// disabled; or -1 with the error in qvac_web_result(). binding.browser.js
// answers a cpu load (1) before calling this.
EMSCRIPTEN_KEEPALIVE int
qvac_web_validate_fit(const char* path, const char* config) {
  try {
    auto map = parseConfig(config);
    static_cast<void>(image_pixel_limit::takeMaxPixels(map));
    const auto speculativeConfig =
        qvac_lib_inference_addon_llama::speculative::parseSpeculativeConfig(
            map);
    qvac_lib_inference_addon_llama::speculative::requireDraftModelFile(
        speculativeConfig);
    ModelMetaData metadata;
    metadata.parse(path, qvac_lib_inference_addon_llama::errors::ADDON_ID);
    auto normalized = load_fit_normalization::normalizeLoadForFit(
        path,
        std::move(map),
        metadata,
        {},
        load_fit_normalization::productionDependencies(
            LlamaModel::llamaLogCallback));
    common_params params = std::move(normalized.params);
    qvac_lib_inference_addon_llama::speculative::applySpeculativeConfig(
        speculativeConfig, params);
    if (const std::string& draftPath = params.speculative.draft.mparams.path;
        !draftPath.empty()) {
      std::error_code error;
      std::FILE* file = std::filesystem::is_regular_file(draftPath, error)
                            ? std::fopen(draftPath.c_str(), "rb")
                            : nullptr;
      if (file == nullptr)
        throw std::invalid_argument("cannot open the draft model file");
      std::fclose(file);
    }
    if (!params.lora_adapters.empty()) {
      return 2;
    }
    if (!params.mmproj.path.empty()) {
      return 3;
    }
    if (params.tensor_buft_overrides.size() >
        llama_max_tensor_buft_overrides()) {
      throw std::invalid_argument(
          "the load sets more tensor buffer overrides than llama accepts");
    }
    if (!params.fit_params) {
      return 4;
    }
    if (const std::string mismatch =
            common_speculative_draft_mismatch(params, path);
        !mismatch.empty()) {
      throw std::invalid_argument(
          "the draft model does not match the model: " + mismatch);
    }
    return 0;
  } catch (const std::exception& error) {
    const qvac_errors::StatusError invalid(
        qvac_errors::general_error::InvalidArgument,
        std::string("assessFit: ") + error.what());
    return fail(invalid);
  }
}

EMSCRIPTEN_KEEPALIVE int qvac_web_activate(int handle) {
  try {
    instance(handle).waitForLoadInitialization();
    return 0;
  } catch (const std::exception& error) {
    return fail(error);
  }
}

EMSCRIPTEN_KEEPALIVE int
qvac_web_validate(int handle, const char* messages, int hasMedia) {
  try {
    instance(handle);
    parsePrompt(json::parse(messages), hasMedia != 0);
    return 0;
  } catch (const std::exception& error) {
    return fail(error);
  }
}

EMSCRIPTEN_KEEPALIVE int qvac_web_stage_media(
    int handle, int jobId, int promptIndex, int mediaIndex,
    const uint8_t* bytes, int size) {
  try {
    instance(handle);
    if (jobId < 0 || promptIndex < 0 || mediaIndex < 0 || size < 0 ||
        (size > 0 && bytes == nullptr)) {
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InvalidArgument,
          "Invalid staged media coordinates or buffer");
    }
    StagedJobMedia& job = stagedMedia[handle][jobId];
    const auto prompt = static_cast<size_t>(promptIndex);
    const auto media = static_cast<size_t>(mediaIndex);
    if (prompt >= job.size())
      job.resize(prompt + 1);
    if (media > job[prompt].size()) {
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InvalidArgument,
          "Staged media indices must be contiguous");
    }
    if (media == job[prompt].size())
      job[prompt].emplace_back();
    std::vector<uint8_t>& content = job[prompt][media];
    if (size == 0) {
      return 0;
    }
    content.insert(content.end(), bytes, bytes + size);
    return 0;
  } catch (const std::exception& error) {
    stagedMedia[handle].erase(jobId);
    if (stagedMedia[handle].empty())
      stagedMedia.erase(handle);
    return fail(error);
  }
}

// Runs one job to completion, streaming `Output` events and ending with a
// `JobEnded` (runtime stats) or `Error` event, all tagged with @p jobId.
EMSCRIPTEN_KEEPALIVE int
qvac_web_run(int handle, int jobId, const char* messages) {
  try {
    if (browserFinetuneJobs.contains(handle)) {
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InvalidArgument,
          "Inference is unavailable while finetuning");
    }
    LlamaModel& model = instance(handle);
    StagedJobMedia media = takeStagedMedia(handle, jobId);
    LlamaModel::Prompt prompt = parsePrompt(
        json::parse(messages), !media.empty() && !media.front().empty());
    if (media.size() > 1) {
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InvalidArgument,
          "Staged media contains an unknown prompt index");
    }
    if (!media.empty())
      prependMedia(prompt, std::move(media.front()));
    auto lastYield = Clock::now();
    auto cancelRequested = [handle, jobId, &lastYield] {
      if (Clock::now() - lastYield >= K_YIELD_INTERVAL) {
        emscripten_sleep(0);
        lastYield = Clock::now();
      }
      return qvac_web_cancelled(handle, jobId) != 0;
    };
    prompt.cancelRequested = cancelRequested;
    prompt.outputCallback =
        [&model, handle, jobId, cancelRequested](const std::string& text) {
          bool stop = qvac_web_emit(
                          handle,
                          jobId,
                          "Output",
                          sizeof("Output") - 1,
                          text.data(),
                          static_cast<int>(text.size())) != 0;
          if (!stop)
            stop = cancelRequested();
          if (stop)
            model.cancel();
        };
    model.process(std::any(std::move(prompt)));
    const std::string payload = statsJson(model.runtimeStats()).dump();
    qvac_web_emit(
        handle,
        jobId,
        "JobEnded",
        sizeof("JobEnded") - 1,
        payload.data(),
        static_cast<int>(payload.size()));
    return 0;
  } catch (const std::exception& error) {
    const std::string payload = errorJson(error).dump();
    qvac_web_emit(
        handle,
        jobId,
        "Error",
        sizeof("Error") - 1,
        payload.data(),
        static_cast<int>(payload.size()));
    return fail(error);
  }
}

// Admits one prompt or one explicit prompt batch without running inference.
// qvac_web_step() later advances every admitted group through the shared
// continuous-batching scheduler one decode quantum at a time.
EMSCRIPTEN_KEEPALIVE int
qvac_web_submit(int handle, int jobId, int isBatch, const char* data) {
  try {
    if (jobId <= 0) {
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InvalidArgument,
          "Cooperative inference requires a positive job id");
    }
    if (browserFinetuneJobs.contains(handle)) {
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InvalidArgument,
          "Inference is unavailable while finetuning");
    }
    LlamaModel& model = instance(handle);
    if (!model.supportsBatching()) {
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InvalidArgument,
          "Concurrent browser inference requires parallel >= 2");
    }

    StagedJobMedia media = takeStagedMedia(handle, jobId);
    const json parsed = json::parse(data);
    std::vector<LlamaModel::Prompt> prompts;
    BrowserJob job;
    job.batch = isBatch != 0;
    if (job.batch) {
      if (!parsed.is_array() || parsed.empty()) {
        throw qvac_errors::StatusError(
            qvac_errors::general_error::InvalidArgument,
            "Batch input must be a non-empty array");
      }
      prompts.reserve(parsed.size());
      for (size_t index = 0; index < parsed.size(); ++index) {
        const json& item = parsed[index];
        if (!item.is_object() || !item.contains("messages") ||
            !item.contains("id") || !item["id"].is_string()) {
          throw qvac_errors::StatusError(
              qvac_errors::general_error::InvalidArgument,
              "Each batch item requires a string id and messages array");
        }
        std::string promptId = item["id"].get<std::string>();
        LlamaModel::Prompt prompt = parsePrompt(
            item["messages"], index < media.size() && !media[index].empty());
        if (index < media.size())
          prependMedia(prompt, std::move(media[index]));
        prompt.outputCallback = outputCallback(handle, jobId, promptId);
        prompts.push_back(std::move(prompt));
      }
    } else {
      LlamaModel::Prompt prompt =
          parsePrompt(parsed, !media.empty() && !media.front().empty());
      if (!media.empty())
        prependMedia(prompt, std::move(media.front()));
      prompt.outputCallback = outputCallback(handle, jobId);
      prompts.push_back(std::move(prompt));
    }
    if (media.size() > prompts.size()) {
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InvalidArgument,
          "Staged media contains an unknown prompt index");
    }

    auto& jobs = browserJobs[handle];
    if (!jobs.emplace(jobId, std::move(job)).second) {
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InvalidArgument,
          "Duplicate live browser job id");
    }
    try {
      model.submitCooperative(
          prompts, static_cast<qvac_lib_inference_addon_cpp::JobId>(jobId));
    } catch (...) {
      jobs.erase(jobId);
      if (jobs.empty())
        browserJobs.erase(handle);
      throw;
    }
    return 0;
  } catch (const std::exception& error) {
    stagedMedia[handle].erase(jobId);
    if (stagedMedia[handle].empty())
      stagedMedia.erase(handle);
    return fail(error);
  }
}

EMSCRIPTEN_KEEPALIVE int qvac_web_step(int handle) {
  LlamaModel* model = nullptr;
  try {
    model = &instance(handle);
    (void)model->stepCooperative();

    auto handleIt = browserJobs.find(handle);
    if (handleIt == browserJobs.end())
      return 0;
    std::vector<int> ids;
    ids.reserve(handleIt->second.size());
    for (const auto& [id, unused] : handleIt->second) {
      (void)unused;
      ids.push_back(id);
    }
    for (const int id : ids) {
      auto jobIt = handleIt->second.find(id);
      if (jobIt == handleIt->second.end())
        continue;
      try {
        auto result = model->takeCooperative(
            static_cast<qvac_lib_inference_addon_cpp::JobId>(id));
        if (!result.has_value())
          continue;
        if (jobIt->second.batch) {
          const std::string payload = json(*result).dump();
          qvac_web_emit(
              handle,
              id,
              "BatchResult",
              sizeof("BatchResult") - 1,
              payload.data(),
              static_cast<int>(payload.size()));
        }
        const std::string stats =
            statsJson(model->consumeJobStats(
                          static_cast<qvac_lib_inference_addon_cpp::JobId>(id)))
                .dump();
        qvac_web_emit(
            handle,
            id,
            "JobEnded",
            sizeof("JobEnded") - 1,
            stats.data(),
            static_cast<int>(stats.size()));
        handleIt->second.erase(jobIt);
      } catch (const std::exception& error) {
        emitError(handle, id, error);
        handleIt->second.erase(jobIt);
      }
    }
    if (handleIt->second.empty()) {
      browserJobs.erase(handleIt);
      return 0;
    }
    return 1;
  } catch (const std::exception& error) {
    auto jobs = browserJobs.find(handle);
    if (model != nullptr && jobs != browserJobs.end()) {
      std::vector<int> ids;
      ids.reserve(jobs->second.size());
      for (const auto& [id, unused] : jobs->second) {
        (void)unused;
        ids.push_back(id);
        model->cancelById(static_cast<qvac_lib_inference_addon_cpp::JobId>(id));
      }
      try {
        while (model->stepCooperative()) {
        }
      } catch (...) {
      }
      for (const int id : ids) {
        try {
          (void)model->takeCooperative(
              static_cast<qvac_lib_inference_addon_cpp::JobId>(id));
        } catch (...) {
        }
        emitError(handle, id, error);
      }
      browserJobs.erase(jobs);
    }
    return fail(error);
  }
}

EMSCRIPTEN_KEEPALIVE int qvac_web_cancel_job(int handle, int jobId) {
  try {
    instance(handle).cancelById(
        static_cast<qvac_lib_inference_addon_cpp::JobId>(jobId));
    return 0;
  } catch (const std::exception& error) {
    return fail(error);
  }
}

EMSCRIPTEN_KEEPALIVE int qvac_web_active_slots(int handle) {
  try {
    return static_cast<int>(instance(handle).activeSlots());
  } catch (const std::exception& error) {
    return fail(error);
  }
}

EMSCRIPTEN_KEEPALIVE int
qvac_web_finetune(int handle, int jobId, const char* serializedParams) {
  bool registered = false;
  try {
    if (jobId <= 0 || browserFinetuneJobs.contains(handle) ||
        (browserJobs.contains(handle) && !browserJobs.at(handle).empty()) ||
        hasLiveCacheOps(handle)) {
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InvalidArgument,
          "Finetuning requires an idle model and a positive job id");
    }
    LlamaModel& model = instance(handle);
    LlamaModel::Prompt prompt;
    prompt.finetuningParams =
        parseFinetuneParams(json::parse(serializedParams));
    // Cancel mode 2 (pause) stops with a checkpoint.
    const auto stop = [jobId, &model](int mode) {
      model.setFinetuneCancelSavesCheckpoint(
          mode == 2, {static_cast<uint64_t>(jobId)});
      model.cancelById(jobId);
    };
    const auto stopIfCancelled = [handle, jobId, stop] {
      if (const int mode = qvac_web_cancel_mode(handle, jobId); mode != 0)
        stop(mode);
    };
    prompt.progressCallback =
        [handle, jobId, stop](
            const llama_finetuning_helpers::FinetuneProgressStats& stats) {
          const std::string payload = finetuneProgressJson(stats).dump();
          if (qvac_web_emit(
                  handle,
                  jobId,
                  "FinetuneProgress",
                  sizeof("FinetuneProgress") - 1,
                  payload.data(),
                  static_cast<int>(payload.size())) != 0) {
            stop(qvac_web_cancel_mode(handle, jobId));
          }
        };
    // Runs before each batch: hand the event loop back so a cancel or pause
    // posted to the worker is seen.
    prompt.controlCallback = [stopIfCancelled] {
      emscripten_sleep(0);
      stopIfCancelled();
    };
    prompt.checkpointCallback = [handle](const std::filesystem::path& path) {
      const std::string value = path.string();
      if (qvac_web_persist_path(
              handle, value.data(), static_cast<int>(value.size())) != 0) {
        throw std::runtime_error(
            "Unable to persist finetuning checkpoint to browser storage");
      }
    };

    registered = browserFinetuneJobs.insert(handle).second;
    model.jobStarting(jobId);
    emscripten_sleep(0);
    stopIfCancelled();
    const std::any output = model.process(std::any(std::move(prompt)), jobId);
    const auto& result = std::any_cast<const FinetuneTerminalResult&>(output);
    const std::string terminal = finetuneTerminalJson(result).dump();
    qvac_web_emit(
        handle,
        jobId,
        "JobEnded",
        sizeof("JobEnded") - 1,
        terminal.data(),
        static_cast<int>(terminal.size()));
    const std::string stats = statsJson(model.consumeJobStats(jobId)).dump();
    qvac_web_emit(
        handle,
        jobId,
        "JobEnded",
        sizeof("JobEnded") - 1,
        stats.data(),
        static_cast<int>(stats.size()));
    browserFinetuneJobs.erase(handle);
    return 0;
  } catch (const std::exception& error) {
    if (registered)
      browserFinetuneJobs.erase(handle);
    emitError(handle, jobId, error);
    return fail(error);
  }
}

EMSCRIPTEN_KEEPALIVE int qvac_web_cache_request(
    int handle, int operationId, const char* cacheKey, int discard) {
  try {
    if (browserFinetuneJobs.contains(handle)) {
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InvalidArgument,
          "Cache operations are unavailable while finetuning");
    }
    auto& operations = browserCacheJobs[handle];
    if (operationId <= 0 || operations.contains(operationId)) {
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InvalidArgument,
          "Invalid or duplicate browser cache operation id");
    }
    const bool shouldDiscard = discard != 0;
    std::string key(cacheKey);
    auto done = instance(handle).enqueueCooperativeCache(key, shouldDiscard);
    operations.emplace(
        operationId,
        BrowserCacheJob{
            .cacheKey = std::move(key),
            .discard = shouldDiscard,
            .done = std::move(done)});
    return 0;
  } catch (const std::exception& error) {
    return fail(error);
  }
}

EMSCRIPTEN_KEEPALIVE int qvac_web_cache_poll(int handle, int operationId) {
  try {
    auto handleIt = browserCacheJobs.find(handle);
    if (handleIt == browserCacheJobs.end()) {
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InvalidArgument,
          "Unknown browser cache operation id");
    }
    auto operationIt = handleIt->second.find(operationId);
    if (operationIt == handleIt->second.end()) {
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InvalidArgument,
          "Unknown browser cache operation id");
    }
    BrowserCacheJob& operation = operationIt->second;
    if (operation.done.wait_for(std::chrono::seconds(0)) !=
        std::future_status::ready) {
      return 1;
    }
    const auto outcome = operation.done.get();
    instance(handle).completeCooperativeCache(
        operation.cacheKey, operation.discard, outcome);
    handleIt->second.erase(operationIt);
    if (handleIt->second.empty())
      browserCacheJobs.erase(handleIt);
    return 0;
  } catch (const std::exception& error) {
    auto handleIt = browserCacheJobs.find(handle);
    if (handleIt != browserCacheJobs.end()) {
      handleIt->second.erase(operationId);
      if (handleIt->second.empty())
        browserCacheJobs.erase(handleIt);
    }
    return fail(error);
  }
}

EMSCRIPTEN_KEEPALIVE int qvac_web_save_cache(int handle, const char* cacheKey) {
  try {
    instance(handle).saveCache(cacheKey);
    return 0;
  } catch (const std::exception& error) {
    return fail(error);
  }
}

EMSCRIPTEN_KEEPALIVE int
qvac_web_discard_cache(int handle, const char* cacheKey) {
  try {
    instance(handle).discardCache(cacheKey);
    return 0;
  } catch (const std::exception& error) {
    return fail(error);
  }
}

EMSCRIPTEN_KEEPALIVE int qvac_web_flush_caches(int handle) {
  try {
    instance(handle).flushCachesForUnload();
    return 0;
  } catch (const std::exception& error) {
    return fail(error);
  }
}

EMSCRIPTEN_KEEPALIVE double
qvac_web_calc_tokens(int handle, const char* params) {
  try {
    const json parsed = json::parse(params);
    if (!parsed.is_object())
      wrongType("params", "object");
    const auto optionalString = [&parsed](const char* key) {
      const auto it = parsed.find(key);
      if (it == parsed.end() || it->is_null())
        return std::optional<std::string>{};
      if (!it->is_string())
        wrongType(key, "string");
      return std::optional<std::string>{it->get<std::string>()};
    };
    const LlamaModel::CalcTokensRequest request{
        .text = optionalString("text"),
        .history = optionalString("history"),
        .tools = optionalString("tools")};
    return static_cast<double>(instance(handle).calcTokens(request));
  } catch (const std::exception& error) {
    return fail(error);
  }
}

EMSCRIPTEN_KEEPALIVE int qvac_web_destroy(int handle) {
  try {
    if (auto jobs = browserJobs.find(handle);
        jobs != browserJobs.end() && !jobs->second.empty()) {
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InvalidArgument,
          "Cannot destroy a model with live browser jobs");
    }
    if (browserFinetuneJobs.contains(handle)) {
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InvalidArgument,
          "Cannot destroy a model with live browser finetuning");
    }
    if (hasLiveCacheOps(handle)) {
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InvalidArgument,
          "Cannot destroy a model with live browser cache operations");
    }
    stagedMedia.erase(handle);
    browserJobs.erase(handle);
    browserCacheJobs.erase(handle);
    instances.erase(handle);
    return 0;
  } catch (const std::exception& error) {
    return fail(error);
  }
}
}
