#include <any>
#include <array>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>

#include <bare.h>
#include <js.h>

#include "inference-addon-cpp/JsInterface.hpp"
#include "inference-addon-cpp/JsUtils.hpp"
#include "inference-addon-cpp/ModelInterfaces.hpp"
#include "inference-addon-cpp/addon/AddonJs.hpp"
#include "inference-addon-cpp/handlers/JsOutputHandlerImplementations.hpp"
#include "inference-addon-cpp/queue/OutputCallbackJs.hpp"

namespace {

namespace addon_cpp = qvac_lib_inference_addon_cpp;
namespace js = qvac_lib_inference_addon_cpp::js;

class EchoModel : public addon_cpp::model::IModel {
public:
  std::string getName() const override { return "EchoModel"; }

  std::any process(const std::any& input) override {
    return std::any_cast<std::string>(input);
  }

  addon_cpp::RuntimeStats runtimeStats() const override { return {}; }
};

class StatsModel : public EchoModel {
public:
  std::string getName() const override { return "StatsModel"; }

  addon_cpp::RuntimeStats runtimeStats() const override {
    return {
        {"totalTime", 1.5},
        {"totalTokens", int64_t{7}},
        {"backendName", std::string{"cuda,vulkan"}}};
  }
};

/// Multi-job model whose in-flight jobs block until cancelled. cancel() is
/// deliberately slow so the cancel JsAsyncTask stays alive while the JS
/// thread runs destroyInstance(), making the task's captured
/// shared_ptr<AddonCpp> the last owner: ~AddonCpp then runs on the task
/// thread with terminal events still queued.
class BlockingModel : public addon_cpp::model::IModel,
                      public addon_cpp::model::IModelMultiprocessor,
                      public addon_cpp::model::IModelCancel {
  mutable std::mutex mtx_;
  mutable std::condition_variable cv_;
  mutable bool cancelled_ = false;

public:
  std::string getName() const override { return "BlockingModel"; }

  addon_cpp::RuntimeStats runtimeStats() const override { return {}; }

  std::any process(const std::any& input) override { return input; }

  std::any process(const std::any&, addon_cpp::JobId) override {
    std::unique_lock lk{mtx_};
    cv_.wait(lk, [this] { return cancelled_; });
    throw std::runtime_error("Job cancelled");
  }

  void cancel() const override {
    std::this_thread::sleep_for(std::chrono::milliseconds(30));
    {
      std::scoped_lock lk{mtx_};
      cancelled_ = true;
    }
    cv_.notify_all();
  }
};

thread_local std::thread::id moduleInitThreadId;

struct Gate {
  std::mutex mtx;
  std::condition_variable cv;
  bool loopReleased = false;
  bool cancelReleased = false;
  bool holdCancel = false;
  std::thread::id creator;
  std::atomic_int started{0}, queued{0}, teardown{0}, cancelEntered{0};
  std::atomic_int cancelled{0}, finished{0}, destroyed{0}, late{0};
  std::atomic_int callbacks{0}, callbacksAfterTeardown{0}, offLoop{0};
  std::atomic_int retiredHandles{0}, ownersReleased{0};
  std::atomic_int stopEntered{0}, stopFinished{0};
  std::atomic_int weightsRead{0};
};
std::array<Gate, 2> gates;

class GatedOutputCallback : public addon_cpp::OutputCallBackInterface {
  Gate& gate_;
  std::unique_ptr<addon_cpp::OutputCallBackJs> callback_;

public:
  GatedOutputCallback(
      Gate& gate, std::unique_ptr<addon_cpp::OutputCallBackJs> cb)
      : gate_(gate), callback_(std::move(cb)) {}
  void initializeProcessingThread(
      std::shared_ptr<addon_cpp::OutputQueue> q) override {
    callback_->initializeProcessingThread(std::move(q));
  }
  void notify() override { callback_->notify(); }
  void stop() override {
    gate_.stopEntered = 1;
    gate_.cv.notify_all();
    callback_->stop();
    gate_.stopFinished = 1;
  }
};

std::vector<uv_handle_t*> handles(uv_loop_t* loop) {
  std::vector<uv_handle_t*> result;
  uv_walk(
      loop,
      [](uv_handle_t* h, void* data) {
        static_cast<std::vector<uv_handle_t*>*>(data)->push_back(h);
      },
      &result);
  return result;
}

// Pin the environment independently of the implementation under test. Observe
// actual loop handle removal and native ownership, rather than treating process
// exit as proof of cleanup. This hook does not call into JavaScript.
struct RetirementProbe {
  uv_async_t async{};
  js_deferred_teardown_t* teardown = nullptr;
  Gate* gate;
  std::weak_ptr<addon_cpp::AddonCpp> native;
  std::vector<uv_handle_t*> tracked;

