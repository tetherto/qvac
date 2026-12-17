#include <algorithm>
#include <atomic>
#include <cstdio>
#include <future>
#include <limits>
#include <map>
#include <mutex>
#include <string_view>

#include <bare.h>
#include <inference-addon-cpp/JsInterface.hpp>
#include <inference-addon-cpp/Logger.hpp>
#include <inference-addon-cpp/handlers/JsOutputHandlerImplementations.hpp>
#include <inference-addon-cpp/queue/OutputCallbackJs.hpp>
#include <inference-addon-cpp/queue/QueueCallbacks.hpp>
#include <qvac-addon/fabric-bind.h>
#include <qvac-fabric.h>
#include <qvac-server.h>

#include "addon/JsBatchIds.hpp"
#include "addon/LlmErrors.hpp"

namespace {
using namespace qvac_lib_inference_addon_cpp;
std::atomic<int> logVerbosity{0};

std::string stringify(js_env_t* env, js_value_t* value) {
  js_value_t *global, *json, *fn, *result;
  JS(js_get_global(env, &global));
  JS(js_get_named_property(env, global, "JSON", &json));
  JS(js_get_named_property(env, json, "stringify", &fn));
  JS(js_call_function(env, json, fn, 1, &value, &result));
  return js::String(env, result).as<std::string>(env);
}

js_value_t* parseJson(js_env_t* env, const std::string& value) {
  js_value_t *global, *json, *fn, *result;
  JS(js_get_global(env, &global));
  JS(js_get_named_property(env, global, "JSON", &json));
  JS(js_get_named_property(env, json, "parse", &fn));
  js_value_t* argument = js::String::create(env, value);
  JS(js_call_function(env, json, fn, 1, &argument, &result));
  return result;
}

template <typename... Args>
std::string formatMessage(const char* format, Args... args) {
  const int size = std::snprintf(nullptr, 0, format, args...);
  std::string out(size > 0 ? size : 0, '\0');
  std::snprintf(out.data(), out.size() + 1, format, args...);
  return out;
}

// Which legacy guard reported the overflow. The text engine checks in its
// batch prefill; the multimodal one checks in its single-sequence prefill at
// parallel 1 and in the batch scheduler's otherwise.
struct OverflowWording {
  bool multimodal = false;
  bool batch = false;
};

// Fabric reports the overflow detail without naming an addon. The SDK
// classifies this addon's context overflow, and reads its sizes, by the legacy
// engine's messages, so keep each guard's form.
std::string
contextOverflowMessage(std::string_view detail, OverflowWording wording = {}) {
  constexpr std::string_view prefix = "context overflow: ";
  if (detail.starts_with(prefix))
    detail.remove_prefix(prefix.size());
  const std::string text(detail);
  int cached = 0, cachedPos = 0, tokens = 0, positions = 0, ctx = 0, end = 0;
  const auto whole = [&] { return end == static_cast<int>(text.size()); };
  if (std::sscanf(
          text.c_str(),
          "cached tokens %d (%d positions) plus prompt tokens %d (%d "
          "positions) exceed the max context tokens %d%n",
          &cached,
          &cachedPos,
          &tokens,
          &positions,
          &ctx,
          &end) == 5 &&
      whole()) {
    if (!wording.multimodal)
      return formatMessage(
          "[TextLlm] context overflow at batch prefill step: cached tokens %d "
          "plus prompt tokens %d exceed the max context tokens %d\n",
          cached,
          tokens,
          ctx);
    if (!wording.batch)
      return formatMessage(
          "[MtmdLlm] context overflow at prefill step: cached %d positions / "
          "%d KV cells plus %d positions / %d KV cells of prompt exceed the "
          "max context tokens %d\n",
          cachedPos,
          cached,
          positions,
          tokens,
          ctx);
    return formatMessage(
        "[MtmdLlm] context overflow at batch prefill step: prompt spans %d "
        "positions / %d KV cells, max context tokens %d\n",
        cachedPos + positions,
        cached + tokens,
        ctx);
  }
  end = 0;
  if (std::sscanf(
          text.c_str(),
          "prompt tokens %d (%d positions), max context tokens %d%n",
          &tokens,
          &positions,
          &ctx,
          &end) == 3 &&
      whole()) {
    if (!wording.multimodal)
      return formatMessage(
          "[TextLlm] context overflow at batch prefill step: prompt tokens %d, "
          "max context tokens %d\n",
          tokens,
          ctx);
    if (!wording.batch)
      return formatMessage(
          "[MtmdLlm] context overflow at prefill step (%d tokens, %d "
          "positions, max %d)\n",
          tokens,
          positions,
          ctx);
    return formatMessage(
        "[MtmdLlm] context overflow at batch prefill step: prompt spans %d "
        "positions / %d KV cells, max context tokens %d\n",
        positions,
        tokens,
        ctx);
  }
  return "[TextLlm] context overflow at batch prefill step: " + text + "\n";
}

void check(int status, const char* error, OverflowWording wording = {}) {
  if (status == -2 || status == QVAC_FABRIC_SERVER_GENERATION_PARAMS_INVALID)
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument, error);
  if (status == QVAC_FABRIC_SERVER_CONTEXT_OVERFLOW)
    throw qvac_errors::StatusError(
        qvac_lib_inference_addon_llama::errors::ADDON_ID,
        qvac_lib_inference_addon_llama::errors::toString(
            qvac_lib_inference_addon_llama::errors::ContextOverflow),
        contextOverflowMessage(error, wording));
  if (status != 0)
    throw std::runtime_error(error);
}

