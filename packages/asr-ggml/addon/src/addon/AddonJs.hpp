#pragma once

// Unified JS verb implementations for the two ASR engines (whisper +
// parakeet). One verb table (binding.cpp) registers every verb
// unconditionally; per-engine behavior is decided inside each verb by
// `dynamic_cast` on `instance.addonCpp->model.get()` -- the tts-ggml
// three-engine dispatch pattern. Engine selection at createInstance() time
// goes through JSAdapter::readEngineType().

#include <any>
#include <cmath>
#include <cstring>
#include <filesystem>
#include <limits>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <utility>
#include <variant>
#include <vector>

#if defined(__APPLE__)
#include <TargetConditionals.h>
#if TARGET_OS_IPHONE && !TARGET_OS_SIMULATOR
#include <os/proc.h>
#endif
#endif

#include <ggml-backend.h>
#include <ggml.h>
#include <inference-addon-cpp/JsInterface.hpp>
#include <inference-addon-cpp/JsUtils.hpp>
#include <inference-addon-cpp/ModelInterfaces.hpp>
#include <inference-addon-cpp/addon/AddonJs.hpp>
#include <inference-addon-cpp/handlers/JsOutputHandlerImplementations.hpp>
#include <inference-addon-cpp/handlers/OutputHandler.hpp>
#include <inference-addon-cpp/queue/OutputCallbackJs.hpp>
#include <js.h>
#include <parakeet/coreml_exit.h>
#include <parakeet/fit.h>
#include <parakeet/log.h>
#include <parakeet/moss_transcribe_fit.h>
#include <whisper.h>

#include "addon/AppMemoryBudget.hpp"
#include "addon/AsrErrors.hpp"
#include "addon/GgmlLogForwarding.hpp"
#include "addon/StreamingSessionRegistry.hpp"
#include "js-interface/JSAdapter.hpp"
#include "model-interface/BackendIdentity.hpp"
#include "model-interface/ModuleBackendsDir.hpp"
#include "model-interface/ParakeetStreamingProcessor.hpp"
#include "model-interface/ParakeetTypes.hpp"
#include "model-interface/StreamingProcessor.hpp"
#include "model-interface/WhisperTypes.hpp"
#include "model-interface/moss/MossTranscribeModel.hpp"
#include "model-interface/parakeet/ParakeetModel.hpp"
#include "model-interface/whisper/WhisperModel.hpp"

