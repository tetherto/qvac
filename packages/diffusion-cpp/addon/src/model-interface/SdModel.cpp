#include "SdModel.hpp"

#ifdef __APPLE__
#include <TargetConditionals.h>
#if TARGET_OS_IOS
#include <mach/mach.h>
#include <os/proc.h>
#endif
#endif

#include <algorithm>
#include <array>
#include <chrono>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

#include <ggml-backend.h>
#include <inference-addon-cpp/Errors.hpp>
#include <picojson/picojson.h>

#include "utils/AviWriter.hpp"
#include "utils/BackendLoader.hpp"
#include "utils/BackendSelection.hpp"
#include "utils/ImageCodec.hpp"
#include "utils/ImageUtils.hpp"
#include "utils/LoggingMacros.hpp"
#include "utils/ReferenceImages.hpp"
#include "utils/SdErrors.hpp"
#include "utils/SdVideoFrames.hpp"
#include "utils/VideoModelCapabilities.hpp"
#include "utils/VideoProgress.hpp"

using namespace qvac_lib_inference_addon_cpp;
using namespace qvac_errors;
namespace sd_errors = qvac_lib_inference_addon_sd::errors;

// ---------------------------------------------------------------------------
// Thread-local progress context -- sd progress callbacks are process-global,
// so we park the current job pointer in TLS to route progress back.
// ---------------------------------------------------------------------------
namespace {

// Device Farm validation only. The ledger peak covers the entire process,
// so capture the pre-load high-water mark as well as the current footprint.
#if defined(__APPLE__) && TARGET_OS_IOS
void logFitMemory(const char* phase) {
  task_vm_info_data_t vm{};
  mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
  if (task_info(mach_task_self(), TASK_VM_INFO,
                reinterpret_cast<task_info_t>(&vm), &count) != KERN_SUCCESS ||
      count < TASK_VM_INFO_REV3_COUNT)
    throw std::runtime_error("iOS task footprint unavailable");
  std::ostringstream out;
  out << "QVAC-29706 " << phase << " footprint=" << vm.phys_footprint
      << " processPeak=" << vm.ledger_phys_footprint_peak
      << " available=" << os_proc_available_memory();
  QLOG(logger::Priority::INFO, out.str());
}
#endif

struct ProgressCtx {
  const SdModel::GenerationJob* job = nullptr;
  std::chrono::steady_clock::time_point startTime;

  // Phase-boundary capture for conditioner / denoise / vae timing.
  //
  // The pinned engine's progress emitters are: the sampler (one sequence per
  // image batch item / video expert, total = its step count) and sd_tiling
  // (VAE encode/decode tile passes, total = tile count, only when vae_tiling
  // is enabled). Text encoders do NOT tick. With eager_load = true (set at ctx
  // creation) the model loader ticks during load(), not inside generate_*().
  // eager_load is false on mobile and for any disk-backed params_backend, and
  // in those cases loader ticks DO land inside generate_*() -- for a
  // disk-backed module on every job, not just the first, because the engine
  // releases those weights at each phase boundary and re-reads them from the
  // model file on the next use. Ticks are attributed to the denoise window by
  // their reported total:
  //   - exact mode (denoiseTotals non-empty): a tick is denoise iff its total
  //     is one of the known sampler step counts (image: steps; video: the
  //     explicit high/low expert totals).
  //   - bounded mode (denoiseTotals empty, denoiseTotalBound > 0): a tick is
  //     denoise iff 0 < total <= bound, capped at maxDenoiseSequences
  //     sequence starts (video MoE with the moe_boundary sentinel, where the
  //     per-expert step split is engine-derived and unknown here).
  // ESRGAN upscaling runs after generate_*() returns and never ticks here.
  // Both modes additionally gate on sequence starts: a sequence opens only
  // on a step==0 tick while fewer than maxDenoiseSequences starts have been
  // accepted, and closes on its step==total tick — so a later phase whose
  // total collides with a sampler total is not counted once the expected
  // sampler sequences are done. A repeated start for the SAME total while
  // that sequence is still open is treated as idempotent: second-order
  // samplers (heun, dpm2, ...) call the denoise model twice at i==0 and the
  // engine emits the (0, total) start tick for both, which must claim one
  // slot, not two. KNOWN LIMIT: a pre-sampler VAE-ENCODE tiling pass (init
  // image + vae_tiling) whose tile count equals a sampler total would claim
  // a slot ahead of the sampler; phase stats then mis-attribute and the
  // denoiseTicks==0 warning at job end is the tell.
  std::vector<int> denoiseTotals; // exact sampler totals to match
  int denoiseTotalBound = 0;      // bounded-mode fallback (0 = off)
  int maxDenoiseSequences = 1;    // cap on accepted sequence starts
  int openDenoiseSequences = 0;   // accepted starts not yet completed
  int openSequenceTotal = -1;     // total of the open sequence (-1 = none)
  std::chrono::steady_clock::time_point denoiseFirstTime;
  std::chrono::steady_clock::time_point denoiseLastTime;
  int denoiseSequences = 0;
  int denoiseTicks = 0;
  int denoiseSteps = 0;  // sum of sampler "total" values across sequences
  int observedTicks = 0; // total progress ticks seen this job (all phases)
};

thread_local ProgressCtx g_progressCtx;
// Thread-local model pointer for abort callback routing -- same pattern as
// g_progressCtx for progress.  Avoids relying on the process-global
// sd_abort_cb_data when multiple SdModel instances could coexist.
thread_local const SdModel* g_abortModel = nullptr;

std::string preferredBackendToString(enum sd_backend_preference_t pref) {
  switch (pref) {
  case SD_BACKEND_PREF_CPU:
    return "cpu";
  case SD_BACKEND_PREF_GPU:
    return "gpu";
  case SD_BACKEND_PREF_OPENCL:
    return "opencl";
  default:
    return "unknown";
  }
}

void sdProgressCallback(int step, int steps, float /*time*/, void* /*data*/) {
  // Record phase boundaries even if no progress consumer is attached, so
  // conditioner/denoise/vae timings remain available for runtimeStats().
  const auto now = std::chrono::steady_clock::now();
  auto& ctx = g_progressCtx;
  ++ctx.observedTicks;

  // Attribute the tick to the denoise window (see the ProgressCtx comment).
  // Three gates: the total must look like a sampler total (exact match, or
  // within the bounded-mode bound); a sequence may only open on a step==0
  // start while fewer than maxDenoiseSequences starts have been accepted;
  // and non-start ticks count only while an accepted sequence is still open
  // (a step==total tick completes it). Together these keep a later encoder /
  // VAE sequence whose total collides with a sampler total from opening —
  // or extending — the denoise window once the expected sampler sequences
  // have started and completed.
  bool totalMatches = false;
  if (!ctx.denoiseTotals.empty()) {
    totalMatches =
        std::find(ctx.denoiseTotals.begin(), ctx.denoiseTotals.end(), steps) !=
        ctx.denoiseTotals.end();
  } else if (ctx.denoiseTotalBound > 0) {
    totalMatches = steps > 0 && steps <= ctx.denoiseTotalBound;
  }
  bool isDenoise = false;
  bool isNewSequence = false;
  if (totalMatches) {
    if (step == 0) {
      if (ctx.openDenoiseSequences > 0 && steps == ctx.openSequenceTotal) {
        // Second-order samplers emit the (0, total) start tick twice for one
        // invocation (the engine fires it on step == 1 and step == -1);
        // a repeated start for the open sequence is the same sequence.
        isDenoise = true;
      } else if (ctx.denoiseSequences < ctx.maxDenoiseSequences) {
        ++ctx.openDenoiseSequences;
        ctx.openSequenceTotal = steps;
        isDenoise = true;
        isNewSequence = true;
      }
    } else if (ctx.openDenoiseSequences > 0) {
      isDenoise = true;
      if (step == steps) {
        --ctx.openDenoiseSequences; // completed: later same-total sequences
                                    // must not reopen the denoise window
        if (ctx.openDenoiseSequences == 0)
          ctx.openSequenceTotal = -1;
      }
    }
  }
  if (isDenoise) {
    if (ctx.denoiseTicks == 0)
      ctx.denoiseFirstTime = now;
    if (isNewSequence) {
      ++ctx.denoiseSequences;
      ctx.denoiseSteps += steps;
    }
    ctx.denoiseLastTime = now;
    ++ctx.denoiseTicks;
  }

  if (!ctx.job || !ctx.job->progressCallback)
    return;

  const auto elapsed =
      std::chrono::duration_cast<std::chrono::milliseconds>(now - ctx.startTime)
          .count();

  std::ostringstream oss;
  oss << R"({"step":)" << step << R"(,"total":)" << steps << R"(,"elapsed_ms":)"
      << elapsed << "}";

  ctx.job->progressCallback(oss.str());
}

// Phase timings derived from the leading denoise progress sequences. A
// generate_*() call runs [conditioning] -> [N denoise steps] -> [VAE decode].
// Image batches have one consecutive denoise sequence per output; video has
// one sequence for the full video latent. Each sequence emits a step==0 start
// tick followed by one tick per step (see ProgressCtx). Using the combined
// first/last denoise boundaries:
//   conditionerMs = denoiseFirst - t0   (encode + setup before sampling)
//   denoiseMs     = denoiseLast  - denoiseFirst (all batch sampler calls)
//   vaeMs         = tGen - denoiseLast   (decode, incl. any VAE tiling, before
//                                         generate_*() returns)
// Because vaeMs is bounded by tGen (captured the instant generate_*() returns),
// ESRGAN upscaler tiling -- which fires later -- can't leak into it, and
// VAE-tiling ticks are excluded from denoiseMs because they belong to a later
// progress sequence than the one we capture.
struct PhaseStats {
  double conditionerMs = 0.0;
  double denoiseMs = 0.0;
  double vaeMs = 0.0;
  double stepsPerSecond = 0.0;
};

PhaseStats computePhaseStats(
    std::chrono::steady_clock::time_point t0,
    std::chrono::steady_clock::time_point tGen) {
  PhaseStats ps;
  const auto toMs = [](auto d) {
    return std::chrono::duration<double, std::milli>(d).count();
  };
  const auto& ctx = g_progressCtx;
  if (ctx.denoiseTicks > ctx.denoiseSequences) {
    const double denoiseMs = toMs(ctx.denoiseLastTime - ctx.denoiseFirstTime);
    // Each sampler sequence has a leading step==0 tick, so subtract its count
    // to derive the observed step intervals. Prefer the reported totals.
    const int steps = ctx.denoiseSteps > 0
                          ? ctx.denoiseSteps
                          : ctx.denoiseTicks - ctx.denoiseSequences;
    ps.conditionerMs = toMs(ctx.denoiseFirstTime - t0);
    ps.denoiseMs = denoiseMs;
    ps.vaeMs = toMs(tGen - ctx.denoiseLastTime);
    ps.stepsPerSecond = denoiseMs > 0.0 ? steps * 1000.0 / denoiseMs : 0.0;
  } else if (ctx.denoiseTicks > 0) {
    // One tick per denoise sequence (e.g. a 1-step distilled / LTX sampler)
    // gives no interval to measure, so denoise/rate stay 0.
    ps.conditionerMs = toMs(ctx.denoiseFirstTime - t0);
    ps.vaeMs = toMs(tGen - ctx.denoiseLastTime);
  } else if (ctx.observedTicks > 0) {
    // Progress arrived but nothing matched the expected sampler totals —
    // either the matcher is wrong for this engine/job shape or another
    // phase's sequence consumed the start cap. Say so instead of silently
    // reporting zeroed phase stats.
    QLOG_IF(
        qvac_lib_inference_addon_cpp::logger::Priority::WARNING,
        "no progress tick matched the sampler totals (" +
            std::to_string(ctx.observedTicks) +
            " ticks observed); phase timings unavailable for this job");
  }
  if (ps.conditionerMs < 0.0)
    ps.conditionerMs = 0.0; // clamp tiny negative jitter
  if (ps.vaeMs < 0.0)
    ps.vaeMs = 0.0; // clamp tiny negative jitter
  return ps;
}

// Abort callback -- wired into sd_set_abort_callback() so that
// generate_image() can be interrupted mid-denoising.
// Reads from thread-local g_abortModel (not the global sd_abort_cb_data)
// to avoid concurrency issues when multiple SdModel instances coexist.
bool sdAbortCallback(void* /*data*/) {
  return g_abortModel && g_abortModel->isCancelRequested();
}

// RAII wrapper for the sd_image_t* array returned by generate_image().
// The engine owns the array and every pixel buffer in it; the matching
// deallocator is free_sd_images(), called once on destruction — even if an
// exception is thrown mid-iteration (e.g. in PNG encoding or
// outputCallback). No engine allocation is ever passed to the addon's
// free() (allocator/CRT boundaries differ on Windows prebuilds and mixing
// them corrupts the heap), so the whole batch stays resident until the
// wrapper goes out of scope.
class SdImageBatch {
public:
  SdImageBatch(sd_image_t* data, int count) : data_(data), count_(count) {}
  ~SdImageBatch() { free_sd_images(data_, count_); }

