#include <future>
#include <map>
#include <mutex>

#include <bare.h>
#include <inference-addon-cpp/JsInterface.hpp>
#include <inference-addon-cpp/handlers/JsOutputHandlerImplementations.hpp>
#include <inference-addon-cpp/queue/OutputCallbackJs.hpp>
#include <inference-addon-cpp/queue/QueueCallbacks.hpp>
#include <qvac-addon/fabric-bind.h>
#include <qvac-fabric.h>
#include <qvac-server.h>

namespace {
using namespace qvac_lib_inference_addon_cpp;

std::string stringify(js_env_t* env, js_value_t* value) {
  js_value_t *global, *json, *fn, *result;
  JS(js_get_global(env, &global));
  JS(js_get_named_property(env, global, "JSON", &json));
  JS(js_get_named_property(env, json, "stringify", &fn));
  JS(js_call_function(env, json, fn, 1, &value, &result));
  return js::String(env, result).as<std::string>(env);
}

void check(int status, const char* error) {
  if (status != 0)
    throw std::runtime_error(error);
}

struct Prompt {
  std::string json;
  std::function<void(const std::string&)> output;
};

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

public:
  explicit ServerModel(std::string config)
      : loading_(std::async(std::launch::async, [config = std::move(config)] {
          qvac_fabric_load_backends();
          char error[2048]{};
          auto* server = qvac_fabric_server_create(
              config.data(), config.size(), error, sizeof(error));
          if (!server)
            throw std::runtime_error(error);
          return server;
        })) {}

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
    throw std::runtime_error("server PoC: weight streaming is not implemented");
  }
  void jobStarting(JobId id) override {
    char error[2048]{};
    check(
        qvac_fabric_server_job_begin(server_, id, error, sizeof(error)), error);
  }
  void cancel() const override { qvac_fabric_server_cancel_all(server_); }
  void cancelById(JobId id) const override {
    qvac_fabric_server_job_cancel(server_, id);
  }
  RuntimeStats runtimeStats() const override { return {}; }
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
    } output{prompt, {}};
    check(
        qvac_fabric_server_run(
            server_,
            id,
            prompt.json.data(),
            prompt.json.size(),
            [](const char* data, size_t size, void* user) noexcept {
              auto& out = *static_cast<Output*>(user);
              try {
                out.prompt.output(std::string(data, size));
              } catch (...) {
                out.error = std::current_exception();
              }
            },
            &output,
            &stats,
            error,
            sizeof(error)),
        error);
    if (output.error)
      std::rethrow_exception(output.error);
    RuntimeStats snapshot{
        {"TTFT", stats.ttft_ms},
        {"TPS", stats.tokens_per_second},
        {"ppTPS", stats.prompt_tokens_per_second},
        {"CacheTokens", stats.cached_tokens},
        {"promptTokens", stats.prompt_tokens},
        {"generatedTokens", stats.generated_tokens},
        {"backendDevice", int64_t(stats.backend_device)}};
    std::lock_guard lock(statsMutex_);
    stats_.emplace(id, std::move(snapshot));
    return {};
  }
  int64_t countTokens(const std::string& json) {
    char error[2048]{};
    int64_t count = 0;
    check(
        qvac_fabric_server_count_tokens(
            server_, json.data(), json.size(), &count, error, sizeof(error)),
        error);
    return count;
  }
};

js_value_t* createInstance(js_env_t* env, js_callback_info_t* info) try {
  JsArgsParser args(env, info);
  if (qvac_fabric_server_abi() != 1)
    throw std::runtime_error("Fabric server ABI mismatch");
  auto config = args.getSubmap(1, "config");
  unsigned parallel = 1;
  if (auto found = config.find("parallel"); found != config.end()) {
    size_t end = 0;
    auto value = std::stoul(found->second, &end);
    if (end != found->second.size() || value < 1 || value > 256)
      throw std::invalid_argument("parallel must be between 1 and 256");
    parallel = static_cast<unsigned>(value);
  }
  std::unique_ptr<model::IModel> model = std::make_unique<ServerModel>(
      stringify(env, args.get(1, "configuration")));
  auto scheduler = std::make_unique<MultiJobScheduler>(
      dynamic_cast<model::IModelMultiprocessor*>(model.get()),
      parallel,
      dynamic_cast<model::IModelCancel*>(model.get()),
      dynamic_cast<model::IModelCancelById*>(model.get()));
  out_handl::OutputHandlers<out_handl::JsOutputHandlerInterface> handlers;
  handlers.add(std::make_shared<out_handl::JsStringOutputHandler>());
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
  auto messages = js::Array(env, args.get(1, "messages"));
  if (messages.size(env) &&
      messages.get<js::Object>(env, 0).getOptionalProperty<js::Array>(
          env, "messages")) {
    throw std::runtime_error("server PoC: batch inference is not implemented");
  }
  auto idPromise = std::make_shared<std::promise<JobId>>();
  Prompt prompt{
      stringify(env, args.get(1, "messages")),
      makeQueueCallback<std::string>(
          addon->outputQueue, idPromise->get_future().share())};
  auto id = addon->runJob(std::move(prompt));
  idPromise->set_value(id.value_or(kNoJobId));
  auto result = js::Object::create(env);
  result.setProperty(env, "accepted", js::Boolean::create(env, id.has_value()));
  if (id)
    result.setProperty(env, "id", js::Number::create(env, *id));
  return result;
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
  return JsInterface::getInstance(env, args.get(0, "instance")).cancelJob();
}
JSCATCH

js_value_t* unsupported(js_env_t* env, js_callback_info_t*) {
  js_throw_error(
      env,
      nullptr,
      "server PoC: batch, cache, fit and fine-tuning APIs are not implemented");
  return nullptr;
}

js_value_t* exportBinding(js_env_t* env, js_value_t* target) {
  if (!qvacAddonBindFabric()) {
    js_throw_error(env, nullptr, "failed to bind " QVAC_FABRIC_MODULE_NAME);
    return nullptr;
  }
  struct Export {
    const char* name;
    js_function_cb callback;
  };
  for (const auto& item :
       {Export{"createInstance", createInstance},
        {"runJob", runJob},
        {"activate", activate},
        {"activeJobs", JsInterface::activeJobs},
        {"activeSlots", JsInterface::activeJobs},
        {"cancel", cancel},
        {"cancelJob", JsInterface::cancel},
        {"calcTokens", calcTokens},
        {"destroyInstance", JsInterface::destroyInstance},
        {"setLogger", JsInterface::setLogger},
        {"releaseLogger", JsInterface::releaseLogger},
        {"saveCache", unsupported},
        {"discardCache", unsupported},
        {"finetune", unsupported},
        {"assessFit", unsupported}}) {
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