namespace qvac::asrggml::addon_js {

namespace js = qvac_lib_inference_addon_cpp::js;
using qvac_lib_inference_addon_cpp::OutputQueue;

inline void installNativeLogForwarderOnce() {
  static std::once_flag once;
  std::call_once(once, [] {
    parakeet_log_set(&forwardGgmlLog, nullptr);
    whisper_log_set(&forwardGgmlLog, nullptr);
  });
}

// ── Whisper output handlers ──────────────────────────────────────────────
//
// text / toAppend / start / end / id keep their pre-merge shape. language
// and noSpeechProb are always set; speakerTurnNext (tdrz_enable) and tokens
// (token_timestamps) only when the matching whisperConfig flag is on.

inline js::Object
whisperTranscriptToJsObject(js_env_t* env, const whisper::Transcript& t) {
  auto obj = js::Object::create(env);
  obj.setProperty(env, "text", js::String::create(env, t.text));
  obj.setProperty(env, "toAppend", js::Boolean::create(env, t.toAppend));
  obj.setProperty(env, "start", js::Number::create(env, t.start));
  obj.setProperty(env, "end", js::Number::create(env, t.end));
  obj.setProperty(
      env, "id", js::Number::create(env, static_cast<uint64_t>(t.id)));
  if (!t.language.empty()) {
    obj.setProperty(env, "language", js::String::create(env, t.language));
  }
  obj.setProperty(env, "noSpeechProb", js::Number::create(env, t.noSpeechProb));
  if (t.speakerTurnNext.has_value()) {
    obj.setProperty(
        env, "speakerTurnNext", js::Boolean::create(env, *t.speakerTurnNext));
  }
  if (t.tokens.has_value()) {
    auto tokens = js::Array::create(env);
    for (size_t i = 0; i < t.tokens->size(); ++i) {
      const auto& token = (*t.tokens)[i];
      auto jsToken = js::Object::create(env);
      jsToken.setProperty(env, "text", js::String::create(env, token.text));
      jsToken.setProperty(env, "start", js::Number::create(env, token.start));
      jsToken.setProperty(env, "end", js::Number::create(env, token.end));
      jsToken.setProperty(
          env, "probability", js::Number::create(env, token.probability));
      tokens.set(env, i, jsToken);
    }
    obj.setProperty(env, "tokens", tokens);
  }
  return obj;
}

struct JsWhisperTranscriptHandler
    : qvac_lib_inference_addon_cpp::out_handl::JsBaseOutputHandler<
          whisper::Transcript> {
  JsWhisperTranscriptHandler()
      : qvac_lib_inference_addon_cpp::out_handl::JsBaseOutputHandler<
            whisper::Transcript>(
            [this](const whisper::Transcript& output) -> js_value_t* {
              return whisperTranscriptToJsObject(this->env_, output);
            }) {}
};

struct JsWhisperTranscriptArrayHandler
    : qvac_lib_inference_addon_cpp::out_handl::JsBaseOutputHandler<
          std::vector<whisper::Transcript>> {
  JsWhisperTranscriptArrayHandler()
      : qvac_lib_inference_addon_cpp::out_handl::JsBaseOutputHandler<
            std::vector<whisper::Transcript>>(
            [this](
                const std::vector<whisper::Transcript>& output) -> js_value_t* {
              auto jsOutput = js::Array::create(this->env_);
              for (size_t i = 0; i < output.size(); ++i) {
                jsOutput.set(
                    this->env_,
                    i,
                    whisperTranscriptToJsObject(this->env_, output[i]));
              }
              return jsOutput;
            }) {}
};

struct JsVadStateHandler
    : qvac_lib_inference_addon_cpp::out_handl::JsBaseOutputHandler<
          whisper::VadStateUpdate> {
  JsVadStateHandler()
      : qvac_lib_inference_addon_cpp::out_handl::JsBaseOutputHandler<
            whisper::VadStateUpdate>(
            [this](const whisper::VadStateUpdate& output) -> js_value_t* {
              auto jsOutput = js::Object::create(this->env_);
              jsOutput.setProperty(
                  this->env_, "type", js::String::create(this->env_, "vad"));
              jsOutput.setProperty(
                  this->env_,
                  "speaking",
                  js::Boolean::create(this->env_, output.speaking));
              jsOutput.setProperty(
                  this->env_,
                  "probability",
                  js::Number::create(this->env_, output.probability));
              return jsOutput;
            }) {}
};

struct JsEndOfTurnHandler
    : qvac_lib_inference_addon_cpp::out_handl::JsBaseOutputHandler<
          whisper::EndOfTurnEvent> {
  JsEndOfTurnHandler()
      : qvac_lib_inference_addon_cpp::out_handl::JsBaseOutputHandler<
            whisper::EndOfTurnEvent>(
            [this](const whisper::EndOfTurnEvent& output) -> js_value_t* {
              auto jsOutput = js::Object::create(this->env_);
              jsOutput.setProperty(
                  this->env_,
                  "type",
                  js::String::create(this->env_, "endOfTurn"));
              jsOutput.setProperty(
                  this->env_,
                  "silenceDurationMs",
                  js::Number::create(this->env_, output.silenceDurationMs));
              return jsOutput;
            }) {}
};

// ── Parakeet output handler + helpers ────────────────────────────────────

inline js::Array
tokenIdsToJsArray(js_env_t* env, const std::vector<int32_t>& tokenIds) {
  auto tokens = js::Array::create(env);
  for (size_t i = 0; i < tokenIds.size(); ++i) {
    tokens.set(env, i, js::Number::create(env, tokenIds[i]));
  }
  return tokens;
}

inline js::Object
transcriptToJsObject(js_env_t* env, const parakeet::Transcript& t) {
  auto obj = js::Object::create(env);
  obj.setProperty(env, "text", js::String::create(env, t.text));
  obj.setProperty(env, "toAppend", js::Boolean::create(env, t.toAppend));
  obj.setProperty(env, "start", js::Number::create(env, t.start));
  obj.setProperty(env, "end", js::Number::create(env, t.end));
  obj.setProperty(
      env, "id", js::Number::create(env, static_cast<uint64_t>(t.id)));
  obj.setProperty(env, "isEndOfTurn", js::Boolean::create(env, t.isEndOfTurn));
  obj.setProperty(env, "startsWord", js::Boolean::create(env, t.startsWord));
  if (t.tokenIds) {
    obj.setProperty(env, "tokenIds", tokenIdsToJsArray(env, *t.tokenIds));
  }
  if (t.isFinal) {
    obj.setProperty(env, "isFinal", js::Boolean::create(env, *t.isFinal));
  }
  if (t.chunkIndex) {
    obj.setProperty(env, "chunkIndex", js::Number::create(env, *t.chunkIndex));
  }
  if (t.eotConfidence) {
    obj.setProperty(
        env, "eotConfidence", js::Number::create(env, *t.eotConfidence));
  }
  if (t.encoderMs)
    obj.setProperty(env, "encoderMs", js::Number::create(env, *t.encoderMs));
  if (t.decoderMs)
    obj.setProperty(env, "decoderMs", js::Number::create(env, *t.decoderMs));
  if (t.encoderBackend)
    obj.setProperty(
        env, "encoderBackend", js::String::create(env, *t.encoderBackend));
  if (t.speakerProbabilities) {
    const auto& probabilities = *t.speakerProbabilities;
    auto matrix = js::Object::create(env);
    js_value_t* buffer = nullptr;
    void* data = nullptr;
    JS(js_create_arraybuffer(
        env, probabilities.values.size() * sizeof(float), &data, &buffer));
    if (!probabilities.values.empty())
      std::memcpy(
          data,
          probabilities.values.data(),
          probabilities.values.size() * sizeof(float));
    js_value_t* values = nullptr;
    JS(js_create_typedarray(
        env, js_float32array, probabilities.values.size(), buffer, 0, &values));
    matrix.setProperty(env, "values", values);
    matrix.setProperty(
        env, "frames", js::Number::create(env, probabilities.frames));
    matrix.setProperty(
        env, "speakers", js::Number::create(env, probabilities.speakers));
    matrix.setProperty(
        env,
        "frameStrideSeconds",
        js::Number::create(env, probabilities.frameStrideSeconds));
    obj.setProperty(env, "speakerProbabilities", matrix);
  }
  // Diarization, speaker-attributed ASR and MOSS-Transcribe-Diarize.
  if (t.speakerId >= 0) {
    obj.setProperty(env, "speakerId", js::Number::create(env, t.speakerId));
  }
  if (!t.speaker.empty()) {
    obj.setProperty(env, "speaker", js::String::create(env, t.speaker));
  }
  if (!t.speakerSegments.empty()) {
    auto segments = js::Array::create(env);
    for (size_t i = 0; i < t.speakerSegments.size(); ++i) {
      const auto& seg = t.speakerSegments[i];
      auto jsSeg = js::Object::create(env);
      jsSeg.setProperty(
          env, "speakerId", js::Number::create(env, seg.speakerId));
      jsSeg.setProperty(env, "start", js::Number::create(env, seg.start));
      jsSeg.setProperty(env, "end", js::Number::create(env, seg.end));
      segments.set(env, i, jsSeg);
    }
    obj.setProperty(env, "speakerSegments", segments);
  }
  return obj;
}

inline js_value_t* transcriptsToJsArray(
    js_env_t* env, const std::vector<parakeet::Transcript>& output) {
  auto jsOutput = js::Array::create(env);
  for (size_t i = 0; i < output.size(); ++i) {
    jsOutput.set(env, i, transcriptToJsObject(env, output[i]));
  }
  return jsOutput;
}

struct JsParakeetTranscriptArrayHandler
    : qvac_lib_inference_addon_cpp::out_handl::JsBaseOutputHandler<
          std::vector<parakeet::Transcript>> {
  JsParakeetTranscriptArrayHandler()
      : qvac_lib_inference_addon_cpp::out_handl::JsBaseOutputHandler<
            std::vector<parakeet::Transcript>>(
            [this](const std::vector<parakeet::Transcript>& output)
                -> js_value_t* {
              return transcriptsToJsArray(this->env_, output);
            }) {}
};

// Parakeet streaming VAD transition: `{ type: "vad", speaking, score,
// timestamp, source, speakerId? }`. source is "energy" or "sortformer";
// speakerId is present only when a Sortformer speaker enters speech.
struct JsParakeetVadEventHandler
    : qvac_lib_inference_addon_cpp::out_handl::JsBaseOutputHandler<
          parakeet::VadEvent> {
  JsParakeetVadEventHandler()
      : qvac_lib_inference_addon_cpp::out_handl::JsBaseOutputHandler<
            parakeet::VadEvent>(
            [this](const parakeet::VadEvent& event) -> js_value_t* {
              auto obj = js::Object::create(this->env_);
              obj.setProperty(
                  this->env_, "type", js::String::create(this->env_, "vad"));
              obj.setProperty(
                  this->env_,
                  "speaking",
                  js::Boolean::create(this->env_, event.speaking));
              obj.setProperty(
                  this->env_,
                  "score",
                  js::Number::create(this->env_, event.score));
              obj.setProperty(
                  this->env_,
                  "timestamp",
                  js::Number::create(this->env_, event.timestamp));
              obj.setProperty(
                  this->env_,
                  "chunkIndex",
                  js::Number::create(this->env_, event.chunkIndex));
              obj.setProperty(
                  this->env_,
                  "source",
                  js::String::create(
                      this->env_,
                      event.source == parakeet::VadSource::Sortformer
                          ? "sortformer"
                          : "energy"));
              if (event.speakerId >= 0) {
                obj.setProperty(
                    this->env_,
                    "speakerId",
                    js::Number::create(this->env_, event.speakerId));
              }
              return obj;
            }) {}
};

struct JsParakeetEndOfTurnHandler
    : qvac_lib_inference_addon_cpp::out_handl::JsBaseOutputHandler<
          parakeet::EndOfTurnEvent> {
  JsParakeetEndOfTurnHandler()
      : qvac_lib_inference_addon_cpp::out_handl::JsBaseOutputHandler<
            parakeet::EndOfTurnEvent>(
            [this](const parakeet::EndOfTurnEvent& event) -> js_value_t* {
              auto obj = js::Object::create(this->env_);
              obj.setProperty(
                  this->env_,
                  "type",
                  js::String::create(this->env_, "endOfTurn"));
              obj.setProperty(
                  this->env_,
                  "source",
                  js::String::create(this->env_, "model-eou"));
              obj.setProperty(
                  this->env_,
                  "timestamp",
                  js::Number::create(this->env_, event.timestamp));
              obj.setProperty(
                  this->env_,
                  "chunkIndex",
                  js::Number::create(this->env_, event.chunkIndex));
              obj.setProperty(
                  this->env_,
                  "confidence",
                  js::Number::create(this->env_, event.confidence));
              return obj;
            }) {}
};

struct JsMossProgressHandler
    : qvac_lib_inference_addon_cpp::out_handl::JsBaseOutputHandler<
          moss::MossTranscribeModel::Progress> {
  JsMossProgressHandler()
      : JsBaseOutputHandler(
            [this](const moss::MossTranscribeModel::Progress& progress)
                -> js_value_t* {
              auto obj = js::Object::create(this->env_);
              obj.setProperty(
                  this->env_,
                  "type",
                  js::String::create(this->env_, "progress"));
              obj.setProperty(
                  this->env_,
                  "generatedTokens",
                  js::Number::create(this->env_, progress.generatedTokens));
              obj.setProperty(
                  this->env_,
                  "maxNewTokens",
                  js::Number::create(this->env_, progress.maxNewTokens));
              return obj;
            }) {}
};

// ── createInstance ───────────────────────────────────────────────────────

inline js_value_t* createInstance(js_env_t* env, js_callback_info_t* info) try {
  using namespace qvac_lib_inference_addon_cpp;
  using namespace std;

  installNativeLogForwarderOnce();

  // Parakeet loads its engine on a worker thread (see activate below), so
  // libqvac-parakeet cannot arm its Core ML exit guard by itself. Arm it
  // here, on the JS thread: when that is the process's main thread, exit()
  // waits for a running Core ML compile or load instead of crashing in the
  // frameworks. Elsewhere (BareKit) it returns false and does nothing.
  (void)::parakeet::coreml_arm_exit_guard();

  JsArgsParser args(env, info);
  auto configurationParams = args.getJsObject(1, "configurationParams");

  JSAdapter adapter;
  const EngineType engineType =
      adapter.readEngineType(configurationParams, env);

  unique_ptr<model::IModel> model;
  parakeet::ParakeetModel* parakeetModel = nullptr;
  moss::MossTranscribeModel* mossModel = nullptr;
  out_handl::OutputHandlers<out_handl::JsOutputHandlerInterface> outputHandlers;
  if (engineType == EngineType::Parakeet) {
    auto ownedModel = make_unique<parakeet::ParakeetModel>(
        adapter.buildParakeetConfig(configurationParams, env));
    parakeetModel = ownedModel.get();
    model = std::move(ownedModel);
    outputHandlers.add(make_shared<JsParakeetTranscriptArrayHandler>());
    outputHandlers.add(make_shared<JsParakeetVadEventHandler>());
    outputHandlers.add(make_shared<JsParakeetEndOfTurnHandler>());
  } else if (engineType == EngineType::MossTranscribe) {
    auto ownedModel = make_unique<moss::MossTranscribeModel>(
        adapter.buildMossTranscribeConfig(configurationParams, env));
    mossModel = ownedModel.get();
    model = std::move(ownedModel);
    outputHandlers.add(make_shared<JsParakeetTranscriptArrayHandler>());
    outputHandlers.add(make_shared<JsMossProgressHandler>());
  } else {
    model = make_unique<whisper::WhisperModel>(
        adapter.buildWhisperConfig(configurationParams, env));
    outputHandlers.add(make_shared<JsWhisperTranscriptHandler>());
    outputHandlers.add(make_shared<JsWhisperTranscriptArrayHandler>());
    outputHandlers.add(make_shared<JsVadStateHandler>());
    outputHandlers.add(make_shared<JsEndOfTurnHandler>());
  }

  unique_ptr<OutputCallBackInterface> callback = make_unique<OutputCallBackJs>(
      env,
      args.get(0, "jsHandle"),
      args.getFunction(2, "outputCallback"),
      std::move(outputHandlers));

  auto addon = make_unique<AddonJs>(env, std::move(callback), std::move(model));
  if (parakeetModel != nullptr) {
    parakeetModel->setOnStreamingSegmentCallback(
        [queue = addon->addonCpp->outputQueue](
            const parakeet::Transcript& segment) {
          queue->queueResult(
              std::any(std::vector<parakeet::Transcript>{segment}));
        });
    // Framework-path streaming (cfg.streaming) VAD transitions share the
    // job output queue; the duplex path queues its own.
    parakeetModel->setOnVadEventCallback([queue = addon->addonCpp->outputQueue](
                                             const parakeet::VadEvent& event) {
      queue->queueResult(std::any(event));
    });
    parakeetModel->setOnEndOfTurnCallback(
        [queue = addon->addonCpp->outputQueue](
            const parakeet::EndOfTurnEvent& event) {
          queue->queueResult(std::any(event));
        });
  }
  if (mossModel) {
    mossModel->setOnProgressCallback(
        [queue = addon->addonCpp->outputQueue](
            const moss::MossTranscribeModel::Progress& progress) {
          queue->queueResult(std::any(progress));
        });
  }
  return JsInterface::createInstance(env, std::move(addon));
}
JSCATCH

// ── activate ─────────────────────────────────────────────────────────────
//
// Parakeet builds its engine (GGUF parse, weight upload, Core ML sidecar
// planning, and with coreml.wait "construct" the sidecar loads) on a
// JsAsyncTask worker and returns a Promise, so the JS event loop keeps
// running during the load. ParakeetModel already defers that work to
// IModelAsyncLoad::waitForLoadInitialization(), which AddonCpp::activate()
// calls. Whisper and MOSS-Transcribe keep the framework's synchronous
// activate and return undefined.

inline js_value_t* activate(js_env_t* env, js_callback_info_t* info) try {
  using namespace qvac_lib_inference_addon_cpp;

  JsArgsParser args(env, info);
  AddonJs& instance = JsInterface::getInstance(env, args.get(0, "instance"));
  if (dynamic_cast<parakeet::ParakeetModel*>(&instance.addonCpp->model.get()) ==
      nullptr) {
    instance.addonCpp->activate();
    return nullptr;
  }
  return js::JsAsyncTask::run(
      env, [addonCpp = instance.addonCpp]() { addonCpp->activate(); });
}
JSCATCH

// ── Core ML status and prewarm (Parakeet) ────────────────────────────────
//
// Both return the engine's JSON as strings, which the JS driver parses:
// `{ model, speakerAttribution? }`, the second for the speaker-attribution
// diarizer when one is configured.

inline js_value_t* coremlReportObject(
    js_env_t* env, const parakeet::ParakeetModel::CoremlReport& r) {
  auto result = js::Object::create(env);
  result.setProperty(env, "model", js::String::create(env, r.model));
  if (r.speakerAttribution) {
    result.setProperty(
        env,
        "speakerAttribution",
        js::String::create(env, *r.speakerAttribution));
  }
  return result;
}

// Returns null for engines without Core ML runtime status (Whisper,
// MOSS-Transcribe) and while the Parakeet engine is not loaded, including
// during activate(). Never blocks the JS thread.
inline js_value_t*
getCoremlStatus(js_env_t* env, js_callback_info_t* info) try {
  using namespace qvac_lib_inference_addon_cpp;

  JsArgsParser args(env, info);
  AddonJs& instance = JsInterface::getInstance(env, args.get(0, "instance"));
  auto* parakeetModel =
      dynamic_cast<parakeet::ParakeetModel*>(&instance.addonCpp->model.get());
  std::optional<parakeet::ParakeetModel::CoremlReport> report;
  if (parakeetModel != nullptr)
    report = parakeetModel->coremlStatus();
  if (!report) {
    js_value_t* nullValue = nullptr;
    JS(js_get_null(env, &nullValue));
    return nullValue;
  }
  return coremlReportObject(env, *report);
}
JSCATCH

// `{ scope, wait }`: scope is "none" | "minimal" | "predicted" | "all"
// (default "all"); with wait (default false) the Promise settles once every
// requested sidecar is ready or has failed. Runs on a JsAsyncTask worker.
inline js_value_t* coremlPrewarm(js_env_t* env, js_callback_info_t* info) try {
  using namespace qvac_lib_inference_addon_cpp;

  JsArgsParser args(env, info);
  AddonJs& instance = JsInterface::getInstance(env, args.get(0, "instance"));
  if (dynamic_cast<parakeet::ParakeetModel*>(&instance.addonCpp->model.get()) ==
      nullptr) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument,
        "coremlPrewarm is supported by the parakeet engine only");
  }
  auto options = args.getJsObject(1, "options");
  const auto scope = parakeet::parseCoremlPrewarm(
      options.getOptionalPropertyAs<js::String, std::string>(env, "scope")
          .value_or("all"));
  const bool wait =
      options.getOptionalPropertyAs<js::Boolean, bool>(env, "wait")
          .value_or(false);
  return js::JsAsyncTask::run(
      env,
      [addonCpp = instance.addonCpp, scope, wait]() {
        auto& model =
            dynamic_cast<parakeet::ParakeetModel&>(addonCpp->model.get());
        return model.coremlPrewarm(scope, wait);
      },
      coremlReportObject);
}
JSCATCH