  SdImageBatch(const SdImageBatch&) = delete;
  SdImageBatch& operator=(const SdImageBatch&) = delete;
  SdImageBatch(SdImageBatch&&) = delete;
  SdImageBatch& operator=(SdImageBatch&&) = delete;

  [[nodiscard]] int count() const { return count_; }
  [[nodiscard]] const sd_image_t& operator[](int i) const {
    if (!data_)
      throw std::runtime_error("SdImageBatch: null data");
    return data_[i];
  }

private:
  sd_image_t* const data_;
  const int count_;
};

struct PreparedLoras {
  std::vector<std::string> paths;
  std::vector<sd_lora_t> items;
};

// Mirrors the pinned fork's CLI flow in examples/common/common.hpp:
// build owned path storage first, then build sd_lora_t entries that point
// at that stable storage for the lifetime of generate_image().
PreparedLoras
prepareLoras(const std::string& loraPath, float multiplier = 1.0f) {
  PreparedLoras prepared;
  if (loraPath.empty()) {
    return prepared;
  }

  prepared.paths.push_back(loraPath);

  sd_lora_t item{};
  item.is_high_noise = false;
  item.multiplier = multiplier;
  item.path = prepared.paths.back().c_str();
  prepared.items.push_back(item);

  return prepared;
}

// The PCI bus ID when the backend reports one, so the same GPU matches across
// addons built on different backends; the device name otherwise. Unified marks
// memory the host owns: the CPU, an integrated GPU, the Metal device on Apple
// silicon, Android's OpenCL GPU, and a device the backend reports with host
// memory figures because it has none of its own. An Intel Mac's discrete GPU
// keeps its own memory under Metal.
SdModel::FitDevice fitDevice(const sd_fit_device_t& entry) {
  SdModel::FitDevice row{
      entry.name,
      entry.name,
      entry.host || entry.shares_host_memory,
      entry.used_bytes,
      entry.free_bytes,
      entry.total_bytes};
  ggml_backend_dev_t device =
      entry.host ? ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_CPU)
                 : ggml_backend_dev_by_name(entry.name);
  if (device == nullptr) {
    return row;
  }
  ggml_backend_dev_props props{};
  ggml_backend_dev_get_props(device, &props);
  if (props.device_id != nullptr) {
    row.id = props.device_id;
  }
  ggml_backend_reg_t reg = ggml_backend_dev_backend_reg(device);
  const char* regName = reg != nullptr ? ggml_backend_reg_name(reg) : nullptr;
  row.unified = row.unified || props.type == GGML_BACKEND_DEVICE_TYPE_IGPU ||
                props.type == GGML_BACKEND_DEVICE_TYPE_CPU;
#if defined(__APPLE__) && (defined(__arm64__) || defined(__aarch64__))
  row.unified =
      row.unified || (regName != nullptr && std::strcmp(regName, "MTL") == 0);
#endif
#if defined(__ANDROID__)
  row.unified = row.unified ||
                (regName != nullptr && std::strcmp(regName, "OpenCL") == 0);
#endif
  return row;
}

} // namespace

// ---------------------------------------------------------------------------
// Constructor -- stores config, allocates nothing
// ---------------------------------------------------------------------------

SdModel::SdModel(qvac_lib_inference_addon_sd::SdCtxConfig config)
    : config_(std::move(config)), sdCtx_(nullptr, &free_sd_ctx),
      upscaler_(qvac_lib_inference_addon_sd::makeUpscalerConfig(config_)) {

  sd_set_log_callback(qvac_lib_inference_addon_sd::sdLogCallback, nullptr);
}

// ---------------------------------------------------------------------------
// Destructor -- releases the sd_ctx and all associated GPU/CPU memory
// ---------------------------------------------------------------------------

SdModel::~SdModel() = default;

// ---------------------------------------------------------------------------
// fillCtxParams() -- maps SdCtxConfig -> sd_ctx_params_t, shared by load()
// and assessFit()
// ---------------------------------------------------------------------------

void SdModel::fillCtxParams(CtxParams& out, bool allowMetadataOnly) const {
  sd_ctx_params_t& params = out.params;
  sd_ctx_params_init(&params);

  // -- Model paths ------------------------------------------------------------
  // For FLUX.2 [klein] the GGUF contains only diffusion weights with no SD
  // version metadata KV pairs, so we must use diffusion_model_path.
  // Classic all-in-one SD1.x / SDXL checkpoints use model_path.
  auto optPath = [](const std::string& s) -> const char* {
    return s.empty() ? nullptr : s.c_str();
  };
  params.model_path = optPath(config_.modelPath);
  params.diffusion_model_path = optPath(config_.diffusionModelPath);
  params.high_noise_diffusion_model_path =
      optPath(config_.highNoiseDiffusionModelPath);
  params.uncond_diffusion_model_path =
      optPath(config_.uncondDiffusionModelPath);
  params.clip_l_path = optPath(config_.clipLPath);
  params.clip_g_path = optPath(config_.clipGPath);
  params.t5xxl_path = optPath(config_.t5XxlPath);
  params.llm_path = optPath(config_.llmPath);
  params.llm_vision_path = optPath(config_.llmVisionPath);
  params.tokenizer = optPath(config_.tokenizerPath);
  params.vae_path = optPath(config_.vaePath);
  params.clip_vision_path = optPath(config_.clipVisionPath);
  params.taesd_path = optPath(config_.taesdPath);
  params.coreml_unet_path = optPath(config_.coremlUnetPath);
  params.coreml_diffusion_path = optPath(config_.coremlDiffusionPath);
  params.coreml_te_path = optPath(config_.coremlTextEncoderPath);
  params.coreml_tae_decoder_path = optPath(config_.coremlTaeDecoderPath);
  // LTX-2 (LTXAV) extras. Null for every non-LTX model.
  params.audio_vae_path = optPath(config_.audioVaePath);
  params.embeddings_connectors_path = optPath(config_.embeddingsConnectorsPath);

  // -- Compute ----------------------------------------------------------------
  params.n_threads = config_.nThreads;
  params.flash_attn = config_.flashAttn;
  params.diffusion_flash_attn = config_.diffusionFlashAttn;
  // The engine defaults to lazy weight loading (eager_load = false), which
  // moves per-module weight loads inside generate_*(). On desktop, load
  // eagerly so the cost lands in modelLoadMs and generation progress excludes
  // loader ticks. Disk-backed parameters are the exception: eager loading
  // defeats their on-demand residency and can exhaust the runtime backend.
  //
  // Mobile stays lazy: eager loading front-loads every module's full weight
  // prep into load(), which pushed the Device Farm API-behavior and
  // model-loading suites past their 20-minute timeouts on a Pixel 9 (those
  // suites never generate, so under lazy loading they never pay weight
  // prep). Loader ticks inside generate_*() are still excluded from the
  // denoise stats by the total matcher — tensor counts do not collide with
  // step totals in practice — at the cost of first-job conditionerMs skew.
#if defined(__ANDROID__) || (defined(TARGET_OS_IPHONE) && TARGET_OS_IPHONE)
  params.eager_load = false;
#else
  params.eager_load = !qvac_lib_inference_addon_sd::paramsBackendSpecUsesDisk(
      config_.paramsBackendSpec);
#endif

  // Load DL GPU backend modules before probing devices / creating the SD
  // context. In GGML_BACKEND_DL mode, device enumeration is empty until these
  // backend modules are loaded.
  qvac_lib_inference_addon_sd::loadBackendModulesOnce(config_.backendsDir);

  // -- Memory management -----------------------------------------------------
  params.enable_mmap = config_.mmap;
  params.vae_auto_cpu_fallback = config_.vaeAutoCpuFallback;
  params.vae_auto_cpu_fallback_memory_ratio =
      config_.vaeAutoCpuFallbackMemoryRatio;

  params.max_vram =
      config_.maxVramSpec.empty() ? nullptr : config_.maxVramSpec.c_str();
  // Forward stream_layers exactly as configured. The engine consumes it twice:
  // once for layer residency, which does require an active graph-cut budget,
  // and once as a memory-pressure hint for the LoRA apply decision, which does
  // not. Rewriting it to false here suppressed the second use as well, which on
  // an all-CPU diffusion path flipped apply_lora_immediately from false to true
  // and reintroduced the full-model LoRA merge buffers the engine avoids on
  // constrained setups. The engine already disables streaming on its own when
  // its prerequisites are unmet, so the addon reports and does not decide.
  params.stream_layers = config_.streamLayers;
  if (config_.streamLayers &&
      !qvac_lib_inference_addon_sd::maxVramSpecHasNonZeroBudget(
          config_.maxVramSpec)) {
    // ERROR rather than WARNING purely for visibility: g_verbosityLevel starts
    // at ERROR and callers rarely set "verbosity", so a WARNING here would be
    // invisible on exactly the default configuration that triggers it. Do not
    // "correct" this to WARNING without also raising the default verbosity.
    QLOG_IF(
        qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
        "stream_layers needs a non-zero max_vram to enable graph cutting; "
        "layer streaming will not run for this configuration");
  }
  if (!config_.maxVramSpec.empty()) {
    QLOG_IF(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        "Effective stable-diffusion max_vram '" + config_.maxVramSpec + "'");
  }

  std::string& paramsBackend = out.paramsBackend;
  paramsBackend = qvac_lib_inference_addon_sd::effectiveParamsBackendSpec(
      config_.paramsBackendSpec, config_.offloadToCpu);
  if (config_.offloadToCpu &&
      qvac_lib_inference_addon_sd::paramsBackendSpecOverridesCpuDefault(
          config_.paramsBackendSpec)) {
    // The engine applies bare entries and *, all, or default assignments as the
    // spec-wide default. Only report when the final default is not CPU, so an
    // equivalent CPU default does not produce a false error.
    QLOG_IF(
        qvac_lib_inference_addon_cpp::logger::Priority::ERROR,
        "params_backend '" + config_.paramsBackendSpec +
            "' replaces the offload_to_cpu default; use a module-specific "
            "assignment to keep CPU offload for the remaining modules");
  }
  if (!paramsBackend.empty()) {
    QLOG_IF(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        "Effective stable-diffusion params backend '" + paramsBackend + "'");
  }
  params.params_backend =
      paramsBackend.empty() ? nullptr : paramsBackend.c_str();

  // August always loads the VAE capabilities needed by the selected model and
  // keeps model-manager residency across jobs. These legacy controls therefore
  // have no direct C API equivalent.
  if (config_.vaeDecodeOnly)
    QLOG_IF(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        "vae_decode_only is ignored by the 2026-08-11 engine");
  if (config_.freeParamsImmediately)
    QLOG_IF(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        "free_params_immediately is ignored by the 2026-08-11 engine");

  params.preferred_gpu_backend =
      sd_backend_selection::preferredGpuBackendForConfigDevice(config_.device);

  std::string& mainGpuBackend = out.mainGpuBackend;
  if (!config_.backendSpec.empty()) {
    params.backend = config_.backendSpec.c_str();
    if (!config_.mainGpu.empty()) {
      QLOG_IF(
          qvac_lib_inference_addon_cpp::logger::Priority::INFO,
          "main-gpu ignored because an explicit backend assignment is set");
    }
    QLOG_IF(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        "Explicit stable-diffusion backend assignment '" + config_.backendSpec +
            "'");
  } else if (
      !config_.mainGpu.empty() &&
      sd_backend_selection::parseConfigDeviceString(config_.device) ==
          sd_backend_selection::ConfigDevice::Gpu) {
    auto mainGpuSpec = sd_backend_selection::parseMainGpu(config_.mainGpu);
    if (auto resolved =
            sd_backend_selection::resolveMainGpuBackendName(*mainGpuSpec);
        resolved.has_value()) {
      mainGpuBackend = *resolved;
      params.backend = mainGpuBackend.c_str();
      QLOG_IF(
          qvac_lib_inference_addon_cpp::logger::Priority::INFO,
          "main-gpu pinning stable-diffusion backend '" + mainGpuBackend + "'");
    } else {
      // An explicit main-gpu request (e.g. 'integrated' on a host with no
      // integrated GPU, 'dedicated' with no discrete GPU, or an out-of-range
      // index) could not be satisfied. Fall back to CPU instead of silently
      // using the first enumerated GPU, so the requested device class is never
      // substituted by a different device. (An unset main-gpu keeps the
      // backend default, i.e. the first enumerated device.)
      params.preferred_gpu_backend = SD_BACKEND_PREF_CPU;
      QLOG_IF(
          qvac_lib_inference_addon_cpp::logger::Priority::INFO,
          "main-gpu '" + config_.mainGpu +
              "' not available; falling back to CPU");
    }
  } else if (!config_.mainGpu.empty()) {
    QLOG_IF(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        "main-gpu ignored because device is 'cpu'");
  }

  QLOG_IF(
      qvac_lib_inference_addon_cpp::logger::Priority::INFO,
      "Preferred backend passed to stable-diffusion: " +
          preferredBackendToString(params.preferred_gpu_backend) + " (" +
          std::to_string(static_cast<int>(params.preferred_gpu_backend)) + ")");

  // -- Precision -------------------------------------------------------------
  params.wtype = config_.wtype;
  params.tensor_type_rules = config_.tensorTypeRules.empty()
                                 ? nullptr
                                 : config_.tensorTypeRules.c_str();

  // -- Sampling RNG ----------------------------------------------------------
  params.rng_type = config_.rngType;
  params.sampler_rng_type = config_.samplerRngType;

  // -- Prediction type / LoRA ------------------------------------------------
  params.prediction = config_.prediction;
  params.lora_apply_mode = config_.loraApplyMode;

  // -- Convolution options ---------------------------------------------------
  params.diffusion_conv_direct = config_.diffusionConvDirect;
  params.vae_conv_direct = config_.vaeConvDirect;
  params.force_sdxl_vae_conv_scale = config_.forceSDXLVaeConvScale;
  out.profile = qvac_lib_inference_addon_sd::selectPerformanceProfile(
      config_,
      qvac_lib_inference_addon_sd::inspectProfileModel(
          config_, allowMetadataOnly),
      qvac_lib_inference_addon_sd::profileDevice(
          params.backend, params.preferred_gpu_backend));
  if (out.profile.flashAttention)
    params.flash_attn = true;
  if (out.profile.ltxF16)
    params.tensor_type_rules = qvac_lib_inference_addon_sd::ltxF16TensorRules();
}