struct Prompt {
  std::string json;
  std::vector<std::vector<uint8_t>> media;
  std::function<void(const std::string&)> output;
  // Fabric's token_logprobs JSON, delivered in order with the text.
  std::function<void(const std::string&)> logprobs;
  bool finetune = false;
};

struct JsonOutput {
  std::string json;
  bool training = false;
};
struct JsonOutputHandler : out_handl::JsBaseOutputHandler<JsonOutput> {
  JsonOutputHandler()
      : out_handl::JsBaseOutputHandler<JsonOutput>(
            [this](const JsonOutput& value) {
              auto* env = this->env_;
              auto* result = parseJson(env, value.json);
              if (value.training) {
                // Fabric sends non-finite numbers as JSON null. The training
                // API uses NaN for metrics that are not yet defined.
                auto stats = js::Object(env, result)
                                 .getProperty<js::Object>(env, "stats");
                for (auto key :
                     {"loss",
                      "loss_uncertainty",
                      "accuracy",
                      "accuracy_uncertainty",
                      "train_loss",
                      "train_loss_uncertainty",
                      "val_loss",
                      "val_loss_uncertainty",
                      "train_accuracy",
                      "train_accuracy_uncertainty",
                      "val_accuracy",
                      "val_accuracy_uncertainty",
                      "learning_rate"}) {
                  if (js::typeOf(env, stats.getProperty(env, key)) == js_null) {
                    stats.setProperty(
                        env,
                        key,
                        js::Number::create(
                            env, std::numeric_limits<double>::quiet_NaN()));
                  }
                }
              }
              return result;
            }) {}
};

Prompt readPrompt(js_env_t* env, js::Array messages) {
  Prompt prompt;
  auto sanitized = js::Array::create(env, messages.size(env));
  for (uint32_t i = 0; i < messages.size(env); ++i) {
    auto item = messages.get<js::Object>(env, i);
    auto type = item.getProperty<js::String>(env, "type").as<std::string>(env);
    if (type == "media") {
      prompt.media.push_back(
          item.getProperty<js::TypedArray<uint8_t>>(env, "content")
              .as<std::vector<uint8_t>>(env));
      auto descriptor = js::Object::create(env);
      descriptor.setProperty(env, "type", js::String::create(env, "media"));
      sanitized.set(env, i, descriptor);
    } else {
      sanitized.set(env, i, item);
    }
  }
  prompt.json = stringify(env, sanitized);
  return prompt;
}

