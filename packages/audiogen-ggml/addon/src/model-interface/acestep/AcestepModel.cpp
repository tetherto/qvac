#include "model-interface/acestep/AcestepModel.hpp"

#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <filesystem>
#include <stdexcept>
#include <string>
#include <utility>

#include "audiogen-cpp/acestep/engine.h"
#include "model-interface/BackendUtils.hpp"
#include "model-interface/EngineOptions.hpp"
#include "model-interface/acestep/OutputGain.hpp"

namespace qvac::audiogenggml::acestep {

namespace {
EngineCancellation::Action
cancelOf(const std::shared_ptr<tts_cpp::acestep::Engine>& engine) {
  return [engine] { engine->cancel(); };
}

// Spends a cancel the engine may have kept for its next call: arm it, then
// generate, which returns at its first cancellation check and clears the flag.
EngineCancellation::Action
consumeCancelOf(const std::shared_ptr<tts_cpp::acestep::Engine>& engine) {
  return [engine] {
    engine->cancel();
    (void)engine->generate(tts_cpp::acestep::GenerateParams{});
  };
}

int16_t f32ToI16(float x, bool preserveInt16Scale = false) {
  const float scale = preserveInt16Scale && x < 0.0F ? 32768.0F : 32767.0F;
  float v = x * scale;
  if (v > 32767.0F)
    v = 32767.0F;
  if (v < -32768.0F)
    v = -32768.0F;
  return static_cast<int16_t>(std::lrint(v));
}

constexpr int64_t BACKEND_DEVICE_CPU = 0;
constexpr int64_t BACKEND_DEVICE_GPU = 1;

int64_t backendDeviceFromName(const std::string& name) {
  return name == "CPU" ? BACKEND_DEVICE_CPU : BACKEND_DEVICE_GPU;
}

// Wire codes for AudiogenStats.gpuFallbackReason. Mapped explicitly rather than
// cast from the enum so reordering it upstream cannot silently remap them.
int64_t gpuFallbackReasonCode(tts_cpp::GpuFallbackReason reason) {
  switch (reason) {
  case tts_cpp::GpuFallbackReason::none:
    return 0;
  case tts_cpp::GpuFallbackReason::not_requested:
    return 1;
  case tts_cpp::GpuFallbackReason::no_devices:
    return 2;
  case tts_cpp::GpuFallbackReason::init_failed:
    return 3;
  }
  return 99;
}

} // namespace

AcestepModel::AcestepModel(AcestepConfig config) : cfg_(std::move(config)) {
  validateConfig(cfg_);
}

AcestepModel::~AcestepModel() noexcept {
  try {
    std::lock_guard lk(engineMu_);
    unloadLocked();
  } catch (...) {
  }
}

void AcestepModel::validateConfig(const AcestepConfig& cfg) {
  const bool hasDir = !cfg.modelDir.empty();
  const bool hasExplicit =
      !cfg.lmModelPath.empty() && !cfg.ditModelPath.empty() &&
      !cfg.textEncModelPath.empty() && !cfg.vaeModelPath.empty();
  if (!hasDir && !hasExplicit) {
    throw std::invalid_argument(
        "AcestepModel: set `modelDir` or all four explicit stage GGUF paths "
        "(textEnc/lm/dit/vae)");
  }
}

void AcestepModel::load() {
  std::lock_guard lk(engineMu_);
  loadLocked();
}

void AcestepModel::loadLocked() {
  if (engine_)
    return;

  auto opts = engineOptions(cfg_);
  if (const char* vb = std::getenv("AUDIOGEN_VERBOSE")) {
    opts.verbose =
        (vb[0] == '1' || vb[0] == 't' || vb[0] == 'T' || vb[0] == 'y' ||
         vb[0] == 'Y');
  }

  // The engine dlopens the ggml backend modules staged next to the `.bare` --
  // required on arm64, where the CPU backend ships as per-microarch MODULE .so
  // files (GGML_BACKEND_DL). A configured `backendsDir` is scanned as given.
  opts.backends_dir = resolveBackendsDir(cfg_.backendsDir).string();

  engine_ = tts_cpp::acestep::Engine::create(opts);
  if (!engine_) {
    throw std::runtime_error("AcestepModel: failed to create acestep engine");
  }
  sampleRate_ = engine_->sample_rate();
  backendName_ = engine_->backend_name();
  gpuFallbackReason_ = engine_->gpu_fallback_reason();
}

void AcestepModel::unload() {
  std::lock_guard lk(engineMu_);
  unloadLocked();
}

void AcestepModel::unloadLocked() { engine_.reset(); }

void AcestepModel::reload() {
  std::lock_guard lk(engineMu_);
  unloadLocked();
  loadLocked();
}

void AcestepModel::cancel() const { cancellation_.request(); }

std::optional<std::string> AcestepModel::coremlStatus() const {
  std::lock_guard lk(engineMu_);
  if (!engine_)
    return std::nullopt;
  return engine_->coreml_status();
}

std::optional<std::string> AcestepModel::coremlConstruction() const {
  std::lock_guard lk(engineMu_);
  if (!engine_)
    return std::nullopt;
  return engine_->coreml_construction();
}

std::any AcestepModel::process(const std::any& input) {
  const auto& in = std::any_cast<const AnyInput&>(input);
  if (in.understand)
    return std::any(understandAudio(in));
  return std::any(generate(in));
}

std::shared_ptr<tts_cpp::acestep::Engine> AcestepModel::acquireEngine() {
  std::lock_guard lk(engineMu_);
  if (!engine_)
    loadLocked();
  return engine_;
}

AcestepModel::UnderstandOutput
AcestepModel::understandAudio(const AnyInput& in) {
  EngineCancellation::JobScope job(cancellation_, in.cancelTicket);
  if (cancellation_.requested()) {
    throw std::runtime_error("ACE-Step understanding cancelled");
  }
  const auto t0 = std::chrono::steady_clock::now();

  std::shared_ptr<tts_cpp::acestep::Engine> engine = acquireEngine();

  tts_cpp::acestep::UnderstandParams params;
  params.audio = in.sourceAudio;
  params.vocal_language = in.vocalLanguage;
  params.lm_temperature = in.lmTemperature;
  params.lm_top_p = in.lmTopP;
  params.lm_top_k = in.lmTopK;
  params.seed = in.seed;

  auto progress =
      [this](const std::string& stage, int step, int total) -> bool {
    if (progressSink_)
      progressSink_(AudioGenProgress{stage, step, total});
    return !cancellation_.requested();
  };

  tts_cpp::acestep::UnderstandResult result;
  {
    EngineCancellation::EngineCall call(
        cancellation_, cancelOf(engine), consumeCancelOf(engine));
    result = engine->understand(params, progress);
  }
  if (cancellation_.requested()) {
    throw std::runtime_error("ACE-Step understanding cancelled");
  }

  const auto t1 = std::chrono::steady_clock::now();
  totalTime_ = std::chrono::duration<double, std::milli>(t1 - t0).count();
  // The run analyses audio instead of producing it: report the input clip's
  // duration so realTimeFactor still reads as time spent per audio second.
  sampleRate_ = engine->sample_rate();
  channels_ = 2;
  totalSamples_ = static_cast<int64_t>(in.sourceAudio.size());
  audioDurationMs_ =
      sampleRate_ > 0
          ? (static_cast<double>(totalSamples_) / channels_ / sampleRate_) *
                1000.0
          : 0.0;
  realTimeFactor_ =
      audioDurationMs_ > 0.0 ? totalTime_ / audioDurationMs_ : 0.0;
  hasLyricsScore_ = false;
  hasQualityScore_ = false;

  UnderstandOutput out;
  out.caption = std::move(result.caption);
  out.bpm = result.bpm;
  out.duration = result.duration;
  out.keyscale = std::move(result.keyscale);
  out.timesignature = std::move(result.timesignature);
  out.vocalLanguage = std::move(result.vocal_language);
  out.audioCodes = std::move(result.audio_codes);
  out.seed = result.seed;
  return out;
}

AcestepModel::Output AcestepModel::generate(const AnyInput& in) {
  EngineCancellation::JobScope job(cancellation_, in.cancelTicket);
  if (cancellation_.requested()) {
    throw std::runtime_error("ACE-Step generation cancelled");
  }
  const auto t0 = std::chrono::steady_clock::now();

  std::shared_ptr<tts_cpp::acestep::Engine> engine = acquireEngine();

  tts_cpp::acestep::GenerateParams params;
  params.caption = in.caption;
  params.lyrics = in.lyrics;
  params.vocal_language = in.vocalLanguage;
  params.seed = in.seed;
  params.bpm = in.bpm;
  params.keyscale = in.keyscale;
  params.timesignature = in.timesignature;
  params.augment_caption_with_metadata = in.augmentCaptionWithMetadata;
  // Pass duration straight through: >0 caps the track to that many seconds,
  // 0 (the default) lets LM Phase-1 decide the full song length.
  params.duration = in.duration;
  params.lm_temperature = in.lmTemperature;
  params.lm_top_p = in.lmTopP;
  params.lm_top_k = in.lmTopK;
  params.lm_cfg_scale = in.lmCfgScale;
  params.lm_phase1 = in.lmPhase1;
  params.simple_mode = in.simpleMode;
  params.rewrite_query = in.rewriteQuery;
  params.normalize_loudness = in.normalizeLoudness;
  params.generate_lrc = in.generateLrc;
  params.compute_quality_score = in.computeQualityScore;
  params.dcw_enabled = in.dcwEnabled;
  params.dcw_scaler = in.dcwScaler;
  params.dcw_high_scaler = in.dcwHighScaler;
  params.audio_codes = in.audioCodes;
  params.reference_audio = in.referenceAudio;
  params.source_audio = in.sourceAudio;
  params.task_type = in.taskType;
  params.track = in.track;
  params.guidance_scale = in.guidanceScale;
  params.audio_cover_strength = in.audioCoverStrength;
  params.cover_noise_strength = in.coverNoiseStrength;
  params.edit_plan.reserve(in.editOperations.size());
  for (const auto& operation : in.editOperations) {
    if (const auto* flow = std::get_if<FlowEditInput>(&operation)) {
      tts_cpp::acestep::FlowEditParams edit;
      edit.source_caption = flow->sourceCaption;
      edit.source_lyrics = flow->sourceLyrics;
      edit.target_caption = flow->targetCaption;
      edit.target_lyrics = flow->targetLyrics;
      edit.n_min = flow->nMin;
      edit.n_max = flow->nMax;
      edit.n_avg = flow->nAvg;
      params.edit_plan.emplace_back(std::move(edit));
      continue;
    }
    const auto& repaint = std::get<RepaintInput>(operation);
    tts_cpp::acestep::RepaintParams edit;
    edit.caption = repaint.caption;
    edit.lyrics = repaint.lyrics;
    edit.start_seconds = repaint.start;
    edit.end_seconds = repaint.end;
    edit.strength = repaint.strength;
    switch (repaint.mode) {
    case RepaintMode::Conservative:
      edit.mode = tts_cpp::acestep::RepaintMode::Conservative;
      break;
    case RepaintMode::Balanced:
      edit.mode = tts_cpp::acestep::RepaintMode::Balanced;
      break;
    case RepaintMode::Aggressive:
      edit.mode = tts_cpp::acestep::RepaintMode::Aggressive;
      break;
    }
    params.edit_plan.emplace_back(std::move(edit));
  }
  // 0 = auto: the engine resolves steps/shift from the DiT model type
  // (turbo -> 8 / shift 3.0, base/sft -> 50 / shift 1.0). Forcing 8/3.0 here
  // would make a base/sft model render with turbo settings and sound wrong.
  params.inference_steps = in.inferenceSteps.value_or(cfg_.inferenceSteps);
  params.shift = in.shift.value_or(cfg_.shift);

  auto progress =
      [this](const std::string& stage, int step, int total) -> bool {
    if (progressSink_)
      progressSink_(AudioGenProgress{stage, step, total});
    return !cancellation_.requested();
  };

  tts_cpp::acestep::GenerateResult result;
  {
    EngineCancellation::EngineCall call(
        cancellation_, cancelOf(engine), consumeCancelOf(engine));
    result = engine->generate(params, progress);
  }
  if (cancellation_.requested()) {
    throw std::runtime_error("ACE-Step generation cancelled");
  }
  // The engine returns no audio only when it was cancelled, so an empty
  // result for a job nobody cancelled must not reach the caller as a success.
  if (result.pcm.empty()) {
    throw std::runtime_error("ACE-Step generation returned no audio");
  }
  hasLyricsScore_ = in.generateLrc;
  lyricsScore_ = result.metadata.lyrics_score;
  hasQualityScore_ = in.computeQualityScore;
  qualityScore_ = result.metadata.quality_score;

  Output out;
  out.lrc = result.metadata.lrc;
  out.vaeBackend = result.vae_backend;
  out.coremlPending = result.coreml_pending;
  // Text generations and edit plans both fill GenerateMetadata; an empty
  // result (an engine-side cancel) carries only defaults, so report none.
  if (!result.pcm.empty()) {
    const auto& meta = result.metadata;
    GenerationMetadata metadata;
    metadata.caption = meta.caption;
    metadata.lyrics = meta.lyrics;
    metadata.keyscale = meta.keyscale;
    metadata.vocalLanguage = meta.vocal_language;
    metadata.bpm = meta.bpm;
    metadata.beatsPerBar = meta.timesignature;
    metadata.seed = meta.seed;
    metadata.codeFrames = meta.n_codes;
    if (in.computeQualityScore) {
      metadata.qualityReport = meta.quality_report;
    }
    out.metadata = std::move(metadata);
  }

  // Edit plans promise exact preservation outside Repaint regions, a lego stem
  // keeps its mix gain relative to the source, and `normalizeLoudness: false`
  // asks for the engine's raw output, so only a normalized generation is
  // rescaled here (see OutputGain.hpp).
  const float gain = outputGain(
      result.pcm,
      OutputGainRequest{
          .normalizeLoudness = in.normalizeLoudness,
          .isEdit = !in.editOperations.empty(),
          .isLegoStem = in.taskType == "lego"});

  out.pcm.reserve(result.pcm.size());
  for (float s : result.pcm)
    out.pcm.push_back(f32ToI16(s * gain, !in.editOperations.empty()));
  out.sampleRate = result.sample_rate;
  out.channels = result.channels;

  const auto t1 = std::chrono::steady_clock::now();
  totalTime_ = std::chrono::duration<double, std::milli>(t1 - t0).count();
  totalSamples_ = static_cast<int64_t>(out.pcm.size());
  sampleRate_ = result.sample_rate;
  channels_ = result.channels;
  audioDurationMs_ =
      (sampleRate_ > 0 && channels_ > 0)
          ? (static_cast<double>(totalSamples_) / channels_ / sampleRate_) *
                1000.0
          : 0.0;
  realTimeFactor_ =
      audioDurationMs_ > 0.0 ? totalTime_ / audioDurationMs_ : 0.0;

  return out;
}

qvac_lib_inference_addon_cpp::RuntimeStats AcestepModel::runtimeStats() const {
  // RuntimeStats is a key/value list (vector<pair<string, variant<double,
  // int64_t>>>) in inference-addon-cpp; mirror tts-ggml's shape.
  qvac_lib_inference_addon_cpp::RuntimeStats stats;
  stats.emplace_back("totalTimeMs", totalTime_);
  stats.emplace_back("realTimeFactor", realTimeFactor_);
  stats.emplace_back("audioDurationMs", audioDurationMs_);
  // The *resolved* backend, so a useGPU request that silently fell back to the
  // CPU is visible to callers (gpu-smoke.test.js asserts on these).
  stats.emplace_back("backendDevice", backendDeviceFromName(backendName_));
  stats.emplace_back("backendId", backendIdFromName(backendName_));
  stats.emplace_back(
      "gpuFallbackReason", gpuFallbackReasonCode(gpuFallbackReason_));
  if (hasLyricsScore_) {
    stats.emplace_back("lyricsScore", lyricsScore_);
  }
  if (hasQualityScore_) {
    stats.emplace_back("qualityScore", qualityScore_);
  }
  return stats;
}

} // namespace qvac::audiogenggml::acestep
