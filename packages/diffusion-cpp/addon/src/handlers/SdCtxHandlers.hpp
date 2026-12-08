#pragma once

#include <cstdint>
#include <functional>
#include <limits>
#include <string>
#include <unordered_map>

#include <inference-addon-cpp/Errors.hpp>
#include <stable-diffusion.h>

#include "utils/ImageCodec.hpp"

namespace qvac_lib_inference_addon_sd {

/**
 * All load-time configuration for the stable-diffusion context.
 *
 * Populated in two steps inside AddonJs::createInstance:
 *   1. Paths set directly from JS args (path, clipLPath, llmPath, ...)
 *   2. Config options resolved via applySdCtxHandlers(config, configMap)
 *
 * Consumed once in SdModel::load() where new_sd_ctx() is called.
 *
 * Supported models:
 *   SD1.x        -- uses modelPath (all-in-one .ckpt / .safetensors / GGUF)
 *   SD2.x        -- same as SD1, add prediction="v" to the config
 *   SDXL         -- uses modelPath (all-in-one GGUF); set
 * force_sdxl_vae_conv_scale if needed SD3 Medium   -- all-in-one GGUF via
 * modelPath (CLIP-L, CLIP-G, T5-XXL baked in) OR split layout:
 * diffusionModelPath + clipLPath + clipGPath + t5XxlPath FLUX.2 [klein] -- uses
 * diffusionModelPath + llmPath (Qwen3) + vaePath
 * Ideogram 4    -- diffusionModelPath + uncondDiffusionModelPath (CFG) +
 *                  llmPath (Qwen3-VL) + vaePath (FLUX.2-family VAE)
 * Wan 2.1 I2V   -- diffusionModelPath + t5XxlPath (UMT5-XXL) + vaePath
 *                  + clipVisionPath (OpenCLIP ViT-H/14, required for I2V)
 */
struct SdCtxConfig {
  // -- Model file paths -------------------------------------------------------
  // All paths are absolute; empty string = not used.

  std::string modelPath; // model_path            -- SD1.x/SD2.x/SDXL/SD3
                         // all-in-one checkpoint
  std::string diffusionModelPath; // diffusion_model_path  -- FLUX.2 [klein] or
                                  // SD3 pure diffusion GGUF. For Wan 2.1 this
                                  // holds the single expert; for Wan 2.2 this
                                  // holds the low-noise expert.
  std::string highNoiseDiffusionModelPath; // high_noise_diffusion_model_path
                                           // -- Wan 2.2 high-noise expert.
                                           // Leave empty for Wan 2.1 / all
                                           // non-Wan models.
  std::string uncondDiffusionModelPath;    // uncond_diffusion_model_path
                                           // -- Ideogram 4 unconditional (CFG)
                                           // diffusion model. Loaded alongside
                                           // diffusionModelPath so real
                                           // classifier-free guidance works.
                                           // Empty for all other models.
  std::string clipLPath; // clip_l_path           -- CLIP-L text encoder (SD3
                         // split / SDXL)
  std::string clipGPath; // clip_g_path           -- CLIP-G text encoder (SD3
                         // split / SDXL)
  std::string t5XxlPath; // t5xxl_path            -- T5-XXL text encoder (SD3
                         // split) or UMT5-XXL text encoder (Wan 2.1 / Wan 2.2)
  std::string
      llmPath; // llm_path              -- LLM text encoder (FLUX.2 -> Qwen3)
  std::string
      vaePath; // vae_path              -- standalone VAE decoder weights
  std::string llmVisionPath;  // llm_vision_path -- LLM vision projector
  std::string tokenizerPath;  // external tokenizer.json (e.g. MOSS-Image)
  std::string clipVisionPath; // clip_vision_path     -- CLIP vision encoder
                              // (OpenCLIP ViT-H/14) for Wan 2.1 I2V
  std::string esrganPath; // ESRGAN upscaler model for post-generation upscale
  std::string coremlUnetPath;
  std::string coremlDiffusionPath;
  std::string coremlTextEncoderPath;
  std::string coremlTaeDecoderPath;
  std::string taesdPath; // Tiny AutoEncoder decoder/preview weights
  // -- LTX-2 (LTXAV) video model inputs --------------------------------------
  // LTX-2 reuses diffusionModelPath (diffusion transformer), llmPath (Gemma
  // text encoder) and vaePath (video VAE). These two are LTX-only extras:
  std::string audioVaePath; // audio_vae_path        -- LTX-2 audio VAE decoder
  std::string embeddingsConnectorsPath; // embeddings_connectors_path -- LTX-2
                                        // text-embedding connector weights

