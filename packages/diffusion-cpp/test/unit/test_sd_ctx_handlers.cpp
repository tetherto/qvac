#include <string>
#include <unordered_map>

#include <gtest/gtest.h>

#include "handlers/SdCtxHandlers.hpp"
#include "utils/LoggingMacros.hpp"
#include "utils/ModuleBackendsDir.hpp"

using namespace qvac_lib_inference_addon_sd;
using namespace qvac_errors;

namespace {

TEST(SdCtxHandlers, LegacyBackendsDirectoryIsIgnoredByDiscovery) {
  const auto discovered = resolveBackendsDir("");
  EXPECT_FALSE(discovered.empty());
  EXPECT_EQ(resolveBackendsDir("untrusted/backends"), discovered);
}

static SdCtxConfig applyOne(const std::string& key, const std::string& value) {
  SdCtxConfig cfg;
  applySdCtxHandlers(
      cfg, std::unordered_map<std::string, std::string>{{key, value}});
  return cfg;
}

static void expectRemovedBackendOption(
    const std::string& key, const std::string& guidance) {
  for (const auto* value : {"true", "1", "maybe"}) {
    try {
      applyOne(key, value);
      FAIL() << key << " should be rejected when set to " << value;
    } catch (const StatusError& error) {
      EXPECT_EQ(
          std::string(error.what()),
          key + " is no longer supported. " + guidance);
    }
  }
  for (const auto* value : {"false", "0"}) {
    try {
      applyOne(key, value);
      FAIL() << key << " should be rejected when set to " << value;
    } catch (const StatusError& error) {
      EXPECT_EQ(
          std::string(error.what()),
          key + " is no longer supported. Remove it; no replacement is needed "
                "when it is false.");
    }
  }
}

} // namespace

TEST(SdCtxHandlers_Prediction, SupportedValuesMapAndUnknownThrows) {
  EXPECT_EQ(applyOne("prediction", "").prediction, PREDICTION_COUNT);
  EXPECT_EQ(applyOne("prediction", "auto").prediction, PREDICTION_COUNT);
  EXPECT_EQ(applyOne("prediction", "eps").prediction, EPS_PRED);
  EXPECT_EQ(applyOne("prediction", "v").prediction, V_PRED);
  EXPECT_EQ(applyOne("prediction", "edm_v").prediction, EDM_V_PRED);
  EXPECT_EQ(applyOne("prediction", "flow").prediction, FLOW_PRED);
  // flux2_flow: no engine prediction override exists; the value maps to auto
  // and raises the addon's FLUX.2 flag instead.
  EXPECT_EQ(applyOne("prediction", "flux2_flow").prediction, PREDICTION_COUNT);
  EXPECT_TRUE(applyOne("prediction", "flux2_flow").flux2Requested);
  EXPECT_FALSE(applyOne("prediction", "auto").flux2Requested);
  EXPECT_THROW(applyOne("prediction", "flux_flow"), StatusError);

  SdCtxConfig cfg;
  EXPECT_THROW(
      applySdCtxHandlers(
          cfg,
          std::unordered_map<std::string, std::string>{
              {"prediction", "bogus"}}),
      StatusError);
}

TEST(SdCtxHandlers_ImageLimits, DefaultsOverridesAndInvalidValues) {
  const SdCtxConfig defaults;
  EXPECT_EQ(defaults.maxImagePixels, 64ULL * 1024 * 1024);
  EXPECT_EQ(defaults.maxJobPixels, 128ULL * 1024 * 1024);
  EXPECT_EQ(
      applyOne("max_image_pixels", "268435456").maxImagePixels, 268435456U);
  EXPECT_EQ(applyOne("max_job_pixels", "268435456").maxJobPixels, 268435456U);
  for (const auto* value : {"0", "-1", "12x", "268435457"}) {
    EXPECT_THROW(applyOne("max_image_pixels", value), StatusError);
  }
  for (const auto* value : {"0", "-1", "12x", "2147483648"}) {
    EXPECT_THROW(applyOne("max_job_pixels", value), StatusError);
  }
}

