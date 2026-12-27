#pragma once

#include <any>
#include <cmath>
#include <cstring>
#include <functional>
#include <limits>
#include <memory>
#include <mutex>
#include <optional>
#include <span>
#include <string>
#include <utility>
#include <vector>

#if defined(__APPLE__)
#include <TargetConditionals.h>
#if TARGET_OS_IPHONE && !TARGET_OS_SIMULATOR
#include <os/proc.h>
#endif
#endif

#include <ggml-backend.h>
#include <inference-addon-cpp/JsInterface.hpp>
#include <inference-addon-cpp/JsUtils.hpp>
#include <inference-addon-cpp/ModelInterfaces.hpp>
#include <inference-addon-cpp/addon/AddonJs.hpp>
#include <inference-addon-cpp/handlers/JsOutputHandlerImplementations.hpp>
#include <inference-addon-cpp/handlers/OutputHandler.hpp>
#include <inference-addon-cpp/queue/OutputCallbackJs.hpp>
#include <js.h>
#include <tts-cpp/audio8/fit.h>
#include <tts-cpp/chatterbox/fit.h>
#include <tts-cpp/cosyvoice/fit.h>
#include <tts-cpp/log.h>
#include <tts-cpp/moss/fit.h>
#include <tts-cpp/moss/sound_effect_fit.h>
#include <tts-cpp/parler/fit.h>
#include <tts-cpp/pocket/fit.h>
#include <tts-cpp/supertonic/fit.h>

#include "addon/AppMemoryBudget.hpp"
#include "addon/GgmlLogForwarding.hpp"
#include "addon/VoiceControlsCatalog.hpp"
#include "js-interface/CoremlOptionsParse.hpp"
#include "js-interface/JSAdapter.hpp"
#include "model-interface/CoremlSupport.hpp"
#include "model-interface/EnhancerLoader.hpp"
#include "model-interface/WebGpuPolicy.hpp"
#include "model-interface/audio8/Audio8Model.hpp"
#include "model-interface/chatterbox/ChatterboxModel.hpp"
#include "model-interface/cosyvoice/CosyvoiceModel.hpp"
#include "model-interface/moss/MossModel.hpp"
#include "model-interface/moss/MossSoundEffectModel.hpp"
#include "model-interface/moss/MossSpeechModel.hpp"
#include "model-interface/parler/ParlerModel.hpp"
#include "model-interface/pocket/PocketModel.hpp"
#include "model-interface/qwen3tts/Qwen3TtsModel.hpp"
#include "model-interface/supertonic/SupertonicModel.hpp"

