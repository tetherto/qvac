#pragma once

#include <condition_variable>
#include <memory>
#include <mutex>
#include <thread>
#include <utility>
#include <vector>

#include <js.h>
#include <uv.h>

#include "../JsUtils.hpp"
#include "../Logger.hpp"
#include "../Utils.hpp"
#include "../handlers/JsOutputHandlerImplementations.hpp"
#include "OutputCallbackInterface.hpp"
#include "OutputQueue.hpp"

namespace qvac_lib_inference_addon_cpp {

class OutputCallBackJs : public OutputCallBackInterface {

  /// Shared-ownership by construction: the teardown handshake ends with the
  /// loop thread's uv close callback and a possibly still-waking off-thread
  /// stop() touching the same mtx/drainedCv, and no flag can order a free
  /// against a waiter that was signalled but not yet scheduled (leaving
  /// wait() re-locks mtx). So each side holds its own ownership share and
  /// whichever finishes last frees the State. create() is the only way to
  /// build one (passkey-guarded constructor), so a State can never exist
  /// outside a shared_ptr and no raw delete can reintroduce the race.
  struct State {
    std::mutex mtx;
    js_env_t* env;
    js_ref_t* jsHandle;
    js_ref_t* outputCb;
    uv_async_t* asyncHandle = nullptr;
    std::shared_ptr<OutputQueue> outputQueue = nullptr;
    out_handl::OutputHandlers<out_handl::JsOutputHandlerInterface>
        outputHandlers;
    enum class Phase { running, retiring, closed };
    // Phase, stopRequested and asyncHandle are protected by mtx. Sending
    // under that same lock serializes producers against loop-side closure.
    Phase phase = Phase::running;
    bool stopRequested = false;
    std::condition_variable drainedCv;
    bool drained = false;
    std::thread::id loopThreadId = std::this_thread::get_id();
    // Loop-thread only. A deferred registration keeps cleanup (not output
    // delivery) valid until the async handle has actually closed.
    bool envAlive = true;
    js_deferred_teardown_t* teardown = nullptr;

  private:
    /// Passkey: private, so only create() can mint the token make_shared
    /// needs. The constructor stays public for make_shared but is
    /// uncallable without a token.
    struct Private {
      explicit Private() = default;
    };

  public:
    State(
        Private, js_env_t* env, js_ref_t* jsHandle, js_ref_t* outputCb,
        out_handl::OutputHandlers<out_handl::JsOutputHandlerInterface>&&
            outputHandlers)
        : env(env), jsHandle(jsHandle), outputCb(outputCb),
          outputHandlers(std::move(outputHandlers)) {}

    static std::shared_ptr<State> create(
        js_env_t* env, js_ref_t* jsHandle, js_ref_t* outputCb,
        out_handl::OutputHandlers<out_handl::JsOutputHandlerInterface>&&
            outputHandlers) {
      return std::make_shared<State>(
          Private{}, env, jsHandle, outputCb, std::move(outputHandlers));
    }
  };

  std::shared_ptr<State> state_;

  /// The uv handle's own ownership share, stored as its handle data; the
  /// close callback deletes it to let go. Heap-allocated because uv carries
  /// only a raw void*.
  using StateOwner = std::shared_ptr<State>;

public:
  uv_async_t* jsOutputCallbackAsyncHandle_;

  OutputCallBackJs(
      js_env_t* env, js_value_t* jsHandle, js_value_t* outputCb,
      out_handl::OutputHandlers<out_handl::JsOutputHandlerInterface>&&
          outputHandlers) {
    js_ref_t* jsHandleRef;
    JS(js_create_reference(env, jsHandle, 1, &jsHandleRef));
    auto e1 = utils::onError(
        [env, jsHandleRef]() { js_delete_reference(env, jsHandleRef); });
    js_ref_t* outputCbRef;
    JS(js_create_reference(env, outputCb, 1, &outputCbRef));
    auto e2 = utils::onError(
        [env, outputCbRef]() { js_delete_reference(env, outputCbRef); });
    outputHandlers.add(
        std::make_shared<out_handl::JsRuntimeStatsOutputHandler>());
    outputHandlers.add(std::make_shared<out_handl::JsLogMsgOutputHandler>());
    outputHandlers.add(std::make_shared<out_handl::JsErrorOutputHandler>());
    state_ =
        State::create(env, jsHandleRef, outputCbRef, std::move(outputHandlers));
    jsOutputCallbackAsyncHandle_ = nullptr;
  }

  ~OutputCallBackJs() { stop(); }

  static void deleteJsReferences(State* state) {
    if (auto* ref = std::exchange(state->jsHandle, nullptr)) {
      if (js_delete_reference(state->env, ref) != 0)
        QLOG(logger::Priority::WARNING, "Could not delete jsHandle reference");
    }
    if (auto* ref = std::exchange(state->outputCb, nullptr)) {
      if (js_delete_reference(state->env, ref) != 0)
        QLOG(logger::Priority::WARNING, "Could not delete outputCb reference");
    }
  }