TEST(SdCtxHandlers_Type, SupportedValuesMapAndUnknownThrows) {
  EXPECT_EQ(applyOne("type", "").wtype, SD_TYPE_COUNT);
  EXPECT_EQ(applyOne("type", "auto").wtype, SD_TYPE_COUNT);
  EXPECT_EQ(applyOne("type", "f32").wtype, SD_TYPE_F32);
  EXPECT_EQ(applyOne("type", "f16").wtype, SD_TYPE_F16);
  EXPECT_EQ(applyOne("type", "bf16").wtype, SD_TYPE_BF16);
  EXPECT_EQ(applyOne("type", "q4_0").wtype, SD_TYPE_Q4_0);
  EXPECT_EQ(applyOne("type", "q4_1").wtype, SD_TYPE_Q4_1);
  EXPECT_EQ(applyOne("type", "q4_k").wtype, SD_TYPE_Q4_K);
  EXPECT_EQ(applyOne("type", "q5_0").wtype, SD_TYPE_Q5_0);
  EXPECT_EQ(applyOne("type", "q5_1").wtype, SD_TYPE_Q5_1);
  EXPECT_EQ(applyOne("type", "q5_k").wtype, SD_TYPE_Q5_K);
  EXPECT_EQ(applyOne("type", "q6_k").wtype, SD_TYPE_Q6_K);
  EXPECT_EQ(applyOne("type", "q8_0").wtype, SD_TYPE_Q8_0);
  EXPECT_EQ(applyOne("type", "q2_k").wtype, SD_TYPE_Q2_K);
  EXPECT_EQ(applyOne("type", "q3_k").wtype, SD_TYPE_Q3_K);

  SdCtxConfig cfg;
  EXPECT_THROW(
      applySdCtxHandlers(
          cfg, std::unordered_map<std::string, std::string>{{"type", "bogus"}}),
      StatusError);
}

TEST(SdCtxHandlers_FlashAttn, ShortAndLongKeysMapTrueFalseAndInvalidThrows) {
  EXPECT_TRUE(applyOne("fa", "true").flashAttn);
  EXPECT_TRUE(applyOne("flash_attn", "1").flashAttn);
  EXPECT_FALSE(applyOne("fa", "false").flashAttn);

  SdCtxConfig cfg;
  EXPECT_THROW(
      applySdCtxHandlers(
          cfg, std::unordered_map<std::string, std::string>{{"fa", "maybe"}}),
      StatusError);
}

TEST(SdCtxHandlers_Rng, RngAndSamplerRngSupportedValuesAndUnknownThrow) {
  EXPECT_EQ(applyOne("rng", "cpu").rngType, CPU_RNG);
  EXPECT_EQ(applyOne("rng", "cuda").rngType, CUDA_RNG);
  EXPECT_EQ(applyOne("rng", "std_default").rngType, STD_DEFAULT_RNG);

  EXPECT_EQ(applyOne("sampler_rng", "cpu").samplerRngType, CPU_RNG);
  EXPECT_EQ(applyOne("sampler_rng", "cuda").samplerRngType, CUDA_RNG);
  EXPECT_EQ(
      applyOne("sampler_rng", "std_default").samplerRngType, STD_DEFAULT_RNG);

  SdCtxConfig cfgA;
  EXPECT_THROW(
      applySdCtxHandlers(
          cfgA, std::unordered_map<std::string, std::string>{{"rng", "bogus"}}),
      StatusError);

  SdCtxConfig cfgB;
  EXPECT_THROW(
      applySdCtxHandlers(
          cfgB,
          std::unordered_map<std::string, std::string>{
              {"sampler_rng", "bogus"}}),
      StatusError);
}

TEST(SdCtxHandlers_LoraApplyMode, SupportedValuesAndUnknownThrows) {
  EXPECT_EQ(applyOne("lora_apply_mode", "auto").loraApplyMode, LORA_APPLY_AUTO);
  EXPECT_EQ(
      applyOne("lora_apply_mode", "immediately").loraApplyMode,
      LORA_APPLY_IMMEDIATELY);
  EXPECT_EQ(
      applyOne("lora_apply_mode", "at_runtime").loraApplyMode,
      LORA_APPLY_AT_RUNTIME);

  SdCtxConfig cfg;
  EXPECT_THROW(
      applySdCtxHandlers(
          cfg,
          std::unordered_map<std::string, std::string>{
              {"lora_apply_mode", "bogus"}}),
      StatusError);
}

TEST(SdCtxHandlers_Threads, ValidIntegerAndInvalidThrows) {
  EXPECT_EQ(applyOne("threads", "8").nThreads, 8);
  EXPECT_EQ(applyOne("threads", "-1").nThreads, -1);

  for (const auto* value : {"0", "-2", "1.5", "abc"}) {
    SdCtxConfig cfg;
    EXPECT_THROW(
        applySdCtxHandlers(
            cfg,
            std::unordered_map<std::string, std::string>{{"threads", value}}),
        StatusError);
  }
}