namespace qvac::ttsggml::addon_js {

namespace js = qvac_lib_inference_addon_cpp::js;

using audio8::Audio8Model;
using chatterbox::ChatterboxModel;
using cosyvoice::CosyvoiceModel;
using moss::MossModel;
using moss::MossSoundEffectModel;
using moss::MossSpeechModel;
using parler::ParlerModel;
using pocket::PocketModel;
using qwen3tts::Qwen3TtsModel;
using supertonic::SupertonicModel;

struct JsAudioOutputHandler
    : qvac_lib_inference_addon_cpp::out_handl::JsBaseOutputHandler<
          std::vector<int16_t>> {
  explicit JsAudioOutputHandler(int sampleRate)
      : qvac_lib_inference_addon_cpp::out_handl::JsBaseOutputHandler<
            std::vector<int16_t>>(
            [this,
             sampleRate](const std::vector<int16_t>& data) -> js_value_t* {
              auto result = js::Object::create(this->env_);
              std::span<const int16_t> outputSpan(data.data(), data.size());
              auto typedArray =
                  js::TypedArray<int16_t>::create(this->env_, outputSpan);
              result.setProperty(this->env_, "outputArray", typedArray);
              result.setProperty(
                  this->env_,
                  "sampleRate",
                  js::Number::create(this->env_, sampleRate));
              return result;
            }) {}
};

struct JsSpeechReplyHandler
    : qvac_lib_inference_addon_cpp::out_handl::JsBaseOutputHandler<
          moss::MossSpeechReply> {
  explicit JsSpeechReplyHandler(int sampleRate)
      : qvac_lib_inference_addon_cpp::out_handl::JsBaseOutputHandler<
            moss::MossSpeechReply>(
            [this,
             sampleRate](const moss::MossSpeechReply& reply) -> js_value_t* {
              auto result = js::Object::create(this->env_);
              std::span<const int16_t> outputSpan(
                  reply.pcm.data(), reply.pcm.size());
              auto typedArray =
                  js::TypedArray<int16_t>::create(this->env_, outputSpan);
              result.setProperty(this->env_, "outputArray", typedArray);
              result.setProperty(
                  this->env_,
                  "sampleRate",
                  js::Number::create(this->env_, sampleRate));
              result.setProperty(
                  this->env_,
                  "text",
                  js::String::create(this->env_, reply.text));
              return result;
            }) {}
};

inline auto speechTokensToJs(js_env_t* env, const std::vector<int>& tokens)
    -> js::Array {
  auto result = js::Array::create(env);
  for (size_t i = 0; i < tokens.size(); ++i)
    result.set(env, i, js::Number::create(env, tokens[i]));
  return result;
}

struct JsCosyvoiceReplyHandler
    : qvac_lib_inference_addon_cpp::out_handl::JsBaseOutputHandler<
          cosyvoice::CosyvoiceReply> {
  explicit JsCosyvoiceReplyHandler(int sampleRate)
      : qvac_lib_inference_addon_cpp::out_handl::JsBaseOutputHandler<
            cosyvoice::CosyvoiceReply>(
            [this, sampleRate](
                const cosyvoice::CosyvoiceReply& reply) -> js_value_t* {
              auto result = js::Object::create(this->env_);
              std::span<const int16_t> pcm(reply.pcm.data(), reply.pcm.size());
              result.setProperty(
                  this->env_,
                  "outputArray",
                  js::TypedArray<int16_t>::create(this->env_, pcm));
              result.setProperty(
                  this->env_,
                  "sampleRate",
                  js::Number::create(this->env_, sampleRate));
              result.setProperty(
                  this->env_,
                  "speechTokenIds",
                  speechTokensToJs(this->env_, reply.speechTokenIds));
              result.setProperty(
                  this->env_, "isLast", js::Boolean::create(this->env_, true));
              return result;
            }) {}
};

struct StreamingPcmChunk {
  std::vector<int16_t> pcm;
  int chunkIndex = 0;
  bool isLast = false;
};

struct JsStreamingPcmHandler
    : qvac_lib_inference_addon_cpp::out_handl::JsBaseOutputHandler<
          StreamingPcmChunk> {
  explicit JsStreamingPcmHandler(int sampleRate)
      : qvac_lib_inference_addon_cpp::out_handl::JsBaseOutputHandler<
            StreamingPcmChunk>(
            [this, sampleRate](const StreamingPcmChunk& chunk) -> js_value_t* {
              auto result = js::Object::create(this->env_);
              std::span<const int16_t> outputSpan(
                  chunk.pcm.data(), chunk.pcm.size());
              auto typedArray =
                  js::TypedArray<int16_t>::create(this->env_, outputSpan);
              result.setProperty(this->env_, "outputArray", typedArray);
              result.setProperty(
                  this->env_,
                  "sampleRate",
                  js::Number::create(this->env_, sampleRate));
              result.setProperty(
                  this->env_,
                  "chunkIndex",
                  js::Number::create(this->env_, chunk.chunkIndex));
              result.setProperty(
                  this->env_,
                  "isLast",
                  js::Boolean::create(this->env_, chunk.isLast));
              return result;
            }) {}
};

inline js_value_t* createInstance(js_env_t* env, js_callback_info_t* info) try {
  using namespace qvac_lib_inference_addon_cpp;
  using namespace std;

  JsArgsParser args(env, info);
  auto configurationParams = args.getJsObject(1, "configurationParams");

  JSAdapter adapter;
  const EngineType engineType =
      adapter.readEngineType(configurationParams, env);

  unique_ptr<model::IModel> model;
  int sampleRate = chatterbox::kChatterboxNativeSampleRate;

  // The output sample rate is baked into the JS output handlers at instance
  // creation. Final-rate precedence:
  //   1. outputSampleRate (engine resamples, or the addon resamples after the
  //      enhancer) — always the final emitted rate when set;
  //   2. 48000 when the LavaSR enhancer is active (it always emits 48 kHz);
  //   3. the engine's native rate.
  if (engineType == EngineType::Pocket) {
    auto pm = make_unique<PocketModel>(
        adapter.buildPocketConfig(configurationParams, env));
    sampleRate = pm->sampleRate();
    model = std::move(pm);
  } else if (engineType == EngineType::Supertonic) {
    auto cfg = adapter.buildSupertonicConfig(configurationParams, env);
    const bool enhanced = !cfg.enhancerGgufPath.empty();
    const int outSr = cfg.outputSampleRate.value_or(0);
    auto stm = make_unique<SupertonicModel>(std::move(cfg));
    sampleRate =
        outSr > 0 ? outSr
                  : (enhanced ? kLavasrEnhancedSampleRate : stm->sampleRate());
    model = std::move(stm);
  } else if (engineType == EngineType::Cosyvoice) {
    auto cfg = adapter.buildCosyvoiceConfig(configurationParams, env);
    const bool enhanced = !cfg.enhancerGgufPath.empty();
    const int outSr = cfg.outputSampleRate.value_or(0);
    auto cvm = make_unique<CosyvoiceModel>(std::move(cfg));
    sampleRate = outSr > 0 ? outSr
                           : (enhanced ? kLavasrEnhancedSampleRate
                                       : cvm->sampleRate()); // native 24 kHz
    model = std::move(cvm);
  } else if (engineType == EngineType::Parler) {
    auto cfg = adapter.buildParlerConfig(configurationParams, env);
    const bool enhanced = !cfg.enhancerGgufPath.empty();
    const int outSr = cfg.outputSampleRate.value_or(0);
    auto ptm = make_unique<ParlerModel>(std::move(cfg));
    sampleRate =
        outSr > 0 ? outSr
                  : (enhanced ? kLavasrEnhancedSampleRate : ptm->sampleRate());
    model = std::move(ptm);
  } else if (engineType == EngineType::Audio8) {
    auto cfg = adapter.buildAudio8Config(configurationParams, env);
    auto atm = make_unique<Audio8Model>(std::move(cfg));
    sampleRate = audio8::emittedSampleRate(atm->config(), atm->sampleRate());
    model = std::move(atm);
  } else if (engineType == EngineType::Moss) {
    auto cfg = adapter.buildMossConfig(configurationParams, env);
    auto mtm = make_unique<MossModel>(std::move(cfg));
    sampleRate = mtm->sampleRate();
    model = std::move(mtm);
  } else if (engineType == EngineType::MossSoundEffect) {
    auto cfg = adapter.buildMossSoundEffectConfig(configurationParams, env);
    auto sfx = make_unique<MossSoundEffectModel>(std::move(cfg));
    sampleRate = sfx->sampleRate();
    model = std::move(sfx);
  } else if (engineType == EngineType::MossSpeech) {
    auto cfg = adapter.buildMossSpeechConfig(configurationParams, env);
    auto speech = make_unique<MossSpeechModel>(std::move(cfg));
    sampleRate = speech->sampleRate();
    model = std::move(speech);
  } else if (engineType == EngineType::Qwen3Tts) {
    auto qwen = make_unique<Qwen3TtsModel>(
        adapter.buildQwen3TtsConfig(configurationParams, env));
    sampleRate = qwen->sampleRate();
    model = std::move(qwen);
  } else {
    auto cfg = adapter.buildChatterboxConfig(configurationParams, env);
    const bool enhanced = !cfg.enhancerGgufPath.empty();
    const int outSr = cfg.outputSampleRate.value_or(0);
    sampleRate = outSr > 0
                     ? outSr
                     : (enhanced ? kLavasrEnhancedSampleRate
                                 : chatterbox::kChatterboxNativeSampleRate);
    model = make_unique<ChatterboxModel>(std::move(cfg));
  }

  out_handl::OutputHandlers<out_handl::JsOutputHandlerInterface> outHandlers;
  outHandlers.add(make_shared<JsAudioOutputHandler>(sampleRate));
  outHandlers.add(make_shared<JsStreamingPcmHandler>(sampleRate));
  outHandlers.add(make_shared<JsSpeechReplyHandler>(sampleRate));
  outHandlers.add(make_shared<JsCosyvoiceReplyHandler>(sampleRate));
  unique_ptr<OutputCallBackInterface> callback = make_unique<OutputCallBackJs>(
      env,
      args.get(0, "jsHandle"),
      args.getFunction(2, "outputCallback"),
      std::move(outHandlers));

  auto addon = make_unique<AddonJs>(env, std::move(callback), std::move(model));
  return JsInterface::createInstance(env, std::move(addon));
}
JSCATCH

inline js_value_t* runJob(js_env_t* env, js_callback_info_t* info) try {
  using namespace qvac_lib_inference_addon_cpp;
  using namespace std;

  JsArgsParser args(env, info);
  AddonJs& instance = JsInterface::getInstance(env, args.get(0, "instance"));
  JSAdapter{}.assertNoPerCallCoreml(args.getJsObject(1, "inputObj"), env);
  auto [type, jsInput] = JsInterface::getInput(args);

  auto* supertonic =
      dynamic_cast<SupertonicModel*>(&instance.addonCpp->model.get());
  if (type != "text" && !(supertonic && type == "warmUp")) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument,
        "Unknown input type: " + type);
  }

  if (dynamic_cast<PocketModel*>(&instance.addonCpp->model.get())) {
    PocketModel::AnyInput modelInput;
    modelInput.text = js::String(env, jsInput).as<std::string>(env);
    auto queue = instance.addonCpp->outputQueue;
    modelInput.chunkCallback =
        [queue](std::vector<int16_t>&& pcm, int index, bool last) {
          queue->queueResult(
              std::any(StreamingPcmChunk{std::move(pcm), index, last}));
        };
    return instance.runJob(std::any(std::move(modelInput)));
  }

  if (supertonic) {
    SupertonicModel::AnyInput modelInput;
    modelInput.text = js::String(env, jsInput).as<std::string>(env);
    // Supertonic conditions the engine at construction, so per-call emotion /
    // pace on the job object is rejected rather than silently dropped here.
    JSAdapter adapter;
    modelInput.warmUp = type == "warmUp";
    adapter.assertNoPerCallSupertonicControls(
        args.getJsObject(1, "inputObj"), env);
    // Native streaming (config streamChunkTokens > 0) uses the same queue
    // bridge as chatterbox; a batch config leaves this callback unused.
    auto outputQueue = instance.addonCpp->outputQueue;
    modelInput.chunkCallback =
        [outputQueue](std::vector<int16_t>&& pcm, int chunkIndex, bool isLast) {
          StreamingPcmChunk chunk{std::move(pcm), chunkIndex, isLast};
          outputQueue->queueResult(std::any(std::move(chunk)));
        };
    return instance.runJob(std::any(std::move(modelInput)));
  }

  if (dynamic_cast<CosyvoiceModel*>(&instance.addonCpp->model.get())) {
    // CosyVoice3 emits PCM progressively in per-chunk hops: wire the same
    // per-chunk PCM sink Chatterbox uses so streamChunkTokens delivers chunks
    // through the JS streaming output handler. NOTE: the engine currently
    // computes the full audio then slices it into chunks — chunks arrive
    // progressively but first-audio latency is not yet reduced (true
    // token2wav low-latency streaming is reserved in tts-cpp).
    CosyvoiceModel::AnyInput modelInput;
    modelInput.returnSpeechTokens = true;
    modelInput.text = js::String(env, jsInput).as<std::string>(env);
    // Per-call conditioning rides as siblings of `input` on the job object,
    // exactly as Parler's description fields do below.
    JSAdapter adapter;
    modelInput.controls =
        adapter.readVoiceControls(args.getJsObject(1, "inputObj"), env);
    modelInput.hasControls = !modelInput.controls.empty();
    auto outputQueue = instance.addonCpp->outputQueue;
    modelInput.chunkCallback =
        [outputQueue](std::vector<int16_t>&& pcm, int chunkIndex, bool) {
          StreamingPcmChunk chunk{std::move(pcm), chunkIndex, false};
          outputQueue->queueResult(std::any(std::move(chunk)));
        };
    return instance.runJob(std::any(std::move(modelInput)));
  }

  if (dynamic_cast<Audio8Model*>(&instance.addonCpp->model.get())) {
    Audio8Model::AnyInput modelInput;
    modelInput.text = js::String(env, jsInput).as<std::string>(env);
    // Per-call referenceAudio/referenceText are siblings of `input` on the job
    // object; all-empty means "use the constructor config".
    JSAdapter adapter;
    modelInput.voice =
        adapter.readAudio8Voice(args.getJsObject(1, "inputObj"), env);
    auto job = args.getJsObject(1, "inputObj");
    if (job.getOptionalPropertyAs<js::Boolean, bool>(env, "streamOutput")
            .value_or(false)) {
      auto queue = instance.addonCpp->outputQueue;
      modelInput.chunkCallback =
          [queue](std::vector<int16_t>&& pcm, int index, bool last) {
            queue->queueResult(
                std::any(StreamingPcmChunk{std::move(pcm), index, last}));
          };
    }
    return instance.runJob(std::any(std::move(modelInput)));
  }

  if (dynamic_cast<MossModel*>(&instance.addonCpp->model.get())) {
    MossModel::AnyInput modelInput;
    modelInput.text = js::String(env, jsInput).as<std::string>(env);
    auto outputQueue = instance.addonCpp->outputQueue;
    modelInput.chunkCallback =
        [outputQueue](std::vector<int16_t>&& pcm, int chunkIndex, bool isLast) {
          StreamingPcmChunk chunk{std::move(pcm), chunkIndex, isLast};
          outputQueue->queueResult(std::any(std::move(chunk)));
        };
    return instance.runJob(std::any(std::move(modelInput)));
  }

  if (auto* qwen =
          dynamic_cast<Qwen3TtsModel*>(&instance.addonCpp->model.get())) {
    Qwen3TtsModel::AnyInput modelInput;
    modelInput.text = js::String(env, jsInput).as<std::string>(env);
    // Taken before admission: a cancel requested from here on applies to this
    // job, including one that lands before the scheduler starts it.
    modelInput.cancelMark = qwen->cancelMark();
    // Per-call voice / instruct / reference fields are siblings of `input`;
    // all-empty keeps the configured voice.
    auto job = args.getJsObject(1, "inputObj");
    modelInput.voice = JSAdapter{}.readQwen3TtsVoice(job, env);
    if (job.getOptionalPropertyAs<js::Boolean, bool>(env, "streamOutput")
            .value_or(false)) {
      auto queue = instance.addonCpp->outputQueue;
      modelInput.chunkCallback =
          [queue](std::vector<int16_t>&& pcm, int index, bool last) {
            queue->queueResult(
                std::any(StreamingPcmChunk{std::move(pcm), index, last}));
          };
    }
    return instance.runJob(std::any(std::move(modelInput)));
  }

  if (dynamic_cast<MossSpeechModel*>(&instance.addonCpp->model.get())) {
    MossSpeechModel::AnyInput modelInput;
    JSAdapter adapter;
    modelInput.call =
        adapter.readMossSpeechCall(args.getJsObject(1, "inputObj"), env);
    return instance.runJob(std::any(std::move(modelInput)));
  }

  if (dynamic_cast<MossSoundEffectModel*>(&instance.addonCpp->model.get())) {
    MossSoundEffectModel::AnyInput modelInput;
    modelInput.text = js::String(env, jsInput).as<std::string>(env);
    JSAdapter adapter;
    modelInput.call =
        adapter.readMossSoundEffectCall(args.getJsObject(1, "inputObj"), env);
    return instance.runJob(std::any(std::move(modelInput)));
  }

  if (auto* pt = dynamic_cast<ParlerModel*>(&instance.addonCpp->model.get())) {
    ParlerModel::AnyInput modelInput;
    modelInput.text = js::String(env, jsInput).as<std::string>(env);
    // Per-call description/template properties are siblings of `input`
    // on the job object; all-empty means "use the constructor config".
    JSAdapter adapter;
    modelInput.desc = adapter.readParlerDescriptionFields(
        args.getJsObject(1, "inputObj"), env);
    // Native streaming (config streamChunkTokens > 0) uses the same queue
    // bridge as chatterbox; a batch config leaves this callback unused.
    auto outputQueue = instance.addonCpp->outputQueue;
    modelInput.chunkCallback =
        [outputQueue](std::vector<int16_t>&& pcm, int chunkIndex, bool isLast) {
          StreamingPcmChunk chunk{std::move(pcm), chunkIndex, isLast};
          outputQueue->queueResult(std::any(std::move(chunk)));
        };
    return instance.runJob(std::any(std::move(modelInput)));
  }

  ChatterboxModel::AnyInput modelInput;
  modelInput.text = js::String(env, jsInput).as<std::string>(env);

  auto outputQueue = instance.addonCpp->outputQueue;
  modelInput.chunkCallback =
      [outputQueue](std::vector<int16_t>&& pcm, int chunkIndex, bool isLast) {
        StreamingPcmChunk chunk{std::move(pcm), chunkIndex, isLast};
        outputQueue->queueResult(std::any(std::move(chunk)));
      };

  return instance.runJob(std::any(std::move(modelInput)));
}
JSCATCH