// ── runJob ───────────────────────────────────────────────────────────────
//
// Per-engine input encoding is kept (QIP audio-boundary rule lives in JS):
// parakeet takes a Float32Array; whisper takes raw bytes + audio_format
// (default "s16le"). Whisper is the fall-through arm (the default engine),
// matching tts-ggml where chatterbox is fall-through.

inline js_value_t* runJob(js_env_t* env, js_callback_info_t* info) try {
  using namespace qvac_lib_inference_addon_cpp;
  using namespace std;

  JsArgsParser args(env, info);
  AddonJs& instance = JsInterface::getInstance(env, args.get(0, "instance"));
  auto [type, jsInput] = JsInterface::getInput(args);

  if (type != "audio") {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument,
        "Unknown input type: " + type);
  }

  if (dynamic_cast<parakeet::ParakeetModel*>(&instance.addonCpp->model.get()) !=
      nullptr) {
    vector<float> inputSamples =
        js::TypedArray<float>(env, jsInput).as<vector<float>>(env);
    parakeet::ParakeetModel::AnyInput input;
    input.input = std::move(inputSamples);
    auto object = args.getJsObject(1, "inputObj");
    input.includeSpeakerProbabilities =
        object
            .getOptionalPropertyAs<js::Boolean, bool>(
                env, "includeSpeakerProbabilities")
            .value_or(false);
    return instance.runJob(any(std::move(input)));
  }

  if (dynamic_cast<moss::MossTranscribeModel*>(
          &instance.addonCpp->model.get()) != nullptr) {
    moss::MossTranscribeModel::AnyInput mossInput;
    mossInput.samples =
        js::TypedArray<float>(env, jsInput).as<vector<float>>(env);
    JSAdapter adapter;
    mossInput.request =
        adapter.readMossTranscribeRequest(args.getJsObject(1, "inputObj"), env);
    return instance.runJob(any(std::move(mossInput)));
  }

  auto inputObj = args.getJsObject(1, "inputObj");
  string audioFormat = "s16le";
  auto maybeAudioFormat =
      inputObj.getOptionalProperty<js::String>(env, "audio_format");
  if (maybeAudioFormat.has_value()) {
    audioFormat = maybeAudioFormat.value().as<std::string>(env);
  }

  vector<uint8_t> audioBytes =
      js::TypedArray<uint8_t>(env, jsInput).as<std::vector<uint8_t>>(env);
  auto samples =
      whisper::WhisperModel::preprocessAudioData(audioBytes, audioFormat);

  whisper::WhisperModel::AnyInput anyInput;
  anyInput.input = std::move(samples);
  anyInput.outputCallback = [&instance](const whisper::Transcript& transcript) {
    instance.addonCpp->outputQueue->queueResult(std::any(transcript));
  };

  return instance.runJob(std::any(std::move(anyInput)));
}
JSCATCH