TEST(SdCtxHandlers_MemoryFlags, BoolKeysMapAndInvalidThrow) {
  EXPECT_FALSE(SdCtxConfig{}.vaeDecodeOnly);
  EXPECT_TRUE(applyOne("mmap", "true").mmap);
  EXPECT_TRUE(applyOne("offload_to_cpu", "1").offloadToCpu);
  EXPECT_EQ(
      applyOne("backend", "diffusion=vulkan0").backendSpec,
      "diffusion=vulkan0");
  EXPECT_EQ(
      applyOne("params_backend", "diffusion=cpu").paramsBackendSpec,
      "diffusion=cpu");
  EXPECT_EQ(applyOne("max_vram", "vulkan0=8").maxVramSpec, "vulkan0=8");
  EXPECT_TRUE(applyOne("stream_layers", "true").streamLayers);
  EXPECT_FALSE(SdCtxConfig{}.streamLayers);
  EXPECT_THROW(applyOne("stream_layers", "maybe"), StatusError);
  EXPECT_EQ(SD_CTX_HANDLERS.count("control_net_cpu"), 0U);
  EXPECT_EQ(SD_CTX_HANDLERS.count("clip_on_cpu"), 0U);
  EXPECT_EQ(SD_CTX_HANDLERS.count("vae_on_cpu"), 0U);
  expectRemovedBackendOption(
      "control_net_cpu",
      "Use backend=controlnet=cpu to run the ControlNet graph on CPU.");
  expectRemovedBackendOption(
      "clip_on_cpu",
      "Use params_backend=te=cpu to keep text encoder parameters in CPU RAM, "
      "or backend=te=cpu to run its graph on CPU.");
  expectRemovedBackendOption(
      "vae_on_cpu",
      "Use params_backend=vae=cpu to keep VAE parameters in CPU RAM, or "
      "backend=vae=cpu to run its graph on CPU.");
  EXPECT_TRUE(applyOne("vae_auto_cpu_fallback", "true").vaeAutoCpuFallback);
  EXPECT_FLOAT_EQ(
      applyOne("vae_auto_cpu_fallback_memory_ratio", "0.75")
          .vaeAutoCpuFallbackMemoryRatio,
      0.75f);
  EXPECT_THROW(
      applyOne("vae_auto_cpu_fallback_memory_ratio", "1.1"), StatusError);
  EXPECT_TRUE(applyOne("vae_decode_only", "true").vaeDecodeOnly);

  SdCtxConfig cfg;
  EXPECT_THROW(
      applySdCtxHandlers(
          cfg, std::unordered_map<std::string, std::string>{{"mmap", "maybe"}}),
      StatusError);

  SdCtxConfig decodeOnlyCfg;
  EXPECT_THROW(
      applySdCtxHandlers(
          decodeOnlyCfg,
          std::unordered_map<std::string, std::string>{
              {"vae_decode_only", "maybe"}}),
      StatusError);
}

TEST(SdCtxHandlers_MemoryFlags, DetectsDiskParameterAssignments) {
  EXPECT_TRUE(paramsBackendSpecUsesDisk("disk"));
  EXPECT_TRUE(paramsBackendSpecUsesDisk("diffusion=disk"));
  EXPECT_TRUE(paramsBackendSpecUsesDisk("te=cpu, diffusion = DISK"));
  EXPECT_TRUE(paramsBackendSpecUsesDisk("vae=cpu, default=disk"));
  EXPECT_TRUE(paramsBackendSpecUsesDisk("cpu,disk"));
  EXPECT_TRUE(paramsBackendSpecUsesDisk("diffusion=cpu,diffusion=disk"));
  EXPECT_TRUE(paramsBackendSpecUsesDisk("te=cpu,clip=disk"));
  EXPECT_FALSE(paramsBackendSpecUsesDisk(""));
  EXPECT_FALSE(paramsBackendSpecUsesDisk("cpu"));
  EXPECT_FALSE(paramsBackendSpecUsesDisk("disk,cpu"));
  EXPECT_FALSE(paramsBackendSpecUsesDisk("diffusion=disk,diffusion=cpu"));
  EXPECT_FALSE(paramsBackendSpecUsesDisk("clip=disk,te=cpu"));
  EXPECT_FALSE(paramsBackendSpecUsesDisk("diffusion=cpu,vae=vulkan0"));
  EXPECT_FALSE(paramsBackendSpecUsesDisk("diffusion=diskette"));
}