// This adapter owns handles and JS delivery. All model execution is in Fabric.
class ServerModel final : public model::IModel,
                          public model::IModelAsyncLoad,
                          public model::IModelMultiprocessor,
                          public model::IModelCancel,
                          public model::IModelCancelById,
                          public model::IModelJobLifecycle,
                          public model::IModelJobStats {
  std::future<qvac_fabric_server*> loading_;
  qvac_fabric_server* server_ = nullptr;
  mutable std::mutex statsMutex_;
  mutable std::map<JobId, RuntimeStats> stats_;
  std::map<JobId, size_t> weights_;
  unsigned parallel_;
  OverflowWording overflowWording_;

public:
  explicit ServerModel(std::string config, unsigned parallel, bool multimodal)
      : loading_(
            std::async(
                std::launch::async,
                [config = std::move(config)] {
                  qvac_fabric_load_backends();
                  char error[2048]{};
                  int status = 0;
                  auto* server = qvac_fabric_server_create_ex(
                      config.data(),
                      config.size(),
                      &status,
                      error,
                      sizeof(error));
                  check(status, error);
                  if (!server)
                    throw std::runtime_error(error);
                  return server;
                })),
        parallel_(parallel), overflowWording_{multimodal, parallel > 1} {}

  unsigned parallel() const { return parallel_; }
  void remember(JobId id, size_t weight) {
    std::lock_guard lock(statsMutex_);
    weights_[id] = weight;
  }
  size_t activeSlots(const std::vector<JobId>& live) {
    std::lock_guard lock(statsMutex_);
    size_t total = 0;
    for (auto it = weights_.begin(); it != weights_.end();) {
      if (std::find(live.begin(), live.end(), it->first) == live.end())
        it = weights_.erase(it);
      else {
        total += it->second;
        ++it;
      }
    }
    return total;
  }

  ~ServerModel() override {
    if (loading_.valid()) {
      try {
        server_ = loading_.get();
      } catch (...) {
      }
    }
    qvac_fabric_server_destroy(server_);
  }

  std::string getName() const override { return "FabricServerModel"; }
  void waitForLoadInitialization() override {
    if (loading_.valid())
      server_ = loading_.get();
    if (!server_)
      throw std::runtime_error("Fabric server is not loaded");
  }
  void setWeightsForFile(
      const std::string&,
      std::unique_ptr<std::basic_streambuf<char>>&&) override {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument,
        "Weight streaming is no longer supported. Pass a disk path; for a "
        "sharded model, pass only the first shard path.");
  }
  void jobStarting(JobId id) override {
    char error[2048]{};
    check(
        qvac_fabric_server_job_begin(server_, id, error, sizeof(error)), error);
  }
  void cancel() const override { qvac_fabric_server_cancel_all(server_); }
  void setCancelCheckpoint(JobId id, bool save) {
    qvac_fabric_server_job_set_pause_checkpoint(server_, id, save);
  }
  void cancelById(JobId id) const override {
    qvac_fabric_server_job_cancel(server_, id);
  }
  // The JS event mapper recognizes scheduler completion by the TPS field,
  // including jobs such as training that have no inference timing snapshot.
  RuntimeStats runtimeStats() const override { return {{"TPS", 0.0}}; }
  RuntimeStats consumeJobStats(JobId id) const override {
    std::lock_guard lock(statsMutex_);
    auto found = stats_.find(id);
    if (found == stats_.end())
      return {};
    auto result = std::move(found->second);
    stats_.erase(found);
    return result;
  }
  std::any process(const std::any&) override {
    throw std::runtime_error("Fabric server requires a tagged job");
  }
  std::any process(const std::any& input, JobId id) override {
    const auto& prompt = std::any_cast<const Prompt&>(input);
    qvac_fabric_server_stats stats{};
    stats.struct_size = sizeof(stats);
    char error[2048]{};
    struct Output {
      const Prompt& prompt;
      std::exception_ptr error;
      std::string terminal;
    } output{prompt, {}, {}};
    std::vector<qvac_fabric_server_media> media;
    media.reserve(prompt.media.size());
    for (const auto& bytes : prompt.media)
      media.push_back({bytes.data(), bytes.size()});
    const auto callback =
        [](const char* data, size_t size, void* user) noexcept {
          auto& out = *static_cast<Output*>(user);
          try {
            out.prompt.output(std::string(data, size));
          } catch (...) {
            out.error = std::current_exception();
          }
        };
    if (prompt.finetune) {
      check(
          qvac_fabric_server_finetune_ex(
              server_,
              id,
              prompt.json.data(),
              prompt.json.size(),
              callback,
              [](const char* data, size_t size, void* user) noexcept {
                auto& out = *static_cast<Output*>(user);
                try {
                  out.terminal.assign(data, size);
                } catch (...) {
                  out.error = std::current_exception();
                }
              },
              &output,
              error,
              sizeof(error)),
          error);
      if (output.error)
        std::rethrow_exception(output.error);
      if (output.terminal.empty())
        throw std::runtime_error("Fabric returned no training result");
      return JsonOutput{std::move(output.terminal), true};
    }
    check(
        qvac_fabric_server_run_ex(
            server_,
            id,
            prompt.json.data(),
            prompt.json.size(),
            media.data(),
            media.size(),
            callback,
            [](const char* data, size_t size, void* user) noexcept {
              auto& out = *static_cast<Output*>(user);
              try {
                if (out.prompt.logprobs)
                  out.prompt.logprobs(std::string(data, size));
              } catch (...) {
                out.error = std::current_exception();
              }
            },
            &output,
            &stats,
            error,
            sizeof(error)),
        error,
        overflowWording_);
    if (output.error)
      std::rethrow_exception(output.error);
    RuntimeStats snapshot{
        {"TTFT", stats.ttft_ms},
        {"TPS", stats.tokens_per_second},
        {"ppTPS", stats.prompt_tokens_per_second},
        {"CacheTokens", stats.cached_tokens},
        {"promptTokens", stats.prompt_tokens},
        {"generatedTokens", stats.generated_tokens},
        {"toolDefinitionsDropped", stats.tool_definitions_dropped},
        {"backendDevice", int64_t(stats.backend_device)},
        {"stopReason", int64_t(stats.stop_reason)}};
    snapshot.emplace_back("avgConcurrentSeq", stats.avg_concurrent_seq);
    snapshot.emplace_back("visionEncodeMs", stats.vision_encode_ms);
    snapshot.emplace_back("visionEncodeTiles", stats.vision_encode_tiles);
    if (stats.speculative) {
      snapshot.emplace_back("draftTokens", stats.draft_tokens);
      snapshot.emplace_back("draftAcceptedTokens", stats.draft_accepted_tokens);
    }
    std::lock_guard lock(statsMutex_);
    stats_.emplace(id, std::move(snapshot));
    return {};
  }
  int64_t countTokens(const std::string& json) {
    char error[2048]{};
    int64_t count = 0;
    const auto status = qvac_fabric_server_count_tokens(
        server_, json.data(), json.size(), &count, error, sizeof(error));
    check(status, ("calcTokens: " + std::string(error)).c_str());
    return count;
  }
  void cache(const std::string& key, bool discard) {
    char error[2048]{};
    check(
        qvac_fabric_server_cache(
            server_, key.data(), key.size(), discard, error, sizeof(error)),
        error);
  }
};