inline js::Array
toJsStringArray(js_env_t* env, const std::vector<std::string>& values) {
  auto array = js::Array::create(env);
  for (size_t i = 0; i < values.size(); ++i) {
    array.set(
        env, static_cast<uint32_t>(i), js::String::create(env, values[i]));
  }
  return array;
}

// Instance-free capability query: tts-cpp's canonical emotion / pace
// vocabulary and each engine's supported subset, keyed by tts-cpp's engine
// name, so a host can list what is settable before loading a model.
inline js_value_t*
getVoiceControls(js_env_t* env, js_callback_info_t* /*info*/) try {
  const VoiceControlsCatalog catalog = voiceControlsCatalog();
  auto result = js::Object::create(env);
  result.setProperty(env, "emotions", toJsStringArray(env, catalog.emotions));
  result.setProperty(env, "paces", toJsStringArray(env, catalog.paces));
  auto engines = js::Object::create(env);
  for (const EngineVoiceControls& engine : catalog.engines) {
    auto entry = js::Object::create(env);
    entry.setProperty(env, "emotions", toJsStringArray(env, engine.emotions));
    entry.setProperty(env, "paces", toJsStringArray(env, engine.paces));
    engines.setProperty(env, engine.engine.c_str(), entry);
  }
  result.setProperty(env, "engines", engines);
  return result;
}
JSCATCH