// ── reload (whisper-only; the parakeet arm is a guard rail) ─────────────

inline js_value_t* reload(js_env_t* env, js_callback_info_t* info) try {
  using namespace qvac_lib_inference_addon_cpp;
  using namespace std;

  JsArgsParser args(env, info);
  AddonJs& instance = JsInterface::getInstance(env, args.get(0, "instance"));

  if (dynamic_cast<parakeet::ParakeetModel*>(&instance.addonCpp->model.get()) !=
      nullptr) {
    throw errors::parakeet::makeStatus(
        errors::parakeet::Code::ReloadNotSupported,
        "reload is not supported for the parakeet engine; destroy and "
        "recreate the instance");
  }
  if (dynamic_cast<moss::MossTranscribeModel*>(
          &instance.addonCpp->model.get()) != nullptr) {
    throw errors::parakeet::makeStatus(
        errors::parakeet::Code::ReloadNotSupported,
        "reload is not supported for the moss-transcribe engine; destroy and "
        "recreate the instance");
  }

  auto configurationParams = args.getJsObject(1, "configurationParams");
  JSAdapter adapter;
  whisper::WhisperConfig config =
      adapter.buildWhisperConfig(configurationParams, env);

  return js::JsAsyncTask::run(
      env,
      [addonCpp = instance.addonCpp, config = std::move(config)]() mutable {
        auto* whisperModel =
            dynamic_cast<whisper::WhisperModel*>(&addonCpp->model.get());
        if (whisperModel == nullptr) {
          throw std::runtime_error("Invalid model type for reload");
        }
        whisperModel->setConfig(config);
      });
}
JSCATCH

// ── assessFit ────────────────────────────────────────────────────────────
//
// `engine` picks the fitter, the same value createInstance takes. Resolves to
// "fits" or "does-not-fit" with the memory the load takes on each device, or
// "unknown" for a load the fitter cannot size. A broken request, and a model
// the fitter cannot read, reject with the reason.
//
// Takes no instance and returns a Promise. The request is read into plain
// values on the JS thread, the fitter runs on a worker thread that makes no
// js_* call, and the result object is built back on the JS thread. The
// fitters read model metadata only, never weight data.

struct ParakeetFitRequest {
  ::parakeet::FitOptions options;
};

struct WhisperFitRequest {
  std::string modelPath;
  std::string vadModelPath;
  std::string backendsDir;
  whisper_fit_options options = whisper_fit_default_options();
};

struct MossFitRequest {
  moss::MossTranscribeConfig config;
  moss::MossTranscribeRequest call;
  double audioSeconds = 0;
  uint64_t marginBytes = 0;
};

using FitRequest =
    std::variant<ParakeetFitRequest, WhisperFitRequest, MossFitRequest>;

struct FitDevice {
  std::string id;
  std::string name;
  bool unified;
  double usedBytes;
  double freeBytes;
  double totalBytes;
};

struct FitResult {
  std::string status;
  std::vector<FitDevice> devices;
  std::optional<std::string> reason;
};

// What both fitters report, before it becomes rows.
struct EngineFit {
  bool fits;
  std::string deviceName;
  bool deviceIsCpu;
  bool deviceSharesHostMemory;
  uint64_t deviceFreeBytes;
  uint64_t deviceTotalBytes;
  uint64_t deviceBytes;
  uint64_t hostBytes;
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

// The margin the fitter held back on the device is held back from the app's
// limit too.
inline FitResult
withAppMemoryBudget(FitResult result, [[maybe_unused]] uint64_t marginBytes) {
#if defined(__APPLE__) && TARGET_OS_IPHONE && !TARGET_OS_SIMULATOR
  result.status = applyAppMemoryBudget(
      result.status,
      result.devices,
      static_cast<double>(os_proc_available_memory()),
      static_cast<double>(marginBytes));
#endif
  return result;
}

// One row for the device the load resolved to, then the host CPU, which holds
// the host-side buffers. A load on the CPU is one row holding both.
inline FitResult toFitResult(const EngineFit& fit) {
  ggml_backend_dev_t host =
      ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_CPU);
  FitResult result;
  result.status = fit.fits ? "fits" : "does-not-fit";

  if (fit.deviceIsCpu) {
    result.devices.push_back(fitDevice(
        host,
        fit.deviceName,
        true,
        static_cast<double>(fit.deviceBytes + fit.hostBytes),
        static_cast<double>(fit.deviceFreeBytes),
        static_cast<double>(fit.deviceTotalBytes)));
    return result;
  }

  result.devices.push_back(fitDevice(
      ggml_backend_dev_by_name(fit.deviceName.c_str()),
      fit.deviceName,
      fit.deviceSharesHostMemory,
      static_cast<double>(fit.deviceBytes),
      static_cast<double>(fit.deviceFreeBytes),
      static_cast<double>(fit.deviceTotalBytes)));

  size_t hostFree = 0;
  size_t hostTotal = 0;
  if (host != nullptr) {
    ggml_backend_dev_memory(host, &hostFree, &hostTotal);
  }
  result.devices.push_back(fitDevice(
      host,
      "CPU",
      true,
      static_cast<double>(fit.hostBytes),
      static_cast<double>(hostFree),
      static_cast<double>(hostTotal)));
  return result;
}

// A load the fitter could not measure would still start, so it is unknown. A
// request or model file the fitter refuses rejects as an invalid argument, and
// any other failure as an internal one.
inline FitResult unsizedOrThrow(const std::string& reason) {
  if (reason == "coreml-memory-estimate-unavailable" ||
      reason == "measurement-failed" ||
      reason == "memory-capacity-unavailable" ||
      reason == "backend-memory-unavailable") {
    return FitResult{"unknown", {}, reason};
  }
  const bool invalid =
      reason == "invalid-arguments" || reason == "workload-too-large" ||
      reason == "model-unreadable" || reason == "vad-model-unreadable";
  throw qvac_errors::StatusError(
      invalid ? qvac_errors::general_error::InvalidArgument
              : qvac_errors::general_error::InternalError,
      "assessFit: " + reason);
}

// The Core ML diarizer sidecars a workload can load are system RAM beside
// everything else the load keeps there, so they are part of the host row.
inline FitResult toFitResult(const ::parakeet::FitResult& fit) {
  if (fit.status != ::parakeet::FitStatus::Success &&
      fit.status != ::parakeet::FitStatus::Failure) {
    return unsizedOrThrow(fit.reason);
  }
  return toFitResult(
      EngineFit{
          fit.status == ::parakeet::FitStatus::Success,
          fit.device_name,
          fit.device_is_cpu,
          fit.device_shares_host_memory,
          fit.device_free_bytes,
          fit.device_total_bytes,
          fit.device.total_bytes,
          fit.host_bytes + fit.coreml_bytes});
}