js_value_t* createInstance(js_env_t* env, js_callback_info_t* info) try {
  JsArgsParser args(env, info);
  if (qvac_fabric_server_abi() != 2)
    throw std::runtime_error("Fabric server ABI mismatch");
  auto config = args.getSubmap(1, "config");
  if (auto verbosity = config.find("verbosity"); verbosity != config.end())
    logVerbosity.store(std::clamp(std::stoi(verbosity->second), 0, 3));
  unsigned parallel = 1;
  if (auto found = config.find("parallel"); found != config.end()) {
    size_t end = 0;
    auto value = std::stoul(found->second, &end);
    if (end != found->second.size() || value < 1 || value > 256)
      throw std::invalid_argument("parallel must be between 1 and 256");
    parallel = static_cast<unsigned>(value);
  }
  auto projection =
      js::Object(env, args.get(1, "configuration"))
          .getOptionalProperty<js::String>(env, "projectionPath");
  const bool multimodal =
      projection.has_value() && !projection->as<std::string>(env).empty();
  std::unique_ptr<model::IModel> model = std::make_unique<ServerModel>(
      stringify(env, args.get(1, "configuration")), parallel, multimodal);
  auto scheduler = std::make_unique<MultiJobScheduler>(
      dynamic_cast<model::IModelMultiprocessor*>(model.get()),
      parallel,
      dynamic_cast<model::IModelCancel*>(model.get()),
      dynamic_cast<model::IModelCancelById*>(model.get()));
  out_handl::OutputHandlers<out_handl::JsOutputHandlerInterface> handlers;
  handlers.add(std::make_shared<out_handl::JsStringOutputHandler>());
  handlers.add(std::make_shared<JsonOutputHandler>());
  auto callback = std::make_unique<OutputCallBackJs>(
      env,
      args.get(0, "owner"),
      args.getFunction(2, "outputCallback"),
      std::move(handlers));
  return JsInterface::createInstance(
      env,
      std::make_unique<AddonJs>(
          env, std::move(callback), std::move(model), std::move(scheduler)));
}
JSCATCH