// ── assessFit ────────────────────────────────────────────────────────────

inline std::string
fitBackendsDir(const std::string& configured, const std::string& requested) {
  return resolveBackendsDir(configured.empty() ? requested : configured)
      .string();
}
//
// Projects one voice against the memory free right now. Args: [request], whose
// `engineType` picks the fitter and whose remaining keys carry that engine's
// files and workload. Returns a Promise of the result.
//
// Takes no instance and loads nothing: every fitter reads GGUF metadata only.
// Resolves to "fits" or "does-not-fit" with the memory the load takes on each
// device, or "unknown" for a load the fitter cannot size. A model the fitter
// cannot read, or an invalid request, rejects.
//
// The request is read into plain C++ values on the JS thread, the fitter runs
// on a worker thread with no JS access, and the result object is built back
// on the JS thread. The only state a fitter shares with a loaded model is
// tts-cpp's process-wide backend registry, which is loaded once and never
// released, so a fit cannot race a model's unload or the addon's teardown.

/// One engine's fit, bound to values copied out of the request, and the margin
/// it holds back.
struct FitWork {
  std::function<tts_cpp::FitResult()> run;
  uint64_t marginBytes;
};

struct FitDevice {
  std::string id;
  std::string name;
  bool unified;
  double usedBytes;
  double freeBytes;
  double totalBytes;
};

// The Core ML part of a projection whose route is not "none": the verdict
// with the stage's Core ML envelope, beside the ggml-only one.
struct FitCoreml {
  std::string route;
  bool fits;
  double bytes;
  bool validated;
  bool ggmlOnlyFits;
  std::string disabledReason;
};

struct FitResult {
  std::string status;
  std::vector<FitDevice> devices;
  std::optional<std::string> reason;
  std::optional<FitCoreml> coreml;
};

// The PCI bus ID when the backend reports one, so the same GPU matches across
// addons built on different backends; the device name otherwise.
//
// Unified marks memory the host owns: the CPU, an integrated GPU, a GPU that
// shares host memory, Android's OpenCL GPU, and a device that reports no
// memory of its own. A unified device that reports none takes the CPU's
// figures.
inline FitDevice fitDevice(
    ggml_backend_dev_t device, const std::string& name, bool sharesHostMemory,
    double usedBytes, double freeBytes, double totalBytes) {
  std::string id = name;
  std::string deviceName = name;
  const bool reportsNoMemory = totalBytes == 0;
  bool unified = sharesHostMemory || reportsNoMemory;
  if (device != nullptr) {
    ggml_backend_dev_props props{};
    ggml_backend_dev_get_props(device, &props);
    id = props.device_id != nullptr ? props.device_id : props.name;
    deviceName = props.name;
    unified = unified || props.memory_unified ||
              props.type == GGML_BACKEND_DEVICE_TYPE_IGPU ||
              props.type == GGML_BACKEND_DEVICE_TYPE_CPU;
#if defined(__ANDROID__)
    const char* registry =
        ggml_backend_reg_name(ggml_backend_dev_backend_reg(device));
    unified = unified ||
              (registry != nullptr && std::strcmp(registry, "OpenCL") == 0);
#endif
  }
  if (unified && reportsNoMemory) {
    if (ggml_backend_dev_t host =
            ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_CPU)) {
      size_t hostFree = 0;
      size_t hostTotal = 0;
      ggml_backend_dev_memory(host, &hostFree, &hostTotal);
      freeBytes = static_cast<double>(hostFree);
      totalBytes = static_cast<double>(hostTotal);
    }
  }
  return {id, deviceName, unified, usedBytes, freeBytes, totalBytes};
}

// A load the fitter could not measure would still start, so it is unknown:
// Supertonic's compute paths outside the fused graph it models, a Core ML
// stage with no memory estimate, and a failed measurement. A request or model
// file the fitter refuses rejects as an invalid argument, and any other
// failure as an internal one.
inline FitResult unsizedOrThrow(const std::string& reason) {
  if (reason == "compute-path-not-supported" ||
      reason == "coreml-memory-estimate-unavailable" ||
      reason == "measurement-failed") {
    return FitResult{"unknown", {}, reason};
  }
  const bool invalid = reason == "invalid-arguments" ||
                       reason == "workload-too-large" ||
                       reason == "model-unreadable";
  throw qvac_errors::StatusError(
      invalid ? qvac_errors::general_error::InvalidArgument
              : qvac_errors::general_error::InternalError,
      "assessFit: " + reason);
}

