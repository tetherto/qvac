#pragma once

#include <string>

#include <inference-addon-cpp/JsUtils.hpp>
#include <js.h>
#include <tts-cpp/cosyvoice/engine.h>

#include "model-interface/audio8/Audio8Config.hpp"
#include "model-interface/audio8/Audio8Model.hpp"
#include "model-interface/chatterbox/ChatterboxConfig.hpp"
#include "model-interface/cosyvoice/CosyvoiceConfig.hpp"
#include "model-interface/moss/MossConfig.hpp"
#include "model-interface/moss/MossSoundEffectConfig.hpp"
#include "model-interface/moss/MossSpeechConfig.hpp"
#include "model-interface/parler/ParlerConfig.hpp"
#include "model-interface/pocket/PocketConfig.hpp"
#include "model-interface/qwen3tts/Qwen3TtsConfig.hpp"
#include "model-interface/supertonic/SupertonicConfig.hpp"

namespace qvac::ttsggml {

enum class EngineType {
  Chatterbox,
  Supertonic,
  Cosyvoice,
  Parler,
  Audio8,
  Moss,
  MossSoundEffect,
  MossSpeech,
  Pocket,
  Qwen3Tts,
};

class JSAdapter {
public:
  JSAdapter() = default;
  pocket::PocketConfig buildPocketConfig(
      qvac_lib_inference_addon_cpp::js::Object configurationParams,
      js_env_t* env);

  EngineType readEngineType(
      qvac_lib_inference_addon_cpp::js::Object configurationParams,
      js_env_t* env);

  chatterbox::ChatterboxConfig buildChatterboxConfig(
      qvac_lib_inference_addon_cpp::js::Object configurationParams,
      js_env_t* env);

  supertonic::SupertonicConfig buildSupertonicConfig(
      qvac_lib_inference_addon_cpp::js::Object configurationParams,
      js_env_t* env);

  cosyvoice::CosyvoiceConfig buildCosyvoiceConfig(
      qvac_lib_inference_addon_cpp::js::Object configurationParams,
      js_env_t* env);

  parler::ParlerConfig buildParlerConfig(
      qvac_lib_inference_addon_cpp::js::Object configurationParams,
      js_env_t* env);

  audio8::Audio8Config buildAudio8Config(
      qvac_lib_inference_addon_cpp::js::Object configurationParams,
      js_env_t* env);

  moss::MossConfig buildMossConfig(
      qvac_lib_inference_addon_cpp::js::Object configurationParams,
      js_env_t* env);

  moss::MossSoundEffectConfig buildMossSoundEffectConfig(
      qvac_lib_inference_addon_cpp::js::Object configurationParams,
      js_env_t* env);

  moss::MossSoundEffectCall readMossSoundEffectCall(
      qvac_lib_inference_addon_cpp::js::Object job, js_env_t* env);

  moss::MossSpeechConfig buildMossSpeechConfig(
      qvac_lib_inference_addon_cpp::js::Object configurationParams,
      js_env_t* env);

  moss::MossSpeechCall readMossSpeechCall(
      qvac_lib_inference_addon_cpp::js::Object job, js_env_t* env);

  qwen3tts::Qwen3TtsConfig buildQwen3TtsConfig(
      qvac_lib_inference_addon_cpp::js::Object configurationParams,
      js_env_t* env);

  // Shared by buildQwen3TtsConfig and the per-call runJob path: a call may
  // name another speaker source, transcript or instruct.
  qwen3tts::Qwen3TtsVoice readQwen3TtsVoice(
      qvac_lib_inference_addon_cpp::js::Object obj, js_env_t* env);

  // Core ML options (the coreml* keys and Parler's / Qwen3-TTS's
  // coremlDecoder / coremlStrict) are per instance.
  void assertNoPerCallCoreml(
      qvac_lib_inference_addon_cpp::js::Object obj, js_env_t* env);

  // Shared by buildParlerConfig and the per-call runJob path (the same
  // description/template properties are legal on both objects).
  parler::ParlerDescriptionFields readParlerDescriptionFields(
      qvac_lib_inference_addon_cpp::js::Object obj, js_env_t* env);

  // Shared by buildAudio8Config and the per-call runJob path (a caller may
  // name a different recording per call).
  audio8::Audio8Model::VoiceOverride
  readAudio8Voice(qvac_lib_inference_addon_cpp::js::Object obj, js_env_t* env);

  // Cross-engine conditioning, legal on both the config and the job object.
  tts_cpp::cosyvoice::VoiceControls readVoiceControls(
      qvac_lib_inference_addon_cpp::js::Object obj, js_env_t* env);

  // Supertonic takes its conditioning at construction only; reject a job
  // object that carries some, rather than dropping it on the way to the engine.
  void assertNoPerCallSupertonicControls(
      qvac_lib_inference_addon_cpp::js::Object obj, js_env_t* env);
};

}