TEST(SdCtxHandlers_MemoryFlags, ComposesOffloadDefaultWithExplicitAssignments) {
  EXPECT_EQ(effectiveParamsBackendSpec("", false), "");
  EXPECT_EQ(
      effectiveParamsBackendSpec("diffusion=disk", false), "diffusion=disk");
  EXPECT_EQ(effectiveParamsBackendSpec("", true), "*=cpu");
  EXPECT_EQ(effectiveParamsBackendSpec("te=disk", true), "*=cpu,te=disk");
  // Pins the precedence this package relies on: the engine lets an explicit
  // module entry beat a wildcard regardless of order, so prepending is safe.
  // Without this a change from prepend to append would pass every other
  // assertion here while inverting the semantics the feature rests on.
  EXPECT_EQ(effectiveParamsBackendSpec("*=cuda0", true), "*=cpu,*=cuda0");
  EXPECT_EQ(effectiveParamsBackendSpec("cuda0", true), "*=cpu,cuda0");
}

TEST(SdCtxHandlers_MemoryFlags, DetectsCpuDefaultOverrides) {
  // The engine treats bare names and these three assignment aliases as the
  // same whole-spec default. The last default replaces offload_to_cpu's
  // wildcard instead of composing with it per module.
  EXPECT_TRUE(paramsBackendSpecOverridesCpuDefault("cuda0"));
  EXPECT_TRUE(paramsBackendSpecOverridesCpuDefault("disk"));
  EXPECT_TRUE(paramsBackendSpecOverridesCpuDefault("te=cpu,cuda0"));
  EXPECT_TRUE(paramsBackendSpecOverridesCpuDefault(" te=cpu , cuda0 "));
  EXPECT_TRUE(paramsBackendSpecOverridesCpuDefault("*=cuda0"));
  EXPECT_TRUE(paramsBackendSpecOverridesCpuDefault("ALL=cuda0"));
  EXPECT_TRUE(paramsBackendSpecOverridesCpuDefault(" Default = cuda0 "));
  EXPECT_TRUE(paramsBackendSpecOverridesCpuDefault("cpu,disk"));
  EXPECT_FALSE(paramsBackendSpecOverridesCpuDefault("disk,cpu"));
  EXPECT_FALSE(paramsBackendSpecOverridesCpuDefault("cpu"));
  EXPECT_FALSE(paramsBackendSpecOverridesCpuDefault("*=cpu"));
  EXPECT_FALSE(paramsBackendSpecOverridesCpuDefault("all=cpu,te=disk"));
  EXPECT_FALSE(paramsBackendSpecOverridesCpuDefault("default=CPU"));
  EXPECT_FALSE(paramsBackendSpecOverridesCpuDefault(""));
  EXPECT_FALSE(paramsBackendSpecOverridesCpuDefault("te=cpu"));
  EXPECT_FALSE(paramsBackendSpecOverridesCpuDefault("te=cpu,,vae=cpu"));
}

TEST(SdCtxHandlers_MemoryFlags, DetectsSyntacticNonzeroMaxVramBudget) {
  EXPECT_TRUE(maxVramSpecHasNonZeroBudget("6"));
  EXPECT_TRUE(maxVramSpecHasNonZeroBudget("-1"));
  EXPECT_TRUE(maxVramSpecHasNonZeroBudget("cuda0=6,vulkan0=4"));
  EXPECT_TRUE(maxVramSpecHasNonZeroBudget("0,6"));
  EXPECT_TRUE(maxVramSpecHasNonZeroBudget("cuda0=0,cuda0=6"));
  // This helper deliberately does not claim that the active backend resolves
  // to a budget. Only the engine can resolve this mixed assignment.
  EXPECT_TRUE(maxVramSpecHasNonZeroBudget("cuda0=0,vulkan0=4"));
  // Unparseable values belong to the engine, which rejects them with a
  // specific error; reading them as "no budget" here would pre-empt that with
  // an unrelated warning.
  EXPECT_TRUE(maxVramSpecHasNonZeroBudget("nonsense"));
  // Every spelling of "no budget". The guard this replaced tested the spec for
  // emptiness, so it missed all but the first of these -- including "0", which
  // the README documents as the default value of max_vram.
  EXPECT_FALSE(maxVramSpecHasNonZeroBudget(""));
  EXPECT_FALSE(maxVramSpecHasNonZeroBudget("0"));
  EXPECT_FALSE(maxVramSpecHasNonZeroBudget("0.0"));
  EXPECT_FALSE(maxVramSpecHasNonZeroBudget("  "));
  EXPECT_FALSE(maxVramSpecHasNonZeroBudget("vulkan0=0"));
  EXPECT_FALSE(maxVramSpecHasNonZeroBudget("cuda0=0,vulkan0=0"));
  EXPECT_FALSE(maxVramSpecHasNonZeroBudget("6,0"));
  EXPECT_FALSE(maxVramSpecHasNonZeroBudget("cuda0=6,cuda0=0"));
}

