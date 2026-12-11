#pragma once

#include <mtmd/mtmd-helper.h>

#if defined(MTMD_COHERE_FILE_API)
#include <inference-addon-cpp/JsInterface.hpp>
#include <inference-addon-cpp/JsUtils.hpp>
#include <qvac-fabric.h>

#include <memory>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <string>

namespace qvac::asrggml::cohere_js {

namespace js = qvac_lib_inference_addon_cpp::js;
using qvac_lib_inference_addon_cpp::JsArgsParser;

struct Request {
  std::string decoder;
  std::string encoder;
  std::string tokenizer;
  std::string audio;
  std::string language;
  std::optional<std::string> referenceText;
  bool clean;
  bool useGpu;
};

inline auto readOptionalString(
    js_env_t* env, js::Object& options, const char* key)
    -> std::optional<std::string> {
  auto value = options.getOptionalProperty<js::String>(env, key);
  if (!value) {
    return std::nullopt;
  }
  return value->as<std::string>(env);
}

inline auto parseRequest(js_env_t* env, js_callback_info_t* info) -> Request {
  JsArgsParser args(env, info);
  auto options = args.getJsObject(0, "options");
  const auto mode = readOptionalString(env, options, "mode").value_or("verbatim");
  if (mode != "verbatim" && mode != "clean") {
    throw std::invalid_argument("mode must be verbatim or clean");
  }
  auto useGpu = options.getOptionalProperty<js::Boolean>(env, "useGPU");
  return {
      options.getProperty<js::String>(env, "decoder").as<std::string>(env),
      options.getProperty<js::String>(env, "encoder").as<std::string>(env),
      options.getProperty<js::String>(env, "tokenizer").as<std::string>(env),
      options.getProperty<js::String>(env, "audio").as<std::string>(env),
      readOptionalString(env, options, "language").value_or("auto"),
      readOptionalString(env, options, "referenceText"),
      mode == "clean",
      useGpu && useGpu->as<bool>(env),
  };
}

inline auto run(const Request& request) -> std::string {
  static std::mutex mutex;
  const std::lock_guard lock(mutex);
  qvac_fabric_load_backends();
  const mtmd_cohere_file_params params{
      request.decoder.c_str(), request.encoder.c_str(),
      request.tokenizer.c_str(), request.audio.c_str(), request.language.c_str(),
      request.referenceText ? request.referenceText->c_str() : nullptr,
      request.clean, request.useGpu,
  };
  char* raw = nullptr;
  const auto status = mtmd_cohere_run_file(&params, &raw);
  const std::unique_ptr<char, decltype(&mtmd_cohere_free_string)> output(
      raw, mtmd_cohere_free_string);
  if (status != 0 || !output) {
    throw std::runtime_error(output ? output.get() : "Cohere inference failed");
  }
  return output.get();
}

inline auto transcribe(
    js_env_t* env, js_callback_info_t* info) -> js_value_t* try {
  return js::JsAsyncTask::run(
      env,
      [request = parseRequest(env, info)]() { return run(request); },
      [](js_env_t* targetEnv, const std::string& result) -> js_value_t* {
        return js::String::create(targetEnv, result);
      });
}
JSCATCH

}
#endif