inline FitResult toFitResult(const whisper_fit_result& fit) {
  if (fit.status != WHISPER_FIT_SUCCESS && fit.status != WHISPER_FIT_FAILURE) {
    return unsizedOrThrow(fit.reason);
  }
  return toFitResult(
      EngineFit{
          fit.status == WHISPER_FIT_SUCCESS,
          fit.device_name,
          fit.device_is_cpu,
          fit.device_shares_host_memory,
          fit.device_free_bytes,
          fit.device_total_bytes,
          fit.device.total_bytes,
          fit.host_bytes});
}

inline std::optional<double>
readFitCount(js_env_t* env, js::Object request, const char* name) {
  auto value = request.getOptionalProperty<js::Number>(env, name);
  if (!value.has_value()) {
    return std::nullopt;
  }
  const double raw = value->as<double>(env);
  // A count cast from a negative or non-finite double is undefined.
  if (!std::isfinite(raw) || raw < 0) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument,
        std::string("assessFit: ") + name + " must be a non-negative count");
  }
  return raw;
}

inline double readMossFitNumber(
    js_env_t* env, js::Object request, const char* name, double fallback,
    bool integer) {
  auto value = request.getOptionalProperty<js::Number>(env, name);
  if (!value.has_value())
    return fallback;
  const double raw = value->as<double>(env);
  if (!std::isfinite(raw) || raw < 0 ||
      (integer &&
       (std::floor(raw) != raw || raw > std::numeric_limits<int>::max()))) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument,
        std::string("assessFit: invalid ") + name);
  }
  return raw;
}

inline MossFitRequest parseMossTranscribeFit(
    js_env_t* env, js::Object request, const std::string& modelPath) {
  constexpr uint64_t DEFAULT_FIT_MARGIN_BYTES = 256ull * 1024 * 1024;
  const double seconds =
      readMossFitNumber(env, request, "audioSeconds", 0, false);
  if (modelPath.empty() || seconds <= 0) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument,
        "assessFit: modelPath and positive audioSeconds are required for "
        "moss-transcribe");
  }
  MossFitRequest parsed;
  parsed.config.modelPath = modelPath;
  parsed.config.maxThreads =
      static_cast<int>(readMossFitNumber(env, request, "threads", 0, true));
  parsed.config.useGPU =
      readMossFitNumber(env, request, "gpuLayers", 0, true) > 0;
  if (auto backend = request.getOptionalProperty<js::String>(env, "backend")) {
    parsed.config.backend = backend->as<std::string>(env);
  }
  if (auto dir = request.getOptionalProperty<js::String>(env, "backendsDir")) {
    parsed.config.backendsDir = dir->as<std::string>(env);
  }
  readMossFitNumber(env, request, "maxNewTokens", 0, true);
  JSAdapter adapter;
  parsed.call = adapter.readMossTranscribeRequest(request, env);
  const double rawMargin = readMossFitNumber(
      env, request, "marginBytes", DEFAULT_FIT_MARGIN_BYTES, false);
  parsed.marginBytes =
      rawMargin >= static_cast<double>(std::numeric_limits<uint64_t>::max())
          ? std::numeric_limits<uint64_t>::max()
          : static_cast<uint64_t>(rawMargin);
  parsed.audioSeconds = seconds;
  return parsed;
}

inline ParakeetFitRequest parseParakeetFit(
    js_env_t* env, js::Object request, const std::string& modelPath) {
  ::parakeet::FitOptions options;
  options.model_gguf_path = modelPath;
  if (auto backend = request.getOptionalProperty<js::String>(env, "backend")) {
    options.backend = backend->as<std::string>(env);
  }

  auto number = [&](const char* name) {
    return readFitCount(env, request, name);
  };

  if (auto seconds = number("audioSeconds")) {
    options.audio_seconds = static_cast<float>(*seconds);
  }
  if (auto layers = number("gpuLayers")) {
    options.n_gpu_layers = static_cast<int>(*layers);
  }
  if (auto threads = number("threads")) {
    options.n_threads = static_cast<int>(*threads);
  }
  if (auto frames = number("longFormWindowFrames")) {
    options.long_form_window_frames = static_cast<int>(*frames);
  }
  if (auto frames = number("longFormContextFrames")) {
    options.long_form_context_frames = static_cast<int>(*frames);
  }
  if (auto chunkMs = number("nemotronChunkMs")) {
    options.nemotron_chunk_ms = static_cast<int>(*chunkMs);
  }
  if (auto cleanMode =
          request.getOptionalProperty<js::Boolean>(env, "cleanMode")) {
    options.clean_mode = cleanMode->as<bool>(env);
  }
  if (auto margin = number("marginBytes")) {
    options.margin_bytes = static_cast<uint64_t>(*margin);
  }
  // The registry is built once per process, so a directory that holds no
  // backends leaves every later load without a device too.
  auto dir = request.getOptionalProperty<js::String>(env, "backendsDir");
  options.backends_dir =
      resolveBackendsDir(dir.has_value() ? dir->as<std::string>(env) : "")
          .string();

  return ParakeetFitRequest{std::move(options)};
}

inline WhisperFitRequest parseWhisperFit(
    js_env_t* env, js::Object request, const std::string& modelPath) {
  WhisperFitRequest parsed;
  parsed.modelPath = modelPath;
  if (auto dir = request.getOptionalProperty<js::String>(env, "backendsDir")) {
    parsed.backendsDir = dir->as<std::string>(env);
  }
  if (auto vad = request.getOptionalProperty<js::String>(env, "vadModelPath")) {
    parsed.vadModelPath = vad->as<std::string>(env);
  }

  whisper_fit_options& options = parsed.options;
  auto number = [&](const char* name) {
    return readFitCount(env, request, name);
  };
  auto boolean = [&](const char* name) -> std::optional<bool> {
    auto value = request.getOptionalProperty<js::Boolean>(env, name);
    if (!value.has_value()) {
      return std::nullopt;
    }
    return value->as<bool>(env);
  };

  // Whisper takes a GPU switch where parakeet takes a layer count. The shared
  // `gpuLayers` maps onto it, any positive value meaning the GPU stack.
  if (auto layers = number("gpuLayers")) {
    options.use_gpu = *layers > 0;
  }
  if (auto flashAttn = boolean("flashAttn")) {
    options.flash_attn = *flashAttn;
  }
  if (auto device = number("gpuDevice")) {
    options.gpu_device = static_cast<int>(*device);
  }
  if (auto decoders = number("decoders")) {
    options.n_decoders = static_cast<int>(*decoders);
  }
  if (auto seconds = number("audioSeconds")) {
    options.audio_seconds = static_cast<float>(*seconds);
  }
  if (auto margin = number("marginBytes")) {
    options.margin_bytes = static_cast<uint64_t>(*margin);
  }

  return parsed;
}

inline FitRequest parseFitRequest(js_env_t* env, js_callback_info_t* info) {
  using namespace qvac_lib_inference_addon_cpp;

  JsArgsParser args(env, info);
  auto request = args.getJsObject(0, "request");

  const std::string modelPath =
      request.getProperty<js::String>(env, "modelPath").as<std::string>(env);
  auto engine = request.getOptionalProperty<js::String>(env, "engine");
  if (engine.has_value()) {
    const std::string name = engine->as<std::string>(env);
    if (name == "whisper") {
      return parseWhisperFit(env, request, modelPath);
    }
    if (name == "moss-transcribe") {
      return parseMossTranscribeFit(env, request, modelPath);
    }
    // An unrecognised name reaches the parakeet fitter with a model it cannot
    // read, and the caller sees a broken model for what is a broken request.
    if (name != "parakeet") {
      throw qvac_errors::StatusError(
          qvac_errors::general_error::InvalidArgument,
          "Unknown fit engine: " + name);
    }
  }
  return parseParakeetFit(env, request, modelPath);
}

inline FitResult runEngineFit(ParakeetFitRequest& request) {
  return withAppMemoryBudget(
      toFitResult(::parakeet::fit_params(request.options)),
      request.options.margin_bytes);
}

