// Native runner for the qvac-tts-piper QVAC plugin: Piper-format VITS voices on
// ONNX Runtime. Inference runs on libuv workers, so the QVAC worker's JS thread
// stays free, and RunOptionsSetTerminate cancels the exact active run.
//
// Derived from Hiraia Reader's packages/qvac-reader-vits/native/binding.cc
// (MIT, Copyright (c) 2026 Hiraia Reader contributors). Changes: inference
// scales are passed per request instead of being fixed, token ids are limited
// by the caller's symbol table rather than to 255, and the module name.
#include <atomic>
#include <bare.h>
#include <cmath>
#include <cstring>
#include <dlfcn.h>
#include <js.h>
#if defined(__GLIBC__)
#include <malloc.h>
#endif
#include <map>
#include <memory>
#include <mutex>
#include <onnxruntime_c_api.h>
#include <set>
#include <stdexcept>
#include <string>
#include <uv.h>
#include <vector>

static const OrtApi *api = nullptr;
static OrtEnv *ort_env = nullptr;
static std::mutex api_mutex;
static void checked(OrtStatus *status) {
  if (!status)
    return;
  std::string message = api->GetErrorMessage(status);
  api->ReleaseStatus(status);
  throw std::runtime_error(message);
}
static void initialize() {
  std::lock_guard<std::mutex> lock(api_mutex);
  if (ort_env)
    return;
  auto handle = dlopen("libonnxruntime.so", RTLD_NOW | RTLD_LOCAL);
  if (!handle)
    throw std::runtime_error("Cannot load the bundled ONNX Runtime");
  auto base =
      reinterpret_cast<const OrtApiBase *(*)()>(dlsym(handle, "OrtGetApiBase"));
  if (!base) {
    dlclose(handle);
    throw std::runtime_error("Missing ONNX Runtime C API");
  }
  const OrtApi *candidate = base()->GetApi(ORT_API_VERSION);
  if (!candidate) {
    dlclose(handle);
    throw std::runtime_error("Unsupported ONNX Runtime API version");
  }
  OrtEnv *env = nullptr;
  if (auto status = candidate->CreateEnv(ORT_LOGGING_LEVEL_WARNING,
                                         "qvac-tts-piper", &env)) {
    const std::string error = candidate->GetErrorMessage(status);
    candidate->ReleaseStatus(status);
    dlclose(handle);
    throw std::runtime_error(error);
  }
  // The environment and library are shared by the process, sessions by their
  // owning worker.
  api = candidate;
  ort_env = env;
}
enum class Operation { open, run, close };
struct Job;
struct Model {
  OrtSession *session = nullptr;
  std::mutex mutex;
  Job *current = nullptr;
  ~Model() {
    if (session)
      api->ReleaseSession(session);
  }
};
// Each Bare environment owns its own handles. Its event loop drains native
// requests before the deferred teardown releases the worker.
struct WorkerState {
  std::map<uint32_t, std::shared_ptr<Model>> models;
  std::set<Job *> jobs;
  uint32_t next_model = 1;
  js_deferred_teardown_t *teardown = nullptr;
};
struct Job {
  uv_work_t work{};
  js_env_t *env;
  js_deferred_t *deferred;
  WorkerState *worker;
  std::shared_ptr<Model> model;
  uint32_t handle;
  Operation operation = Operation::run;
  std::string path, request, error;
  std::vector<int64_t> ids;
  std::vector<float> samples;
  float scales[3] = {.667f, 1.f, .8f};
  OrtRunOptions *options = nullptr;
  std::atomic<bool> cancelled{false};
  ~Job() {
    if (options)
      api->ReleaseRunOptions(options);
  }
};
static std::string string_arg(js_env_t *env, js_value_t *value) {
  size_t length = 0;
  if (js_get_value_string_utf8(env, value, nullptr, 0, &length) ||
      length > 8192)
    throw std::runtime_error("Invalid native string argument");
  std::vector<char> text(length + 1);
  if (js_get_value_string_utf8(env, value,
                               reinterpret_cast<utf8_t *>(text.data()),
                               text.size(), &length))
    throw std::runtime_error("Invalid native string argument");
  if (std::strlen(text.data()) != length)
    throw std::runtime_error("Embedded NUL");
  return std::string(text.data(), length);
}
static WorkerState &callback_state(js_env_t *env, js_callback_info_t *info,
                                   size_t &argc, js_value_t **args) {
  void *data = nullptr;
  if (js_get_callback_info(env, info, &argc, args, nullptr, &data) || !data)
    throw std::runtime_error("Missing Piper worker");
  auto &state = *static_cast<WorkerState *>(data);
  if (state.teardown)
    throw std::runtime_error("Piper worker is closing");
  return state;
}
static std::shared_ptr<Model> model_arg(WorkerState &state, js_env_t *env,
                                        js_value_t *value, uint32_t &handle) {
  if (js_get_value_uint32(env, value, &handle) || !state.models.count(handle))
    throw std::runtime_error("Speech model is not loaded");
  return state.models.at(handle);
}
static void finish_teardown_if_idle(WorkerState *state) {
  if (!state->teardown || !state->jobs.empty())
    return;
  auto handle = state->teardown;
  delete state;
  js_finish_deferred_teardown_callback(handle);
}
static void teardown_worker(js_deferred_teardown_t *handle, void *data) {
  auto state = static_cast<WorkerState *>(data);
  state->teardown = handle;
  for (auto job : state->jobs) {
    job->cancelled = true;
    if (job->options) {
      auto status = api->RunOptionsSetTerminate(job->options);
      if (status)
        api->ReleaseStatus(status);
    }
    // Requests already running will complete on this loop. They retain their
    // model and options, and their completion must not enter the JS isolate.
    uv_cancel(reinterpret_cast<uv_req_t *>(&job->work));
  }
  state->models.clear();
  finish_teardown_if_idle(state);
}