  void
  initializeProcessingThread(std::shared_ptr<OutputQueue> outputQueue) final {
    state_->outputQueue = outputQueue;
    state_->loopThreadId = std::this_thread::get_id();
    uv_loop_t* jsLoop;
    JS(js_get_env_loop(state_->env, &jsLoop));
    state_->asyncHandle = new uv_async_t{};
    jsOutputCallbackAsyncHandle_ = state_->asyncHandle;
    if (uv_async_init(jsLoop, state_->asyncHandle, jsOutputCallback) != 0) {
      delete state_->asyncHandle;
      state_->asyncHandle = nullptr;
      jsOutputCallbackAsyncHandle_ = nullptr;
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InternalError,
          "Could not initialize uv async handle");
    }
    // The handle co-owns the State from here: its share is dropped by
    // whichever close callback runs (error path below, or teardown).
    uv_handle_set_data(
        reinterpret_cast<uv_handle_t*>(state_->asyncHandle),
        new StateOwner(state_));
    // jsOutputCallbackAsyncHandle_ has been correctly initialized, so if
    // anything below fails the handle needs to be closed and forgotten, or
    // stop() would close it a second time.
    auto e3 = utils::onError([this]() {
      uv_close(
          reinterpret_cast<uv_handle_t*>(state_->asyncHandle),
          [](uv_handle_t* handle) {
            delete static_cast<StateOwner*>(uv_handle_get_data(handle));
            delete reinterpret_cast<uv_async_t*>(handle);
          });
      state_->asyncHandle = nullptr;
      jsOutputCallbackAsyncHandle_ = nullptr;
    });
    JS(js_add_deferred_teardown_callback(
        state_->env, onEnvTeardown, state_.get(), &state_->teardown));
  }

  void notify() final {
    auto s = state_;
    std::scoped_lock lk{s->mtx};
    if (s->phase == State::Phase::running && !s->stopRequested &&
        s->asyncHandle != nullptr) {
      uv_async_send(s->asyncHandle);
    }
  }

  /// Normal unload flushes on the JS thread. Environment teardown instead
  /// discards output and wakes any worker already waiting for this handshake.
  /// state_ is never exchanged: notify and stop may run on different threads.
  void stop() final {
    auto s = state_;
    std::unique_lock lk{s->mtx};
    if (s->drained)
      return;
    s->stopRequested = true;
    if (std::this_thread::get_id() == s->loopThreadId) {
      lk.unlock();
      finishOnLoop(s.get(), s->envAlive);
      return;
    }
    if (s->phase == State::Phase::running && s->asyncHandle != nullptr) {
      uv_async_send(s->asyncHandle);
    }
    s->drainedCv.wait(lk, [&s] { return s->drained; });
  }

private:
  /**
   * @brief Creates JavaScript parameters for output events using handlers
   * @returns Pair of JavaScript values for output data and error
   */
  static std::pair<js_value_t*, js_value_t*>
  createEventParams(State& state, const std::any& output) {
    if (!output.has_value()) {
      // e.g. JobStarted events don't have data
      return {
          js::Undefined::create(state.env), js::Undefined::create(state.env)};
    }

    out_handl::JsOutputHandlerInterface& handler =
        state.outputHandlers.get(output);
    handler.setEnv(state.env);
    js_value_t* handlerResult = handler.handleOutput(output);

    // For Error events, put handler result in error parameter (second)
    // For other events, put handler result in output parameter (first)
    if (output.type() == typeid(Output::Error)) {
      return {js::Undefined::create(state.env), handlerResult};
    } else {
      return {handlerResult, js::Undefined::create(state.env)};
    }
  }

  /**
   * @brief Creates the parameters for the output callback function:
   *   outputCbParameters[0] = JS handle
   *   outputCbParameters[1] = Event string
   *   outputCbParameters[2] = Output data
   *   outputCbParameters[3] = Error data
   *   outputCbParameters[4] = JobId as JS number, or undefined for kNoJobId (in
   * case of single-job addons)
   */
  static void createOutputCbParams(
      State& state, js_value_t* jsHandle, const std::any& output, JobId id,
      js_value_t** outputCbParameters) {
    outputCbParameters[0] = jsHandle;
    outputCbParameters[1] = js::String::create(state.env, output.type().name());

    std::tie(outputCbParameters[2], outputCbParameters[3]) =
        createEventParams(state, output);

    outputCbParameters[4] = (id == kNoJobId)
                                ? js::Undefined::create(state.env)
                                : js::Number::create(state.env, id);
  }

  /**
   * @brief Static callback function called from JavaScript event loop to
   * process output queue
   * @param handle UV async handle containing addon instance data
   */
  static void jsOutputCallback(uv_async_t* handle) {
    // Own the state across reentrant destroyInstance() calls from delivery.
    auto s = *static_cast<StateOwner*>(
        uv_handle_get_data(reinterpret_cast<uv_handle_t*>(handle)));
    bool stopRequested;
    {
      std::scoped_lock lk{s->mtx};
      if (s->phase != State::Phase::running)
        return;
      stopRequested = s->stopRequested;
    }
    if (stopRequested) {
      finishOnLoop(s.get(), s->envAlive);
    } else if (s->envAlive) {
      deliverQueued(*s);
    }
  }