js_value_t* runJob(js_env_t* env, js_callback_info_t* info) try {
  JsArgsParser args(env, info);
  auto addon = JsInterface::getInstance(env, args.get(0, "instance")).addonCpp;
  auto& model = dynamic_cast<ServerModel&>(addon->model.get());
  auto messages = js::Array(env, args.get(1, "messages"));
  const bool batch =
      messages.size(env) && messages.get<js::Object>(env, 0)
                                .getOptionalProperty<js::Array>(env, "messages")
                                .has_value();
  auto idPromise = std::make_shared<std::promise<JobId>>();
  const auto future = idPromise->get_future().share();
  Prompt prompt;
  qvac_lib_inference_addon_llama::JsBatchIds batchIds;
  if (batch) {
    if (model.parallel() < 2)
      throw std::invalid_argument("Batch run() requires parallel >= 2");
    batchIds.reset(messages.size(env));
    auto items = js::Array::create(env, messages.size(env));
    for (uint32_t i = 0; i < messages.size(env); ++i) {
      auto item = messages.get<js::Object>(env, i);
      const auto& id = batchIds.resolveAndTrack(env, item);
      auto input =
          readPrompt(env, item.getProperty<js::Array>(env, "messages"));
      auto encoded = js::Object::create(env);
      encoded.setProperty(env, "id", js::String::create(env, id));
      encoded.setProperty(env, "messages", parseJson(env, input.json));
      encoded.setProperty(
          env,
          "mediaCount",
          js::Number::create(env, static_cast<double>(input.media.size())));
      items.set(env, i, encoded);
      for (auto& bytes : input.media)
        prompt.media.push_back(std::move(bytes));
    }
    prompt.json = stringify(env, items);
    auto output = makeQueueCallback<JsonOutput>(addon->outputQueue, future);
    auto chunk = makeQueueCallback<JsonOutput>(addon->outputQueue);
    prompt.output = [output = std::move(output),
                     chunk = std::move(chunk)](const std::string& json) {
      // The established JS interface routes streaming chunks by sequence id,
      // and the terminal array by the binding-assigned group job id.
      if (!json.empty() && json.front() == '[')
        output({json});
      else
        chunk({json});
    };
  } else {
    prompt = readPrompt(env, messages);
    prompt.output = makeQueueCallback<std::string>(addon->outputQueue, future);
    auto logprobs = makeQueueCallback<JsonOutput>(addon->outputQueue, future);
    prompt.logprobs = [logprobs = std::move(logprobs)](
                          const std::string& json) { logprobs({json}); };
  }
  auto id = addon->runJob(std::move(prompt));
  if (id)
    model.remember(*id, batch ? messages.size(env) : 1);
  idPromise->set_value(id.value_or(kNoJobId));
  auto result = js::Object::create(env);
  result.setProperty(env, "accepted", js::Boolean::create(env, id.has_value()));
  if (batch)
    result.setProperty(env, "ids", batchIds.toJsArray(env));
  if (id)
    result.setProperty(env, "id", js::Number::create(env, *id));
  return result;
}
JSCATCH

js_value_t* activeSlots(js_env_t* env, js_callback_info_t* info) try {
  JsArgsParser args(env, info);
  auto addon = JsInterface::getInstance(env, args.get(0, "instance")).addonCpp;
  auto& model = dynamic_cast<ServerModel&>(addon->model.get());
  return js::Number::create(
      env,
      static_cast<double>(
          model.parallel() > 1 ? model.activeSlots(addon->liveJobIds()) : 0));
}
JSCATCH

js_value_t* calcTokens(js_env_t* env, js_callback_info_t* info) try {
  JsArgsParser args(env, info);
  auto addon = JsInterface::getInstance(env, args.get(0, "instance")).addonCpp;
  auto json = stringify(env, args.get(1, "input"));
  return js::JsAsyncTask::run(
      env,
      [addon, json = std::move(json)] {
        return dynamic_cast<ServerModel&>(addon->model.get()).countTokens(json);
      },
      [](js_env_t* targetEnv, const int64_t& count) {
        return js::Number::create(targetEnv, static_cast<double>(count));
      });
}
JSCATCH

js_value_t* activate(js_env_t* env, js_callback_info_t* info) try {
  JsArgsParser args(env, info);
  auto addon = JsInterface::getInstance(env, args.get(0, "instance")).addonCpp;
  return js::JsAsyncTask::run(env, [addon] { addon->activate(); });
}
JSCATCH

js_value_t* cancel(js_env_t* env, js_callback_info_t* info) try {
  JsArgsParser args(env, info);
  auto addon = JsInterface::getInstance(env, args.get(0, "instance")).addonCpp;
  auto ids = addon->liveJobIds();
  const bool save = args.getIntegralOptional<int>(1).value_or(1) != 0;
  return js::JsAsyncTask::run(env, [addon, ids = std::move(ids), save] {
    auto& model = dynamic_cast<ServerModel&>(addon->model.get());
    for (auto id : ids)
      model.setCancelCheckpoint(id, save);
    addon->cancelJobs(ids);
  });
}
JSCATCH