SdModel::FitOutcome SdModel::assessFit(const FitWorkload& workload) const {
  if (!workload.upscaleOnly)
    qvac_lib_inference_addon_sd::validatePerformanceWorkload(
        config_, workload.width, workload.height, workload.videoFrames);
  const bool coreml = !workload.upscaleOnly &&
                      (!config_.coremlDiffusionPath.empty() ||
                       !config_.coremlTextEncoderPath.empty() ||
                       !config_.coremlUnetPath.empty() ||
                       !config_.coremlTaeDecoderPath.empty());
#ifndef __APPLE__
  if (coreml)
    return {};
#endif
  CtxParams ctx;
  fillCtxParams(ctx, true);

  // The planner cannot represent per-request VAE convolution changes.
  // Avoid a fit verdict for a different execution graph. H3 retains the
  // engine's default graph, which the planner already represents.
  if (!workload.upscaleOnly && qvac_lib_inference_addon_sd::useVaeGemm(
                                   ctx.profile,
                                   workload.width,
                                   workload.height,
                                   1,
                                   UINT64_MAX,
                                   workload.vaeTiling))
    return {};

  const bool cpuVae = coreml && config_.backendSpec == "vae=cpu";
  const bool pinnedBackend =
      ctx.params.backend != nullptr && ctx.params.backend[0] != '\0';
  const bool pinnedParams =
      !ctx.paramsBackend.empty() && ctx.paramsBackend != "*=cpu";
  const bool cpuPreferred =
      ctx.params.preferred_gpu_backend == SD_BACKEND_PREF_CPU;
  // An OpenCL load is planned against the first enumerated GPU like any
  // other, so it describes that load only where OpenCL is that device.
  const bool openClElsewhere =
      ctx.params.preferred_gpu_backend == SD_BACKEND_PREF_OPENCL &&
      !sd_backend_selection::openClPreferenceMatchesEnumeratedGpu();
  if (!workload.upscaleOnly &&
      ((pinnedBackend && !cpuVae) || pinnedParams ||
       (cpuPreferred && !coreml) || openClElsewhere)) {
    return {};
  }

  const bool offloadParamsToCpu = ctx.paramsBackend == "*=cpu";
  if (!cpuVae)
    ctx.params.backend = nullptr;
  ctx.params.params_backend =
      offloadParamsToCpu ? ctx.paramsBackend.c_str() : nullptr;

  sd_fit_workload_t request{};
  sd_fit_workload_init(&request);
  request.prompt = workload.prompt.empty() ? nullptr : workload.prompt.c_str();
  request.width = workload.width;
  request.height = workload.height;
  request.video_frames = workload.videoFrames;
  request.vae_tiling_params.enabled = workload.vaeTiling;
  request.vae_tiling_params.tile_size_in_latent_units = true;
  request.vae_tiling_params.tile_size_x = workload.vaeTileSizeX;
  request.vae_tiling_params.tile_size_y = workload.vaeTileSizeY;
  request.vae_tiling_params.target_overlap = workload.vaeTileOverlap;

  sd_upscaler_fit_params_t upscaler;
  sd_upscaler_fit_params_init(&upscaler);
  upscaler.esrgan_path = config_.esrganPath.c_str();
  upscaler.n_threads =
      config_.upscalerThreads > 0 ? config_.upscalerThreads : config_.nThreads;
  if (upscaler.n_threads <= 0) {
    upscaler.n_threads = sd_get_num_physical_cores();
  }
  upscaler.tile_size = std::max(1, config_.upscalerTileSize);
  upscaler.width = workload.width;
  upscaler.height = workload.height;
  upscaler.repeats = workload.upscaleRepeats;
  upscaler.direct = config_.upscalerDirect;
  upscaler.offload_params_to_cpu = config_.upscalerOffloadParamsToCpu;
  upscaler.device =
      config_.device == "cpu" ? SD_UPSCALER_DEVICE_CPU : SD_UPSCALER_DEVICE_GPU;
  upscaler.gpu_backend_pref =
      sd_backend_selection::preferredEsrganBackendForConfigDevice(
          config_.device);

  sd_fit_result_t result{};
  const bool useUpscaler =
      workload.upscaleOnly ||
      (!config_.esrganPath.empty() && workload.videoFrames <= 1 &&
       !sd_model_supports_video(
           config_.modelPath.empty() ? config_.diffusionModelPath.c_str()
                                     : config_.modelPath.c_str()));
  if (useUpscaler) {
    const int scale = sd_upscaler_model_scale(config_.esrganPath.c_str());
    if (scale > 0 && !qvac_lib_inference_addon_sd::esrganOutputFitsLimits(
                         workload.width,
                         workload.height,
                         scale,
                         workload.upscaleRepeats,
                         config_.maxImagePixels)) {
      throw StatusError(
          general_error::InvalidArgument,
          "assessFit: the upscaled image exceeds the pixel limit");
    }
  }
  struct FitResultGuard {
    sd_fit_result_t& result;
    ~FitResultGuard() { sd_fit_result_free(&result); }
  } guard{result};
  sd_fit_status_t status = SD_FIT_ERROR;
  try {
    if (workload.upscaleOnly) {
      status = sd_upscaler_fit_params(&upscaler, &result);
    } else if (useUpscaler) {
      status = sd_fit_params_with_upscaler(
          &ctx.params, &request, &upscaler, &result);
    } else {
      status = sd_fit_params(&ctx.params, &request, &result);
    }
  } catch (const std::exception& error) {
    throw StatusError(
        general_error::InternalError,
        std::string("assessFit: the engine failed: ") + error.what());
  }

  // With params offloaded the engine plans a placement for every module and
  // always reports it as a change, so the plan is compared against the one an
  // "*=cpu" load makes for itself.
  bool changed = result.changed;
  if (status == SD_FIT_SUCCESS && changed && offloadParamsToCpu &&
      sd_backend_selection::matchesCpuOffloadPlacement(
          result.backend != nullptr ? result.backend : "",
          result.params_backend != nullptr ? result.params_backend : "",
          result.vae_tiling,
          result.stream_layers,
          workload.vaeTiling,
          config_.streamLayers)) {
    changed = false;
  }
#if defined(__APPLE__) && TARGET_OS_IOS
  if (!config_.coremlDiffusionPath.empty())
    logFitMemory("fit");
#endif
  return fitOutcome(status, result, changed);
}

SdModel::FitOutcome SdModel::fitOutcome(
    sd_fit_status_t status, const sd_fit_result_t& result, bool changed) {
  if (status == SD_FIT_ERROR) {
    throw StatusError(
        general_error::InvalidArgument,
        "assessFit: the engine cannot read the model or measure this load");
  }
  FitOutcome outcome;
  if (result.devices == nullptr || result.device_count <= 0) {
    return outcome;
  }
  outcome.status =
      status == SD_FIT_SUCCESS && !changed ? "fits" : "does-not-fit";
  for (int i = 0; i < result.device_count; ++i) {
    outcome.devices.push_back(fitDevice(result.devices[i]));
  }
  return outcome;
}