// One row for the device the load resolved to, then the host CPU, which holds
// the host-side buffers. A load on the CPU is one row holding both.
inline FitResult toFitResult(const tts_cpp::FitResult& fit) {
  if (fit.status == tts_cpp::FitStatus::Error) {
    return unsizedOrThrow(fit.reason);
  }
  FitResult result;
  result.status =
      fit.status == tts_cpp::FitStatus::Success ? "fits" : "does-not-fit";
  if (fit.coreml.route != "none") {
    result.coreml = FitCoreml{
        fit.coreml.route,
        fit.coreml.fits,
        static_cast<double>(fit.coreml.bytes),
        fit.coreml.validated,
        fit.coreml.ggml_only_fits,
        fit.coreml.disabled_reason};
  }

  ggml_backend_dev_t host =
      ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_CPU);
  if (fit.device_is_cpu) {
    result.devices.push_back(fitDevice(
        host,
        fit.device_name,
        true,
        static_cast<double>(fit.device.total_bytes + fit.host_bytes),
        static_cast<double>(fit.device_free_bytes),
        static_cast<double>(fit.device_total_bytes)));
    return result;
  }

  result.devices.push_back(fitDevice(
      ggml_backend_dev_by_name(fit.device_name.c_str()),
      fit.device_name,
      fit.device_shares_host_memory,
      static_cast<double>(fit.device.total_bytes),
      static_cast<double>(fit.device_free_bytes),
      static_cast<double>(fit.device_total_bytes)));

  size_t hostFree = 0;
  size_t hostTotal = 0;
  if (host != nullptr) {
    ggml_backend_dev_memory(host, &hostFree, &hostTotal);
  }
  result.devices.push_back(fitDevice(
      host,
      "CPU",
      true,
      static_cast<double>(fit.host_bytes),
      static_cast<double>(hostFree),
      static_cast<double>(hostTotal)));
  return result;
}

inline js_value_t* fitResultObject(js_env_t* env, const FitResult& fit) {
  auto result = js::Object::create(env);
  result.setProperty(env, "status", js::String::create(env, fit.status));
  auto devices = js::Array::create(env);
  for (size_t i = 0; i < fit.devices.size(); ++i) {
    const auto& row = fit.devices[i];
    auto entry = js::Object::create(env);
    entry.setProperty(env, "id", js::String::create(env, row.id));
    entry.setProperty(env, "name", js::String::create(env, row.name));
    entry.setProperty(env, "unified", js::Boolean::create(env, row.unified));
    entry.setProperty(env, "usedBytes", js::Number::create(env, row.usedBytes));
    entry.setProperty(env, "freeBytes", js::Number::create(env, row.freeBytes));
    entry.setProperty(
        env, "totalBytes", js::Number::create(env, row.totalBytes));
    devices.set(env, i, entry);
  }
  result.setProperty(env, "devices", devices);
  result.setProperty(env, "stats", js::Object::create(env));
  if (fit.reason.has_value()) {
    result.setProperty(env, "reason", js::String::create(env, *fit.reason));
  }
  if (fit.coreml.has_value()) {
    const FitCoreml& coreml = *fit.coreml;
    auto entry = js::Object::create(env);
    entry.setProperty(env, "route", js::String::create(env, coreml.route));
    entry.setProperty(env, "fits", js::Boolean::create(env, coreml.fits));
    entry.setProperty(env, "bytes", js::Number::create(env, coreml.bytes));
    entry.setProperty(
        env, "validated", js::Boolean::create(env, coreml.validated));
    entry.setProperty(
        env, "ggmlOnlyFits", js::Boolean::create(env, coreml.ggmlOnlyFits));
    if (!coreml.disabledReason.empty()) {
      entry.setProperty(
          env,
          "disabledReason",
          js::String::create(env, coreml.disabledReason));
    }
    result.setProperty(env, "coreml", entry);
  }
  return result;
}

[[noreturn]] inline void throwUnsupportedEngine(const char* engine) {
  throw qvac_errors::StatusError(
      qvac_errors::general_error::InvalidArgument,
      std::string("assessFit: ") + engine + " has no fitter");
}

/// The load's offload intent: an explicit layer count wins, otherwise the
/// `useGPU` flag stands for all layers or none.
template <typename Config> int resolveFitGpuLayers(const Config& cfg) {
  if (cfg.nGpuLayers.has_value()) {
    return *cfg.nGpuLayers;
  }
  if (cfg.useGpu.has_value()) {
    return *cfg.useGpu ? kOffloadAllGpuLayers : 0;
  }
  return 0;
}

