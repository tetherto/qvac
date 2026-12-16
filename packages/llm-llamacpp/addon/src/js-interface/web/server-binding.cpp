#include <algorithm>
#include <limits>
#include <map>
#include <memory>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

#include <emscripten.h>
#include <nlohmann/json.hpp>

#include "qvac-server.h"

namespace {
using nlohmann::json;
using Server =
    std::unique_ptr<qvac_fabric_server, decltype(&qvac_fabric_server_destroy)>;
using PromptMedia = std::vector<std::vector<uint8_t>>;
using JobMedia = std::map<size_t, PromptMedia>;

struct Instance {
  std::string config;
  Server server{nullptr, qvac_fabric_server_destroy};
  std::map<int, JobMedia> stagedMedia;
};

std::map<int, Instance> instances;
std::string result;
int nextHandle = 1;

int fail(const char* message, const char* code = nullptr) {
  json failure{{"error", message}};
  if (code)
    failure["code"] = code;
  result = failure.dump();
  return -1;
}

int unsupported() {
  return fail("This operation is unavailable in the browser Fabric proof");
}

template <typename Operation> int guarded(Operation operation) {
  try {
    return operation();
  } catch (const std::exception& error) {
    return fail(error.what());
  }
}

qvac_fabric_server* server(int handle) {
  auto* active = instances.at(handle).server.get();
  if (!active)
    throw std::invalid_argument("Model is not loaded");
  return active;
}

EM_JS(
    int, emit,
    (int handle, int job, const char* event, const char* data, size_t size), {
      return Module.qvacEmit(
                 handle,
                 job,
                 UTF8ToString(Number(event)),
                 UTF8ToString(Number(data), Number(size), true))
                 ? 1
                 : 0;
    });

int eventCallback(
    uint64_t job, const char* event, const char* data, size_t size,
    void* user) {
  const auto handle = *static_cast<int*>(user);
  return emit(handle, static_cast<int>(job), event, data, size);
}
} // namespace