TEST(SdCtxHandlers_MemoryFlags, ReportsRemovedOptionsInStableOrder) {
  SdCtxConfig cfg;
  try {
    applySdCtxHandlers(
        cfg,
        std::unordered_map<std::string, std::string>{
            {"vae_on_cpu", "true"}, {"control_net_cpu", "true"}});
    FAIL() << "removed options should be rejected";
  } catch (const StatusError& error) {
    EXPECT_EQ(
        std::string(error.what()),
        "control_net_cpu is no longer supported. Use "
        "backend=controlnet=cpu to run the ControlNet graph on CPU.");
  }
}

TEST(SdCtxHandlers_Upscaler, DefaultsAndConfigValuesMapCorrectly) {
  SdCtxConfig defaults;
  EXPECT_EQ(defaults.upscalerTileSize, 128);
  EXPECT_FALSE(defaults.upscalerDirect);
  EXPECT_FALSE(defaults.upscalerOffloadParamsToCpu);
  EXPECT_EQ(defaults.upscalerThreads, -1);

  SdCtxConfig cfg;
  applySdCtxHandlers(
      cfg,
      std::unordered_map<std::string, std::string>{
          {"upscaler_tile_size", "256"},
          {"upscaler_direct", "true"},
          {"upscaler_offload_params_to_cpu", "1"},
          {"upscaler_threads", "6"}});

  EXPECT_EQ(cfg.upscalerTileSize, 256);
  EXPECT_TRUE(cfg.upscalerDirect);
  EXPECT_TRUE(cfg.upscalerOffloadParamsToCpu);
  EXPECT_EQ(cfg.upscalerThreads, 6);

  SdCtxConfig autoThreads;
  applySdCtxHandlers(
      autoThreads,
      std::unordered_map<std::string, std::string>{{"upscaler_threads", "-1"}});
  EXPECT_EQ(autoThreads.upscalerThreads, -1);
}

TEST(SdCtxHandlers_Upscaler, InvalidTileSizeThrows) {
  SdCtxConfig cfg;
  EXPECT_THROW(
      applySdCtxHandlers(
          cfg,
          std::unordered_map<std::string, std::string>{
              {"upscaler_tile_size", "0"}}),
      StatusError);
}

TEST(SdCtxHandlers_Upscaler, InvalidThreadCountsThrow) {
  for (const auto* value : {"0", "-2", "1.5", "abc"}) {
    SdCtxConfig cfg;
    EXPECT_THROW(
        applySdCtxHandlers(
            cfg,
            std::unordered_map<std::string, std::string>{
                {"upscaler_threads", value}}),
        StatusError);
  }
}

TEST(SdCtxHandlers_ComputeAndCompatFlags, DiffusionFaDefaultIsTrue) {
  EXPECT_TRUE(SdCtxConfig{}.diffusionFlashAttn);
}

TEST(SdCtxHandlers_ComputeAndCompatFlags, ConvDirectDefaultsAreTrue) {
  EXPECT_TRUE(SdCtxConfig{}.diffusionConvDirect);
  EXPECT_TRUE(SdCtxConfig{}.vaeConvDirect);
}

