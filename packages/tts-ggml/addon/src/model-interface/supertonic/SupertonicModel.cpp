#include "model-interface/supertonic/SupertonicModel.hpp"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <filesystem>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

#include <tts-cpp/lavasr/denoiser.h>
#include <tts-cpp/lavasr/enhancer.h>
#include <tts-cpp/supertonic/engine.h>

#include "addon/TTSErrors.hpp"
#include "inference-addon-cpp/Errors.hpp"
#include "model-interface/BackendUtils.hpp"
#include "model-interface/DenoiserLoader.hpp"
#include "model-interface/EnhancerLoader.hpp"
#include "model-interface/OutputResampler.hpp"
#include "model-interface/PcmConversion.hpp"
#include "model-interface/WebGpuPolicy.hpp"
#include "model-interface/supertonic/SupertonicEngineOptions.hpp"

namespace qvac::ttsggml::supertonic {

void detail::applyVulkanPipelineCache(
    tts_cpp::supertonic::EngineOptions& opts, const SupertonicConfig& cfg) {
  if (opts.n_gpu_layers <= 0 || cfg.vulkanCacheDir.empty())
    return;
  opts.vulkan_env_overrides.try_emplace(
      detail::VULKAN_PIPELINE_CACHE_DIR_ENV, cfg.vulkanCacheDir);
  if (opts.prewarm_text.empty()) {
    opts.prewarm_text = detail::VULKAN_PREWARM_TEXT;
  }
}

void detail::validateNoPerCallControls(
    const std::string& emotion, const std::string& pace) {
  if (emotion.empty() && pace.empty())
    return;
  const std::string channel = emotion.empty() ? "pace" : "emotion";
  throw qvac_errors::StatusError(
      qvac_errors::general_error::InvalidArgument,
      "supertonic applies '" + channel +
          "' when the engine is built, so it cannot change per call; set it "
          "in the configuration or reload instead");
}

namespace {

using qvac_errors::createTTSError;
using qvac_errors::StatusError;
using qvac_errors::tts_error::TTSErrorCode;
namespace general_error = qvac_errors::general_error;

tts_cpp::supertonic::Precision parsePrecision(const std::string& precision) {
  using Precision = tts_cpp::supertonic::Precision;
  if (precision.empty() || precision == "auto")
    return Precision::Auto;
  if (precision == "f32")
    return Precision::F32;
  if (precision == "f16")
    return Precision::F16;
  if (precision == "q8_0")
    return Precision::Q8_0;
  throw StatusError(
      general_error::InvalidArgument,
      "precision must be auto, f32, f16 or q8_0");
}

tts_cpp::supertonic::EngineOptions toEngineOptions(const SupertonicConfig& cfg) {
  tts_cpp::supertonic::EngineOptions opts;
  opts.model_gguf_path = cfg.modelGgufPath;
  opts.voice           = cfg.voice;
  opts.voice_json_path = cfg.voiceJsonPath;
  opts.voice_style_ttl = cfg.voiceStyleTtl;
  opts.voice_style_dp = cfg.voiceStyleDp;
  if (!cfg.precision.empty())
    opts.precision = parsePrecision(cfg.precision);
  if (cfg.f16Attn)
    opts.f16_attn = *cfg.f16Attn;
  if (cfg.f16Weights)
    opts.f16_weights = *cfg.f16Weights;
  opts.f16_weights_deny_list = cfg.f16WeightsDenyList;
  if (cfg.kvAttnType)
    opts.kv_attn_type = *cfg.kvAttnType;
  opts.vulkan_env_overrides = cfg.vulkanEnvOverrides;
  if (!cfg.language.empty()) opts.language = cfg.language;
  if (cfg.steps.has_value())   opts.steps = *cfg.steps;
  if (cfg.speed.has_value())   opts.speed = *cfg.speed;
  opts.pace = cfg.pace;
  if (cfg.seed.has_value())    opts.seed  = *cfg.seed;
  if (cfg.threads.has_value()) opts.n_threads = *cfg.threads;
  if (cfg.nGpuLayers.has_value()) {
    opts.n_gpu_layers = *cfg.nGpuLayers;
  } else if (cfg.useGpu.has_value()) {
    opts.n_gpu_layers = *cfg.useGpu ? kOffloadAllGpuLayers : 0;
  }
  opts.noise_npy_path = cfg.noiseNpyPath;
  if (cfg.vulkanDevice.has_value())
    opts.vulkan_device = *cfg.vulkanDevice;
  // Set before applyVulkanPipelineCache, which only fills an empty pre-warm.
  opts.prewarm_text = cfg.prewarmText;
  if (cfg.streamChunkTokens.has_value())
    opts.stream_chunk_tokens = *cfg.streamChunkTokens;
  if (cfg.streamFirstChunkTokens.has_value())
    opts.stream_first_chunk_tokens = *cfg.streamFirstChunkTokens;
  if (cfg.streamChunkTolerancePct.has_value())
    opts.stream_chunk_tolerance_pct = *cfg.streamChunkTolerancePct;
  if (cfg.streamMinChunkTokens.has_value())
    opts.stream_min_chunk_tokens = *cfg.streamMinChunkTokens;

  // Output-frequency selection. Forward the requested rate to the engine
  // (EngineOptions::output_sample_rate; 0 = native), which resamples with its
  // in-tree sinc. When the LavaSR enhancer is active it must receive the
  // engine's native rate and forces 48 kHz, so the addon resamples to the
  // requested rate AFTER enhancement (see synthesize()) — pass 0 here.
  {
    const bool enhancerActive = !cfg.enhancerGgufPath.empty();
    opts.output_sample_rate =
        enhancerActive ? 0 : cfg.outputSampleRate.value_or(0);
  }

  opts.backend = cfg.backend;
  opts.backends_dir = resolveBackendsDir(cfg.backendsDir).string();
  opts.opencl_cache_dir = cfg.openclCacheDir;
  opts.coreml = cfg.coreml;

  detail::applyVulkanPipelineCache(opts, cfg);
  return opts;
}

void validateStreamingOptions(const SupertonicConfig& cfg) {
  const std::pair<const char*, const std::optional<int>*> fields[] = {
      {"streamChunkTokens", &cfg.streamChunkTokens},
      {"streamFirstChunkTokens", &cfg.streamFirstChunkTokens},
      {"streamChunkTolerancePct", &cfg.streamChunkTolerancePct},
      {"streamMinChunkTokens", &cfg.streamMinChunkTokens},
  };
  for (const auto& [name, value] : fields) {
    if (value->has_value() && **value < 0) {
      throw StatusError(
          general_error::InvalidArgument, std::string(name) + " must be >= 0");
    }
  }
  // tts-cpp exposes one-shot enhance() / denoise() only, and the Supertonic
  // engine does not report its native rate before synthesis, so the addon has
  // no seam-free streaming stage for either at this point. Reject the combo
  // rather than silently skip post-processing on streamed chunks.
  if (cfg.streamChunkTokens.value_or(0) > 0 &&
      (!cfg.enhancerGgufPath.empty() || !cfg.denoiserGgufPath.empty())) {
    throw StatusError(
        general_error::InvalidArgument,
        "SupertonicModel: the LavaSR enhancer/denoiser are not supported with "
        "native chunk streaming (streamChunkTokens > 0). Use batch synthesis "
        "or sentence-level streaming for enhanced or denoised output.");
  }
}

} // namespace

tts_cpp::supertonic::EngineOptions
detail::engineOptionsForTests(const SupertonicConfig& cfg) {
  return toEngineOptions(cfg);
}

SupertonicModel::SupertonicModel(SupertonicConfig config)
    : cfg_(std::move(config)) {
  validateConfig(cfg_);
  // See ChatterboxModel ctor: load() is deferred to
  // waitForLoadInitialization() so the GGUF parse runs off the JS event
  // loop via JsAsyncTask::run-driven addon.activate().
}

SupertonicModel::~SupertonicModel() noexcept = default;

void SupertonicModel::validateConfig(const SupertonicConfig& cfg) {
  if (cfg.modelGgufPath.empty()) {
    throw StatusError(general_error::InvalidArgument,
                      "supertonicModelPath is required");
  }
  if (!std::filesystem::exists(cfg.modelGgufPath)) {
    throw createTTSError(TTSErrorCode::ModelFileNotFound,
                         "supertonic model not found: " + cfg.modelGgufPath);
  }
  requireSupertonicWebGpuSupport(cfg.backend, cfg.modelGgufPath);
  if (cfg.steps.has_value() && *cfg.steps < 0) {
    throw StatusError(general_error::InvalidArgument,
                      "steps must be >= 0");
  }
  if (cfg.speed.has_value() && *cfg.speed < 0.0f) {
    throw StatusError(general_error::InvalidArgument,
                      "speed must be >= 0");
  }
  if (!cfg.noiseNpyPath.empty() &&
      !std::filesystem::exists(cfg.noiseNpyPath)) {
    throw createTTSError(TTSErrorCode::ModelFileNotFound,
                         "noise npy not found: " + cfg.noiseNpyPath);
  }
  if (!cfg.voiceJsonPath.empty() &&
      !std::filesystem::exists(cfg.voiceJsonPath)) {
    throw createTTSError(
        TTSErrorCode::ModelFileNotFound,
        "supertonic voice JSON not found: " + cfg.voiceJsonPath);
  }
  if (cfg.vulkanDevice.has_value() && *cfg.vulkanDevice < -1) {
    throw StatusError(
        general_error::InvalidArgument,
        "vulkanDevice must be >= -1 (-1 = auto-pick, 0 = first adapter)");
  }
  validateStreamingOptions(cfg);
  if (!cfg.enhancerGgufPath.empty() &&
      !std::filesystem::exists(cfg.enhancerGgufPath)) {
    throw createTTSError(
        TTSErrorCode::ModelFileNotFound,
        "lavasr enhancer GGUF not found: " + cfg.enhancerGgufPath);
  }
  if (!cfg.denoiserGgufPath.empty() &&
      !std::filesystem::exists(cfg.denoiserGgufPath)) {
    throw createTTSError(
        TTSErrorCode::ModelFileNotFound,
        "lavasr denoiser GGUF not found: " + cfg.denoiserGgufPath);
  }
  // Defense-in-depth: the JS binding runs the same useGPU/nGpuLayers conflict
  // check before this method is reached, so direct C++ callers are the only
  // ones who can actually trip this branch. Mirror the Chatterbox suffix
  // verbatim so users see an identical hint regardless of which engine they
  // instantiated. `layers != 0` matches llama.cpp's "-1 = offload all"
  // sentinel convention.
  if (cfg.useGpu.has_value() && cfg.nGpuLayers.has_value()) {
    const bool wantsGpuFlag   = *cfg.useGpu;
    const int  layers         = *cfg.nGpuLayers;
    const bool layersWantGpu  = layers != 0;
    if (wantsGpuFlag != layersWantGpu) {
      throw StatusError(
          general_error::InvalidArgument,
          std::string("SupertonicModel: useGPU=") +
              (wantsGpuFlag ? "true" : "false") +
              " conflicts with nGpuLayers=" + std::to_string(layers) +
              ". Either drop one of the two, or make them agree "
              "(useGPU:true + nGpuLayers!=0, or useGPU:false + nGpuLayers=0).");
    }
  }
  // GPU execution is honored for Supertonic on GPU-capable hosts (Metal on
  // Apple, Vulkan/CUDA on desktop, Vulkan/OpenCL on Android). tts-cpp applies
  // its per-vendor allowlist (Adreno/Xclipse/Mali) and falls back to CPU on
  // GPUs it can't drive; the cross-field conflict check above is the only hard
  // rejection here.
}

void SupertonicModel::load() {
  std::lock_guard lk(engineMu_);
  loadLocked();
}

void SupertonicModel::unload() {
  std::lock_guard lk(engineMu_);
  unloadLocked();
}

void SupertonicModel::reload() {
  std::lock_guard lk(engineMu_);
  unloadLocked();
  loadLocked();
}

void SupertonicModel::loadLocked() {
  if (engine_) return;

  try {
    engine_ = std::make_shared<tts_cpp::supertonic::Engine>(toEngineOptions(cfg_));
  } catch (const std::exception& e) {
    engine_.reset();
    throw createTTSError(
        TTSErrorCode::InitializationFailed,
        std::string("SupertonicModel::load: ") + e.what());
  }

  backendName_   = engine_->backend_name();
  backendDevice_ = backendDeviceCode(engine_->backend_device());
  backendId_     = backendIdFromName(backendName_);
  gpuUnsupported_ = engine_->gpu_unsupported();

  try {
    LoadedEnhancer loaded = loadEnhancer(
        cfg_.enhancerGgufPath,
        backendDevice_ == kBackendDeviceGpu,
        "SupertonicModel::load: lavasr enhancer: ",
        cfg_.vulkanDevice.value_or(0),
        cfg_.enhancerCoreml);
    enhancer_ = std::move(loaded.enhancer);
    enhancerBackendDevice_ = loaded.backendDevice;
    enhancerBackendId_ = loaded.backendId;

    LoadedDenoiser denoiser = loadDenoiser(
        cfg_.denoiserGgufPath,
        backendDevice_ == kBackendDeviceGpu,
        "SupertonicModel::load: lavasr denoiser: ",
        cfg_.denoiserCoreml);
    denoiser_ = std::move(denoiser.denoiser);
    denoiserBackendDevice_ = denoiser.backendDevice;
    denoiserBackendId_ = denoiser.backendId;
  } catch (...) {
    unloadLocked();
    throw;
  }
}

void SupertonicModel::unloadLocked() {
  engine_.reset();
  vocoderBackend_ = "ggml";
  coremlPending_ = false;
  enhancer_.reset();
  denoiser_.reset();
  enhancerBackendDevice_ = kBackendDeviceNone;
  enhancerBackendId_ = kBackendIdNone;
  denoiserBackendDevice_ = -1;
  denoiserBackendId_ = -1;
}

void SupertonicModel::cancel() const {
  cancelRequested_.store(true, std::memory_order_relaxed);
  std::shared_ptr<tts_cpp::supertonic::Engine> e;
  {
    std::lock_guard lk(engineMu_);
    e = engine_;
  }
  if (e) e->cancel();
}

SupertonicModel::SynthesizeResult SupertonicModel::synthesize(
    const std::string& text, const ChunkCallback& chunkCallback) {
  std::shared_ptr<tts_cpp::supertonic::Engine> engine;
  std::shared_ptr<tts_cpp::lavasr::Enhancer> enhancer;
  std::shared_ptr<tts_cpp::lavasr::Denoiser> denoiser;
  {
    std::lock_guard lk(engineMu_);
    engine = engine_;
    enhancer = enhancer_;
    denoiser = denoiser_;
  }
  if (!engine) {
    throw createTTSError(TTSErrorCode::InitializationFailed,
                         "SupertonicModel::synthesize: engine not loaded");
  }
  if (cancelRequested_.load(std::memory_order_relaxed)) {
    throw createTTSError(TTSErrorCode::SynthesisFailed,
                         "synthesis cancelled before it started");
  }

  textLength_ = text.size();

  // Pin the streaming decision to the engine we actually call, as
  // ChatterboxModel does, so a concurrent reload() cannot flip it mid-call.
  const bool streaming = static_cast<bool>(chunkCallback) &&
                         engine->options().stream_chunk_tokens > 0;

  const auto t0 = std::chrono::steady_clock::now();
  tts_cpp::supertonic::SynthesisResult result;
  try {
    if (streaming) {
      // The engine calls this on this thread, once per chunk, at the emitted
      // rate; the returned result still holds the full PCM. The sink is
      // captured by copy so the lambda does not depend on that timing.
      result = engine->synthesize(
          text,
          [sink = chunkCallback](
              const float* pcm,
              std::size_t samples,
              int chunkIndex,
              bool isLast) {
            sink(pcmFloatToInt16(pcm, samples), chunkIndex, isLast);
          });
    } else {
      result = engine->synthesize(text);
    }
  } catch (const std::exception& e) {
    throw createTTSError(TTSErrorCode::SynthesisFailed,
                         std::string("supertonic.synthesize: ") + e.what());
  }

  // LavaSR neural denoiser (opt-in). Runs BEFORE the enhancer and preserves the
  // sample rate (cleans the signal, no rate change). The UL-UNAS forward is
  // implemented in qvac-fabric-speech.cpp PR #78; this runs whenever a
  // denoiser was loaded (i.e. the pinned tts-cpp includes #78). Streaming with
  // either LavaSR stage is rejected in validateConfig.
  if (denoiser && !streaming) {
    try {
      result.pcm = denoiser->denoise(result.pcm, result.sample_rate);
    } catch (const std::exception& e) {
      throw createTTSError(
          TTSErrorCode::SynthesisFailed,
          std::string("supertonic.lavasr-denoiser: ") + e.what());
    }
  }

  // LavaSR neural bandwidth extension (opt-in). Runs on the full utterance
  // (batch path) and upsamples to 48 kHz; timed as part of synthesis so the
  // reported RTF reflects the enhanced output.
  if (enhancer && !streaming) {
    try {
      result.pcm = enhancer->enhance(result.pcm, result.sample_rate);
      result.sample_rate = enhancer->output_sample_rate();
    } catch (const std::exception& e) {
      throw createTTSError(
          TTSErrorCode::SynthesisFailed,
          std::string("supertonic.lavasr: ") + e.what());
    }
    // Honor outputSampleRate after enhancement (the enhancer emits 48 kHz; the
    // engine's output_sample_rate was bypassed while enhancing).
    if (cfg_.outputSampleRate.has_value() && *cfg_.outputSampleRate > 0 &&
        *cfg_.outputSampleRate != result.sample_rate) {
      result.pcm = OutputResampler::resample(
          result.pcm, result.sample_rate, *cfg_.outputSampleRate);
      result.sample_rate = *cfg_.outputSampleRate;
    }
  }

  const auto t1 = std::chrono::steady_clock::now();

  vocoderBackend_ = result.vocoder_synthesis_backend;
  coremlPending_ = result.coreml_pending;
  sampleRate_ = result.sample_rate;
  totalSamples_ = static_cast<int64_t>(result.pcm.size());
  audioDurationMs_ = result.duration_s > 0.0f
      ? result.duration_s * 1000.0
      : (sampleRate_ > 0 ? (static_cast<double>(totalSamples_) * 1000.0 /
                            static_cast<double>(sampleRate_))
                         : 0.0);
  totalTime_ = std::chrono::duration<double>(t1 - t0).count();
  realTimeFactor_ = audioDurationMs_ > 0.0
      ? (totalTime_ * 1000.0) / audioDurationMs_
      : 0.0;
  tokensPerSecond_ = totalTime_ > 0.0
      ? static_cast<double>(textLength_) / totalTime_
      : 0.0;

  if (streaming) {
    return {Output{}, true}; // chunks already emitted via chunkCallback
  }
  return {pcmFloatToInt16(result.pcm.data(), result.pcm.size()), false};
}

std::any SupertonicModel::process(const std::any& input) {
  const auto* anyInput = std::any_cast<AnyInput>(&input);
  if (!anyInput) {
    throw StatusError(general_error::InvalidArgument,
                      "SupertonicModel::process: input must be AnyInput");
  }

  bool expected = false;
  if (!jobInProgress_.compare_exchange_strong(expected, true,
                                              std::memory_order_acq_rel)) {
    throw StatusError(general_error::InternalError,
                      "SupertonicModel::process: job already in progress");
  }
  struct InProgressGuard {
    std::atomic_bool& flag;
    ~InProgressGuard() { flag.store(false, std::memory_order_release); }
  } guard{jobInProgress_};

  cancelRequested_.store(false, std::memory_order_relaxed);
  if (anyInput->warmUp) {
    std::shared_ptr<tts_cpp::supertonic::Engine> engine;
    {
      std::lock_guard lock(engineMu_);
      engine = engine_;
    }
    if (!engine)
      throw StatusError(
          general_error::InvalidArgument,
          "Supertonic must be loaded before warmUp");
    engine->warm_up(anyInput->text);
    return std::any{};
  }
  SynthesizeResult out = synthesize(anyInput->text, anyInput->chunkCallback);
  // Streaming already published its chunks via chunkCallback -> OutputQueue;
  // returning the concatenated PCM would duplicate them as a final
  // outputArray event (matches ChatterboxModel::process).
  if (out.wasStreaming)
    return std::any{};
  return std::any(std::move(out.pcm));
}

std::optional<std::string> SupertonicModel::coremlStatusJson() const {
  return coremlStatusOf(lockedEngine(engineMu_, engine_));
}

std::optional<std::string> SupertonicModel::coremlPrewarmJson(
    tts_cpp::CoremlOptions::Prewarm scope, bool wait) {
  return coremlPrewarmOf(
      prewarmGate(), lockedEngine(engineMu_, engine_), scope, wait);
}

qvac_lib_inference_addon_cpp::RuntimeStats SupertonicModel::runtimeStats() const {
  qvac_lib_inference_addon_cpp::RuntimeStats stats;
  stats.emplace_back("totalTime", totalTime_);
  stats.emplace_back("tokensPerSecond", tokensPerSecond_);
  stats.emplace_back("realTimeFactor", realTimeFactor_);
  stats.emplace_back("audioDurationMs", audioDurationMs_);
  stats.emplace_back("totalSamples", totalSamples_);
  stats.emplace_back("backendDevice", static_cast<int64_t>(backendDevice_));
  stats.emplace_back("backendId",     static_cast<int64_t>(backendId_));
  stats.emplace_back("gpuUnsupported", static_cast<int64_t>(gpuUnsupported_));
  stats.emplace_back("vocoderBackend", vocoderBackend_);
  stats.emplace_back("coremlPending", static_cast<int64_t>(coremlPending_));
  stats.emplace_back(
      "enhancerBackendDevice", static_cast<int64_t>(enhancerBackendDevice_));
  stats.emplace_back(
      "enhancerBackendId", static_cast<int64_t>(enhancerBackendId_));
  stats.emplace_back(
      "denoiserBackendDevice", static_cast<int64_t>(denoiserBackendDevice_));
  stats.emplace_back(
      "denoiserBackendId", static_cast<int64_t>(denoiserBackendId_));
  return stats;
}

}