// ---------------------------------------------------------------------------
// load() -- builds the context params, then calls new_sd_ctx()
// ---------------------------------------------------------------------------

void SdModel::load() {
  if (isLoaded())
    return;

  const auto tLoadStart = std::chrono::steady_clock::now();

  CtxParams ctx;
  fillCtxParams(ctx);
  sd_ctx_params_t& params = ctx.params;

#if defined(__APPLE__) && TARGET_OS_IOS
  if (!config_.coremlDiffusionPath.empty())
    logFitMemory("before-load");
#endif
  sd_ctx_t* raw = new_sd_ctx(&params);
  if (!raw) {
    const std::string path = config_.diffusionModelPath.empty()
                                 ? config_.modelPath
                                 : config_.diffusionModelPath;
    // Derived from what was actually handed to the engine, not from what the
    // caller set. offload_to_cpu synthesizes a params_backend and an
    // unsatisfiable main-gpu resolves a backend, and neither is visible in the
    // corresponding config_ spec string -- so reading the config here sent
    // those two cases to the model-path message even though a backend or
    // residency spec is exactly what the engine rejected.
    const bool hasExplicitMemoryOrBackendConfig =
        params.backend != nullptr || params.params_backend != nullptr ||
        params.max_vram != nullptr;
    const std::string guidance =
        hasExplicitMemoryOrBackendConfig
            ? "Check backend, params_backend, max_vram, model path, and model "
              "format: "
            : "Check model path and format: ";
    throw StatusError(
        general_error::InternalError,
        "SdModel::load() failed -- could not create stable-diffusion "
        "context. " +
            guidance + path);
  }

  sdCtx_.reset(raw);
#if defined(__APPLE__) && TARGET_OS_IOS
  if (!config_.coremlDiffusionPath.empty())
    logFitMemory("after-load");
#endif
  performanceProfile_ = ctx.profile;
  performanceBackend_ = params.backend == nullptr ? "" : params.backend;
  QLOG_IF(
      qvac_lib_inference_addon_cpp::logger::Priority::INFO,
      "Performance profile: flash=" +
          std::to_string(performanceProfile_.flashAttention) +
          ", vae_gemm_candidate=" +
          std::to_string(performanceProfile_.vaeGemm) +
          ", ltx_f16=" + std::to_string(performanceProfile_.ltxF16));

  // LTX-2 is identified by the embeddings-connectors input, which no other
  // model family uses. Its temporal shape is used for per-job validation.
  isLtxModel_ = !config_.embeddingsConnectorsPath.empty();
  const std::string modelPath = config_.diffusionModelPath.empty()
                                    ? config_.modelPath
                                    : config_.diffusionModelPath;
  videoModelCapabilities_ =
      qvac_lib_inference_addon_sd::inspectVideoModelCapabilities(modelPath);
  if (isLtxModel_)
    videoModelCapabilities_.spatialAlignment = 32;

  stats_.modelLoadMs = std::chrono::duration_cast<std::chrono::milliseconds>(
                           std::chrono::steady_clock::now() - tLoadStart)
                           .count();
}

// ---------------------------------------------------------------------------
// process() -- parses mode, sets up callbacks + guard, dispatches to
// processImage() (generate_image) or processVideo() (generate_video).
// ---------------------------------------------------------------------------

std::any SdModel::process(const std::any& input) {
  if (!isLoaded()) {
    throw StatusError(
        general_error::InternalError,
        "SdModel::process() called before load()");
  }

  const auto& job = std::any_cast<const GenerationJob&>(input);

  cancelRequested_.store(false);
  g_progressCtx.job = &job;
  g_progressCtx.startTime = std::chrono::steady_clock::now();
  // Reset phase-boundary capture for this job. The image/video paths below
  // fill in the denoise-total matchers once the step counts are known.
  g_progressCtx.denoiseTotals.clear();
  g_progressCtx.denoiseTotalBound = 0;
  g_progressCtx.maxDenoiseSequences = 1;
  g_progressCtx.openDenoiseSequences = 0;
  g_progressCtx.openSequenceTotal = -1;
  g_progressCtx.denoiseSequences = 0;
  g_progressCtx.denoiseTicks = 0;
  g_progressCtx.denoiseSteps = 0;
  g_progressCtx.observedTicks = 0;
  sd_set_progress_callback(sdProgressCallback, nullptr);
  g_abortModel = this;
  sd_set_abort_callback(sdAbortCallback, nullptr);

  // Scope guard: clear process-global callbacks on any exit path (including
  // early exceptions from parsing/validation before generate_image runs).
  auto clearCallbacks = [&]() {
    g_progressCtx.job = nullptr;
    g_abortModel = nullptr;
    sd_set_progress_callback(nullptr, nullptr);
    sd_set_abort_callback(nullptr, nullptr);
  };
  struct CallbackGuard {
    std::function<void()> fn;
    ~CallbackGuard() { fn(); }
  } guard{clearCallbacks};

  // -- Parse JSON params -----------------------------------------------------
  picojson::value v;
  const std::string parseErr = picojson::parse(v, job.paramsJson);
  if (!parseErr.empty())
    throw StatusError(
        general_error::InvalidArgument,
        "Failed to parse generation params JSON: " + parseErr);
  if (!v.is<picojson::object>())
    throw StatusError(
        general_error::InvalidArgument, "Params must be a JSON object");

  // -- Peek top-level mode to choose dispatch branch -------------------------
  // Default is "txt2img" for backwards compatibility: a JSON payload that
  // omits "mode" keeps behaving as an image generation job.
  std::string mode = "txt2img";
  const auto& obj = v.get<picojson::object>();
  if (const auto modeEntry = obj.find("mode"); modeEntry != obj.end()) {
    if (!modeEntry->second.is<std::string>()) {
      throw StatusError(
          general_error::InvalidArgument, "mode must be a string");
    }
    mode = modeEntry->second.get<std::string>();
  }

  const bool isVideo = (mode == "txt2vid" || mode == "img2vid");
  if (isVideo) {
    return processVideo(job, v);
  }
  return processImage(job, v);
}

// ---------------------------------------------------------------------------
// processImage() -- applies SdGenHandlers, fills sd_img_gen_params_t, runs
// generate_image(). Assumes callbacks + guard are already set up by
// process().
// ---------------------------------------------------------------------------