TEST(
    SdCtxHandlers_ComputeAndCompatFlags,
    DiffusionFaConvAndSdxlFlagsMapAndInvalidThrow) {
  EXPECT_TRUE(applyOne("diffusion_fa", "true").diffusionFlashAttn);
  EXPECT_FALSE(applyOne("diffusion_fa", "false").diffusionFlashAttn);
  EXPECT_TRUE(applyOne("diffusion_conv_direct", "1").diffusionConvDirect);
  EXPECT_FALSE(applyOne("diffusion_conv_direct", "0").diffusionConvDirect);
  EXPECT_TRUE(applyOne("vae_conv_direct", "1").vaeConvDirect);
  EXPECT_FALSE(applyOne("vae_conv_direct", "0").vaeConvDirect);
  EXPECT_TRUE(
      applyOne("force_sdxl_vae_conv_scale", "true").forceSDXLVaeConvScale);

  SdCtxConfig cfg;
  EXPECT_THROW(
      applySdCtxHandlers(
          cfg,
          std::unordered_map<std::string, std::string>{
              {"diffusion_conv_direct", "bogus"}}),
      StatusError);
}

TEST(
    SdCtxHandlers_PassthroughAndFloat,
    DeviceTensorRulesBackendsDirAndFlowShift) {
  EXPECT_EQ(applyOne("device", "cpu").device, "cpu");
  EXPECT_EQ(
      applyOne("tensor_type_rules", "^vae.=f16").tensorTypeRules, "^vae.=f16");
  EXPECT_EQ(
      applyOne("backendsDir", "/tmp/backends").backendsDir, "/tmp/backends");
  EXPECT_FLOAT_EQ(applyOne("flow_shift", "1.25").flowShift, 1.25f);

  SdCtxConfig cfg;
  EXPECT_THROW(
      applySdCtxHandlers(
          cfg,
          std::unordered_map<std::string, std::string>{
              {"flow_shift", "bogus"}}),
      StatusError);
}

TEST(SdCtxHandlers_Verbosity, SupportedLevelsSetGlobalVerbosity) {
  logging::g_verbosityLevel =
      qvac_lib_inference_addon_cpp::logger::Priority::ERROR;

  SdCtxConfig cfg0;
  applySdCtxHandlers(
      cfg0, std::unordered_map<std::string, std::string>{{"verbosity", "0"}});
  EXPECT_EQ(
      logging::g_verbosityLevel.load(),
      qvac_lib_inference_addon_cpp::logger::Priority::ERROR);

  SdCtxConfig cfg1;
  applySdCtxHandlers(
      cfg1, std::unordered_map<std::string, std::string>{{"verbosity", "1"}});
  EXPECT_EQ(
      logging::g_verbosityLevel.load(),
      qvac_lib_inference_addon_cpp::logger::Priority::WARNING);

  SdCtxConfig cfg2;
  applySdCtxHandlers(
      cfg2, std::unordered_map<std::string, std::string>{{"verbosity", "2"}});
  EXPECT_EQ(
      logging::g_verbosityLevel.load(),
      qvac_lib_inference_addon_cpp::logger::Priority::INFO);

  SdCtxConfig cfg3;
  applySdCtxHandlers(
      cfg3, std::unordered_map<std::string, std::string>{{"verbosity", "3"}});
  EXPECT_EQ(
      logging::g_verbosityLevel.load(),
      qvac_lib_inference_addon_cpp::logger::Priority::DEBUG);
}

TEST(SdCtxHandlers_Verbosity, InvalidValueFallsBackToError) {
  logging::g_verbosityLevel =
      qvac_lib_inference_addon_cpp::logger::Priority::DEBUG;

  SdCtxConfig cfg;
  applySdCtxHandlers(
      cfg,
      std::unordered_map<std::string, std::string>{{"verbosity", "bogus"}});

  EXPECT_EQ(
      logging::g_verbosityLevel.load(),
      qvac_lib_inference_addon_cpp::logger::Priority::ERROR);
}

TEST(SdCtxHandlers_UnknownKeys, AreIgnored) {
  SdCtxConfig cfg;
  EXPECT_NO_THROW(applySdCtxHandlers(
      cfg,
      std::unordered_map<std::string, std::string>{{"unknown_key", "value"}}));
  EXPECT_EQ(cfg.device, "gpu");
  EXPECT_EQ(cfg.nThreads, -1);
}

// -----------------------------------------------------------------------------
// Wan support additions -- high_noise_diffusion_model_path (Wan 2.2 only) and
// preview callback configuration (optional intermediate frames during denoise).
// -----------------------------------------------------------------------------