#include "graph.h"

static void execute(uv_work_t *work) {
  auto job = static_cast<Job *>(work->data);
  try {
    if (job->operation == Operation::close) {
      job->model.reset();
#if defined(__GLIBC__)
      // Large, freed ORT allocations can remain resident in glibc arenas after
      // a voice closes. Return free pages without changing allocator limits.
      malloc_trim(0);
#endif
      return;
    }
    if (job->cancelled)
      return;
    if (job->operation == Operation::open) {
      initialize();
      OrtSessionOptions *options = nullptr;
      checked(api->CreateSessionOptions(&options));
      try {
        checked(api->SetIntraOpNumThreads(options, 2));
        checked(api->SetInterOpNumThreads(options, 1));
        checked(api->SetSessionGraphOptimizationLevel(options, ORT_ENABLE_ALL));
        checked(api->CreateSession(ort_env, job->path.c_str(), options,
                                   &job->model->session));
        validate_graph(job->model->session);
      } catch (...) {
        api->ReleaseSessionOptions(options);
        throw;
      }
      api->ReleaseSessionOptions(options);
      return;
    }
    if (job->cancelled)
      return;
    OrtMemoryInfo *memory = nullptr;
    OrtValue *inputs[3] = {nullptr, nullptr, nullptr};
    OrtValue *output = nullptr;
    OrtTensorTypeAndShapeInfo *shape = nullptr;
    auto cleanup = [&]() {
      if (shape)
        api->ReleaseTensorTypeAndShapeInfo(shape);
      if (output)
        api->ReleaseValue(output);
      for (auto input : inputs)
        if (input)
          api->ReleaseValue(input);
      if (memory)
        api->ReleaseMemoryInfo(memory);
    };
    try {
      checked(api->CreateCpuMemoryInfo(OrtArenaAllocator, OrtMemTypeDefault,
                                       &memory));
      const int64_t count = static_cast<int64_t>(job->ids.size());
      const int64_t ids_shape[2] = {1, count}, len_shape[1] = {1},
                    scale_shape[1] = {3};
      int64_t length[1] = {count};
      float *scales = job->scales;
      checked(api->CreateTensorWithDataAsOrtValue(
          memory, job->ids.data(), count * sizeof(int64_t), ids_shape, 2,
          ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, &inputs[0]));
      checked(api->CreateTensorWithDataAsOrtValue(
          memory, length, sizeof(length), len_shape, 1,
          ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, &inputs[1]));
      checked(api->CreateTensorWithDataAsOrtValue(
          memory, scales, 3 * sizeof(float), scale_shape, 1,
          ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &inputs[2]));
      const char *names[3] = {"input", "input_lengths", "scales"};
      const char *output_name = "output";
      checked(api->Run(job->model->session, job->options, names, inputs, 3,
                       &output_name, 1, &output));
      if (!job->cancelled) {
        checked(api->GetTensorTypeAndShape(output, &shape));
        validate_mono(shape, false);
        size_t size = 0;
        checked(api->GetTensorShapeElementCount(shape, &size));
        if (!size || size > 22050 * 180)
          throw std::runtime_error("Invalid speech sample count");
        float *data = nullptr;
        checked(api->GetTensorMutableData(output,
                                          reinterpret_cast<void **>(&data)));
        job->samples.assign(data, data + size);
        for (float value : job->samples)
          if (!std::isfinite(value))
            throw std::runtime_error("Non-finite speech output");
      }
      cleanup();
    } catch (...) {
      cleanup();
      throw;
    }
  } catch (const std::exception &e) {
    if (!job->cancelled)
      job->error = e.what();
  }
}
static void completed(uv_work_t *work, int status) {
  std::unique_ptr<Job> job(static_cast<Job *>(work->data));
  if (job->operation == Operation::run) {
    std::lock_guard<std::mutex> lock(job->model->mutex);
    if (job->model->current == job.get())
      job->model->current = nullptr;
  }
  auto state = job->worker;
  if (state->teardown) {
    state->jobs.erase(job.get());
    job.reset();
    finish_teardown_if_idle(state);
    return;
  }
  js_handle_scope_t *scope;
  js_open_handle_scope(job->env, &scope);
  js_value_t *result;
  if (status < 0 && !job->cancelled)
    job->error = "Speech worker failed";
  if (!job->error.empty()) {
    js_value_t *message;
    js_create_string_utf8(job->env,
                          reinterpret_cast<const utf8_t *>(job->error.c_str()),
                          job->error.size(), &message);
    js_create_error(job->env, nullptr, message, &result);
    js_reject_deferred(job->env, job->deferred, result);
  } else if (job->operation == Operation::open) {
    state->models.emplace(job->handle, job->model);
    js_create_uint32(job->env, job->handle, &result);
    js_resolve_deferred(job->env, job->deferred, result);
  } else if (job->operation == Operation::close) {
    js_get_undefined(job->env, &result);
    js_resolve_deferred(job->env, job->deferred, result);
  } else {
    js_value_t *buffer = nullptr;
    void *data = nullptr;
    const size_t count = job->cancelled ? 0 : job->samples.size();
    const size_t bytes = count * sizeof(float);
    if (js_create_arraybuffer(job->env, bytes, &data, &buffer) == 0 &&
        (!bytes || data) &&
        js_create_typedarray(job->env, js_float32array, count, buffer, 0,
                             &result) == 0) {
      if (bytes)
        std::memcpy(data, job->samples.data(), bytes);
      js_resolve_deferred(job->env, job->deferred, result);
    } else {
      bool pending = false;
      js_is_exception_pending(job->env, &pending);
      if (!pending)
        js_throw_error(job->env, nullptr,
                       "Cannot allocate the speech waveform");
      js_value_t *exception = nullptr;
      if (js_get_and_clear_last_exception(job->env, &exception) == 0 &&
          exception)
        js_reject_deferred(job->env, job->deferred, exception);
    }
  }
  js_close_handle_scope(job->env, scope);
  state->jobs.erase(job.get());
  job.reset();
  finish_teardown_if_idle(state);
}
static js_value_t *queue(WorkerState &state, js_env_t *env,
                         std::unique_ptr<Job> job) {
  js_value_t *promise;
  js_create_promise(env, &job->deferred, &promise);
  job->env = env;
  job->worker = &state;
  job->work.data = job.get();
  state.jobs.insert(job.get());
  uv_loop_t *loop;
  js_get_env_loop(env, &loop);
  int status = uv_queue_work(loop, &job->work, execute, completed);
  if (status) {
    job->error = "Cannot queue speech work";
    auto raw = job.release();
    completed(&raw->work, status);
  } else
    job.release();
  return promise;
}
static js_value_t *load(js_env_t *env, js_callback_info_t *info) {
  try {
    size_t argc = 1;
    js_value_t *args[1];
    auto &state = callback_state(env, info, argc, args);
    if (argc != 1)
      throw std::runtime_error("load requires a resolved model path");
    auto job = std::make_unique<Job>();
    job->operation = Operation::open;
    job->path = string_arg(env, args[0]);
    job->handle = state.next_model++;
    job->model = std::make_shared<Model>();
    return queue(state, env, std::move(job));
  } catch (const std::exception &e) {
    js_throw_error(env, nullptr, e.what());
    return nullptr;
  }
}
static js_value_t *synthesize(js_env_t *env, js_callback_info_t *info) {
  try {
    size_t argc = 6;
    js_value_t *args[6];
    auto &state = callback_state(env, info, argc, args);
    if (argc != 6)
      throw std::runtime_error(
          "synthesize requires model, request, IDs and three scales");
    auto job = std::make_unique<Job>();
    job->model = model_arg(state, env, args[0], job->handle);
    job->request = string_arg(env, args[1]);
    uint32_t count;
    if (js_get_array_length(env, args[2], &count) || !count || count > 4096)
      throw std::runtime_error("Invalid phoneme count");
    for (uint32_t i = 0; i < count; i++) {
      js_value_t *item;
      double value;
      if (js_get_element(env, args[2], i, &item) ||
          js_get_value_double(env, item, &value) || !std::isfinite(value) ||
          value != std::floor(value) || value < 0 || value > 65535)
        throw std::runtime_error("Invalid phoneme ID");
      job->ids.push_back(static_cast<int64_t>(value));
    }
    for (int i = 0; i < 3; i++) {
      double scale;
      if (js_get_value_double(env, args[3 + i], &scale) ||
          !std::isfinite(scale) || scale < 0 || scale > 8 ||
          (i == 1 && scale == 0))
        throw std::runtime_error("Invalid inference scale");
      job->scales[i] = static_cast<float>(scale);
    }
    checked(api->CreateRunOptions(&job->options));
    {
      std::lock_guard<std::mutex> lock(job->model->mutex);
      if (job->model->current)
        throw std::runtime_error("Speech model is busy");
      job->model->current = job.get();
    }
    return queue(state, env, std::move(job));
  } catch (const std::exception &e) {
    js_throw_error(env, nullptr, e.what());
    return nullptr;
  }
}
static js_value_t *cancel(js_env_t *env, js_callback_info_t *info) {
  try {
    size_t argc = 2;
    js_value_t *args[2];
    auto &state = callback_state(env, info, argc, args);
    if (argc != 2)
      throw std::runtime_error("cancel requires model and request");
    uint32_t handle;
    auto model = model_arg(state, env, args[0], handle);
    auto request = string_arg(env, args[1]);
    std::lock_guard<std::mutex> lock(model->mutex);
    auto job = model->current;
    bool matched = job && job->request == request;
    if (matched) {
      job->cancelled = true;
      checked(api->RunOptionsSetTerminate(job->options));
    }
    js_value_t *result;
    js_get_boolean(env, matched, &result);
    return result;
  } catch (const std::exception &e) {
    js_throw_error(env, nullptr, e.what());
    return nullptr;
  }
}
static js_value_t *unload(js_env_t *env, js_callback_info_t *info) {
  try {
    size_t argc = 1;
    js_value_t *args[1];
    auto &state = callback_state(env, info, argc, args);
    if (argc != 1)
      throw std::runtime_error("unload requires model");
    uint32_t handle;
    auto model = model_arg(state, env, args[0], handle);
    {
      std::lock_guard<std::mutex> lock(model->mutex);
      if (model->current) {
        model->current->cancelled = true;
        checked(api->RunOptionsSetTerminate(model->current->options));
      }
    }
    auto job = std::make_unique<Job>();
    job->operation = Operation::close;
    job->model = std::move(model);
    state.models.erase(handle);
    return queue(state, env, std::move(job));
  } catch (const std::exception &e) {
    js_throw_error(env, nullptr, e.what());
    return nullptr;
  }
}
static js_value_t *piper_exports(js_env_t *env, js_value_t *result) {
  const struct {
    const char *name;
    js_function_cb callback;
  } functions[] = {{"load", load},
                   {"synthesize", synthesize},
                   {"cancel", cancel},
                   {"unload", unload}};
  auto state = std::make_unique<WorkerState>();
  if (js_add_deferred_teardown_callback(env, teardown_worker, state.get(),
                                        nullptr))
    return nullptr;
  auto owner = state.release();
  for (auto entry : functions) {
    js_value_t *fn;
    js_create_function(env, entry.name, std::strlen(entry.name), entry.callback,
                       owner, &fn);
    js_set_named_property(env, result, entry.name, fn);
  }
  return result;
}
BARE_MODULE(qvac_tts_piper, piper_exports)