inline FitWork parseFitRequest(js_env_t* env, js_callback_info_t* info) {
  using namespace qvac_lib_inference_addon_cpp;

  JsArgsParser args(env, info);
  auto request = args.getJsObject(0, "request");
  // A load infers the engine from the file keys it carries when `engineType`
  // is absent. A fit request carries none of those keys, so the inference
  // would name an engine the caller never asked for.
  auto engineType = request.getOptionalProperty<js::String>(env, "engineType");
  if (!engineType.has_value() || engineType->as<std::string>(env).empty()) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument,
        "assessFit: engineType is required");
  }
  JSAdapter adapter;
  const EngineType engine = adapter.readEngineType(request, env);

  auto text = [&](const char* name) -> std::string {
    auto value = request.getOptionalProperty<js::String>(env, name);
    return value.has_value() ? value->as<std::string>(env) : std::string();
  };
  // A count cast from a negative or non-finite double is undefined, so a
  // request carrying one is a request this projection cannot answer.
  auto number = [&](const char* name) -> std::optional<double> {
    auto value = request.getOptionalProperty<js::Number>(env, name);
    if (!value.has_value()) {
      return std::nullopt;
    }
    const double raw = value->as<double>(env);
    if (!std::isfinite(raw) || raw < 0) {
      throw StatusError(
          general_error::InvalidArgument,
          std::string("assessFit: ") + name + " must be a non-negative count");
    }
    return raw;
  };
  auto integer = [&](const char* name, int& out) {
    if (auto value = number(name)) {
      out = static_cast<int>(*value);
    }
  };

  const std::string requestBackendsDir = text("backendsDir");
  auto margin = [&](uint64_t& out) {
    if (auto bytes = number("marginBytes")) {
      out = static_cast<uint64_t>(*bytes);
    }
  };

  switch (engine) {
  case EngineType::Pocket: {
    const auto cfg = adapter.buildPocketConfig(request, env);
    tts_cpp::pocket::FitOptions options;
    options.engine = cfg.options;
    options.engine.backends_dir =
        fitBackendsDir(cfg.options.backends_dir, requestBackendsDir);
    options.text = text("text");
    const auto bytes = [&](const char* key, uint64_t fallback) {
      const auto value = number(key);
      if (!value)
        return fallback;
      if (std::floor(*value) != *value ||
          *value >= static_cast<double>(std::numeric_limits<uint64_t>::max())) {
        throw StatusError(
            general_error::InvalidArgument,
            std::string(key) + " must be an unsigned integer byte count");
      }
      return static_cast<uint64_t>(*value);
    };
    options.margin_bytes = bytes("marginBytes", options.margin_bytes);
    options.memory_budget_bytes =
        bytes("memoryBudgetBytes", options.memory_budget_bytes);
    return {
        [options]() { return tts_cpp::pocket::fit_params(options); },
        options.margin_bytes};
  }
  case EngineType::Supertonic: {
    const auto cfg = adapter.buildSupertonicConfig(request, env);
    requireSupertonicWebGpuSupport(cfg.backend, cfg.modelGgufPath);
    tts_cpp::supertonic::FitOptions options;
    options.model_gguf_path = cfg.modelGgufPath;
    options.backend = cfg.backend;
    options.backends_dir = fitBackendsDir(cfg.backendsDir, requestBackendsDir);
    options.n_gpu_layers = resolveFitGpuLayers(cfg);
    if (cfg.vulkanDevice.has_value()) {
      options.vulkan_device = *cfg.vulkanDevice;
    }
    if (cfg.steps.has_value()) {
      options.steps = *cfg.steps;
    }
    integer("textTokens", options.text_tokens);
    margin(options.margin_bytes);
    if (auto precision =
            request.getOptionalProperty<js::String>(env, "precision")) {
      options.precision = precision->as<std::string>(env);
    }
    if (cfg.f16Weights)
      options.f16_weights = *cfg.f16Weights;
    assignCoremlOptions(options, cfg.coreml);
    if (auto seconds = number("audioSeconds")) {
      options.audio_seconds = static_cast<float>(*seconds);
    }
    return {
        [options]() { return tts_cpp::supertonic::fit_params(options); },
        options.margin_bytes};
  }
  case EngineType::Parler: {
    const auto cfg = adapter.buildParlerConfig(request, env);
    tts_cpp::parler::FitOptions options;
    options.model_gguf_path = cfg.modelGgufPath;
    options.backend = cfg.backend;
    if (cfg.coremlDecoder.has_value())
      options.coreml_decoder = *cfg.coremlDecoder;
    options.coreml = cfg.coreml;
    options.backends_dir = fitBackendsDir(cfg.backendsDir, requestBackendsDir);
    options.n_gpu_layers = resolveFitGpuLayers(cfg);
    integer("descriptionTokens", options.description_tokens);
    integer("promptTokens", options.prompt_tokens);
    integer("maxFrames", options.max_frames);
    margin(options.margin_bytes);
    return {
        [options]() { return tts_cpp::parler::fit_params(options); },
        options.margin_bytes};
  }
  case EngineType::Chatterbox: {
    const auto cfg = adapter.buildChatterboxConfig(request, env);
    tts_cpp::chatterbox::FitOptions options;
    options.backend = cfg.backend;
    options.t3_gguf_path = cfg.t3ModelPath;
    options.s3gen_gguf_path = cfg.s3genModelPath;
    options.backends_dir = fitBackendsDir(cfg.backendsDir, requestBackendsDir);
    options.n_gpu_layers = resolveFitGpuLayers(cfg);
    if (!cfg.kvCacheType.empty()) {
      options.kv_cache_type = cfg.kvCacheType;
    }
    if (cfg.nCtx.has_value()) {
      options.n_ctx = *cfg.nCtx;
    }
    options.coreml = cfg.coreml;
    integer("textTokens", options.text_tokens);
    integer("predictTokens", options.n_predict);
    margin(options.margin_bytes);
    return {
        [options]() { return tts_cpp::chatterbox::fit_params(options); },
        options.margin_bytes};
  }
  case EngineType::Audio8: {
    const auto cfg = adapter.buildAudio8Config(request, env);
    tts_cpp::audio8::FitOptions options;
    options.backend = cfg.backend;
    options.lm_gguf_path = cfg.lmModelPath;
    options.codec_decoder_gguf_path = cfg.codecDecoderPath;
    options.codec_encoder_gguf_path = cfg.codecEncoderPath;
    assignCoremlOptions(options, cfg.coreml);
    options.backends_dir = fitBackendsDir(cfg.backendsDir, requestBackendsDir);
    options.n_gpu_layers = resolveFitGpuLayers(cfg);
    integer("promptTokens", options.prompt_tokens);
    integer("maxFrames", options.max_frames);
    if (auto seconds = number("referenceSeconds")) {
      options.reference_seconds = static_cast<float>(*seconds);
    }
    margin(options.margin_bytes);
    return {
        [options]() { return tts_cpp::audio8::fit_params(options); },
        options.margin_bytes};
  }
  case EngineType::Cosyvoice: {
    const auto cfg = adapter.buildCosyvoiceConfig(request, env);
    tts_cpp::cosyvoice::FitOptions options;
    options.backend = cfg.backend;
    options.llm_gguf_path = cfg.llmModelPath;
    options.flow_gguf_path = cfg.flowModelPath;
    options.hift_gguf_path = cfg.hiftModelPath;
    options.voice_gguf_path = cfg.voiceModelPath;
    assignCoremlOptions(options, cfg.coreml);
    options.backends_dir = fitBackendsDir(cfg.backendsDir, requestBackendsDir);
    options.n_gpu_layers = resolveFitGpuLayers(cfg);
    if (cfg.vulkanDevice.has_value()) {
      options.vulkan_device = *cfg.vulkanDevice;
    }
    integer("textTokens", options.text_tokens);
    integer("speechTokens", options.speech_tokens);
    margin(options.margin_bytes);
    return {
        [options]() { return tts_cpp::cosyvoice::fit_params(options); },
        options.margin_bytes};
  }
  case EngineType::Moss: {
    const auto cfg = adapter.buildMossConfig(request, env);
    MossModel::validateFitConfig(cfg);
    constexpr uint64_t fitMarginBytes = 256ull * 1024 * 1024;
    auto requiredCount = [&](const char* name) -> int {
      const auto value = number(name);
      if (!value || std::floor(*value) != *value ||
          *value > std::numeric_limits<int>::max()) {
        throw StatusError(
            general_error::InvalidArgument,
            std::string("assessFit: ") + name + " must be an integer count");
      }
      return static_cast<int>(*value);
    };
    auto streaming = request.getOptionalProperty<js::Boolean>(env, "streaming");
    if (!streaming) {
      throw StatusError(
          general_error::InvalidArgument,
          "assessFit: streaming is required for MOSS");
    }
    uint64_t marginBytes = fitMarginBytes;
    if (const auto value = number("marginBytes")) {
      if (*value >= static_cast<double>(std::numeric_limits<uint64_t>::max())) {
        marginBytes = std::numeric_limits<uint64_t>::max();
      } else {
        marginBytes = static_cast<uint64_t>(*value);
      }
    }
    const int promptRows = requiredCount("promptRows");
    const int referenceSamples = requiredCount("referenceSamples");
    const bool streams = streaming->as<bool>(env);
    return {
        [cfg,
         backendsDir = fitBackendsDir(cfg.backendsDir, requestBackendsDir),
         promptRows,
         referenceSamples,
         streams,
         marginBytes]() {
          auto options = MossModel::toEngineOptions(cfg);
          options.backends_dir = backendsDir;
          const tts_cpp::moss::FitWorkload workload(
              promptRows, referenceSamples, streams, marginBytes);
          return tts_cpp::moss::fit_params(options, workload);
        },
        marginBytes};
  }
  case EngineType::MossSoundEffect: {
    const auto cfg = adapter.buildMossSoundEffectConfig(request, env);
    MossSoundEffectModel::validateFitConfig(cfg);
    MossSoundEffectModel::AnyInput input;
    input.text = text("prompt");
    input.call = adapter.readMossSoundEffectCall(request, env);
    if (input.text.empty() || !input.call.seconds.has_value()) {
      throw StatusError(
          general_error::InvalidArgument,
          "assessFit: prompt and seconds are required for MOSS-SoundEffect");
    }
    constexpr uint64_t fitMarginBytes = 256ull * 1024 * 1024;
    uint64_t marginBytes = fitMarginBytes;
    if (const auto value = number("marginBytes")) {
      marginBytes =
          *value >= static_cast<double>(std::numeric_limits<uint64_t>::max())
              ? std::numeric_limits<uint64_t>::max()
              : static_cast<uint64_t>(*value);
    }
    return {
        [cfg,
         backendsDir = fitBackendsDir(cfg.backendsDir, requestBackendsDir),
         input = std::move(input),
         marginBytes]() {
          auto options = MossSoundEffectModel::toEngineOptions(cfg);
          options.backends_dir = backendsDir;
          return tts_cpp::moss::fit_params(
              options,
              MossSoundEffectModel::toRequest(cfg, input),
              marginBytes);
        },
        marginBytes};
  }
  case EngineType::MossSpeech:
    throwUnsupportedEngine("moss-speech");
  case EngineType::Qwen3Tts:
    throwUnsupportedEngine("qwen3-tts");
  }

  throwUnsupportedEngine("this engine");
}