inline FitResult runEngineFit(WhisperFitRequest& request) {
  // whisper_fit_params reads ggml's global device registry and loads nothing
  // itself, so whatever is registered here is its whole view of the machine.
#if defined(__ANDROID__) || defined(__linux__) || defined(_WIN32)
  whisper::ensureBackendsLoaded(request.backendsDir);
#endif
  request.options.model_path = request.modelPath.c_str();
  request.options.vad_model_path =
      request.vadModelPath.empty() ? nullptr : request.vadModelPath.c_str();
  whisper_fit_result fit{};
  whisper_fit_params(&request.options, &fit);
  return withAppMemoryBudget(toFitResult(fit), request.options.margin_bytes);
}

inline FitResult runEngineFit(MossFitRequest& request) {
  return withAppMemoryBudget(
      toFitResult(
          ::parakeet::moss::fit_params(
              moss::MossTranscribeModel::toEngineOptions(request.config),
              moss::MossTranscribeModel::toEngineRequest(request.call),
              request.audioSeconds,
              request.marginBytes)),
      request.marginBytes);
}

// Fits run one at a time: each initialises ggml backends and reads device
// memory through the process-wide registry, and whisper's backend init
// re-applies the global ggml log callback. The worker takes the lock, never
// the JS thread. A fit builds and frees its own metadata-only model, and the
// backend registries it reads are loaded once per process and never
// unloaded, so unloading an instance cannot release state a fit is using.
inline FitResult runFit(FitRequest request) {
  static std::mutex fitMutex;
  const std::lock_guard<std::mutex> lock(fitMutex);
  return std::visit(
      [](auto& engineRequest) { return runEngineFit(engineRequest); }, request);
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
  return result;
}

inline js_value_t* assessFit(js_env_t* env, js_callback_info_t* info) try {
  return js::JsAsyncTask::run(
      env,
      [request = parseFitRequest(env, info)]() mutable {
        return runFit(std::move(request));
      },
      fitResultObject);
}
JSCATCH

// ── getBackendInfo ───────────────────────────────────────────────────────
//
// Returns the backend the engine resolved at load() as a JS object:
// `{ backendDevice, backendId, backendName, backendDescription,
// encoderBackend, encoderOnCoreml }`. Parakeet also reports
// `supportsCacheAwareStreaming`. Whisper reports `gpuMemTotalMb` and
// `gpuMemFreeMb` (-1 = device does not report). The
// description is the human-readable GPU name (e.g. "NVIDIA GeForce RTX
// 3090") recovered from the ggml device registry; it is the
// nvidia-smi-independent fallback the perf reporter uses on CI runners
// where the host probes can't see the GPU. encoderBackend is "coreml" when
// parakeet loaded an Apple Neural Engine encoder sidecar at load(), else it
// mirrors backendName. Whisper queries its native default state; MOSS also
// exposes its actual per-transcription route on output segments. Available
// after activate(); reports CPU/"" before load.

inline js_value_t* getBackendInfo(js_env_t* env, js_callback_info_t* info) try {
  using namespace qvac_lib_inference_addon_cpp;

  JsArgsParser args(env, info);
  AddonJs& instance = JsInterface::getInstance(env, args.get(0, "instance"));

  auto result = js::Object::create(env);

  if (auto* parakeetModel = dynamic_cast<parakeet::ParakeetModel*>(
          &instance.addonCpp->model.get())) {
    const int deviceClass = parakeetModel->getBackendDeviceClass();
    result.setProperty(
        env,
        "backendDevice",
        js::String::create(
            env,
            std::string(
                deviceClass == 2   ? "NPU"
                : deviceClass == 1 ? "GPU"
                                   : "CPU")));
    result.setProperty(
        env,
        "backendId",
        js::Number::create(env, parakeetModel->getBackendId()));
    result.setProperty(
        env,
        "backendName",
        js::String::create(env, parakeetModel->getBackendName()));
    result.setProperty(
        env,
        "backendDescription",
        js::String::create(env, parakeetModel->getBackendDescription()));
    result.setProperty(
        env,
        "encoderBackend",
        js::String::create(env, parakeetModel->getEncoderBackend()));
    result.setProperty(
        env,
        "encoderOnCoreml",
        js::Boolean::create(env, parakeetModel->getEncoderOnCoreml() != 0));
    result.setProperty(
        env,
        "modelType",
        js::String::create(env, parakeetModel->getModelTypeName()));
    result.setProperty(
        env,
        "supportsCacheAwareStreaming",
        js::Boolean::create(env, parakeetModel->supportsCacheAwareStreaming()));
    return result;
  }

  if (auto* mossModel = dynamic_cast<moss::MossTranscribeModel*>(
          &instance.addonCpp->model.get())) {
    result.setProperty(
        env,
        "backendDevice",
        js::String::create(
            env,
            std::string(
                backendDeviceLabel(mossModel->getBackendDeviceClass()))));
    result.setProperty(
        env, "backendId", js::Number::create(env, mossModel->getBackendId()));
    result.setProperty(
        env,
        "backendName",
        js::String::create(env, mossModel->getBackendName()));
    result.setProperty(
        env,
        "backendDescription",
        js::String::create(env, mossModel->getBackendDescription()));
    result.setProperty(
        env,
        "encoderBackend",
        js::String::create(env, mossModel->getEncoderBackend()));
    result.setProperty(
        env,
        "encoderOnCoreml",
        js::Boolean::create(env, mossModel->getEncoderOnCoreml()));
    result.setProperty(
        env, "modelType", js::String::create(env, "moss-transcribe"));
    return result;
  }

  auto& whisperModel =
      dynamic_cast<whisper::WhisperModel&>(instance.addonCpp->model.get());
  const auto deviceClass = whisperModel.getBackendDeviceClass();
  result.setProperty(
      env,
      "backendDevice",
      js::String::create(
          env, std::string(backendDeviceLabel(static_cast<int>(deviceClass)))));
  result.setProperty(
      env,
      "backendId",
      js::Number::create(
          env, static_cast<double>(whisperModel.getBackendId())));
  result.setProperty(
      env,
      "backendName",
      js::String::create(env, whisperModel.getBackendName()));
  result.setProperty(
      env,
      "backendDescription",
      js::String::create(env, whisperModel.getBackendDescription()));
  // The native state, rather than the requested config, owns Core ML truth.
  result.setProperty(
      env,
      "encoderBackend",
      js::String::create(
          env,
          whisperModel.getEncoderOnCoreml() ? "coreml"
                                            : whisperModel.getBackendName()));
  result.setProperty(
      env,
      "encoderOnCoreml",
      js::Boolean::create(env, whisperModel.getEncoderOnCoreml()));
  result.setProperty(env, "modelType", js::String::create(env, "whisper"));
  // Whisper-only extras: device-memory snapshot at load().
  result.setProperty(
      env,
      "gpuMemTotalMb",
      js::Number::create(
          env, static_cast<double>(whisperModel.getGpuMemTotalMb())));
  result.setProperty(
      env,
      "gpuMemFreeMb",
      js::Number::create(
          env, static_cast<double>(whisperModel.getGpuMemFreeMb())));
  return result;
}
JSCATCH

// ── startStreaming ───────────────────────────────────────────────────────
//
// The two config vocabularies stay disjoint by design (QIP amendment 2):
// whisper requires `vadModelPath` + `jobId` and takes VAD tuning knobs;
// parakeet takes model-default overrides. Both arms construct their session
// through the one registry's validate-then-construct seam
// (emplaceStreamingSession), so a double-start throws before any processor
// exists, and both return `true`.