std::any
SdModel::processImage(const GenerationJob& job, const picojson::value& parsed) {
  // -- Build SdGenConfig from handlers ---------------------------------------
  qvac_lib_inference_addon_sd::SdGenConfig gen{};
  qvac_lib_inference_addon_sd::applySdGenHandlers(
      gen, parsed.get<picojson::object>());

  if (gen.mode != "txt2img" && gen.mode != "img2img")
    throw StatusError(
        general_error::InvalidArgument,
        "Unsupported mode: '" + gen.mode + "'. Supported: txt2img, img2img.");

  if (gen.upscale) {
    qvac_lib_inference_addon_sd::validateEsrganImageChannels(
        sd_ctx_get_image_channels(sdCtx_.get()));
  }
  if (gen.upscale && config_.esrganPath.empty()) {
    throw StatusError(
        general_error::InvalidArgument,
        "ESRGAN upscale requested but files.esrgan was not provided");
  }

  // -- Build sd_img_gen_params_t ---------------------------------------------
  sd_img_gen_params_t genParams{};
  sd_img_gen_params_init(&genParams);

  PreparedLoras loras = prepareLoras(gen.loraPath);

  genParams.loras = loras.items.empty() ? nullptr : loras.items.data();
  genParams.lora_count = static_cast<uint32_t>(loras.items.size());
  genParams.prompt = gen.prompt.c_str();
  genParams.negative_prompt = gen.negativePrompt.c_str();
  genParams.width = gen.width;
  genParams.height = gen.height;
  genParams.seed = gen.seed;
  genParams.batch_count = gen.batchCount;
  genParams.strength = gen.strength;
  genParams.clip_skip = gen.clipSkip;

  genParams.sample_params.sample_method = gen.sampleMethod;
  genParams.sample_params.scheduler = gen.scheduler;
  genParams.sample_params.sample_steps = gen.steps;
  genParams.sample_params.custom_sigmas =
      gen.customSigmas.empty() ? nullptr : gen.customSigmas.data();
  genParams.sample_params.custom_sigmas_count =
      static_cast<int>(gen.customSigmas.size());
  genParams.sample_params.guidance.txt_cfg = gen.cfgScale;
  genParams.sample_params.guidance.distilled_guidance = gen.guidance;
  genParams.sample_params.guidance.img_cfg =
      gen.imgCfgScale < 0.0f ? gen.cfgScale : gen.imgCfgScale;
  genParams.sample_params.eta = gen.eta;
  genParams.sample_params.flow_shift = config_.flowShift;

  // -- VAE tiling ------------------------------------------------------------
  genParams.vae_tiling_params.enabled = gen.vaeTiling;
  genParams.vae_tiling_params.tile_size_in_latent_units = true;
  genParams.vae_tiling_params.tile_size_x = gen.vaeTileSizeX;
  genParams.vae_tiling_params.tile_size_y = gen.vaeTileSizeY;
  genParams.vae_tiling_params.target_overlap = gen.vaeTileOverlap;

  // -- Step-caching ----------------------------------------------------------
  sd_cache_params_init(&genParams.cache);
  genParams.cache.mode = gen.cacheMode;
  if (gen.cacheThreshold > 0.0f)
    genParams.cache.reuse_threshold = gen.cacheThreshold;
  if (gen.cacheStart > 0.0f)
    genParams.cache.start_percent = gen.cacheStart;
  if (gen.cacheEnd > 0.0f)
    genParams.cache.end_percent = gen.cacheEnd;

  // -- img2img --------------------------------------------------------------
  //
  // Two code paths depending on model architecture and input shape:
  //
  //   FLUX2 (prediction='flux2_flow', engine-side auto-detected) with N
  //   reference images (N>=1):
  //     Uses ref_images -- in-context conditioning. Each reference image is
  //     VAE-encoded into separate latent tokens that the FLUX transformer
  //     attends to via joint attention with distinct RoPE positions. The
  //     target starts from pure noise, so the model preserves features
  //     (skin tone, structure, etc.) from every reference while generating
  //     a fully new image. N>=2 is "fusion" mode -- addressable in the prompt
  //     as @image1, @image2, ...
  //
  //   An initial image (the SD/SDXL default or init_image_mode=initial):
  //     Uses init_image -- traditional SDEdit. The input image is noised to
  //     the level specified by `strength`, then denoised for the remaining
  //     steps. Lower strength = closer to the original image. Multi-image
  //     is rejected outright for these architectures.
  //
  sd_image_t initImg{}; // single-image (SDEdit or 1x FLUX)
  std::unique_ptr<uint8_t, image_codec::FreeDeleter> initData;
  std::unique_ptr<uint8_t, image_codec::FreeDeleter> maskData;
  std::vector<uint8_t> initPng;
  // Owned storage for genParams.ref_image_args; must outlive
  // generate_image(). Replaces the removed auto_resize_ref_image /
  // increase_ref_index fields with the engine's key=value spec.
  std::string refImageArgs;

  qvac_lib_inference_addon_sd::ReferenceImages refImgs;

  if (!gen.initImageMode.empty() &&
      (gen.mode != "img2img" || !job.initImagesBytes.empty()))
    throw StatusError(
        general_error::InvalidArgument, "init_image_mode requires init_image");

  if (gen.mode == "img2img") {
    const bool isFlux2 = config_.flux2Requested;
    const bool usesReferences = sd_ctx_uses_reference_images(sdCtx_.get());
    if (gen.initImageMode == "reference" && !usesReferences)
      throw StatusError(
          general_error::InvalidArgument,
          "init_image_mode 'reference' requires a model supporting reference "
          "editing");
    const auto channels = sd_ctx_get_image_channels(sdCtx_.get()) == 4
                              ? image_codec::DecodeChannels::RGBA
                              : image_codec::DecodeChannels::RGB;
    const size_t nMulti = job.initImagesBytes.size();

    // -- Input validation: mutual exclusion + model capabilities -----------
    //
    // These checks mirror the JS-layer validation in index.js but are
    // duplicated here so the C++ API stays safe when called directly from
    // unit tests or bindings that bypass index.js.
    if (!job.initImageBytes.empty() && nMulti > 0)
      throw StatusError(
          general_error::InvalidArgument,
          "img2img: init_image and init_images are mutually exclusive -- "
          "pick one. Use init_images for multi-reference editing, "
          "or init_image for single-image conditioning.");

    if (nMulti > 0 && !usesReferences)
      throw StatusError(
          general_error::InvalidArgument,
          "img2img: init_images requires a model supporting reference "
          "editing.");

    // -- Multiple ordered reference images ---------------------------------
    if (nMulti > 0) {
      refImgs = qvac_lib_inference_addon_sd::decodeReferenceImages(
          job.initImagesBytes,
          config_.maxImagePixels,
          config_.maxJobPixels,
          channels);

      // Output dimensions come from the JS shim (addon.js::_fillDimsFromImage,
      // which falls back to the first reference's size when the caller omits
      // width/height). C++ callers using the binding directly must supply
      // both dimensions explicitly. ref_image_args' resize_before_vae
      // handles the remaining refs.

      QLOG_IF(
          qvac_lib_inference_addon_cpp::logger::Priority::INFO,
          "img2img: reference editing with " + std::to_string(nMulti) +
              " images");

      genParams.ref_images = refImgs->data();
      genParams.ref_images_count = static_cast<int>(nMulti);
      // See SdGenConfig::increaseRefIndex for semantics. For FLUX2-klein the
      // CLI default (false -> ref_index_mode=fixed) is what produces visible
      // fusion: both refs share a RoPE slot and their features blend in
      // attention. Setting true tends to make one ref dominate.
      refImageArgs =
          std::string("ref_index_mode=") +
          (gen.increaseRefIndex ? "increase" : "fixed") +
          ",resize_before_vae=" + (gen.autoResizeRefImage ? "true" : "false");
      genParams.ref_image_args = refImageArgs.c_str();
      // Fall through to the generate_image() call below.
    } else {
      // -- Single-image path (existing behaviour) --------------------------
      if (!job.initImageBytes.empty()) {
        initPng = job.initImageBytes;
      } else {
        const auto& jsonObj = parsed.get<picojson::object>();
        auto initBytesIt = jsonObj.find("init_image_bytes");
        if (initBytesIt != jsonObj.end() &&
            initBytesIt->second.is<picojson::array>()) {
          const auto& arr = initBytesIt->second.get<picojson::array>();
          initPng.reserve(arr.size());
          for (const auto& elem : arr) {
            initPng.push_back(static_cast<uint8_t>(elem.get<double>()));
          }
        }
      }
      if (!initPng.empty()) {
        image_codec::DecodeFailure decodeFailure;
        initImg = image_codec::decodeImage(
            initPng,
            config_.maxImagePixels,
            &decodeFailure,
            config_.maxImagePixels,
            channels);
        if (initImg.data == nullptr) {
          throw StatusError(
              general_error::InvalidArgument,
              "img2img: failed to decode init_image: " +
                  image_codec::decodeFailureMessage(
                      decodeFailure,
                      config_.maxImagePixels,
                      config_.maxJobPixels));
        }
        initData.reset(initImg.data);
      }

      if (initImg.data == nullptr) {
        throw StatusError(
            general_error::InvalidArgument,
            "img2img: failed to decode init_image (corrupt or unsupported "
            "format)");
      }

      const int imgW = static_cast<int>(initImg.width);
      const int imgH = static_cast<int>(initImg.height);

      if (usesReferences && gen.initImageMode != "initial") {
        // FLUX in-context conditioning: ref_images handles its own resizing
        // via ref_image_args' resize_before_vae, so only override genParams
        // dimensions when they are still at the 512x512 default.
        if (isFlux2 && gen.initImageMode.empty() && gen.width == 512 &&
            gen.height == 512) {
          genParams.width = imgW;
          genParams.height = imgH;
        }
        gen.width = genParams.width;
        gen.height = genParams.height;

        QLOG_IF(
            qvac_lib_inference_addon_cpp::logger::Priority::INFO,
            "img2img: " + std::to_string(imgW) + "x" + std::to_string(imgH) +
                " -- reference conditioning (ref_images, count=1)");

        genParams.ref_images = &initImg;
        genParams.ref_images_count = 1;
        refImageArgs =
            std::string("ref_index_mode=") +
            (gen.increaseRefIndex ? "increase" : "fixed") +
            ",resize_before_vae=" + (gen.autoResizeRefImage ? "true" : "false");
        genParams.ref_image_args = refImageArgs.c_str();
      } else {
        // SDEdit path -- the vcpkg version of generate_image() rounds
        // width/height UP to a spatial multiple (typically 8) before
        // creating tensors, then asserts init_image matches those aligned
        // dimensions.  We must align here too and resize the decoded image
        // if its pixel dimensions aren't already a multiple of 8.
        const bool explicitInitial = gen.initImageMode == "initial";
        const int align = explicitInitial && isFlux2 ? 16 : 8;
        const int targetW = explicitInitial ? genParams.width : imgW;
        const int targetH = explicitInitial ? genParams.height : imgH;
        const auto [alignedW, alignedH] = image_utils::alignedImg2ImgOutputSize(
            targetW,
            targetH,
            align,
            explicitInitial ? std::make_optional(config_.maxImagePixels)
                            : std::nullopt);

        genParams.width = alignedW;
        genParams.height = alignedH;
        gen.width = alignedW;
        gen.height = alignedH;

        if (imgW != alignedW || imgH != alignedH) {
          QLOG_IF(
              qvac_lib_inference_addon_cpp::logger::Priority::INFO,
              "img2img: resizing " + std::to_string(imgW) + "x" +
                  std::to_string(imgH) + " -> " + std::to_string(alignedW) +
                  "x" + std::to_string(alignedH));

          sd_image_t resized =
              image_utils::resizeSdImage(initImg, alignedW, alignedH);
          if (!resized.data)
            throw StatusError(
                general_error::InternalError,
                "Failed to resize init_image from " + std::to_string(imgW) +
                    "x" + std::to_string(imgH) + " to " +
                    std::to_string(alignedW) + "x" + std::to_string(alignedH));
          initData.reset(resized.data);
          initImg = resized;
        }

        QLOG_IF(
            qvac_lib_inference_addon_cpp::logger::Priority::INFO,
            "img2img: " + std::to_string(alignedW) + "x" +
                std::to_string(alignedH) + " -- SDEdit (init_image, strength=" +
                std::to_string(gen.strength) + ")");

        genParams.init_image = initImg;

        // The vcpkg version of generate_image() unconditionally calls
        // sd_image_to_ggml_tensor() on mask_image (even when no mask was
        // provided), which asserts mask_image dimensions match the tensor.
        // Provide an all-white mask (= denoise everywhere) to satisfy it.
        if (!genParams.mask_image.data) {
          const size_t maskSize =
              static_cast<size_t>(alignedW) * static_cast<size_t>(alignedH);
          maskData.reset(static_cast<uint8_t*>(malloc(maskSize)));
          if (!maskData)
            throw StatusError(
                general_error::InternalError,
                "Failed to allocate " + std::to_string(maskSize) +
                    " bytes for SDEdit mask (" + std::to_string(alignedW) +
                    "x" + std::to_string(alignedH) + ")");
          memset(maskData.get(), 255, maskSize);
          genParams.mask_image = {
              static_cast<uint32_t>(alignedW),
              static_cast<uint32_t>(alignedH),
              1,
              maskData.get()};
        }
      } // end SDEdit else
    } // end single-image else (nMulti == 0)
  } // end gen.mode == "img2img"

  // A FLUX.2 Core ML reference export has no image-unconditional pass.
  if (genParams.ref_images_count > 0 && !config_.coremlDiffusionPath.empty() &&
      gen.imgCfgScale < 0.0f)
    genParams.sample_params.guidance.img_cfg = 1.0f;

  // Reference decoding can change the output dimensions. Select convolution
  // only after the effective output and reference shapes are known.
  if (performanceProfile_.vaeGemm) {
    const auto device = qvac_lib_inference_addon_sd::profileDevice(
        performanceBackend_.c_str(), SD_BACKEND_PREF_GPU);
    const bool gemm = gen.loraPath.empty() &&
                      qvac_lib_inference_addon_sd::useVaeGemm(
                          performanceProfile_,
                          genParams.width,
                          genParams.height,
                          genParams.batch_count,
                          device.freeBytes,
                          gen.vaeTiling,
                          std::span<const sd_image_t>{
                              genParams.ref_images,
                              static_cast<size_t>(genParams.ref_images_count)});
    if (!sd_set_vae_conv_direct(sdCtx_.get(), !gemm))
      throw StatusError(
          general_error::InternalError,
          "VAE performance profile could not be applied");
    QLOG_IF(
        qvac_lib_inference_addon_cpp::logger::Priority::INFO,
        std::string("Automatic VAE convolution: ") +
            (gemm ? "GEMM" : "direct"));
  }

  // -- Generate --------------------------------------------------------------
  // stable-diffusion.cpp invokes sample() once per image batch item before
  // decoding all final latents; each sampler sequence reports total ==
  // gen.steps.
  g_progressCtx.denoiseTotals = {gen.steps};
  // One sampler sequence per batch item; the sequence-start gate must admit
  // all of them.
  g_progressCtx.maxDenoiseSequences = std::max(1, gen.batchCount);
  // The SDEdit path (init_image set) slices the sigma schedule by strength,
  // so its sampler sequence reports t_enc + 1 steps (t_enc = steps *
  // strength, clamped to steps - 1 — mirrors the engine, which gates the
  // slice on strength < 1 for init-image jobs). Match that total ONLY when
  // that path is actually taken: the FLUX ref-image branch never sets
  // init_image and keeps the full count, and a blanket tEnc+1 entry at low
  // strength (e.g. 1 at strength 0) would let an unrelated single-tile /
  // single-step sequence claim a denoise slot.
  if (gen.mode == "img2img" && genParams.init_image.data != nullptr) {
    int tEnc = static_cast<int>(static_cast<float>(gen.steps) * gen.strength);
    if (tEnc >= gen.steps)
      tEnc = gen.steps - 1;
    g_progressCtx.denoiseTotals.push_back(tEnc + 1);
  }
  if (gen.upscale &&
      !upscaler_.outputFitsLimits(
          genParams.width, genParams.height, gen.upscaleRepeats)) {
    throw StatusError(
        general_error::InvalidArgument,
        "ESRGAN output exceeds configured pixel or 16,384 pixel edge limit");
  }
  const auto t0 = std::chrono::steady_clock::now();

  sd_image_t* genImages = nullptr;
  int genImageCount = 0;
  const bool genOk =
      generate_image(sdCtx_.get(), &genParams, &genImages, &genImageCount);
  SdImageBatch results(genImages, genImageCount);

#if defined(__APPLE__) && TARGET_OS_IOS
  if (!config_.coremlDiffusionPath.empty())
    logFitMemory("after-generation");
#endif
  // VAE-decode boundary: captured before PNG encode / upscale / output so
  // vaeMs reflects only the in-library decode, not post-processing.
  const auto tGen = std::chrono::steady_clock::now();

  if (!genOk) {
    if (cancelRequested_.load()) {
      throw sd_errors::makeCancelledError();
    }
    throw StatusError(general_error::InternalError, "generate_image() failed");
  }
  if (genImages == nullptr || genImageCount <= 0) {
    throw StatusError(
        general_error::InternalError, "generate_image() returned no images");
  }
  int outputCount = 0;
  // RuntimeStats describe emitted PNGs. Keep generation dimensions as the
  // fallback so a failed encode/callback does not report an upscaled size.
  int64_t outputPixels = 0;
  auto statsWidth = static_cast<int64_t>(gen.width);
  auto statsHeight = static_cast<int64_t>(gen.height);
  bool wasCancelled = false;
  for (int i = 0; i < results.count(); ++i) {
    if (cancelRequested_.load()) {
      wasCancelled = true;
      break;
    }

    if (results[i].data != nullptr) {
      sd_image_t imageForOutput = results[i];
      std::unique_ptr<uint8_t, image_codec::FreeDeleter> upscaledData(nullptr);

      if (gen.upscale) {
        sd_image_t upscaled = upscaleImage(results[i], gen.upscaleRepeats);
        imageForOutput = upscaled;
        upscaledData.reset(upscaled.data);
      }

      if (cancelRequested_.load()) {
        wasCancelled = true;
      } else {
        auto png = image_codec::encodeToPng(imageForOutput);
        if (!png.empty() && static_cast<bool>(job.outputCallback)) {
          const auto outputWidth = static_cast<int64_t>(imageForOutput.width);
          const auto outputHeight = static_cast<int64_t>(imageForOutput.height);
          job.outputCallback(png);
          ++outputCount;
          outputPixels += outputWidth * outputHeight;
          statsWidth = outputWidth;
          statsHeight = outputHeight;
        }
      }
    }
    if (cancelRequested_.load()) {
      wasCancelled = true;
    }
    if (wasCancelled) {
      break;
    }
  }

  // If cancelled, propagate as an exception so JobRunner emits
  // queueException (error path), not queueResult + queueJobEnded.
  //
  // This intentionally differs from the LLM addon, which returns normally
  // on cancel (partial text output is still useful).  Diffusion produces no
  // partial images, so a "successful" completion with output_count=0 would
  // be misleading -- throwing gives the JS caller an explicit cancel signal.
  if (wasCancelled) {
    throw sd_errors::makeCancelledError();
  }

  const auto t1 = std::chrono::steady_clock::now();

  // -- Accumulate cumulative counters -----------------------------------------
  const int64_t genMsI = static_cast<int64_t>(
      std::chrono::duration<double, std::milli>(t1 - t0).count());
  stats_.totalGenerationMs += genMsI;
  stats_.totalWallMs += genMsI;
  stats_.totalSteps += gen.steps;
  stats_.totalGenerations++;
  stats_.totalImages += outputCount;
  stats_.totalPixels += outputPixels;

  // -- Build stats for runtimeStats() -----------------------------------------
  // Stats are stored and emitted via queueJobEnded() -> runtimeStats().
  // process() returns std::any{} (empty) so images delivered via
  // outputCallback are not duplicated as a queueResult event.
  //
  // Only primitive (non-derivable) values are reported. Callers can compute
  // rates such as stepsPerSecond = totalSteps / (totalWallMs / 1000.0).
  lastStats_.clear();

  lastStats_.emplace_back("modelLoadMs", stats_.modelLoadMs);
  lastStats_.emplace_back("generationMs", genMsI);
  lastStats_.emplace_back("totalGenerationMs", stats_.totalGenerationMs);
  lastStats_.emplace_back("totalWallMs", stats_.totalWallMs);

  lastStats_.emplace_back("totalSteps", stats_.totalSteps);
  lastStats_.emplace_back("totalGenerations", stats_.totalGenerations);
  lastStats_.emplace_back("totalImages", stats_.totalImages);
  lastStats_.emplace_back("totalPixels", stats_.totalPixels);

  lastStats_.emplace_back("width", statsWidth);
  lastStats_.emplace_back("height", statsHeight);
  lastStats_.emplace_back("seed", gen.seed);

  // Phase breakdown derived from progress-callback boundaries.
  const PhaseStats phase = computePhaseStats(t0, tGen);
  lastStats_.emplace_back("conditionerMs", phase.conditionerMs);
  lastStats_.emplace_back("denoiseMs", phase.denoiseMs);
  lastStats_.emplace_back("vaeMs", phase.vaeMs);
  lastStats_.emplace_back("stepsPerSecond", phase.stepsPerSecond);

  // Post-generate work (PNG encode, optional ESRGAN upscale, output callbacks)
  // that runs after generate_image() returns but still counts toward
  // generationMs. Emitting it makes the phase breakdown exhaustive:
  //   conditionerMs + denoiseMs + vaeMs + postProcessMs == generationMs.
  const double postProcessMs =
      std::chrono::duration<double, std::milli>(t1 - tGen).count();
  lastStats_.emplace_back("postProcessMs", postProcessMs);

  // Return empty -- images are already delivered via outputCallback,
  // and stats are emitted by queueJobEnded() -> runtimeStats().
  return std::any{};
}