/// Serialised: every fitter points tts-cpp's process-wide backend directory
/// at its request before probing the devices, and the rows read the devices
/// that directory registered.
inline FitResult runFit(const FitWork& work) {
  static std::mutex fitMutex;
  const std::lock_guard<std::mutex> lock(fitMutex);
  FitResult result = toFitResult(work.run());
#if defined(__APPLE__) && TARGET_OS_IPHONE && !TARGET_OS_SIMULATOR
  // The margin the fitter held back on the device is held back from the app's
  // limit too.
  result.status = applyAppMemoryBudget(
      result.status,
      result.devices,
      static_cast<double>(os_proc_available_memory()),
      static_cast<double>(work.marginBytes));
#endif
  return result;
}

inline js_value_t* assessFit(js_env_t* env, js_callback_info_t* info) try {
  FitWork work = parseFitRequest(env, info);
  return js::JsAsyncTask::run(
      env,
      [work = std::move(work)]() { return runFit(work); },
      fitResultObject);
}
JSCATCH

// ── Core ML status and prewarm ───────────────────────────────────────────

// The engine's JSON for the JS layer to parse, or null when no engine is
// loaded or it has no such Core ML entry point (Pocket, or an engine whose
// pinned tts-cpp version predates it).
inline js_value_t*
coremlJsonOrNull(js_env_t* env, const std::optional<std::string>& json) {
  if (!json.has_value()) {
    return js::Null::create(env);
  }
  return js::String::create(env, *json);
}

// Both run on a worker: a status read can wait on the runtime's lock, and a
// prewarm with `wait` blocks until its group finishes.
inline js_value_t*
getCoremlStatus(js_env_t* env, js_callback_info_t* info) try {
  using namespace qvac_lib_inference_addon_cpp;

  JsArgsParser args(env, info);
  AddonJs& instance = JsInterface::getInstance(env, args.get(0, "instance"));
  return js::JsAsyncTask::run(
      env,
      [addonCpp = instance.addonCpp]() -> std::optional<std::string> {
        const auto* model =
            dynamic_cast<const ICoremlModel*>(&addonCpp->model.get());
        return model ? model->coremlStatusJson() : std::nullopt;
      },
      coremlJsonOrNull);
}
JSCATCH

inline js_value_t* coremlPrewarm(js_env_t* env, js_callback_info_t* info) try {
  using namespace qvac_lib_inference_addon_cpp;

  JsArgsParser args(env, info);
  AddonJs& instance = JsInterface::getInstance(env, args.get(0, "instance"));
  js_value_t* scopeValue = args.get(1, "scope");
  js_value_t* waitValue = args.get(2, "wait");
  if (!js::is<js::String>(env, scopeValue) ||
      !js::is<js::Boolean>(env, waitValue)) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument,
        "coremlPrewarm expects (scope: string, wait: boolean)");
  }
  const auto scope = parseCoremlPrewarm(
      js::String::fromValue(scopeValue).as<std::string>(env), "scope");
  const bool wait = js::Boolean::fromValue(waitValue).as<bool>(env);
  return js::JsAsyncTask::run(
      env,
      [addonCpp = instance.addonCpp,
       scope,
       wait]() -> std::optional<std::string> {
        auto* model = dynamic_cast<ICoremlModel*>(&addonCpp->model.get());
        return model ? model->coremlPrewarmJson(scope, wait) : std::nullopt;
      },
      coremlJsonOrNull);
}
JSCATCH

// Async wrapper around AddonCpp::activate() so the deferred GGUF parse
// (ChatterboxModel / SupertonicModel construct without loading; the
// real load happens in waitForLoadInitialization() via IModelAsyncLoad)
// runs on a JsAsyncTask worker thread instead of stalling the JS event
// loop.  Replaces the default sync JsInterface::activate registration in
// binding.cpp.
inline js_value_t* activate(js_env_t* env, js_callback_info_t* info) try {
  using namespace qvac_lib_inference_addon_cpp;

  JsArgsParser args(env, info);
  AddonJs& instance = JsInterface::getInstance(env, args.get(0, "instance"));

  return js::JsAsyncTask::run(
      env, [addonCpp = instance.addonCpp]() { addonCpp->activate(); });
}
JSCATCH

