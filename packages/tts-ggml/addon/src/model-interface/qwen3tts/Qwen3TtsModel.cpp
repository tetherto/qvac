#include "model-interface/qwen3tts/Qwen3TtsModel.hpp"

#include <algorithm>
#include <array>
#include <cctype>
#include <chrono>
#include <cmath>
#include <filesystem>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "addon/TTSErrors.hpp"
#include "inference-addon-cpp/Errors.hpp"
#include "model-interface/BackendUtils.hpp"
#include "model-interface/PcmConversion.hpp"

namespace qvac::ttsggml::qwen3tts {

namespace {

using qvac_errors::createTTSError;
using qvac_errors::StatusError;
using qvac_errors::tts_error::TTSErrorCode;
namespace general_error = qvac_errors::general_error;

// tools/mtmd/mtmd-helper-gen.cpp accepts these codes and the language names
// they stand for, case-insensitively, plus "auto".
constexpr std::array<std::string_view, 21> LANGUAGES = {
    "auto",    "zh", "chinese",    "en", "english", "de", "german",   "it",
    "italian", "pt", "portuguese", "es", "spanish", "ja", "japanese", "ko",
    "korean",  "fr", "french",     "ru", "russian"};

std::string lowercase(std::string value) {
  std::transform(
      value.begin(), value.end(), value.begin(), [](unsigned char c) {
        return static_cast<char>(std::tolower(c));
      });
  return value;
}

[[noreturn]] void invalid(const std::string& message) {
  throw StatusError(general_error::InvalidArgument, message);
}

// JavaScript passes UTF-8 paths. A plain std::string path is read in the
// Windows ANSI code page, so a name outside it would not be found.
std::filesystem::path utf8Path(const std::string& path, const char* what) {
  try {
    return std::filesystem::path(std::u8string(path.begin(), path.end()));
  } catch (const std::exception&) {
    invalid(std::string(what) + " path is not valid UTF-8: " + path);
  }
}

void requireFile(const std::string& path, const char* what) {
  if (!std::filesystem::exists(utf8Path(path, what))) {
    throw createTTSError(
        TTSErrorCode::ModelFileNotFound,
        std::string(what) + " not found: " + path);
  }
}

void requirePositive(const std::optional<int>& value, const char* name) {
  if (value.has_value() && *value <= 0)
    invalid(std::string(name) + " must be > 0");
}

void validateFiles(const Qwen3TtsConfig& cfg) {
  if (cfg.modelPath.empty())
    invalid("qwen3TtsModelPath is required");
  if (cfg.codecPath.empty())
    invalid("qwen3TtsCodecPath is required");
  requireFile(cfg.modelPath, "Qwen3-TTS talker");
  requireFile(cfg.codecPath, "Qwen3-TTS codec");
  if (!cfg.coremlModelPath.empty())
    requireFile(cfg.coremlModelPath, "Qwen3-TTS Core ML code predictor");
  if (cfg.coremlStrict.value_or(false) && cfg.coremlModelPath.empty()) {
    invalid(
        "coremlStrict needs a Core ML code predictor "
        "(qwen3TtsCoremlModelPath)");
  }
}

void validateLanguage(const std::string& language) {
  if (language.empty())
    return;
  const std::string value = lowercase(language);
  if (std::find(LANGUAGES.begin(), LANGUAGES.end(), value) != LANGUAGES.end())
    return;
  invalid(
      "unsupported Qwen3-TTS language '" + language +
      "'; use auto, zh, en, de, it, pt, es, ja, ko, fr or ru");
}

void validateSampling(const Qwen3TtsConfig& cfg) {
  if (cfg.temperature.has_value() &&
      (!std::isfinite(*cfg.temperature) || *cfg.temperature < 0.0f)) {
    invalid("temperature must be a finite number >= 0 (0 = greedy)");
  }
  requirePositive(cfg.topK, "topK");
  if (cfg.topP.has_value() &&
      !(std::isfinite(*cfg.topP) && *cfg.topP > 0.0f && *cfg.topP <= 1.0f)) {
    invalid("topP must be in (0, 1]");
  }
  if (cfg.repeatPenalty.has_value() &&
      (!std::isfinite(*cfg.repeatPenalty) || *cfg.repeatPenalty < 1.0f)) {
    invalid("repeatPenalty must be a finite number >= 1");
  }
  if (cfg.maxFrames.has_value() && *cfg.maxFrames < 0)
    invalid("maxFrames must be >= 0 (0 = engine default)");
  requirePositive(cfg.maxReferenceSeconds, "maxReferenceSeconds");
  if (cfg.seed.has_value() && *cfg.seed < 0)
    invalid("seed must be >= 0");
}

void validateRuntime(const Qwen3TtsConfig& cfg) {
  requirePositive(cfg.threads, "threads");
  requirePositive(cfg.nCtx, "nCtx");
  const int rate = cfg.outputSampleRate.value_or(0);
  if (rate != 0 && rate != QWEN3_TTS_NATIVE_SAMPLE_RATE) {
    invalid(
        "outputSampleRate must be 24000 for qwen3-tts, which emits its "
        "native 24 kHz only (got " +
        std::to_string(rate) + ")");
  }
  if (!cfg.useGpu.has_value() || !cfg.nGpuLayers.has_value())
    return;
  if (*cfg.useGpu == (*cfg.nGpuLayers != 0))
    return;
  invalid(
      std::string("Qwen3TtsModel: useGPU=") + (*cfg.useGpu ? "true" : "false") +
      " conflicts with nGpuLayers=" + std::to_string(*cfg.nGpuLayers) +
      ". Either drop one of the two, or make them agree "
      "(useGPU:true + nGpuLayers!=0, or useGPU:false + nGpuLayers=0).");
}

void validateVoice(const Qwen3TtsVoice& voice) {
  if (!voice.voice.empty() && !voice.referenceAudio.empty()) {
    invalid(
        "voice and referenceAudio are two speaker sources; Qwen3-TTS takes "
        "one per synthesis");
  }
  if (!voice.referenceText.empty() && voice.referenceAudio.empty())
    invalid("referenceText needs a referenceAudio to transcribe");
  if (!voice.referenceAudio.empty())
    requireFile(voice.referenceAudio, "Qwen3-TTS reference audio");
}

bool wantsGpu(const Qwen3TtsConfig& cfg) {
  return cfg.nGpuLayers.has_value() ? *cfg.nGpuLayers != 0
                                    : cfg.useGpu.value_or(false);
}

std::string joined(const std::vector<std::string>& values) {
  std::string out;
  for (const auto& value : values) {
    if (!out.empty())
      out += ", ";
    out += value;
  }
  return out;
}

} // namespace

Qwen3TtsModel::Qwen3TtsModel(Qwen3TtsConfig config) : cfg_(std::move(config)) {
  validateConfig(cfg_);
}

Qwen3TtsModel::~Qwen3TtsModel() noexcept = default;

void Qwen3TtsModel::validateConfig(const Qwen3TtsConfig& cfg) {
  validateFiles(cfg);
  validateVoice(cfg.voice);
  validateLanguage(cfg.language);
  validateSampling(cfg);
  validateRuntime(cfg);
}

Qwen3TtsVoice Qwen3TtsModel::mergeVoice(
    const Qwen3TtsConfig& cfg, const Qwen3TtsVoice& perCall) {
  Qwen3TtsVoice voice = cfg.voice;
  if (!perCall.voice.empty() || !perCall.referenceAudio.empty()) {
    voice.voice = perCall.voice;
    voice.referenceAudio = perCall.referenceAudio;
    voice.referenceText = perCall.referenceText;
  } else if (!perCall.referenceText.empty()) {
    voice.referenceText = perCall.referenceText;
  }
  if (!perCall.instruct.empty())
    voice.instruct = perCall.instruct;
  validateVoice(voice);
  return voice;
}

void Qwen3TtsModel::requireSupported(
    const Qwen3TtsCapabilities& capabilities, const Qwen3TtsVoice& voice) {
  if (!voice.instruct.empty() && !capabilities.instructions) {
    invalid(
        "this Qwen3-TTS checkpoint takes no instruct; style instructions need "
        "a 1.7B CustomVoice or a VoiceDesign checkpoint");
  }
  if (!voice.referenceText.empty() && !capabilities.referenceTranscript) {
    invalid(
        "this Qwen3-TTS checkpoint cannot clone from a transcript; "
        "referenceText needs a Base checkpoint whose projector includes the "
        "reference audio tokenizer");
  }
  if (voice.voice.empty())
    return;
  // Fabric looks presets up case-insensitively.
  const auto& voices = capabilities.voices;
  const std::string wanted = lowercase(voice.voice);
  if (std::any_of(voices.begin(), voices.end(), [&](const std::string& name) {
        return lowercase(name) == wanted;
      }))
    return;
  if (voices.empty()) {
    invalid(
        "this Qwen3-TTS checkpoint has no preset voices; voice needs a "
        "CustomVoice checkpoint");
  }
  invalid(
      "unknown Qwen3-TTS voice '" + voice.voice +
      "'; this checkpoint has: " + joined(voices));
}

tts_cpp::qwen3tts::EngineOptions
Qwen3TtsModel::toEngineOptions(const Qwen3TtsConfig& cfg) {
  tts_cpp::qwen3tts::EngineOptions options;
  options.model_path = cfg.modelPath;
  options.codec_path = cfg.codecPath;
  if (cfg.threads.has_value())
    options.n_threads = *cfg.threads;
  if (cfg.nCtx.has_value())
    options.context = static_cast<uint32_t>(*cfg.nCtx);
  options.use_gpu = wantsGpu(cfg);
  options.backend = cfg.backend;
  options.backends_dir = resolveBackendsDir(cfg.backendsDir).string();
  options.coreml_model_path = cfg.coremlModelPath;
  options.coreml_required = cfg.coremlStrict.value_or(false);
  return options;
}

tts_cpp::qwen3tts::SynthesisOptions Qwen3TtsModel::toSynthesisOptions(
    const Qwen3TtsConfig& cfg, const Qwen3TtsVoice& voice) {
  tts_cpp::qwen3tts::SynthesisOptions options;
  if (!cfg.language.empty())
    options.language = lowercase(cfg.language);
  options.voice = voice.voice;
  options.instructions = voice.instruct;
  options.reference_audio_path = voice.referenceAudio;
  options.reference_transcript = voice.referenceText;
  if (cfg.interleaveText.has_value())
    options.interleave_text = *cfg.interleaveText;
  if (cfg.maxFrames.has_value() && *cfg.maxFrames > 0)
    options.max_frames = *cfg.maxFrames;
  if (cfg.seed.has_value())
    options.seed = static_cast<uint32_t>(*cfg.seed);
  if (cfg.temperature.has_value())
    options.temperature = *cfg.temperature;
  if (cfg.topK.has_value())
    options.top_k = *cfg.topK;
  if (cfg.topP.has_value())
    options.top_p = *cfg.topP;
  if (cfg.repeatPenalty.has_value())
    options.repetition_penalty = *cfg.repeatPenalty;
  if (cfg.maxReferenceSeconds.has_value())
    options.max_reference_seconds =
        static_cast<uint32_t>(*cfg.maxReferenceSeconds);
  return options;
}

int Qwen3TtsModel::coremlStatusCode(tts_cpp::qwen3tts::CoreMLStatus status) {
  switch (status) {
  case tts_cpp::qwen3tts::CoreMLStatus::ready:
    return 1;
  case tts_cpp::qwen3tts::CoreMLStatus::active:
    return 2;
  case tts_cpp::qwen3tts::CoreMLStatus::fallback:
    return 3;
  default:
    return 0;
  }
}

void Qwen3TtsModel::reloadWith(Qwen3TtsConfig config) {
  validateConfig(config);
  std::lock_guard lk(engineMu_);
  cfg_ = std::move(config);
  unloadLocked();
  loadLocked();
}

void Qwen3TtsModel::load() {
  std::lock_guard lk(engineMu_);
  loadLocked();
}

void Qwen3TtsModel::unload() {
  std::lock_guard lk(engineMu_);
  unloadLocked();
}

void Qwen3TtsModel::loadLocked() {
  if (engine_)
    return;
  try {
    engine_ =
        std::make_shared<tts_cpp::qwen3tts::Engine>(toEngineOptions(cfg_));
  } catch (const std::exception& e) {
    engine_.reset();
    throw createTTSError(
        TTSErrorCode::InitializationFailed,
        std::string("Qwen3TtsModel::load: ") + e.what());
  }
  capabilities_ = {
      engine_->supports_instructions(),
      engine_->supports_reference_transcript(),
      engine_->voices()};
  const std::string backendName = engine_->backend_name();
  backendId_ = backendIdFromName(backendName);
  backendDevice_ = backendDeviceFromName(backendName);
  coremlStatus_ = coremlStatusCode(engine_->coreml_status());
}

void Qwen3TtsModel::unloadLocked() {
  engine_.reset();
  capabilities_ = {};
}

void Qwen3TtsModel::cancel() const {
  cancelRelay_.request();
  std::shared_ptr<tts_cpp::qwen3tts::Engine> engine;
  {
    std::lock_guard lk(engineMu_);
    engine = engine_;
  }
  if (engine)
    engine->cancel();
}

Qwen3TtsModel::EngineSnapshot Qwen3TtsModel::snapshot() const {
  std::lock_guard lk(engineMu_);
  if (!engine_) {
    throw createTTSError(
        TTSErrorCode::InitializationFailed,
        "Qwen3TtsModel::synthesize: engine not loaded");
  }
  return {engine_, cfg_, capabilities_};
}

bool Qwen3TtsModel::jobCancelled() const {
  return cancelRelay_.requestedSince(jobCancelMark_);
}

void Qwen3TtsModel::requireNotCancelled() const {
  if (!jobCancelled())
    return;
  throw createTTSError(
      TTSErrorCode::SynthesisFailed, "synthesis cancelled before it started");
}

void Qwen3TtsModel::requireCompleted(
    const tts_cpp::qwen3tts::SynthesisResult& result) const {
  if (!result.cancelled && !jobCancelled())
    return;
  throw createTTSError(TTSErrorCode::SynthesisFailed, "synthesis cancelled");
}

tts_cpp::qwen3tts::SynthesisResult Qwen3TtsModel::runEngine(
    tts_cpp::qwen3tts::Engine& engine, const AnyInput& input,
    const tts_cpp::qwen3tts::SynthesisOptions& options,
    StreamProgress& progress) {
  try {
    return cancelRelay_.run(engine, jobCancelMark_, [&] {
      if (!input.chunkCallback)
        return engine.synthesize(input.text, options);
      return engine.synthesize_stream(
          input.text,
          [&](const float* pcm, size_t count, int) {
            if (jobCancelled())
              return false;
            progress.samples += static_cast<int64_t>(count);
            input.chunkCallback(
                pcmFloatToInt16(pcm, count), progress.chunks++, false);
            return !jobCancelled();
          },
          options);
    });
  } catch (const std::invalid_argument& e) {
    invalid(std::string("qwen3-tts: ") + e.what());
  } catch (const std::exception& e) {
    throw createTTSError(
        TTSErrorCode::SynthesisFailed,
        std::string("qwen3tts.synthesize: ") + e.what());
  }
}

Qwen3TtsModel::Output Qwen3TtsModel::synthesize(const AnyInput& input) {
  const EngineSnapshot snap = snapshot();
  requireNotCancelled();
  const Qwen3TtsVoice voice = mergeVoice(snap.cfg, input.voice);
  requireSupported(snap.capabilities, voice);
  const auto options = toSynthesisOptions(snap.cfg, voice);
  StreamProgress progress;
  const auto t0 = std::chrono::steady_clock::now();
  const auto result = runEngine(*snap.engine, input, options, progress);
  const auto t1 = std::chrono::steady_clock::now();
  requireCompleted(result);
  const bool streamed = static_cast<bool>(input.chunkCallback);
  const int64_t samples =
      streamed ? progress.samples : static_cast<int64_t>(result.pcm.size());
  recordStats(
      snap.engine,
      result,
      std::chrono::duration<double>(t1 - t0).count(),
      samples);
  if (!streamed)
    return pcmFloatToInt16(result.pcm);
  input.chunkCallback({}, progress.chunks, true);
  return {};
}

void Qwen3TtsModel::recordStats(
    const std::shared_ptr<tts_cpp::qwen3tts::Engine>& engine,
    const tts_cpp::qwen3tts::SynthesisResult& result, double seconds,
    int64_t samples) {
  std::lock_guard lk(engineMu_);
  // A completed job may belong to an engine that reload or unload replaced.
  if (engine_ != engine)
    return;
  const int rate = result.sample_rate > 0 ? result.sample_rate
                                          : QWEN3_TTS_NATIVE_SAMPLE_RATE;
  totalTime_ = seconds;
  totalSamples_ = samples;
  generatedFrames_ = result.generated_frames;
  firstAudioMs_ = result.first_audio_ms;
  audioDurationMs_ = static_cast<double>(samples) * 1000.0 / rate;
  realTimeFactor_ =
      audioDurationMs_ > 0.0 ? (totalTime_ * 1000.0) / audioDurationMs_ : 0.0;
  tokensPerSecond_ = totalTime_ > 0.0
                         ? static_cast<double>(generatedFrames_) / totalTime_
                         : 0.0;
  // The predictor moves from ready to active (or fallback) on first use.
  coremlStatus_ = coremlStatusCode(engine->coreml_status());
}

const Qwen3TtsModel::AnyInput&
Qwen3TtsModel::requireAnyInput(const std::any& input) {
  const auto* anyInput = std::any_cast<AnyInput>(&input);
  if (!anyInput)
    invalid("Qwen3TtsModel::process: input must be AnyInput");
  return *anyInput;
}

void Qwen3TtsModel::claimJob() {
  bool expected = false;
  if (jobInProgress_.compare_exchange_strong(
          expected, true, std::memory_order_acq_rel))
    return;
  throw StatusError(
      general_error::InternalError,
      "Qwen3TtsModel::process: job already in progress");
}

std::any Qwen3TtsModel::process(const std::any& input) {
  const AnyInput& anyInput = requireAnyInput(input);
  claimJob();
  struct InProgressGuard {
    std::atomic_bool& flag;
    ~InProgressGuard() { flag.store(false, std::memory_order_release); }
  } guard{jobInProgress_};

  // Not a reset: the scheduler starts process() after releasing its lock, so
  // a cancel can arrive first and must still apply to this job.
  jobCancelMark_ = anyInput.cancelMark.value_or(cancelRelay_.mark());
  Output output = synthesize(anyInput);
  if (anyInput.chunkCallback)
    return std::any{};
  return std::any(std::move(output));
}

qvac_lib_inference_addon_cpp::RuntimeStats Qwen3TtsModel::runtimeStats() const {
  std::lock_guard lk(engineMu_);
  qvac_lib_inference_addon_cpp::RuntimeStats stats;
  stats.emplace_back("totalTime", totalTime_);
  stats.emplace_back("tokensPerSecond", tokensPerSecond_);
  stats.emplace_back("realTimeFactor", realTimeFactor_);
  stats.emplace_back("audioDurationMs", audioDurationMs_);
  stats.emplace_back("totalSamples", totalSamples_);
  stats.emplace_back("generatedFrames", static_cast<int64_t>(generatedFrames_));
  stats.emplace_back("firstAudioMs", firstAudioMs_);
  stats.emplace_back("backendDevice", static_cast<int64_t>(backendDevice_));
  stats.emplace_back("backendId", static_cast<int64_t>(backendId_));
  // The engine never falls back to CPU: a GPU it cannot use fails the load.
  stats.emplace_back("gpuUnsupported", static_cast<int64_t>(0));
  // 0 off, 1 ready, 2 active, 3 fell back to GGML.
  stats.emplace_back("coremlStatus", static_cast<int64_t>(coremlStatus_));
  return stats;
}

} // namespace qvac::ttsggml::qwen3tts