js_value_t* finetune(js_env_t* env, js_callback_info_t* info) try {
  JsArgsParser args(env, info);
  auto addon = JsInterface::getInstance(env, args.get(0, "instance")).addonCpp;
  auto promise = std::make_shared<std::promise<JobId>>();
  const auto future = promise->get_future().share();
  Prompt prompt;
  prompt.finetune = true;
  prompt.json = stringify(env, args.get(1, "finetuningParams"));
  auto output = makeQueueCallback<JsonOutput>(addon->outputQueue, future);
  prompt.output = [output = std::move(output)](const std::string& json) {
    output({json, true});
  };
  auto id = addon->runExclusiveJob(std::move(prompt));
  promise->set_value(id.value_or(kNoJobId));
  if (!id)
    return js::Boolean::create(env, false);
  return js::Number::create(env, *id);
}
JSCATCH

js_value_t* cache(js_env_t* env, js_callback_info_t* info, bool discard) {
  JsArgsParser args(env, info);
  auto addon = JsInterface::getInstance(env, args.get(0, "instance")).addonCpp;
  auto key = js::String(env, args.get(1, "cacheKey")).as<std::string>(env);
  return js::JsAsyncTask::run(env, [addon, key = std::move(key), discard] {
    dynamic_cast<ServerModel&>(addon->model.get()).cache(key, discard);
  });
}

js_value_t* saveCache(js_env_t* env, js_callback_info_t* info) try {
  return cache(env, info, false);
}
JSCATCH

js_value_t* discardCache(js_env_t* env, js_callback_info_t* info) try {
  return cache(env, info, true);
}
JSCATCH

js_value_t* assessFit(js_env_t* env, js_callback_info_t* info) try {
  JsArgsParser args(env, info);
  auto request = stringify(env, args.get(0, "request"));
  return js::JsAsyncTask::run(
      env,
      [request = std::move(request)] {
        qvac_fabric_load_backends();
        struct Result {
          std::string json;
          std::exception_ptr error;
        } result;
        char error[2048]{};
        const auto status = qvac_fabric_server_assess_fit(
            request.data(),
            request.size(),
            [](const char* data, size_t size, void* user) noexcept {
              auto& result = *static_cast<Result*>(user);
              try {
                result.json.assign(data, size);
              } catch (...) {
                result.error = std::current_exception();
              }
            },
            &result,
            error,
            sizeof(error));
        if (result.error)
          std::rethrow_exception(result.error);
        check(status, error);
        return result.json;
      },
      [](js_env_t* targetEnv, const std::string& json) {
        return parseJson(targetEnv, json);
      });
}
JSCATCH

js_value_t* exportBinding(js_env_t* env, js_value_t* target) {
  if (!qvacAddonBindFabric()) {
    js_throw_error(env, nullptr, "failed to bind " QVAC_FABRIC_MODULE_NAME);
    return nullptr;
  }
  qvac_fabric_server_set_logger(
      [](int32_t priority, const char* message, void*) noexcept {
        if (priority <= logVerbosity.load()) {
          try {
            QLOG(priority, std::string("[Llama.cpp] ") + message);
          } catch (...) {
          }
        }
      },
      nullptr);
  struct Export {
    const char* name;
    js_function_cb callback;
  };
  for (const auto& item :
       {Export{"createInstance", createInstance},
        {"runJob", runJob},
        {"activate", activate},
        {"activeJobs", JsInterface::activeJobs},
        {"activeSlots", activeSlots},
        {"cancel", cancel},
        {"cancelJob", JsInterface::cancel},
        {"calcTokens", calcTokens},
        {"destroyInstance", JsInterface::destroyInstance},
        {"setLogger", JsInterface::setLogger},
        {"releaseLogger", JsInterface::releaseLogger},
        {"saveCache", saveCache},
        {"discardCache", discardCache},
        {"finetune", finetune},
        {"assessFit", assessFit}}) {
    js_value_t* function;
    if (js_create_function(
            env, item.name, -1, item.callback, nullptr, &function) != 0 ||
        js_set_named_property(env, target, item.name, function) != 0)
      return nullptr;
  }
  return target;
}
} // namespace

BARE_MODULE(qvac_llama_server_poc, exportBinding)