namespace detail {

inline whisper::StreamingProcessor::Config
parseWhisperStreamingConfig(js_env_t* env, js::Object& configObj) {
  whisper::StreamingProcessor::Config config;

  auto maybeVadModelPath =
      configObj.getOptionalProperty<js::String>(env, "vadModelPath");
  if (maybeVadModelPath.has_value()) {
    config.vadModelPath = maybeVadModelPath.value().as<std::string>(env);
  }
  if (config.vadModelPath.empty()) {
    throw std::runtime_error("vadModelPath is required for streaming");
  }

  auto maybeJobId = configObj.getOptionalProperty<js::Number>(env, "jobId");
  if (!maybeJobId.has_value()) {
    throw std::runtime_error("jobId is required for streaming");
  }
  const double jobIdDouble = maybeJobId.value().as<double>(env);
  if (!(jobIdDouble >= 1.0)) {
    throw std::runtime_error("jobId must be a positive integer");
  }
  config.jobId = static_cast<decltype(config.jobId)>(jobIdDouble);

  auto maybeVadThreshold =
      configObj.getOptionalProperty<js::Number>(env, "vadThreshold");
  if (maybeVadThreshold.has_value()) {
    config.vadThreshold =
        static_cast<float>(maybeVadThreshold.value().as<double>(env));
  }

  auto maybeMinSilence =
      configObj.getOptionalProperty<js::Number>(env, "minSilenceDurationMs");
  if (maybeMinSilence.has_value()) {
    config.minSilenceDurationMs =
        static_cast<int>(maybeMinSilence.value().as<double>(env));
  }

  auto maybeMinSpeech =
      configObj.getOptionalProperty<js::Number>(env, "minSpeechDurationMs");
  if (maybeMinSpeech.has_value()) {
    config.minSpeechDurationMs =
        static_cast<int>(maybeMinSpeech.value().as<double>(env));
  }

  auto maybeMaxSpeech =
      configObj.getOptionalProperty<js::Number>(env, "maxSpeechDurationS");
  if (maybeMaxSpeech.has_value()) {
    const double maxSpeechS = maybeMaxSpeech.value().as<double>(env);
    config.maxBufferSamples =
        whisper::StreamingProcessor::Config::maxSpeechSamples(
            maxSpeechS, config.sampleRate);
    config.maxSpeechDurationS = static_cast<float>(maxSpeechS);
  }

  auto maybeSpeechPad =
      configObj.getOptionalProperty<js::Number>(env, "speechPadMs");
  if (maybeSpeechPad.has_value()) {
    config.speechPadMs =
        static_cast<int>(maybeSpeechPad.value().as<double>(env));
  }

  auto maybeSamplesOverlap =
      configObj.getOptionalProperty<js::Number>(env, "samplesOverlap");
  if (maybeSamplesOverlap.has_value()) {
    config.samplesOverlap =
        static_cast<float>(maybeSamplesOverlap.value().as<double>(env));
  }

  auto maybeEmitVadEvents =
      configObj.getOptionalProperty<js::Boolean>(env, "emitVadEvents");
  if (maybeEmitVadEvents.has_value()) {
    config.emitVadEvents = maybeEmitVadEvents.value().as<bool>(env);
  }

  auto maybeEndOfTurnSilence =
      configObj.getOptionalProperty<js::Number>(env, "endOfTurnSilenceMs");
  if (maybeEndOfTurnSilence.has_value()) {
    config.endOfTurnSilenceMs =
        static_cast<int>(maybeEndOfTurnSilence.value().as<double>(env));
  }

  auto maybeVadRunInterval =
      configObj.getOptionalProperty<js::Number>(env, "vadRunIntervalMs");
  if (maybeVadRunInterval.has_value()) {
    const double vadRunIntervalMs = maybeVadRunInterval.value().as<double>(env);
    if (vadRunIntervalMs > 0.0) {
      config.vadRunIntervalSamples = static_cast<int>(
          vadRunIntervalMs * static_cast<double>(config.sampleRate) / 1000.0);
      if (config.vadRunIntervalSamples <= 0) {
        config.vadRunIntervalSamples = 1;
      }
    }
  }

  return config;
}

inline parakeet::ParakeetStreamingProcessor::Config
streamingConfigFromModel(parakeet::ParakeetModel& model) {
  parakeet::ParakeetStreamingProcessor::Config config;
  config.sampleRate = model.getSampleRate();
  config.chunkMs = model.getStreamingChunkMs();
  config.historyMs = model.getStreamingHistoryMs();
  config.emitPartials = model.getStreamingEmitPartials();
  config.emitEnergyVad = model.getStreamingEnergyVad();
  config.energyVadThresholdDb = model.getStreamingEnergyVadThresholdDb();
  config.energyVadWindowMs = model.getStreamingEnergyVadWindowMs();
  config.energyVadHangoverMs = model.getStreamingEnergyVadHangoverMs();
  config.emitSpeakerVad = model.getStreamingSpeakerVad();
  config.diarizationThreshold = model.getDiarizationThreshold();
  config.diarizationMinSegmentMs = model.getDiarizationMinSegmentMs();
  config.leftContextMs = model.getStreamingLeftContextMs();
  config.rightLookaheadMs = model.getStreamingRightLookaheadMs();
  config.spkCacheEnable = model.getStreamingSpkCacheEnable();
  config.spkCacheLen = model.getStreamingSpkCacheLen();
  config.fifoLen = model.getStreamingFifoLen();
  config.chunkLeftContextMs = model.getStreamingChunkLeftContextMs();
  config.chunkRightContextMs = model.getStreamingChunkRightContextMs();
  config.spkCacheUpdatePeriod = model.getStreamingSpkCacheUpdatePeriod();
  return config;
}

// A JS number as an int, or nullopt for NaN, +/-Infinity and values outside
// the int range (casting those is undefined behaviour).
inline std::optional<int>
readIntOverride(js_env_t* env, js::Object& obj, const char* name) {
  auto value = obj.getOptionalPropertyAs<js::Number, double>(env, name);
  if (!value || !std::isfinite(*value) ||
      *value < static_cast<double>(std::numeric_limits<int>::min()) ||
      *value > static_cast<double>(std::numeric_limits<int>::max())) {
    return std::nullopt;
  }
  return static_cast<int>(*value);
}

inline void overrideIfPositive(
    js_env_t* env, js::Object& obj, const char* name, int& target) {
  if (auto value = readIntOverride(env, obj, name); value && *value > 0)
    target = *value;
}

inline void overrideIfNonNegative(
    js_env_t* env, js::Object& obj, const char* name, int& target) {
  if (auto value = readIntOverride(env, obj, name); value && *value >= 0)
    target = *value;
}

inline void
overrideBool(js_env_t* env, js::Object& obj, const char* name, bool& target) {
  if (auto value = obj.getOptionalPropertyAs<js::Boolean, bool>(env, name)) {
    target = *value;
  }
}

inline void overrideIfFinite(
    js_env_t* env, js::Object& obj, const char* name, float& target) {
  if (auto value = obj.getOptionalPropertyAs<js::Number, double>(env, name)) {
    if (std::isfinite(*value))
      target = static_cast<float>(*value);
  }
}

inline void overrideIfUnitInterval(
    js_env_t* env, js::Object& obj, const char* name, float& target) {
  if (auto value = obj.getOptionalPropertyAs<js::Number, double>(env, name)) {
    if (*value >= 0.0 && *value <= 1.0)
      target = static_cast<float>(*value);
  }
}

inline void applyStreamingOverrides(
    js_env_t* env, js::Object& configObj,
    parakeet::ParakeetStreamingProcessor::Config& config) {
  overrideIfPositive(env, configObj, "chunkMs", config.chunkMs);
  overrideIfPositive(env, configObj, "historyMs", config.historyMs);
  overrideIfPositive(env, configObj, "leftContextMs", config.leftContextMs);
  overrideIfNonNegative(
      env, configObj, "rightLookaheadMs", config.rightLookaheadMs);
  overrideBool(env, configObj, "emitPartials", config.emitPartials);
  overrideBool(env, configObj, "emitEnergyVad", config.emitEnergyVad);
  overrideIfFinite(
      env, configObj, "energyVadThresholdDb", config.energyVadThresholdDb);
  overrideIfPositive(
      env, configObj, "energyVadWindowMs", config.energyVadWindowMs);
  overrideIfNonNegative(
      env, configObj, "energyVadHangoverMs", config.energyVadHangoverMs);
  overrideBool(env, configObj, "emitSpeakerVad", config.emitSpeakerVad);
  overrideIfUnitInterval(
      env, configObj, "diarizationThreshold", config.diarizationThreshold);
  overrideIfNonNegative(
      env,
      configObj,
      "diarizationMinSegmentMs",
      config.diarizationMinSegmentMs);
  // AOSC per-call overrides (v2.1+ Sortformer only).
  overrideBool(env, configObj, "spkCacheEnable", config.spkCacheEnable);
  overrideIfPositive(env, configObj, "spkCacheLen", config.spkCacheLen);
  overrideIfPositive(env, configObj, "fifoLen", config.fifoLen);
  overrideIfNonNegative(
      env, configObj, "chunkLeftContextMs", config.chunkLeftContextMs);
  overrideIfNonNegative(
      env, configObj, "chunkRightContextMs", config.chunkRightContextMs);
  overrideIfPositive(
      env, configObj, "spkCacheUpdatePeriod", config.spkCacheUpdatePeriod);
}

} // namespace detail