  /// Loop-thread only; closes exactly once. Never take OutputQueue's mutex
  /// under State::mtx (producers take them in the opposite order).
  static void finishOnLoop(State* s, bool deliver) {
    uv_async_t* handle;
    {
      std::scoped_lock lk{s->mtx};
      if (s->phase != State::Phase::running)
        return;
      s->phase = State::Phase::retiring;
      handle = std::exchange(s->asyncHandle, nullptr);
    }
    if (deliver && s->outputQueue)
      deliverQueued(*s);
    if (s->outputQueue)
      s->outputQueue->retire();
    // The initial teardown hook runs before isolate disposal. The deferred
    // registration also pins that isolate through the close callback. Only
    // reference cleanup is allowed here; never invoke a user callback.
    deleteJsReferences(s);
    {
      std::scoped_lock lk{s->mtx};
      s->drained = true;
      s->phase = State::Phase::closed;
    }
    s->drainedCv.notify_all();
    if (handle != nullptr) {
      uv_close(reinterpret_cast<uv_handle_t*>(handle), [](uv_handle_t* h) {
        auto* owner = static_cast<StateOwner*>(uv_handle_get_data(h));
        auto s = *owner;
        if (s->teardown != nullptr) {
          js_finish_deferred_teardown_callback(s->teardown);
          s->teardown = nullptr;
        }
        delete owner;
        delete reinterpret_cast<uv_async_t*>(h);
      });
    }
  }

  static void onEnvTeardown(js_deferred_teardown_t*, void* data) {
    auto* s = static_cast<State*>(data);
    s->envAlive = false;
    finishOnLoop(s, false);
  }

  /// Clears (and drops) the env's pending JS exception, if any, so the next
  /// JS call does not observe a stale error state.
  static void clearPendingJsException(js_env_t* env) {
    js_handle_scope_t* scope;
    if (js_open_handle_scope(env, &scope) != 0)
      return;
    auto scopeCleanup =
        utils::onExit([env, scope]() { js_close_handle_scope(env, scope); });
    bool isExceptionPending;
    if (js_is_exception_pending(env, &isExceptionPending) != 0)
      return;
    if (isExceptionPending) {
      js_value_t* error;
      js_get_and_clear_last_exception(env, &error);
    }
  }

  /**
   * @brief Drains the output queue and invokes the JS output callback for
   * each entry. Loop-thread only.
   */
  static void deliverQueued(State& state) try {
    if (!state.envAlive)
      return;
    js_handle_scope_t* scope;
    JS(js_open_handle_scope(state.env, &scope));
    auto scopeCleanup = utils::onExit(
        [env = state.env, scope]() { js_close_handle_scope(env, scope); });
    js_value_t* outputCb;
    JS(js_get_reference_value(state.env, state.outputCb, &outputCb));
    js_value_t* jsHandle;
    JS(js_get_reference_value(state.env, state.jsHandle, &jsHandle));
    // The queue has its own lock. Producers notify under that lock, so taking
    // State::mtx here would invert the queue -> state producer lock order.
    auto outputQueue = state.outputQueue->clear();
    for (size_t i = 0; i < outputQueue.size() && state.envAlive; i++) {
      // Per-entry isolation: the drained entries are already removed from
      // OutputQueue, so aborting the loop on one entry's failed conversion
      // or throwing JS handler would silently drop the remaining entries —
      // other jobs' outputs and terminal events included. Clear that
      // entry's pending exception and keep delivering.
      try {
        js_handle_scope_t* innerScope;
        JS(js_open_handle_scope(state.env, &innerScope));
        auto scopeCleanup = utils::onExit([env = state.env, innerScope]() {
          js_close_handle_scope(env, innerScope);
        });
        static constexpr auto outputCbParametersCount = 5;
        js_value_t* outputCbParameters[outputCbParametersCount];
        createOutputCbParams(
            state,
            jsHandle,
            outputQueue[i].second,
            outputQueue[i].first,
            outputCbParameters);
        js_value_t* receiver;
        JS(js_get_global(state.env, &receiver));
        JS(js_call_function(
            state.env,
            receiver,
            outputCb,
            utils::arrayCount(outputCbParameters),
            outputCbParameters,
            nullptr));
      } catch (...) {
        if (state.envAlive)
          clearPendingJsException(state.env);
        QLOG(
            logger::Priority::ERROR,
            "jsOutputCallback: delivery failed for one queued entry; "
            "continuing with the rest of the batch");
      }
    }
  } catch (...) {
    if (state.envAlive)
      clearPendingJsException(state.env);
    QLOG(logger::Priority::ERROR, "jsOutputCallback: failed");
  }
};
} // namespace qvac_lib_inference_addon_cpp