// ---------------------------------------------------------------------------
// processVideo() -- applies SdVidGenHandlers, fills sd_vid_gen_params_t,
// runs generate_video(), encodes the returned sd_image_t* frames as an
// in-memory MJPG AVI via encodeFramesToAvi() and fires the outputCallback
// once. Optionally fan out per-frame PNGs to frameCallback.
//
// Assumes callbacks + guard are already set up by process().
// ---------------------------------------------------------------------------

std::any
SdModel::processVideo(const GenerationJob& job, const picojson::value& parsed) {
  // -- Build SdVidGenConfig from handlers ------------------------------------
  qvac_lib_inference_addon_sd::SdVidGenConfig vid{};
  qvac_lib_inference_addon_sd::applySdVidGenHandlers(
      vid, parsed.get<picojson::object>());
  const auto& paramsObject = parsed.get<picojson::object>();
  const bool isMiniMaxH3 = videoModelCapabilities_.isMiniMaxH3;
  const bool hasReferenceOptions =
      paramsObject.find("reference_attention_strength") != paramsObject.end() ||
      paramsObject.find("reference_downscale_factor") != paramsObject.end();

  if (vid.mode != "txt2vid" && vid.mode != "img2vid")
    throw StatusError(
        general_error::InvalidArgument,
        "processVideo: unsupported mode '" + vid.mode +
            "' (expected txt2vid or img2vid)");

  if (isMiniMaxH3) {
    // H3's public generate_video() consumes init_image as a first-frame
    // keyframe. The generic mode/input checks below require it for img2vid.
    if (!job.initImagesBytes.empty())
      throw StatusError(
          general_error::InvalidArgument,
          "MiniMax-H3 does not accept init_images; use one init_image for "
          "img2vid");
    if (vid.mode == "img2vid" && config_.vaeDecodeOnly)
      throw StatusError(
          general_error::InvalidArgument,
          "MiniMax-H3 img2vid requires VAE encoder weights; "
          "vae_decode_only must be false");
    if (!config_.highNoiseDiffusionModelPath.empty())
      throw StatusError(
          general_error::InvalidArgument,
          "MiniMax-H3 does not support a Wan 2.2 high-noise diffusion model");
    if (!job.controlFramesBytes.empty() ||
        paramsObject.find("vace_strength") != paramsObject.end())
      throw StatusError(
          general_error::InvalidArgument,
          "MiniMax-H3 does not support control_frames or vace_strength");
    if (paramsObject.find("strength") != paramsObject.end() ||
        paramsObject.find("img_cfg_scale") != paramsObject.end())
      throw StatusError(
          general_error::InvalidArgument,
          "MiniMax-H3 does not support image-conditioning strength or "
          "img_cfg_scale");
    if (!job.referenceImagesBytes.empty() || hasReferenceOptions ||
        !vid.loraPath.empty() ||
        paramsObject.find("lora_strength") != paramsObject.end() ||
        paramsObject.find("stg_scale") != paramsObject.end() ||
        paramsObject.find("stg_block") != paramsObject.end())
      throw StatusError(
          general_error::InvalidArgument,
          "MiniMax-H3 does not support reference_images, reference options, "
          "or video LoRAs");
    static constexpr std::array<const char*, 6> kWan22MoeParams = {
        "high_noise_steps",
        "high_noise_sampler",
        "high_noise_scheduler",
        "high_noise_cfg_scale",
        "high_noise_flow_shift",
        "moe_boundary"};
    for (const char* key : kWan22MoeParams) {
      if (paramsObject.find(key) != paramsObject.end())
        throw StatusError(
            general_error::InvalidArgument,
            std::string("MiniMax-H3 does not support ") + key +
                " (Wan 2.2 high-noise expert control)");
    }

    if (!vid.widthExplicit)
      vid.width = 960;
    if (!vid.heightExplicit)
      vid.height = 544;
    if (!vid.videoFramesExplicit)
      vid.videoFrames = 124;
    if (!vid.fpsExplicit)
      vid.fps = 24;
    if (!vid.sampleStepsExplicit)
      vid.sampleSteps = 8;
    if (!vid.schedulerExplicit)
      vid.scheduler = DISCRETE_SCHEDULER;
    if (!vid.cfgScaleExplicit)
      vid.cfgScale = 1.0f;
    if (vid.cfgScale != 1.0f)
      throw StatusError(
          general_error::InvalidArgument,
          "MiniMax-H3 requires cfg_scale to be exactly 1.0; got: " +
              std::to_string(vid.cfgScale));
    if (vid.scheduler != DISCRETE_SCHEDULER)
      throw StatusError(
          general_error::InvalidArgument,
          "MiniMax-H3 requires scheduler='discrete'");
    if (vid.fps != 24)
      throw StatusError(
          general_error::InvalidArgument,
          "MiniMax-H3 output is always 24 FPS; got: " +
              std::to_string(vid.fps));
  }

  const bool hasReferenceImages = !job.referenceImagesBytes.empty();
  if (hasReferenceImages && vid.loraPath.empty())
    throw StatusError(
        general_error::InvalidArgument,
        "reference_images requires params.lora.");
  if (hasReferenceImages && job.referenceImagesBytes.size() != 1)
    throw StatusError(
        general_error::InvalidArgument,
        "LTX Ingredients requires exactly one composite reference sheet");
  if (hasReferenceImages &&
      (vid.mode == "img2vid" || !job.initImageBytes.empty()))
    throw StatusError(
        general_error::InvalidArgument,
        "LTX IC-LoRA reference conditioning cannot be combined with img2vid "
        "or init_image");
  if (hasReferenceImages && config_.vaeDecodeOnly)
    throw StatusError(
        general_error::InvalidArgument,
        "LTX IC-LoRA reference conditioning requires VAE encoder weights; "
        "vae_decode_only must be false");
  if ((hasReferenceImages || hasReferenceOptions) && !isLtxModel_)
    throw StatusError(
        general_error::InvalidArgument,
        "LTX IC-LoRA reference conditioning is only supported by LTX video "
        "models");
  if (hasReferenceOptions && !hasReferenceImages)
    throw StatusError(
        general_error::InvalidArgument,
        "reference_attention_strength and reference_downscale_factor require "
        "reference_images");
  if (!vid.loraPath.empty() && !isLtxModel_)
    throw StatusError(
        general_error::InvalidArgument,
        "video lora is only supported by LTX video models");
  if (vid.stgScale > 0.0f && !isLtxModel_)
    throw StatusError(
        general_error::InvalidArgument,
        "active stg_scale is only supported by LTX video models");

  // Keep the direct native entry point consistent with video.js: an A14B MoE
  // tuning knob without a high-noise expert is always a caller error, not a
  // silent no-op. Dense Wan 2.2 TI2V-5B and Wan 2.1 use only sample_params.
  if (config_.highNoiseDiffusionModelPath.empty()) {
    static constexpr std::array<const char*, 6> kWan22MoeParams = {
        "high_noise_steps",
        "high_noise_sampler",
        "high_noise_scheduler",
        "high_noise_cfg_scale",
        "high_noise_flow_shift",
        "moe_boundary"};
    for (const char* key : kWan22MoeParams) {
      if (paramsObject.find(key) != paramsObject.end())
        throw StatusError(
            general_error::InvalidArgument,
            std::string(key) +
                " requires high_noise_diffusion_model_path (Wan 2.2 "
                "T2V-A14B MoE)");
    }
  }

  // -- Mode-vs-inputs invariants --------------------------------------------
  // These checks mirror the JS-layer validation but are duplicated here so
  // the C++ API stays safe when called directly from unit tests or bindings
  // that bypass the JS shim.
  if (vid.mode == "img2vid" && job.initImageBytes.empty())
    throw StatusError(
        general_error::InvalidArgument,
        "img2vid: init_image is required (the first frame to animate)");

  if (vid.mode == "txt2vid" && !job.initImageBytes.empty())
    throw StatusError(
        general_error::InvalidArgument,
        "txt2vid does not accept init_image; use img2vid instead");

  // -- Model-aware frame/dimension validation -------------------------------
  // The generic handler only validates scalar types and positivity. Frame
  // packing and spatial alignment are derived from the model's GGUF tensor
  // descriptors at load time, rather than the caller-controlled model path.
  // This keeps renamed TI2V checkpoints and direct native callers on the
  // correct 32-pixel grid.
  if (isMiniMaxH3) {
    if (vid.videoFrames < videoModelCapabilities_.minimumVideoFrames ||
        (vid.videoFrames - videoModelCapabilities_.frameCountOffset) %
                videoModelCapabilities_.frameCountStride !=
            0)
      throw StatusError(
          general_error::InvalidArgument,
          "MiniMax-H3 video_frames must be of the form (17*k + 5) with k >= "
          "0. Got: " +
              std::to_string(vid.videoFrames));
  } else if (isLtxModel_) {
    if (vid.videoFrames < 9 || (vid.videoFrames - 1) % 8 != 0 ||
        vid.videoFrames > 257)
      throw StatusError(
          general_error::InvalidArgument,
          "LTX-2 video_frames must be of the form (8*k + 1) in [9, 257] "
          "(9, 17, 25, 33, ..., 257). Got: " +
              std::to_string(vid.videoFrames));
  } else if (
      vid.videoFrames < videoModelCapabilities_.minimumVideoFrames ||
      (vid.videoFrames - videoModelCapabilities_.frameCountOffset) %
              videoModelCapabilities_.frameCountStride !=
          0) {
    throw StatusError(
        general_error::InvalidArgument,
        "video_frames must be an integer >= 5 of the form (4*k + 1). Got: " +
            std::to_string(vid.videoFrames));
  }
  const int spatialAlignment = videoModelCapabilities_.spatialAlignment;
  if (vid.width % spatialAlignment != 0 || vid.height % spatialAlignment != 0)
    throw StatusError(
        general_error::InvalidArgument,
        "processVideo: width and height must be multiples of " +
            std::to_string(spatialAlignment) +
            " for the loaded video model, got: " + std::to_string(vid.width) +
            "x" + std::to_string(vid.height));

  // -- Decode init / end / control-frame images -----------------------------
  qvac_lib_inference_addon_sd::validatePerformanceWorkload(
      config_, vid.width, vid.height, vid.videoFrames);
  // sd_image_t::data is allocated by stb_image via malloc(), so we wrap each
  // pixel buffer in unique_ptr with image_codec::FreeDeleter to guarantee
  // release on every exit path (including exceptions from generate_video()
  // or the AVI muxer). The sd_image_t structs themselves stay plain values
  // so we can pass them straight to the C ABI.
  sd_image_t initImg{};
  std::vector<sd_image_t> controlFrames;
  std::vector<sd_image_t> referenceImages;

  using PixelBuffer = std::unique_ptr<uint8_t, image_codec::FreeDeleter>;
  PixelBuffer initData;
  std::vector<PixelBuffer> controlData;
  std::vector<PixelBuffer> referenceData;
  uint64_t decodedPixels = 0;

  if (!job.initImageBytes.empty()) {
    image_codec::DecodeFailure decodeFailure;
    initImg = image_codec::decodeImage(
        job.initImageBytes,
        config_.maxJobPixels,
        &decodeFailure,
        config_.maxImagePixels);
    if (!initImg.data)
      throw StatusError(
          general_error::InvalidArgument,
          "processVideo: failed to decode init_image: " +
              image_codec::decodeFailureMessage(
                  decodeFailure, config_.maxImagePixels, config_.maxJobPixels));
    // Take ownership *before* the dimension check so a mismatch can't leak
    // the freshly-decoded pixel buffer (mirrors the control_frames path).
    initData.reset(initImg.data);
    decodedPixels += static_cast<uint64_t>(initImg.width) * initImg.height;
    if (static_cast<int>(initImg.width) != vid.width ||
        static_cast<int>(initImg.height) != vid.height)
      throw StatusError(
          general_error::InvalidArgument,
          "processVideo: init_image dimensions " +
              std::to_string(initImg.width) + "x" +
              std::to_string(initImg.height) +
              " do not match video dimensions " + std::to_string(vid.width) +
              "x" + std::to_string(vid.height));
  }

  if (!job.controlFramesBytes.empty()) {
    controlFrames.reserve(job.controlFramesBytes.size());
    controlData.reserve(job.controlFramesBytes.size());
    for (size_t i = 0; i < job.controlFramesBytes.size(); ++i) {
      image_codec::DecodeFailure decodeFailure;
      sd_image_t decoded = image_codec::decodeImage(
          job.controlFramesBytes[i],
          config_.maxJobPixels - decodedPixels,
          &decodeFailure,
          config_.maxImagePixels);
      if (!decoded.data)
        throw StatusError(
            general_error::InvalidArgument,
            "processVideo: failed to decode control_frames[" +
                std::to_string(i) + "]: " +
                image_codec::decodeFailureMessage(
                    decodeFailure,
                    config_.maxImagePixels,
                    config_.maxJobPixels));
      // Take ownership *before* the dimension check so a mismatch can't leak.
      PixelBuffer owned(decoded.data);
      if (static_cast<int>(decoded.width) != vid.width ||
          static_cast<int>(decoded.height) != vid.height)
        throw StatusError(
            general_error::InvalidArgument,
            "processVideo: control_frames[" + std::to_string(i) +
                "] dimensions " + std::to_string(decoded.width) + "x" +
                std::to_string(decoded.height) +
                " do not match video dimensions " + std::to_string(vid.width) +
                "x" + std::to_string(vid.height));
      controlData.push_back(std::move(owned));
      controlFrames.push_back(decoded);
      decodedPixels += static_cast<uint64_t>(decoded.width) * decoded.height;
    }
  }

  if (!job.referenceImagesBytes.empty()) {
    referenceImages.reserve(job.referenceImagesBytes.size());
    referenceData.reserve(job.referenceImagesBytes.size());
    for (size_t i = 0; i < job.referenceImagesBytes.size(); ++i) {
      image_codec::DecodeFailure decodeFailure;
      sd_image_t decoded = image_codec::decodeImage(
          job.referenceImagesBytes[i],
          config_.maxJobPixels - decodedPixels,
          &decodeFailure,
          config_.maxImagePixels);
      if (!decoded.data)
        throw StatusError(
            general_error::InvalidArgument,
            "processVideo: failed to decode reference_images[" +
                std::to_string(i) + "]: " +
                image_codec::decodeFailureMessage(
                    decodeFailure,
                    config_.maxImagePixels,
                    config_.maxJobPixels));
      referenceData.emplace_back(decoded.data);
      referenceImages.push_back(decoded);
      decodedPixels += static_cast<uint64_t>(decoded.width) * decoded.height;
    }
  }

  // -- Build sd_vid_gen_params_t --------------------------------------------
  sd_vid_gen_params_t vidParams{};
  sd_vid_gen_params_init(&vidParams);

  PreparedLoras loras = prepareLoras(vid.loraPath, vid.loraStrength);
  vidParams.loras = loras.items.empty() ? nullptr : loras.items.data();
  vidParams.lora_count = static_cast<uint32_t>(loras.items.size());
  vidParams.prompt = vid.prompt.c_str();
  vidParams.negative_prompt = vid.negativePrompt.c_str();
  vidParams.width = vid.width;
  vidParams.height = vid.height;
  vidParams.seed = vid.seed;
  vidParams.video_frames = vid.videoFrames;
  // Generation-time frame rate, distinct from the AVI muxing rate below. LTX
  // derives temporal RoPE positions and the audio latent count from this, so
  // leaving it at the engine default desynchronises motion timing and audio
  // length from the requested fps.
  vidParams.fps = vid.fps;
  vidParams.strength = vid.strength;
  vidParams.vace_strength = vid.vaceStrength;
  vidParams.moe_boundary = vid.moeBoundary;

  if (initImg.data)
    vidParams.init_image = initImg;
  if (!controlFrames.empty()) {
    vidParams.control_frames = controlFrames.data();
    vidParams.control_frames_size = static_cast<int>(controlFrames.size());
  }
  if (!referenceImages.empty()) {
    vidParams.reference_images = referenceImages.data();
    vidParams.reference_images_count = static_cast<int>(referenceImages.size());
  }
  if (vid.referenceAttentionStrength.has_value())
    vidParams.reference_attention_strength =
        vid.referenceAttentionStrength.value();
  if (vid.referenceDownscaleFactor.has_value())
    vidParams.reference_downscale_factor = vid.referenceDownscaleFactor.value();

  // Low-noise / only-expert sample params
  vidParams.sample_params.sample_method = vid.sampleMethod;
  // SdVidGenConfig defaults to the Wan-recommended SIMPLE scheduler. LTX-2 is
  // trained against its own shift-based schedule, and forcing SIMPLE on it
  // denoises along the wrong sigma trajectory, so fall back to LTX2 unless the
  // caller named a scheduler explicitly.
  vidParams.sample_params.scheduler =
      (isLtxModel_ && !vid.schedulerExplicit) ? LTX2_SCHEDULER : vid.scheduler;
  vidParams.sample_params.sample_steps = vid.sampleSteps;
  vidParams.sample_params.guidance.txt_cfg = vid.cfgScale;
  int stgBlock = vid.stgBlock;
  if (vid.stgScale > 0.0f) {
    vidParams.sample_params.guidance.slg.scale = vid.stgScale;
    vidParams.sample_params.guidance.slg.layers = &stgBlock;
    vidParams.sample_params.guidance.slg.layer_count = 1;
    // SkipLayerGuidance uses strict bounds; a small negative start includes
    // step zero, matching the official LTX STG validation loop.
    vidParams.sample_params.guidance.slg.layer_start = -1e-6f;
    vidParams.sample_params.guidance.slg.layer_end = 1.0f;
  }
  // img_cfg: -1 sentinel means "use cfg_scale for image conditioning too",
  // identical to the image-gen path (SdModel processImage's img_cfg
  // wiring). For txt2vid the field is ignored downstream; for img2vid
  // it drives sample_params.guidance.img_cfg.
  vidParams.sample_params.guidance.img_cfg =
      vid.imgCfgScale < 0.0f ? vid.cfgScale : vid.imgCfgScale;
  // Per-job flow_shift overrides ctx-level flowShift; 0.0 falls through to
  // the ctx default (SdCtxConfig::flowShift, which is infinity / embedded).
  if (vid.flowShift > 0.0f) {
    vidParams.sample_params.flow_shift = vid.flowShift;
  } else {
    vidParams.sample_params.flow_shift = config_.flowShift;
  }

  // High-noise expert sample params (Wan 2.2 only; ignored by the library
  // when highNoiseDiffusionModelPath is empty)
  vidParams.high_noise_sample_params.sample_method = vid.highNoiseSampleMethod;
  vidParams.high_noise_sample_params.scheduler = vid.highNoiseScheduler;
  vidParams.high_noise_sample_params.sample_steps = vid.highNoiseSteps;
  vidParams.high_noise_sample_params.guidance.txt_cfg = vid.highNoiseCfgScale;
  if (vid.highNoiseFlowShift > 0.0f) {
    vidParams.high_noise_sample_params.flow_shift = vid.highNoiseFlowShift;
  } else {
    vidParams.high_noise_sample_params.flow_shift = config_.flowShift;
  }

  // VAE tiling (strongly recommended for Wan)
  vidParams.vae_tiling_params.enabled = vid.vaeTiling;
  vidParams.vae_tiling_params.tile_size_in_latent_units = true;
  vidParams.vae_tiling_params.tile_size_x = vid.vaeTileSizeX;
  vidParams.vae_tiling_params.tile_size_y = vid.vaeTileSizeY;
  vidParams.vae_tiling_params.target_overlap = vid.vaeTileOverlap;
  // Temporal tiling -- LTX-2 video VAE only; no-op for Wan.
  vidParams.vae_tiling_params.temporal_tiling = vid.vaeTemporalTiling;
  vidParams.vae_tiling_params.extra_tiling_args =
      vid.vaeExtraTilingArgs.empty() ? nullptr : vid.vaeExtraTilingArgs.c_str();

  // Step-caching
  if (vid.cacheMode.has_value())
    vidParams.cache.mode = vid.cacheMode.value();
  if (vid.cacheThreshold > 0.0f)
    vidParams.cache.reuse_threshold = vid.cacheThreshold;

  const int effectiveVideoFps =
      sd_get_effective_video_fps(sdCtx_.get(), &vidParams);
  if (effectiveVideoFps <= 0)
    throw StatusError(
        general_error::InternalError,
        "processVideo: sd_get_effective_video_fps() returned an invalid rate");

  // -- Generate -------------------------------------------------------------
  // Wan 2.1 / TI2V-5B invoke one sampler (total == vid.sampleSteps). Wan 2.2
  // A14B invokes the high-noise expert first and the low-noise expert
  // second. With explicit highNoiseSteps the engine's schedule spans
  // sampleSteps + highNoiseSteps sigmas and is split at the expert boundary:
  // the high-noise sampler reports total == highNoiseSteps and the low-noise
  // sampler total == sampleSteps (sample_params.sample_steps IS the
  // low-noise count; the high-noise schedule rides on top — the two are also
  // counted separately in the cumulative stats below). The -1 sentinel
  // instead derives the switch point from moe_boundary inside the engine —
  // there total_steps == sampleSteps and each expert reports a slice of it,
  // so the split is unknown here: fall back to bounded matching (any total
  // <= vid.sampleSteps, capped at the expected sequence count).
  // Encoder/VAE sequences remain excluded by sdProgressCallback().
  const bool hasHighNoiseExpert = !config_.highNoiseDiffusionModelPath.empty();
  if (hasHighNoiseExpert && vid.highNoiseSteps > 0) {
    g_progressCtx.denoiseTotals = {vid.highNoiseSteps, vid.sampleSteps};
    g_progressCtx.maxDenoiseSequences = 2; // one sequence per expert
  } else if (hasHighNoiseExpert) {
    g_progressCtx.denoiseTotalBound = vid.sampleSteps;
    g_progressCtx.maxDenoiseSequences =
        qvac_lib_inference_addon_sd::expectedVideoDenoiseSequences(
            hasHighNoiseExpert, vid.highNoiseSteps, vid.moeBoundary);
  } else {
    g_progressCtx.denoiseTotals = {vid.sampleSteps};
  }
  const auto t0 = std::chrono::steady_clock::now();

  // Upstream's API returns success as a bool and hands back frames / audio via
  // out-params. Preserve a generated audio track in the emitted AVI.
  int numFramesOut = 0;
  sd_image_t* rawFrames = nullptr;
  sd_audio_t* rawAudio = nullptr;
  const bool genOk = generate_video(
      sdCtx_.get(), &vidParams, &rawFrames, &numFramesOut, &rawAudio);

  // VAE-decode boundary: captured before per-frame PNG / AVI mux so vaeMs
  // reflects only the in-library decode, not output encoding.
  const auto tGen = std::chrono::steady_clock::now();

  qvac_lib_inference_addon_sd::SdVideoFrames frames(rawFrames, numFramesOut);
  // RAII ownership of the optional LTX-2 audio waveform (null for Wan and for
  // LTX runs without an audio VAE). The new 5-arg generate_video() hands the
  // caller ownership of this buffer; wrap it so every exit path frees it.
  // It is muxed into the AVI as a second (IEEE-float) stream below.
  std::unique_ptr<sd_audio_t, decltype(&free_sd_audio)> audio(
      rawAudio, &free_sd_audio);

  // If cancelled during the sampler, surface as an exception for the same
  // reason as the image path: a "successful" completion with zero frames
  // would be misleading. Typed Cancelled status (see image path above for
  // the 3-arg ctor rationale).
  if (cancelRequested_.load()) {
    throw sd_errors::makeCancelledError();
  }

  if (!genOk)
    throw StatusError(
        general_error::InternalError, "processVideo: generate_video() failed");

  if (frames.empty())
    throw StatusError(
        general_error::InternalError,
        "processVideo: generate_video() returned no frames");

  // -- Fan out per-frame PNGs (opt-in) --------------------------------------
  if (job.frameCallback) {
    for (int i = 0; i < frames.count(); ++i) {
      if (!frames[i].data)
        continue;
      auto png = image_codec::encodeToPng(frames[i]);
      if (!png.empty()) {
        job.frameCallback(png, i, frames.count());
      }
    }
  }

  // -- Encode AVI and deliver ----------------------------------------------
  // audio.get() is null for Wan / silent runs, yielding a video-only AVI.
  auto avi = qvac_lib_inference_addon_sd::encodeFramesToAvi(
      frames.data(),
      frames.count(),
      effectiveVideoFps,
      /*jpegQuality=*/90,
      audio.get());

  if (!avi.empty() && job.outputCallback) {
    job.outputCallback(avi);
  }

  const auto t1 = std::chrono::steady_clock::now();

  // -- Accumulate cumulative counters ---------------------------------------
  const int64_t genMsI = static_cast<int64_t>(
      std::chrono::duration<double, std::milli>(t1 - t0).count());
  stats_.totalGenerationMs += genMsI;
  stats_.totalWallMs += genMsI;
  // A Wan 2.2 A14B run consumes both expert schedules. Single-expert paths
  // only count the primary schedule. -1 is the native A14B sentinel that
  // derives the split from moe_boundary, not a separately counted schedule.
  stats_.totalSteps += vid.sampleSteps;
  if (hasHighNoiseExpert && vid.highNoiseSteps > 0)
    stats_.totalSteps += vid.highNoiseSteps;
  stats_.totalGenerations++;
  stats_.totalVideos++;
  stats_.totalVideoFrames += frames.count();
  // Count pixels over all frames -- useful for megapixel/s rate derivation.
  stats_.totalPixels += static_cast<int64_t>(vid.width) *
                        static_cast<int64_t>(vid.height) * frames.count();

  // -- Build runtime stats --------------------------------------------------
  lastStats_.clear();
  lastStats_.emplace_back("modelLoadMs", stats_.modelLoadMs);
  lastStats_.emplace_back("generationMs", genMsI);
  lastStats_.emplace_back("totalGenerationMs", stats_.totalGenerationMs);
  lastStats_.emplace_back("totalWallMs", stats_.totalWallMs);
  lastStats_.emplace_back("totalSteps", stats_.totalSteps);
  lastStats_.emplace_back("totalGenerations", stats_.totalGenerations);
  lastStats_.emplace_back("totalImages", stats_.totalImages);
  lastStats_.emplace_back("totalPixels", stats_.totalPixels);
  lastStats_.emplace_back("totalVideos", stats_.totalVideos);
  lastStats_.emplace_back("totalVideoFrames", stats_.totalVideoFrames);
  lastStats_.emplace_back("width", static_cast<int64_t>(vid.width));
  lastStats_.emplace_back("height", static_cast<int64_t>(vid.height));
  lastStats_.emplace_back("seed", vid.seed);
  lastStats_.emplace_back("videoFrames", static_cast<int64_t>(frames.count()));
  lastStats_.emplace_back("fps", static_cast<int64_t>(effectiveVideoFps));
  // LTX-2 audio: 0/1 flag + sample rate (0 when no audio track was produced).
  lastStats_.emplace_back("hasAudio", audio ? 1 : 0);
  lastStats_.emplace_back(
      "audioSampleRate", audio ? static_cast<int64_t>(audio->sample_rate) : 0);

  // Phase breakdown derived from progress-callback boundaries.
  const PhaseStats phase = computePhaseStats(t0, tGen);
  lastStats_.emplace_back("conditionerMs", phase.conditionerMs);
  lastStats_.emplace_back("denoiseMs", phase.denoiseMs);
  lastStats_.emplace_back("vaeMs", phase.vaeMs);
  lastStats_.emplace_back("stepsPerSecond", phase.stepsPerSecond);

  // Post-generate work (per-frame PNG fan-out, AVI encode + audio mux, output
  // callback) that runs after generate_video() returns but still counts toward
  // generationMs. Emitting it makes the phase breakdown exhaustive:
  //   conditionerMs + denoiseMs + vaeMs + postProcessMs == generationMs.
  const double postProcessMs =
      std::chrono::duration<double, std::milli>(t1 - tGen).count();
  lastStats_.emplace_back("postProcessMs", postProcessMs);

  return std::any{};
}

// ---------------------------------------------------------------------------
// cancel / runtimeStats
// ---------------------------------------------------------------------------

void SdModel::cancel() const { cancelRequested_.store(true); }

qvac_lib_inference_addon_cpp::RuntimeStats SdModel::runtimeStats() const {
  return lastStats_;
}

sd_image_t SdModel::upscaleImage(const sd_image_t& inputImage, int repeats) {
  return upscaler_.upscaleImage(
      inputImage, repeats, [this]() { return cancelRequested_.load(); });
}