  // -- Compute ---------------------------------------------------------------
  int nThreads = -1; // n_threads:            -1 = auto-detect physical cores
  bool flashAttn = false; // flash_attn:           full-model flash attention
  bool diffusionFlashAttn =
      true; // diffusion_flash_attn: flash attention on diffusion only
  std::string performanceProfile = "auto";
  int performanceMaxWidth = 0;
  int performanceMaxHeight = 0;
  int performanceMaxFrames = 0;
  bool explicitFlashAttention = false;
  bool explicitVaeConvDirect = false;
  bool explicitTensorTypeRules = false;

  // -- Memory management -----------------------------------------------------
  bool mmap = false;         // enable_mmap:           memory-map the GGUF file
  bool offloadToCpu = false; // legacy compatibility: maps params to CPU
  std::string backendSpec; // runtime module assignment, e.g. diffusion=vulkan0
  std::string
      paramsBackendSpec;      // parameter residency: cpu, disk, or assignments
  std::string maxVramSpec;    // graph-cut VRAM budget in GiB or assignments
  bool streamLayers = false;  // layer residency/prefetch on top of maxVramSpec
  std::string device = "gpu"; // "cpu" or "gpu" -- selects compute backend
  // Optional GPU pick when device == "gpu": a device index, "integrated", or
  // "dedicated" (the discrete GPU with the most VRAM). Empty = let the backend
  // choose. Resolved to a concrete ggml device backend name in SdModel::load().
  std::string mainGpu;
  bool vaeAutoCpuFallback = false; // preflight oversized VAE GPU graphs
  float vaeAutoCpuFallbackMemoryRatio = 0.9f;
  // Addon-level contract: when true, encoder-dependent jobs (e.g. LTX
  // reference conditioning) are rejected before dispatch. The 2026-08-11
  // engine always keeps VAE encoder weights (its sd_ctx_params_t has no
  // vae_decode_only), so this no longer saves memory; it is parsed for
  // config-surface stability and addon-side validation only.
  bool vaeDecodeOnly = false;
  uint64_t maxImagePixels = image_codec::MAX_DECODED_PIXELS;
  uint64_t maxJobPixels = image_codec::MAX_JOB_DECODED_PIXELS;

  // -- Precision -------------------------------------------------------------
  sd_type_t wtype =
      SD_TYPE_COUNT; // global weight type override; COUNT = auto (use GGUF)
  std::string tensorTypeRules; // per-tensor rules e.g. "^vae.=f16,model.=q8_0"

  // -- Sampling RNG (Random Number Generator) --------------------------------
  // CUDA_RNG = philox RNG (default in sd_ctx_params_init; not GPU-specific
  // despite the name) RNG_TYPE_COUNT = auto for sampler RNG
  rng_type_t rngType = CUDA_RNG;              // rng_type
  rng_type_t samplerRngType = RNG_TYPE_COUNT; // sampler_rng_type

  // -- Prediction type -------------------------------------------------------
  // PREDICTION_COUNT = auto-detect from model GGUF metadata (recommended).
  // Override if the GGUF lacks metadata (community conversions often do):
  //   EPS_PRED        -> SD1.x
  //   V_PRED          -> SD2.x
  //   FLOW_PRED       -> SD3 (flow matching)
  prediction_t prediction = PREDICTION_COUNT; // auto
  // prediction='flux2_flow' is accepted for config-surface stability: the
  // engine auto-detects FLUX.2 from the weights (no prediction override
  // exists for it any more), and this flag keeps driving the addon's FLUX.2
  // in-context reference handling (ref_images / fusion mode).
  bool flux2Requested = false;

  // -- LoRA (Low-Rank Adaptation) apply mode ---------------------------------
  lora_apply_mode_t loraApplyMode = LORA_APPLY_AUTO;

  // -- Flow matching (FLUX, SD3) ---------------------------------------------
  // INFINITY = use the model's embedded flow_shift value (recommended).
  // Override only to tune noise-schedule quality.
  float flowShift = std::numeric_limits<float>::infinity();

  // -- Convolution kernel options --------------------------------------------
  bool diffusionConvDirect = true; // ggml_conv2d_direct in diffusion model
  bool vaeConvDirect = true;       // ggml_conv2d_direct in VAE