extern "C" {
EMSCRIPTEN_KEEPALIVE int qvac_web_server_poc() { return 1; }
EMSCRIPTEN_KEEPALIVE const char* qvac_web_result() { return result.c_str(); }

EMSCRIPTEN_KEEPALIVE int
qvac_web_create(const char* path, const char* projection, const char* config) {
  return guarded([&] {
    if (nextHandle == std::numeric_limits<int>::max())
      return fail("Browser model handle limit reached");
    auto options = json::parse(config);
    if (!options.is_object())
      return fail("Expected a model config object");
    for (const auto* key : {"load_mode", "load-mode"}) {
      if (auto it = options.find(key); it != options.end()) {
        if (*it != "auto" && *it != "none")
          return fail("Unsupported browser load mode");
        options.erase(it);
      }
    }
    options["load-mode"] = "none";
    const auto id = nextHandle++;
    json configuration{{"path", path}, {"config", std::move(options)}};
    if (*projection)
      configuration["projectionPath"] = projection;
    instances[id].config = configuration.dump();
    return id;
  });
}

EMSCRIPTEN_KEEPALIVE int qvac_web_activate(int handle) {
  return guarded([&] {
    auto& instance = instances.at(handle);
    if (instance.server)
      return fail("Model is already loaded");
    char error[2048]{};
    instance.server.reset(qvac_fabric_server_create_cooperative(
        instance.config.data(), instance.config.size(), error, sizeof(error)));
    return instance.server ? 0 : fail(error);
  });
}

EMSCRIPTEN_KEEPALIVE int
qvac_web_submit(int handle, int job, int batch, const char* data) {
  return guarded([&] {
    auto staged = instances.at(handle).stagedMedia.extract(job);
    if (job <= 0)
      return fail("Cooperative inference requires a positive job id");
    std::vector<qvac_fabric_server_media> media;
    std::string batchPayload;
    std::string_view payload(data);
    if (batch) {
      auto items = json::parse(payload);
      if (!items.is_array() || items.empty())
        return fail("Batch input must be a non-empty array");
      for (auto& item : items)
        item["mediaCount"] = 0;
      if (!staged.empty()) {
        for (const auto& [prompt, images] : staged.mapped()) {
          if (prompt >= items.size())
            return fail("Staged media contains an unknown prompt index");
          items[prompt]["mediaCount"] = images.size();
          for (const auto& image : images)
            media.push_back({image.data(), image.size()});
        }
      }
      batchPayload = items.dump();
      payload = batchPayload;
    } else if (!staged.empty()) {
      if (staged.mapped().rbegin()->first != 0)
        return fail("Staged media contains an unknown prompt index");
      for (const auto& image : staged.mapped().begin()->second)
        media.push_back({image.data(), image.size()});
    }
    const auto submit = batch ? qvac_fabric_server_submit_cooperative_batch
                              : qvac_fabric_server_submit_cooperative_media;
    char error[2048]{};
    const int status = submit(
        server(handle),
        job,
        payload.data(),
        payload.size(),
        media.data(),
        media.size(),
        error,
        sizeof(error));
    if (status == 0)
      return 0;
    return fail(
        error,
        batch && status == -2 ? "[ LLM :: InvalidArgument ]" : nullptr);
  });
}

EMSCRIPTEN_KEEPALIVE int qvac_web_step(int handle) {
  return guarded([&] {
    char error[2048]{};
    return qvac_fabric_server_step_cooperative(
               server(handle), eventCallback, &handle, error, sizeof(error)) ==
                   0
               ? 0
               : fail(error);
  });
}

EMSCRIPTEN_KEEPALIVE int qvac_web_cancel_job(int handle, int job) {
  return guarded([&] {
    instances.at(handle).stagedMedia.erase(job);
    char error[2048]{};
    return qvac_fabric_server_cancel_cooperative(
               server(handle), job, error, sizeof(error)) == 0
               ? 0
               : fail(error);
  });
}

EMSCRIPTEN_KEEPALIVE int qvac_web_active_slots(int handle) {
  return guarded([&] {
    const auto pending = qvac_fabric_server_pending_cooperative(server(handle));
    return static_cast<int>(
        std::min(pending, size_t(std::numeric_limits<int>::max())));
  });
}

EMSCRIPTEN_KEEPALIVE int qvac_web_destroy(int handle) {
  instances.erase(handle);
  return 0;
}

EMSCRIPTEN_KEEPALIVE int qvac_web_calc_tokens(int handle, const char* input) {
  return guarded([&] {
    const std::string_view payload(input);
    int64_t count = 0;
    char error[2048]{};
    return qvac_fabric_server_count_tokens(
               server(handle),
               payload.data(),
               payload.size(),
               &count,
               error,
               sizeof(error)) == 0
               ? static_cast<int>(count)
               : fail(error);
  });
}

EMSCRIPTEN_KEEPALIVE int qvac_web_validate(int, const char*, int) {
  return unsupported();
}
EMSCRIPTEN_KEEPALIVE int qvac_web_validate_fit(
    const char* path, const char* config, int hasMinCtxSize, double minCtxSize,
    int hasMarginBytes, double marginBytes) {
  return guarded([&] {
    const std::string_view options(config);
    char error[2048]{};
    const int status = qvac_fabric_server_validate_browser_fit(
        path,
        options.data(),
        options.size(),
        hasMinCtxSize,
        minCtxSize,
        hasMarginBytes,
        marginBytes,
        [](const char* data, size_t size, void* user) {
          static_cast<std::string*>(user)->assign(data, size);
        },
        &result,
        error,
        sizeof(error));
    if (status == 0)
      return 0;
    const std::string message = "assessFit: " + std::string(error);
    return fail(message.c_str(), "[ General :: InvalidArgument ]");
  });
}
EMSCRIPTEN_KEEPALIVE int qvac_web_stage_media(
    int handle, int job, int prompt, int index, const uint8_t* bytes,
    int size) {
  return guarded([&] {
    auto& staged = instances.at(handle).stagedMedia;
    try {
      if (job <= 0 || prompt < 0 || index < 0 || size < 0 ||
          (size > 0 && bytes == nullptr))
        throw std::invalid_argument(
            "Invalid staged media coordinates or buffer");
      auto& images = staged[job][static_cast<size_t>(prompt)];
      const auto position = static_cast<size_t>(index);
      if (position > images.size())
        throw std::invalid_argument("Staged media indices must be contiguous");
      if (position == images.size())
        images.emplace_back();
      if (size > 0)
        images[position].insert(images[position].end(), bytes, bytes + size);
      return 0;
    } catch (...) {
      staged.erase(job);
      throw;
    }
  });
}
EMSCRIPTEN_KEEPALIVE int qvac_web_run(int, int, const char*) {
  return unsupported();
}
EMSCRIPTEN_KEEPALIVE int
qvac_web_finetune(int handle, int job, const char* data) {
  return guarded([&] {
    if (job <= 0)
      return fail(
          "Finetuning requires an idle model and a positive job id",
          "[ General :: InvalidArgument ]");
    auto* active = server(handle);
    char error[2048]{};
    if (qvac_fabric_server_job_begin(active, job, error, sizeof(error)) != 0)
      return fail(error, "[ General :: InvalidArgument ]");
    struct TrainingJob {
      int handle;
      int job;
      std::string terminal;
    } training{handle, job, {}};
    const std::string_view payload(data);
    emscripten_sleep(0);
    const int status = qvac_fabric_server_finetune_ex(
        active,
        job,
        payload.data(),
        payload.size(),
        [](const char* progress, size_t size, void* user) {
          const auto& job = *static_cast<TrainingJob*>(user);
          emit(job.handle, job.job, "FinetuneProgress", progress, size);
          emscripten_sleep(0);
        },
        [](const char* terminal, size_t size, void* user) {
          static_cast<TrainingJob*>(user)->terminal.assign(terminal, size);
        },
        &training,
        error,
        sizeof(error));
    if (status != 0)
      return fail(
          error,
          status == -2 ? "[ General :: InvalidArgument ]" : "INTERNAL_ERROR");
    emit(
        handle, job, "JobEnded", training.terminal.data(),
        training.terminal.size());
    // The trailing stats event releases the JS job sink.
    emit(handle, job, "JobEnded", "{}", 2);
    return 0;
  });
}
EMSCRIPTEN_KEEPALIVE int qvac_web_cache_request(
    int handle, int operation, const char* path, int discard) {
  return guarded([&] {
    const std::string_view key(path);
    char error[2048]{};
    const int status = qvac_fabric_server_request_cache_cooperative(
        server(handle),
        operation,
        key.data(),
        key.size(),
        discard,
        error,
        sizeof(error));
    if (status == 0)
      return 0;
    return fail(error, status == -2 ? "[ LLM :: InvalidArgument ]" : nullptr);
  });
}
EMSCRIPTEN_KEEPALIVE int qvac_web_cache_poll(int handle, int operation) {
  return guarded([&] {
    char error[2048]{};
    const int status = qvac_fabric_server_poll_cache_cooperative(
        server(handle), operation, error, sizeof(error));
    if (status >= 0)
      return status;
    return fail(error, status == -2 ? "[ LLM :: InvalidArgument ]" : nullptr);
  });
}
EMSCRIPTEN_KEEPALIVE int qvac_web_save_cache(int, const char*) {
  return unsupported();
}
EMSCRIPTEN_KEEPALIVE int qvac_web_discard_cache(int, const char*) {
  return unsupported();
}
EMSCRIPTEN_KEEPALIVE int qvac_web_flush_caches(int handle) {
  return guarded([&] {
    char error[2048]{};
    return qvac_fabric_server_flush_caches_cooperative(
               server(handle), error, sizeof(error)) == 0
               ? 0
               : fail(error);
  });
}
} // extern "C"