inline js_value_t* reload(js_env_t* env, js_callback_info_t* info) try {
  using namespace qvac_lib_inference_addon_cpp;
  using namespace std;

  JsArgsParser args(env, info);
  AddonJs& instance = JsInterface::getInstance(env, args.get(0, "instance"));
  auto configurationParams = args.getJsObject(1, "configurationParams");
  JSAdapter adapter;

  if (dynamic_cast<PocketModel*>(&instance.addonCpp->model.get())) {
    auto config = adapter.buildPocketConfig(configurationParams, env);
    return js::JsAsyncTask::run(
        env, [addon = instance.addonCpp, config = std::move(config)]() mutable {
          dynamic_cast<PocketModel&>(addon->model.get())
              .reload(std::move(config));
        });
  }

  if (auto* st =
          dynamic_cast<SupertonicModel*>(&instance.addonCpp->model.get())) {
    auto newCfg = adapter.buildSupertonicConfig(configurationParams, env);
    return js::JsAsyncTask::run(
        env,
        [addonCpp = instance.addonCpp, newCfg = std::move(newCfg)]() mutable {
          auto* stm = dynamic_cast<SupertonicModel*>(&addonCpp->model.get());
          if (stm == nullptr) {
            throw qvac_errors::StatusError(
                qvac_errors::general_error::InternalError,
                "reload: model is not a SupertonicModel");
          }
          stm->setConfig(std::move(newCfg));
          stm->reload();
        });
  }

  if (dynamic_cast<CosyvoiceModel*>(&instance.addonCpp->model.get())) {
    auto newCfg = adapter.buildCosyvoiceConfig(configurationParams, env);
    return js::JsAsyncTask::run(
        env,
        [addonCpp = instance.addonCpp, newCfg = std::move(newCfg)]() mutable {
          auto* cvm = dynamic_cast<CosyvoiceModel*>(&addonCpp->model.get());
          if (cvm == nullptr) {
            throw qvac_errors::StatusError(
                qvac_errors::general_error::InternalError,
                "reload: model is not a CosyvoiceModel");
          }
          cvm->setConfig(std::move(newCfg));
          cvm->reload();
        });
  }

  if (dynamic_cast<Audio8Model*>(&instance.addonCpp->model.get())) {
    auto newCfg = adapter.buildAudio8Config(configurationParams, env);
    return js::JsAsyncTask::run(
        env,
        [addonCpp = instance.addonCpp, newCfg = std::move(newCfg)]() mutable {
          auto* atm = dynamic_cast<Audio8Model*>(&addonCpp->model.get());
          if (atm == nullptr) {
            throw qvac_errors::StatusError(
                qvac_errors::general_error::InternalError,
                "reload: model is not an Audio8Model");
          }
          atm->reloadWith(std::move(newCfg));
        });
  }

  if (dynamic_cast<MossModel*>(&instance.addonCpp->model.get())) {
    auto newCfg = adapter.buildMossConfig(configurationParams, env);
    return js::JsAsyncTask::run(
        env,
        [addonCpp = instance.addonCpp, newCfg = std::move(newCfg)]() mutable {
          auto* mtm = dynamic_cast<MossModel*>(&addonCpp->model.get());
          if (mtm == nullptr) {
            throw qvac_errors::StatusError(
                qvac_errors::general_error::InternalError,
                "reload: model is not a MossModel");
          }
          mtm->reloadWith(std::move(newCfg));
        });
  }

  if (dynamic_cast<Qwen3TtsModel*>(&instance.addonCpp->model.get())) {
    auto newCfg = adapter.buildQwen3TtsConfig(configurationParams, env);
    return js::JsAsyncTask::run(
        env,
        [addonCpp = instance.addonCpp, newCfg = std::move(newCfg)]() mutable {
          auto* qwen = dynamic_cast<Qwen3TtsModel*>(&addonCpp->model.get());
          if (qwen == nullptr) {
            throw qvac_errors::StatusError(
                qvac_errors::general_error::InternalError,
                "reload: model is not a Qwen3TtsModel");
          }
          qwen->reloadWith(std::move(newCfg));
        });
  }

  if (dynamic_cast<MossSpeechModel*>(&instance.addonCpp->model.get())) {
    auto newCfg = adapter.buildMossSpeechConfig(configurationParams, env);
    return js::JsAsyncTask::run(
        env,
        [addonCpp = instance.addonCpp, newCfg = std::move(newCfg)]() mutable {
          auto* speech = dynamic_cast<MossSpeechModel*>(&addonCpp->model.get());
          if (speech == nullptr) {
            throw qvac_errors::StatusError(
                qvac_errors::general_error::InternalError,
                "reload: model is not a MossSpeechModel");
          }
          speech->reloadWith(std::move(newCfg));
        });
  }

  if (dynamic_cast<MossSoundEffectModel*>(&instance.addonCpp->model.get())) {
    auto newCfg = adapter.buildMossSoundEffectConfig(configurationParams, env);
    return js::JsAsyncTask::run(
        env,
        [addonCpp = instance.addonCpp, newCfg = std::move(newCfg)]() mutable {
          auto* sfx =
              dynamic_cast<MossSoundEffectModel*>(&addonCpp->model.get());
          if (sfx == nullptr) {
            throw qvac_errors::StatusError(
                qvac_errors::general_error::InternalError,
                "reload: model is not a MossSoundEffectModel");
          }
          sfx->reloadWith(std::move(newCfg));
        });
  }

  if (auto* pt = dynamic_cast<ParlerModel*>(&instance.addonCpp->model.get())) {
    auto newCfg = adapter.buildParlerConfig(configurationParams, env);
    return js::JsAsyncTask::run(
        env,
        [addonCpp = instance.addonCpp, newCfg = std::move(newCfg)]() mutable {
          auto* ptm = dynamic_cast<ParlerModel*>(&addonCpp->model.get());
          if (ptm == nullptr) {
            throw qvac_errors::StatusError(
                qvac_errors::general_error::InternalError,
                "reload: model is not a ParlerModel");
          }
          ptm->setConfig(std::move(newCfg));
          ptm->reload();
        });
  }

  auto newCfg = adapter.buildChatterboxConfig(configurationParams, env);
  return js::JsAsyncTask::run(
      env,
      [addonCpp = instance.addonCpp, newCfg = std::move(newCfg)]() mutable {
        auto* chatterbox =
            dynamic_cast<ChatterboxModel*>(&addonCpp->model.get());
        if (chatterbox == nullptr) {
          throw qvac_errors::StatusError(
              qvac_errors::general_error::InternalError,
              "reload: model is not a ChatterboxModel");
        }
        chatterbox->setConfig(std::move(newCfg));
        chatterbox->reload();
      });
}
JSCATCH

} // namespace qvac::ttsggml::addon_js