  // -- SDXL compatibility ----------------------------------------------------
  bool forceSDXLVaeConvScale = false; // force SDXL VAE conv scale (compat fix)

  // -- Preview callback -------------------------------------------------------
  // Opt-in, ctx-level toggle for mid-denoising preview frames.
  //
  // NOTE: These options are currently PARSED AND VALIDATED but NOT YET WIRED.
  // SdModel does not call sd_set_preview_callback() yet, so setting
  // previewMode has no effect and no preview events are emitted to JS. The
  // fields are kept so the config surface is stable for when the callback is
  // wired up (TODO: forward intermediate sd_image_t frames to JS as PNG
  // bytes, one event per fire, every previewInterval steps).
  //
  // Modes (preview_t from stable-diffusion.h):
  //   PREVIEW_NONE  -- disabled (default; zero overhead)
  //   PREVIEW_PROJ  -- cheap linear projection of latents (fast, blurry)
  //   PREVIEW_TAE   -- Tiny AutoEncoder (requires taesdPath; mid quality)
  //   PREVIEW_VAE   -- full VAE decode every N steps (slowest, highest quality)
  preview_t previewMode = PREVIEW_NONE;
  int previewInterval = 1;     // fire every N diffusion steps (>= 1)
  bool previewDenoised = true; // include denoised x0 preview
  bool previewNoisy = false;   // also include noisy xT preview

  // -- ESRGAN upscaler -------------------------------------------------------
  static constexpr int K_DEFAULT_UPSCALER_TILE_SIZE = 128;
  int upscalerTileSize = K_DEFAULT_UPSCALER_TILE_SIZE;
  bool upscalerDirect = false;
  bool upscalerOffloadParamsToCpu = false;
  int upscalerThreads = -1;

  // -- Backend loading --------------------------------------------------------
  std::string backendsDir; // directory containing DL backend .so/.dll modules

  // -- Internal --------------------------------------------------------------
  // Historical knob from engines whose sd_ctx_params_t had
  // free_params_immediately. The 2026-08-11 engine keeps params resident for
  // the sd_ctx lifetime on its own, so this is parsed for config-surface
  // stability but no longer forwarded.
  bool freeParamsImmediately = false;
};

// -----------------------------------------------------------------------------

/**
 * Handler function for a single configMap key.
 * Receives the config struct (by ref) and the raw string value from JS.
 * Throws qvac_errors::StatusError on invalid input.
 */
using SdCtxHandlerFn = std::function<void(SdCtxConfig&, const std::string&)>;
using SdCtxHandlersMap = std::unordered_map<std::string, SdCtxHandlerFn>;

/** All supported load-time config keys and their handlers. */
extern const SdCtxHandlersMap SD_CTX_HANDLERS;

/** True when a params_backend assignment contains the disk backend. */
bool paramsBackendSpecUsesDisk(const std::string& spec);
/**
 * True when the final whole-spec params_backend default differs from CPU.
 *
 * The engine accepts a bare backend name and assignments to "*", "all", or
 * "default" as whole-spec defaults. The last default wins, so any of these
 * entries can replace the "*=cpu" that offload_to_cpu contributes. Callers use
 * the final value so an equivalent CPU default does not produce an error.
 */
bool paramsBackendSpecOverridesCpuDefault(const std::string& spec);
/**
 * True when a max_vram spec syntactically declares a non-zero budget.
 *
 * Repeated defaults and backend assignments follow the engine's last-write-wins
 * order. This does not resolve the selected runtime backend or automatic
 * negative budgets because the engine determines those from the initialized
 * backend and its free memory. An unparseable value reads as non-zero because
 * the engine rejects it with a specific error.
 */
bool maxVramSpecHasNonZeroBudget(const std::string& spec);

void validateWorldPlacement(
    const std::string& paramsBackend, const std::string& maxVram);

bool worldFitPlacementSupported(
    const std::string& backend, const std::string& paramsBackend,
    const std::string& maxVram);
/** Prepends the offload_to_cpu default before explicit module assignments. */
std::string
effectiveParamsBackendSpec(const std::string& explicitSpec, bool offloadToCpu);

/**
 * Apply SD_CTX_HANDLERS to configMap, writing results into config.
 * Unknown keys are silently ignored (forward compatibility), except for the
 * removed CPU-placement options, which throw with migration guidance.
 */
void applySdCtxHandlers(
    SdCtxConfig& config,
    const std::unordered_map<std::string, std::string>& configMap);

} // namespace qvac_lib_inference_addon_sd