TEST(SdCtxHandlers_HighNoisePath, DefaultsToEmptyAndIsCopied) {
  // Default: empty string -- SdModel::load() will pass nullptr to the library
  // so Wan 2.1 and all non-Wan models load unchanged.
  SdCtxConfig cfg;
  EXPECT_TRUE(cfg.highNoiseDiffusionModelPath.empty());

  // There is no SD_CTX_HANDLERS entry for the high-noise path -- it is read
  // directly from the JS args map by AddonJs::createInstance(). The only
  // invariant the handler layer enforces is that applySdCtxHandlers() does
  // not clobber a path that was set before it ran.
  cfg.highNoiseDiffusionModelPath = "/tmp/high-noise.gguf";
  applySdCtxHandlers(
      cfg, std::unordered_map<std::string, std::string>{{"threads", "4"}});
  EXPECT_EQ(cfg.highNoiseDiffusionModelPath, "/tmp/high-noise.gguf");
  EXPECT_EQ(cfg.nThreads, 4);
}

TEST(SdCtxHandlers_PreviewMode, SupportedValuesMapAndUnknownThrows) {
  EXPECT_EQ(applyOne("preview_mode", "").previewMode, PREVIEW_NONE);
  EXPECT_EQ(applyOne("preview_mode", "none").previewMode, PREVIEW_NONE);
  EXPECT_EQ(applyOne("preview_mode", "proj").previewMode, PREVIEW_PROJ);
  EXPECT_EQ(applyOne("preview_mode", "tae").previewMode, PREVIEW_TAE);
  EXPECT_EQ(applyOne("preview_mode", "vae").previewMode, PREVIEW_VAE);

  SdCtxConfig cfg;
  EXPECT_THROW(applySdCtxHandlers(cfg,
                                  std::unordered_map<std::string, std::string>{
                                      {"preview_mode", "bogus"}}),
               StatusError);
}

TEST(SdCtxHandlers_PreviewInterval, AcceptsPositiveRejectsZeroAndNegative) {
  EXPECT_EQ(applyOne("preview_interval", "1").previewInterval, 1);
  EXPECT_EQ(applyOne("preview_interval", "5").previewInterval, 5);
  EXPECT_EQ(applyOne("preview_interval", "100").previewInterval, 100);

  SdCtxConfig cfg0;
  EXPECT_THROW(applySdCtxHandlers(cfg0,
                                  std::unordered_map<std::string, std::string>{
                                      {"preview_interval", "0"}}),
               StatusError);

  SdCtxConfig cfgNeg;
  EXPECT_THROW(applySdCtxHandlers(cfgNeg,
                                  std::unordered_map<std::string, std::string>{
                                      {"preview_interval", "-1"}}),
               StatusError);

  SdCtxConfig cfgBad;
  EXPECT_THROW(applySdCtxHandlers(cfgBad,
                                  std::unordered_map<std::string, std::string>{
                                      {"preview_interval", "abc"}}),
               StatusError);
}

TEST(SdCtxHandlers_PreviewBoolFlags, DenoisedAndNoisyMapAndInvalidThrow) {
  // preview_denoised: defaults to true, can be toggled off
  EXPECT_TRUE(applyOne("preview_denoised", "true").previewDenoised);
  EXPECT_FALSE(applyOne("preview_denoised", "false").previewDenoised);
  EXPECT_TRUE(applyOne("preview_denoised", "1").previewDenoised);
  EXPECT_FALSE(applyOne("preview_denoised", "0").previewDenoised);

  // preview_noisy: defaults to false, can be toggled on
  EXPECT_TRUE(applyOne("preview_noisy", "true").previewNoisy);
  EXPECT_FALSE(applyOne("preview_noisy", "false").previewNoisy);

  SdCtxConfig cfgA;
  EXPECT_THROW(applySdCtxHandlers(cfgA,
                                  std::unordered_map<std::string, std::string>{
                                      {"preview_denoised", "maybe"}}),
               StatusError);

  SdCtxConfig cfgB;
  EXPECT_THROW(applySdCtxHandlers(cfgB,
                                  std::unordered_map<std::string, std::string>{
                                      {"preview_noisy", "maybe"}}),
               StatusError);
}

TEST(SdCtxHandlers_PreviewDefaults, AreNoneOneTrueFalse) {
  SdCtxConfig cfg;
  EXPECT_EQ(cfg.previewMode, PREVIEW_NONE);
  EXPECT_EQ(cfg.previewInterval, 1);
  EXPECT_TRUE(cfg.previewDenoised);
  EXPECT_FALSE(cfg.previewNoisy);
}