inline js_value_t* startStreaming(js_env_t* env, js_callback_info_t* info) try {
  using namespace qvac_lib_inference_addon_cpp;

  JsArgsParser args(env, info);
  AddonJs& instance = JsInterface::getInstance(env, args.get(0, "instance"));
  auto configObj = args.getJsObject(1, "config");
  if (dynamic_cast<moss::MossTranscribeModel*>(
          &instance.addonCpp->model.get()) != nullptr) {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument,
        "the moss-transcribe engine transcribes whole recordings and does not "
        "stream; use run()");
  }

  // Order matters, and it is the pre-merge order: parse/validate the config,
  // then let the registry run the double-start check and the construction as
  // one atomic step. The engine session is therefore never built on the
  // duplicate path -- building it first would start a second worker thread
  // against the shared model (whisper: processLoop's first statement resets
  // the live session's stats and clears its output_ vector; parakeet: a
  // second stream_start() on a single-session Engine) before the throw.
  // `factory` runs under the registry lock, so it must not touch the registry.
  if (auto* parakeetModel = dynamic_cast<parakeet::ParakeetModel*>(
          &instance.addonCpp->model.get())) {
    parakeet::ParakeetStreamingProcessor::Config config =
        detail::streamingConfigFromModel(*parakeetModel);
    detail::applyStreamingOverrides(env, configObj, config);
    emplaceStreamingSession(
        &instance, [&]() -> std::unique_ptr<IStreamingSession> {
          return std::make_unique<parakeet::ParakeetStreamingProcessor>(
              *parakeetModel, instance.addonCpp->outputQueue, config);
        });
  } else {
    whisper::StreamingProcessor::Config config =
        detail::parseWhisperStreamingConfig(env, configObj);
    auto& whisperModel =
        dynamic_cast<whisper::WhisperModel&>(instance.addonCpp->model.get());
    emplaceStreamingSession(
        &instance, [&]() -> std::unique_ptr<IStreamingSession> {
          return std::make_unique<whisper::StreamingProcessor>(
              whisperModel, instance.addonCpp->outputQueue, config);
        });
  }

  // Informational only; the JS drivers synthesise their own jobIds.
  return js::Boolean::create(env, true);
}
JSCATCH

// ── appendStreamingAudio ─────────────────────────────────────────────────
//
// Returns false iff the decoded sample count was 0; throws when no session
// is active. Input encoding matches runJob's per-engine rule.

inline js_value_t*
appendStreamingAudio(js_env_t* env, js_callback_info_t* info) try {
  using namespace qvac_lib_inference_addon_cpp;
  using namespace std;

  JsArgsParser args(env, info);
  AddonJs& instance = JsInterface::getInstance(env, args.get(0, "instance"));
  auto [type, jsInput] = JsInterface::getInput(args);

  if (type != "audio") {
    throw qvac_errors::StatusError(
        qvac_errors::general_error::InvalidArgument,
        "Unknown input type: " + type);
  }

  vector<float> samples;
  if (dynamic_cast<parakeet::ParakeetModel*>(&instance.addonCpp->model.get()) !=
      nullptr) {
    samples = js::TypedArray<float>(env, jsInput).as<vector<float>>(env);
  } else {
    auto inputObj = args.getJsObject(1, "inputObj");
    std::string audioFormat = "s16le";
    auto maybeAudioFormat =
        inputObj.getOptionalProperty<js::String>(env, "audio_format");
    if (maybeAudioFormat.has_value()) {
      audioFormat = maybeAudioFormat.value().as<std::string>(env);
    }
    auto audioBytes =
        js::TypedArray<uint8_t>(env, jsInput).as<std::vector<uint8_t>>(env);
    samples =
        whisper::WhisperModel::preprocessAudioData(audioBytes, audioFormat);
  }

  if (samples.empty()) {
    return js::Boolean::create(env, false);
  }

  IStreamingSession* session = findStreamingSession(&instance);
  if (session == nullptr) {
    throw std::runtime_error("No active streaming session for this instance");
  }

  session->appendAudio(std::move(samples));
  return js::Boolean::create(env, true);
}
JSCATCH

// ── endStreaming ─────────────────────────────────────────────────────────
//
// Unified teardown-object return for both engines:
// `{ cleaned, audioDurationMs, totalSamples }`. `cleaned` is false when no
// session existed. end() is the graceful path: trailing audio flushes and
// the worker joins before the counters are read, so the JS drivers can
// populate a synthetic JobEnded's stats with real values.

inline js_value_t* endStreaming(js_env_t* env, js_callback_info_t* info) try {
  using namespace qvac_lib_inference_addon_cpp;

  JsArgsParser args(env, info);
  AddonJs& instance = JsInterface::getInstance(env, args.get(0, "instance"));

  bool cleaned = false;
  double audioDurationMs = 0.0;
  int64_t totalSamples = 0;

  if (std::unique_ptr<IStreamingSession> session =
          takeStreamingSession(&instance)) {
    session->end();
    // end() joined the worker thread, so the counters are read race-free.
    const double audioSeconds = session->audioSeconds();
    cleaned = true;
    audioDurationMs = audioSeconds * 1000.0;
    totalSamples = static_cast<int64_t>(std::llround(
        audioSeconds * static_cast<double>(session->sampleRate())));
  }

  auto out = js::Object::create(env);
  out.setProperty(env, "cleaned", js::Boolean::create(env, cleaned));
  out.setProperty(
      env, "audioDurationMs", js::Number::create(env, audioDurationMs));
  out.setProperty(
      env,
      "totalSamples",
      js::Number::create(env, static_cast<double>(totalSamples)));
  return out;
}
JSCATCH

// ── cancel ───────────────────────────────────────────────────────────────
//
// One implementation for both engines, on whisper's async shape: the
// session cancel (worker-thread join) and the framework job cancel both run
// inside JsAsyncTask, off the JS event loop.
//
// The session leaves the registry synchronously but is cancelled/joined only
// when the async task runs, so between the two a startStreaming() would find
// an empty registry while the old worker is still touching the shared model.
// Callers must therefore await the returned promise before starting a new
// stream -- both JS drivers do (`await this.addon.cancel(...)` in
// WhisperDriver/ParakeetDriver.cancelActive). This is whisper's pre-merge
// shape; parakeet's pre-merge cancel joined the worker synchronously on the
// JS thread, so the await is what preserves its ordering guarantee.

inline js_value_t*
cancelWithStreaming(js_env_t* env, js_callback_info_t* info) try {
  using namespace qvac_lib_inference_addon_cpp;

  JsArgsParser args(env, info);
  AddonJs& instance = JsInterface::getInstance(env, args.get(0, "instance"));

  std::shared_ptr<IStreamingSession> session =
      takeStreamingSessionShared(&instance);

  return js::JsAsyncTask::run(env, [addonCpp = instance.addonCpp, session]() {
    if (session) {
      session->cancel();
    }
    addonCpp->cancelJob();
  });
}
JSCATCH

// ── destroyInstance ──────────────────────────────────────────────────────

inline js_value_t*
destroyInstanceWithStreaming(js_env_t* env, js_callback_info_t* info) try {
  using namespace qvac_lib_inference_addon_cpp;

  JsArgsParser args(env, info);
  AddonJs& instance = JsInterface::getInstance(env, args.get(0, "instance"));

  // Forceful streaming cleanup first, then the framework teardown.
  if (std::unique_ptr<IStreamingSession> session =
          takeStreamingSession(&instance)) {
    session->cancel();
  }
  // A coremlPrewarm() worker owns the model until it returns, and with
  // `wait` it would wait for the Core ML work; stop it so the model goes
  // with it. The JS interface waits for its Promise before its
  // destroyInstance() resolves.
  if (auto* parakeetModel = dynamic_cast<parakeet::ParakeetModel*>(
          &instance.addonCpp->model.get())) {
    parakeetModel->stopCoremlPrewarms();
  }

  return JsInterface::destroyInstance(env, info);
}
JSCATCH

} // namespace qvac::asrggml::addon_js