  static void check(uv_async_t* async) {
    auto* self = static_cast<RetirementProbe*>(async->data);
    const auto live = handles(async->loop);
    for (auto* tracked : self->tracked) {
      if (std::find(live.begin(), live.end(), tracked) != live.end()) {
        uv_async_send(async);
        return;
      }
    }
    if (!self->native.expired()) {
      uv_async_send(async);
      return;
    }
    self->gate->retiredHandles = self->tracked.size();
    self->gate->ownersReleased = 1;
    uv_close(reinterpret_cast<uv_handle_t*>(async), [](uv_handle_t* h) {
      auto* self = static_cast<RetirementProbe*>(h->data);
      js_finish_deferred_teardown_callback(self->teardown);
      delete self;
    });
  }
};

class GatedModelBase : public EchoModel,
                       public addon_cpp::model::IModelAsyncLoad {
  Gate& gate_;
  bool cancellable_;
  std::unique_ptr<std::basic_streambuf<char>> weights_;

public:
  std::weak_ptr<addon_cpp::OutputQueue> queue;
  GatedModelBase(Gate& gate, bool cancellable)
      : gate_(gate), cancellable_(cancellable) {}
  void waitForLoadInitialization() override {}
  void setWeightsForFile(
      const std::string&,
      std::unique_ptr<std::basic_streambuf<char>>&& stream) override {
    weights_ = std::move(stream);
  }
  ~GatedModelBase() override {
    gate_.offLoop = std::this_thread::get_id() != gate_.creator;
    gate_.destroyed = 1;
  }
  std::any process(const std::any&) override {
    QLOG(addon_cpp::logger::Priority::INFO, "gated inference started");
    gate_.started = 1;
    auto output = queue.lock();
    output->queueResult(std::string("pending"));
    gate_.queued = 1;
    gate_.cv.notify_all();
    {
      std::unique_lock lk{gate_.mtx};
      gate_.cv.wait(lk, [this] {
        return gate_.cancelled.load() != 0 || gate_.teardown.load() != 0;
      });
    }
    ++gate_.late;
    QLOG(addon_cpp::logger::Priority::INFO, "gated inference winding down");
    output->queueResult(std::string("late"));
    {
      std::unique_lock lk{gate_.mtx};
      gate_.cv.wait(lk, [this] {
        return gate_.cancelled.load() != 0 ||
               (!cancellable_ && gate_.cancelReleased);
      });
    }
    gate_.weightsRead = weights_ && weights_->sgetc() == 42 ? 1 : -1;
    gate_.finished = 1;
    throw std::runtime_error("cancelled gated model");
  }
  void requestCancel() const {
    gate_.cancelEntered = 1;
    gate_.cv.notify_all();
    std::unique_lock lk{gate_.mtx};
    gate_.cv.wait(
        lk, [this] { return !gate_.holdCancel || gate_.cancelReleased; });
    gate_.cancelled = 1;
    lk.unlock();
    gate_.cv.notify_all();
  }
};

class GatedModel : public GatedModelBase,
                   public addon_cpp::model::IModelCancel {
public:
  explicit GatedModel(Gate& gate) : GatedModelBase(gate, true) {}
  void cancel() const override { requestCancel(); }
};

Gate& getGate(addon_cpp::JsArgsParser& args) {
  auto slot = js::Number(args.env_, args.get(0, "slot")).as<int32_t>(args.env_);
  if (slot < 0 || slot >= static_cast<int32_t>(gates.size())) {
    throw std::runtime_error("invalid gate slot");
  }
  return gates[slot];
}

js_value_t* createGatedInstance(js_env_t* env, js_callback_info_t* info) try {
  addon_cpp::JsArgsParser args(env, info);
  auto& gate = getGate(args);
  gate.creator = std::this_thread::get_id();
  gate.holdCancel = js::Boolean(env, args.get(2, "holdCancel")).as<bool>(env);
  uv_loop_t* loop;
  JS(js_get_env_loop(env, &loop));
  const auto before = handles(loop);
  addon_cpp::out_handl::OutputHandlers<
      addon_cpp::out_handl::JsOutputHandlerInterface>
      handlers;
  handlers.add(std::make_shared<addon_cpp::out_handl::JsStringOutputHandler>());
  auto callback = std::make_unique<addon_cpp::OutputCallBackJs>(
      env,
      args.get(0, "slot"),
      args.getFunction(1, "callback"),
      std::move(handlers));
  std::unique_ptr<GatedModelBase> model;
  if (js::Boolean(env, args.get(3, "uncancellable")).as<bool>(env))
    model = std::make_unique<GatedModelBase>(gate, false);
  else
    model = std::make_unique<GatedModel>(gate);
  auto* modelPtr = model.get();
  auto instance = std::make_unique<addon_cpp::AddonJs>(
      env,
      std::make_unique<GatedOutputCallback>(gate, std::move(callback)),
      std::move(model));
  modelPtr->queue = instance->addonCpp->outputQueue;
  auto probe = std::make_unique<RetirementProbe>();
  probe->gate = &gate;
  probe->native = instance->addonCpp;
  auto* value =
      addon_cpp::JsInterface::createInstance(env, std::move(instance));
  for (auto* h : handles(loop)) {
    if (std::find(before.begin(), before.end(), h) == before.end())
      probe->tracked.push_back(h);
  }
  if (uv_async_init(loop, &probe->async, RetirementProbe::check) != 0)
    throw std::runtime_error("could not create retirement probe");
  probe->async.data = probe.get();
  JS(js_add_deferred_teardown_callback(
      env,
      [](js_deferred_teardown_t*, void* data) {
        auto* probe = static_cast<RetirementProbe*>(data);
        uv_ref(reinterpret_cast<uv_handle_t*>(&probe->async));
        uv_async_send(&probe->async);
      },
      probe.get(),
      &probe->teardown));
  uv_unref(reinterpret_cast<uv_handle_t*>(&probe->async));
  probe.release();
  JS(js_add_teardown_callback(
      env,
      [](void* data) {
        auto& gate = *static_cast<Gate*>(data);
        {
          std::scoped_lock lk{gate.mtx};
          gate.teardown = 1;
        }
        gate.cv.notify_all();
      },
      &gate));
  return value;
}
JSCATCH

js_value_t* waitQueued(js_env_t* env, js_callback_info_t* info) try {
  addon_cpp::JsArgsParser args(env, info);
  auto& gate = getGate(args);
  std::unique_lock lk{gate.mtx};
  if (!gate.cv.wait_for(lk, std::chrono::seconds(10), [&gate] {
        return gate.queued.load() != 0;
      }))
    throw std::runtime_error("worker did not queue output");
  return nullptr;
}
JSCATCH

js_value_t* waitLoop(js_env_t* env, js_callback_info_t* info) try {
  addon_cpp::JsArgsParser args(env, info);
  auto& gate = getGate(args);
  std::unique_lock lk{gate.mtx};
  if (!gate.cv.wait_for(
          lk, std::chrono::seconds(10), [&gate] { return gate.loopReleased; }))
    throw std::runtime_error("loop gate was not released");
  return nullptr;
}
JSCATCH

js_value_t* releaseGate(js_env_t* env, js_callback_info_t* info) try {
  addon_cpp::JsArgsParser args(env, info);
  auto& gate = getGate(args);
  {
    std::scoped_lock lk{gate.mtx};
    gate.loopReleased = true;
    gate.cancelReleased = true;
  }
  gate.cv.notify_all();
  return nullptr;
}
JSCATCH

// Release the last native owner inside the worker, so its stop() is already
// waiting for a loop-side drain when the environment starts tearing down.
js_value_t* cancelAndDropOwner(js_env_t* env, js_callback_info_t* info) try {
  addon_cpp::JsArgsParser args(env, info);
  auto& instance =
      addon_cpp::JsInterface::getInstance(env, args.get(0, "instance"));
  return js::JsAsyncTask::run(env, [native = instance.addonCpp]() mutable {
    native->cancelAllJobs();
    native.reset();
  });
}
JSCATCH

js_value_t* waitStopping(js_env_t* env, js_callback_info_t* info) try {
  addon_cpp::JsArgsParser args(env, info);
  auto& gate = getGate(args);
  std::unique_lock lk{gate.mtx};
  if (!gate.cv.wait_for(lk, std::chrono::seconds(10), [&gate] {
        return gate.stopEntered.load() != 0;
      }))
    throw std::runtime_error("worker did not enter stop handshake");
  return nullptr;
}
JSCATCH

js_value_t* waitCancelling(js_env_t* env, js_callback_info_t* info) try {
  addon_cpp::JsArgsParser args(env, info);
  auto& gate = getGate(args);
  std::unique_lock lk{gate.mtx};
  if (!gate.cv.wait_for(lk, std::chrono::seconds(10), [&gate] {
        return gate.cancelEntered.load() != 0;
      }))
    throw std::runtime_error("cancellation task did not start");
  return nullptr;
}
JSCATCH

js_value_t* recordCallback(js_env_t* env, js_callback_info_t* info) try {
  addon_cpp::JsArgsParser args(env, info);
  auto& gate = getGate(args);
  ++gate.callbacks;
  if (gate.teardown)
    ++gate.callbacksAfterTeardown;
  return nullptr;
}
JSCATCH

js_value_t* gateStats(js_env_t* env, js_callback_info_t* info) try {
  addon_cpp::JsArgsParser args(env, info);
  auto& gate = getGate(args);
  auto stats = js::Object::create(env);
  auto stat = [&](const char* name, const std::atomic_int& value) {
    stats.setProperty(env, name, js::Number::create(env, value.load()));
  };
  stat("started", gate.started);
  stat("queued", gate.queued);
  stat("teardown", gate.teardown);
  stat("cancelEntered", gate.cancelEntered);
  stat("cancelled", gate.cancelled);
  stat("finished", gate.finished);
  stat("destroyed", gate.destroyed);
  stat("late", gate.late);
  stat("callbacks", gate.callbacks);
  stat("callbacksAfterTeardown", gate.callbacksAfterTeardown);
  stat("offLoop", gate.offLoop);
  stat("retiredHandles", gate.retiredHandles);
  stat("ownersReleased", gate.ownersReleased);
  stat("stopEntered", gate.stopEntered);
  stat("stopFinished", gate.stopFinished);
  stat("weightsRead", gate.weightsRead);
  return stats;
}
JSCATCH

template <typename Model>
js_value_t* createInstance(js_env_t* env, js_callback_info_t* info) try {
  addon_cpp::JsArgsParser args(env, info);

  addon_cpp::out_handl::OutputHandlers<
      addon_cpp::out_handl::JsOutputHandlerInterface>
      outputHandlers;
  outputHandlers.add(
      std::make_shared<addon_cpp::out_handl::JsStringOutputHandler>());

  auto outputCallback = std::make_unique<addon_cpp::OutputCallBackJs>(
      env,
      args.get(0, "jsHandle"),
      args.getFunction(1, "outputCallback"),
      std::move(outputHandlers));

  auto addon = std::make_unique<addon_cpp::AddonJs>(
      env, std::move(outputCallback), std::make_unique<Model>());

  return addon_cpp::JsInterface::createInstance(env, std::move(addon));
}
JSCATCH

js_value_t* createMultiInstance(js_env_t* env, js_callback_info_t* info) try {
  addon_cpp::JsArgsParser args(env, info);

  addon_cpp::out_handl::OutputHandlers<
      addon_cpp::out_handl::JsOutputHandlerInterface>
      outputHandlers;
  outputHandlers.add(
      std::make_shared<addon_cpp::out_handl::JsStringOutputHandler>());

  auto outputCallback = std::make_unique<addon_cpp::OutputCallBackJs>(
      env,
      args.get(0, "jsHandle"),
      args.getFunction(1, "outputCallback"),
      std::move(outputHandlers));

  auto model = std::make_unique<BlockingModel>();
  auto scheduler = std::make_unique<addon_cpp::MultiJobScheduler>(
      model.get(), 1, model.get(), nullptr);

  auto addon = std::make_unique<addon_cpp::AddonJs>(
      env, std::move(outputCallback), std::move(model), std::move(scheduler));

  return addon_cpp::JsInterface::createInstance(env, std::move(addon));
}
JSCATCH

js_value_t* cancelJob(js_env_t* env, js_callback_info_t* info) try {
  addon_cpp::JsArgsParser args(env, info);
  auto& instance =
      addon_cpp::JsInterface::getInstance(env, args.get(0, "instance"));
  return instance.cancelJob();
}
JSCATCH

js_value_t* onJsThread(js_env_t* env, js_callback_info_t* info) try {
  return js::Boolean::create(
      env, std::this_thread::get_id() == moduleInitThreadId);
}
JSCATCH

js_value_t* runJob(js_env_t* env, js_callback_info_t* info) try {
  addon_cpp::JsArgsParser args(env, info);
  auto& instance =
      addon_cpp::JsInterface::getInstance(env, args.get(0, "instance"));
  auto input = js::String(env, args.get(1, "input")).as<std::string>(env);
  instance.addonCpp->runJob(std::any(std::move(input)));
  return nullptr;
}
JSCATCH

js_value_t* blockEventLoop(js_env_t* env, js_callback_info_t* info) try {
  addon_cpp::JsArgsParser args(env, info);
  const auto ms = js::Number(env, args.get(0, "milliseconds")).as<int32_t>(env);
  std::this_thread::sleep_for(std::chrono::milliseconds(ms));
  return nullptr;
}
JSCATCH

js_value_t* outputCallbackLifetimeExports(js_env_t* env, js_value_t* exports) {
  moduleInitThreadId = std::this_thread::get_id();
#define V(name, fn)                                                            \
  {                                                                            \
    js_value_t* val;                                                           \
    if (js_create_function(env, name, -1, fn, nullptr, &val) != 0) {           \
      return nullptr;                                                          \
    }                                                                          \
    if (js_set_named_property(env, exports, name, val) != 0) {                 \
      return nullptr;                                                          \
    }                                                                          \
  }

  V("createInstance", createInstance<EchoModel>)
  V("createStatsInstance", createInstance<StatsModel>)
  V("createMultiInstance", createMultiInstance)
  V("runJob", runJob)
  V("cancelJob", cancelJob)
  V("onJsThread", onJsThread)
  V("blockEventLoop", blockEventLoop)
  V("destroyInstance", addon_cpp::JsInterface::destroyInstance)
  V("loadWeights", addon_cpp::JsInterface::loadWeights)
  V("createGatedInstance", createGatedInstance)
  V("waitQueued", waitQueued)
  V("waitLoop", waitLoop)
  V("releaseGate", releaseGate)
  V("cancelAndDropOwner", cancelAndDropOwner)
  V("waitStopping", waitStopping)
  V("waitCancelling", waitCancelling)
  V("recordCallback", recordCallback)
  V("gateStats", gateStats)
  V("setLogger", addon_cpp::JsInterface::setLogger)
#undef V

  return exports;
}

} // namespace

BARE_MODULE(output_callback_lifetime, outputCallbackLifetimeExports)
