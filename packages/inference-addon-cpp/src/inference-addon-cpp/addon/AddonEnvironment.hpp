#pragma once

#include <functional>
#include <memory>
#include <mutex>
#include <thread>
#include <utility>
#include <vector>

#include <js.h>
#include <uv.h>

#include "AddonJs.hpp"

namespace qvac_lib_inference_addon_cpp {

/// One registry/retirement owner per JS environment. Once teardown begins,
/// the last shared native owner queues destruction on libuv's worker pool,
/// even if that last owner is an async task completing on the loop thread.
/// JS wrappers stay on the loop until all native destructors have finished.
class AddonEnvironment : public std::enable_shared_from_this<AddonEnvironment> {
  struct Retirement {
    uv_work_t work{};
    AddonEnvironment* environment;
    AddonCpp* native = nullptr;
    Retirement* next = nullptr;
    std::shared_ptr<void> resources;
    // Intrusive pending list: final-owner disposal must not allocate.
    std::shared_ptr<Retirement> keepAlive;
    explicit Retirement(AddonEnvironment* env) : environment(env) {}
  };

  uv_loop_t* loop_ = nullptr;
  const std::thread::id loopThread_ = std::this_thread::get_id();
  uv_async_t async_{};
  js_deferred_teardown_t* teardown_ = nullptr;
  std::function<void()> detach_;
  std::mutex mtx_;
  bool retiring_ = false;
  std::size_t natives_ = 0;
  Retirement* pending_ = nullptr;
  using Owner = std::shared_ptr<AddonEnvironment>;

  void queueFinished(Retirement* record) {
    std::scoped_lock lk{mtx_};
    record->next = pending_;
    pending_ = record;
    uv_async_send(&async_);
  }

  // Loop-thread only: finalized model streams can queue JS reference deletion
  // from native destructors. Release their shared deleter on this loop too.
  void nativeFinished(Retirement* record) {
    record->resources.reset();
    std::scoped_lock lk{mtx_};
    --natives_;
    if (retiring_)
      uv_async_send(&async_);
  }

  void dispose(const std::shared_ptr<Retirement>& record, AddonCpp* native) {
    {
      std::scoped_lock lk{mtx_};
      if (retiring_) {
        record->native = native;
        record->keepAlive = record;
        record->next = pending_;
        pending_ = record.get();
        uv_async_send(&async_);
        return;
      }
    }
    // Preserve normal unload's synchronous flush and release semantics.
    // Teardown may start concurrently, but natives_ keeps this environment
    // and its loop alive until this destructor's stop() handshake finishes.
    delete native;
    // A normal async cancellation can be the last native owner. Its disposer
    // must not release JS weight references on that worker thread.
    if (std::this_thread::get_id() == loopThread_) {
      nativeFinished(record.get());
    } else {
      record->keepAlive = record;
      queueFinished(record.get());
    }
  }

  static void onRetire(js_deferred_teardown_t*, void* data) {
    auto* self = static_cast<AddonEnvironment*>(data);
    {
      std::scoped_lock lk{self->mtx_};
      self->retiring_ = true;
    }
    self->detach_();
    self->detach_ = nullptr;
    uv_ref(reinterpret_cast<uv_handle_t*>(&self->async_));
    for (auto& instance : self->instances)
      instance->releaseNativeOwner();
    uv_async_send(&self->async_);
  }

  static void onAsync(uv_async_t* handle) {
    auto self = *static_cast<Owner*>(handle->data);
    Retirement* pending;
    bool finished;
    {
      std::scoped_lock lk{self->mtx_};
      pending = std::exchange(self->pending_, nullptr);
      finished = self->retiring_ && self->natives_ == 0;
    }
    while (pending != nullptr) {
      auto* record = pending;
      pending = record->next;
      if (record->native == nullptr) {
        self->nativeFinished(record);
        record->keepAlive.reset();
        continue;
      }
      record->work.data = record;
      int status = uv_queue_work(
          self->loop_,
          &record->work,
          [](uv_work_t* work) {
            auto* record = static_cast<Retirement*>(work->data);
            delete std::exchange(record->native, nullptr);
          },
          [](uv_work_t* work, int) {
            auto* record = static_cast<Retirement*>(work->data);
            record->environment->nativeFinished(record);
            record->keepAlive.reset();
          });
      if (status != 0) {
        // Like JsAsyncTask, this fallback only touches native state on the
        // thread and returns completion to a loop pinned by deferred teardown.
        // Never run a potentially blocking model destructor on the JS loop.
        std::thread([record]() {
          delete std::exchange(record->native, nullptr);
          record->environment->queueFinished(record);
        }).detach();
      }
    }
    if (!finished)
      return;
    // Weight streams and JS reference deleters are loop-owned, and their
    // model consumers are now gone. The deferred registration still pins env.
    self->instances.clear();
    uv_close(reinterpret_cast<uv_handle_t*>(&self->async_), [](uv_handle_t* h) {
      auto* owner = static_cast<Owner*>(uv_handle_get_data(h));
      auto self = *owner;
      js_finish_deferred_teardown_callback(self->teardown_);
      delete owner;
    });
  }

public:
  // Accessed under JsInterface's registry mutex until detached at teardown.
  std::vector<std::unique_ptr<AddonJs>> instances;

  AddonEnvironment() = default;

  static Owner create(js_env_t* env, std::function<void()> detach) {
    auto self = std::make_shared<AddonEnvironment>();
    self->detach_ = std::move(detach);
    JS(js_get_env_loop(env, &self->loop_));
    auto owner = std::make_unique<Owner>(self);
    if (uv_async_init(self->loop_, &self->async_, onAsync) != 0) {
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InternalError,
          "Could not initialize environment retirement handle");
    }
    self->async_.data = owner.release();
    auto cleanup = utils::onError([self]() {
      uv_close(
          reinterpret_cast<uv_handle_t*>(&self->async_), [](uv_handle_t* h) {
            delete static_cast<Owner*>(uv_handle_get_data(h));
          });
    });
    JS(js_add_deferred_teardown_callback(
        env, onRetire, self.get(), &self->teardown_));
    uv_unref(reinterpret_cast<uv_handle_t*>(&self->async_));
    return self;
  }

  void track(AddonJs& instance) {
    auto record = std::make_shared<Retirement>(this);
    record->resources = instance.weights_;
    auto self = shared_from_this();
    instance.setNativeDisposer(
        [self, record](AddonCpp* native) { self->dispose(record, native); });
    std::scoped_lock lk{mtx_};
    ++natives_;
  }
};

} // namespace qvac_lib_inference_addon_cpp
