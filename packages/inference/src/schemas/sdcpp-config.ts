import { z } from 'zod'
import { modelSrcInputSchema } from '@/schemas/model-src-utils'
import { trackedRequestSchema } from '@/schemas/request-base'
import { base64String } from '@/schemas/base64'

const ABSOLUTE_PATH_PATTERN = /^(\/|[A-Za-z]:[\\/]|\\\\)/

const base64StringSchema = base64String().min(1)

const positiveInt32Schema = z.number().int().positive().max(2147483647)

const samplingMethodSchema = z.enum([
  'euler',
  'euler_a',
  'heun',
  'dpm2',
  'dpm++2m',
  'dpm++2mv2',
  'dpm++2s_a',
  'lcm',
  'ipndm',
  'ipndm_v',
  'ddim_trailing',
  'tcd',
  'res_multistep',
  'res_2s'
])

const scheduleTypeSchema = z.enum([
  'discrete',
  'karras',
  'exponential',
  'ays',
  'gits',
  'sgm_uniform',
  'simple',
  'lcm',
  'smoothstep',
  'kl_optimal',
  'bong_tangent'
])

const imageScheduleTypeSchema = z.enum([...scheduleTypeSchema.options, 'flux'])

const videoScheduleTypeSchema = z.enum([...scheduleTypeSchema.options, 'ltx2'])

const customSigmasSchema = z
  .array(
    z
      .number()
      .min(0)
      .max(3.4028234663852886e38)
      .refine((value) => value === 0 || Math.fround(value) > 0, {
        message: 'customSigmas entries must not underflow to zero in float precision'
      })
  )
  .min(2)
  .max(2147483647)
  .superRefine((values, ctx) => {
    for (let i = 1; i < values.length; i++) {
      if (Math.fround(values[i]!) >= Math.fround(values[i - 1]!)) {
        ctx.addIssue({
          code: 'custom',
          path: [i],
          message: 'customSigmas must be strictly decreasing in float precision'
        })
      }
    }
    if (values.at(-1) !== 0) {
      ctx.addIssue({ code: 'custom', message: 'customSigmas must end with zero' })
    }
  })

const cacheModeSchema = z.enum([
  'disabled',
  'easycache',
  'ucache',
  'dbcache',
  'taylorseer',
  'cache-dit'
])

function removedBackendOption(key: string, guidance: string) {
  return (
    z
      .custom<never>(() => false, {
        // Keep unions from replacing the migration error with a fallback error.
        abort: false,
        error: (issue) =>
          `${key} is no longer supported. ` +
          (issue.input === false ||
          issue.input === 0 ||
          issue.input === 'false' ||
          issue.input === '0'
            ? 'Remove it; no replacement is needed when it is false.'
            : guidance)
      })
      .optional()
      .describe(`Removed. ${guidance}`)
      // JSON Schema cannot infer the custom check's rejection of every value.
      .meta({ not: {}, deprecated: true })
  )
}

export const sdcppConfigSchema = z.strictObject({
  mode: z
    .enum(['diffusion', 'upscale', 'video', 'world'])
    .default('diffusion')
    .describe(
      'Operation mode for the diffusion plugin. ' +
        "`'diffusion'` (default) builds a full SD / SDXL / SD3 / FLUX / Qwen-Image pipeline from " +
        'the primary model plus optional auxiliary text encoders, VAE, unconditional ' +
        'diffusion model, external tokenizer, and ESRGAN ' +
        'upscaler, and exposes diffusion({ ... }). ' +
        "`'upscale'` builds a standalone ESRGAN upscaler from the primary model " +
        'file alone (auxiliary model sources are ignored) and exposes upscale({ ... }). ' +
        "`'video'` builds a `VideoStableDiffusion` pipeline and exposes video({ ... }). " +
        'The video layout is selected from the auxiliary sources: supplying ' +
        '`embeddingsConnectorsModelSrc` loads the LTX-2 layout (Gemma text encoder ' +
        'via `llmModelSrc` + video VAE + connectors, optional `audioVaeModelSrc` for ' +
        'synchronized audio). Without connectors, `llmModelSrc` + `vaeModelSrc` ' +
        'selects MiniMax-H3 text/image-to-video (optional `audioVaeModelSrc` ' +
        'for synchronized audio); otherwise ' +
        'the Wan layout is used (UMT5 text encoder ' +
        'via `t5XxlModelSrc` + VAE). ' +
        'On React Native, loading the video model on-device will likely fail ' +
        'because the video diffusion models currently ' +
        'shipped by QVAC are too large to load on typical mobile devices. ' +
        "`'world'` builds an ABot-World interactive world session and exposes " +
        'worldCreateScene({ ... }) and worldStep({ ... }). It requires ' +
        '`taehvModelSrc`, plus `t5XxlModelSrc` + `vaeModelSrc` to create scenes ' +
        'and/or `sceneSrc` to walk a pre-built one. World sessions run only on ' +
        'the machine hosting the worker and need a dedicated GPU. At 832x480, ' +
        'the default walk with resident weights needs at least 20 GB free VRAM. ' +
        '`world.paramsBackend`, `world.maxVram`, and `world.streamLayers` can ' +
        'reduce that requirement.'
    ),
  threads: z.number().optional().describe('CPU threads for loading and CPU ops. Default: auto.'),
  device: z
    .enum(['gpu', 'cpu'])
    .optional()
    .describe("Prefer GPU backends (`'gpu'`, default) or force CPU (`'cpu'`)."),
  mainGpu: z
    .union([z.number().int().min(0), z.enum(['integrated', 'dedicated'])])
    .optional()
    .describe(
      'GPU to pin when `device` is "gpu": a GPU-device index, "integrated", or ' +
        '"dedicated" (the discrete GPU with the most VRAM). Omit to let automatic ' +
        'placement choose: a dedicated GPU first, then an integrated one, taking ' +
        'the largest available memory budget within each. Resolved against the ' +
        "addon's own ggml device enumeration, so it cannot desync from the " +
        'device list the backend actually uses. If an explicit request cannot ' +
        'be satisfied (e.g. "integrated" with no integrated GPU, "dedicated" ' +
        'with no discrete GPU, or an out-of-range index) the addon falls back ' +
        'to CPU rather than substituting a different GPU. Stripped on mobile ' +
        '(single-GPU devices).'
    ),
  prediction: z
    .enum(['auto', 'eps', 'v', 'edm_v', 'flow', 'flux2_flow'])
    .optional()
    .describe('Prediction type; auto-detected from model when omitted'),
  type: z
    .enum([
      'auto',
      'f32',
      'f16',
      'bf16',
      'q2_k',
      'q3_k',
      'q4_0',
      'q4_1',
      'q4_k',
      'q5_0',
      'q5_1',
      'q5_k',
      'q6_k',
      'q8_0'
    ])
    .optional()
    .describe('Weight quantization type override; auto-detected when omitted'),
  rng: z
    .enum(['cpu', 'cuda', 'std_default'])
    .optional()
    .describe(
      "Context RNG type: `'cpu'`, `'cuda'` (default; Philox, not GPU-specific), or `'std_default'`."
    ),
  samplerRng: z
    .enum(['cpu', 'cuda', 'std_default'])
    .optional()
    .describe('Sampler RNG type override. Default: auto (follows `rng`).'),
  vaeAutoCpuFallback: z
    .boolean()
    .optional()
    .describe('Automatically move the VAE to CPU when GPU memory is insufficient'),
  vaeAutoCpuFallbackMemoryRatio: z
    .number()
    .gt(0)
    .max(1)
    .optional()
    .describe('GPU-memory threshold for automatic VAE CPU fallback as a ratio in (0, 1]'),
  vaeTiling: z.boolean().optional().describe('Enable VAE tiling for large images on limited VRAM'),
  offloadToCpu: z
    .boolean()
    .optional()
    .describe(
      'Keep model weights in CPU memory and offload them during GPU compute. ' +
        "Supplies a '*=cpu' parameter residency default; explicit paramsBackend assignments override it per module."
    ),
  control_net_cpu: removedBackendOption(
    'control_net_cpu',
    "Use modelConfig.backend: 'controlnet=cpu' to run the ControlNet graph on CPU."
  ),
  clip_on_cpu: removedBackendOption(
    'clip_on_cpu',
    "Use modelConfig.paramsBackend: 'te=cpu' to keep text encoder parameters in CPU RAM, " +
      "or modelConfig.backend: 'te=cpu' to run its graph on CPU."
  ),
  vae_on_cpu: removedBackendOption(
    'vae_on_cpu',
    "Use modelConfig.paramsBackend: 'vae=cpu' to keep VAE parameters in CPU RAM, " +
      "or modelConfig.backend: 'vae=cpu' to run its graph on CPU."
  ),
  backend: z
    .string()
    .max(4096)
    .optional()
    .describe(
      'Runtime backend for diffusion and video graphs, globally or per module, ' +
        "for example 'cuda0' or 'diffusion=vulkan0,te=cpu,vae=cpu'."
    ),
  paramsBackend: z
    .string()
    .max(4096)
    .optional()
    .describe(
      'Parameter residency for diffusion and video, independent of graph execution. ' +
        "'diffusion=cpu' stages weights from CPU RAM; 'diffusion=disk' reads weights " +
        'from the local model file on demand and releases them after use. Disk is ' +
        'never selected automatically. With offloadToCpu enabled, explicit ' +
        'assignments override CPU residency only for the specified modules.'
    ),
  maxVram: z
    // No .max() on the string arm: a constraint here makes datamodel-codegen
    // wrap it in a `MaxVram(RootModel[str])`, so Python callers read back a
    // wrapper instead of a str. backend/paramsBackend keep their cap because
    // they are not union members. The addon parses the spec either way.
    .union([z.number().finite(), z.string()])
    .optional()
    .describe(
      'VRAM budget in GiB for diffusion and video graph-cut execution. Positive ' +
        'values set a budget; negative values use free VRAM minus the absolute ' +
        'value as headroom; 0 disables graph cutting. Accepts per-device assignments ' +
        "such as 'cuda0=6,vulkan0=4'. Works without streamLayers. Default: 0."
    ),
  streamLayers: z
    .boolean()
    .optional()
    .describe(
      'Prefetch and evict diffusion layers from CPU RAM in diffusion and video ' +
        'mode. Only takes effect with graph cutting enabled by maxVram and CPU ' +
        'diffusion parameter residency. Does not stream from disk; use ' +
        "paramsBackend: 'diffusion=disk' for on-demand file reads. Default: false."
    ),
  flashAttention: z.boolean().optional().describe('Enable flash attention to reduce memory usage'),
  performanceProfile: z
    .enum(['auto', 'off'])
    .optional()
    .describe(
      'Addon-owned model/GPU/API performance profiles. Default: auto. Explicit native ' +
        'options win. off retains baseline settings. Temporal tiling is unchanged.'
    ),
  performanceMaxWidth: positiveInt32Schema
    .optional()
    .describe(
      'Maximum video output width. Declare all three performanceMax* limits for bounded memory profiles.'
    ),
  performanceMaxHeight: positiveInt32Schema
    .optional()
    .describe(
      'Maximum video output height; requests above this declared bound are rejected by the addon.'
    ),
  performanceMaxFrames: positiveInt32Schema
    .optional()
    .describe(
      'Maximum video output frame count; requests above this declared bound are rejected by the addon.'
    ),
  vaeConvDirect: z
    .boolean()
    .optional()
    .describe('Explicit VAE convolution selection, overriding automatic performance profiles.'),
  tensorTypeRules: z
    .string()
    .max(4096)
    .optional()
    .describe(
      'Explicit native per-tensor precision rules, overriding automatic matrix precision selection.'
    ),
  diffusionFlashAttention: z
    .boolean()
    .optional()
    .describe('Enable flash attention for the diffusion transformer only'),
  loraApplyMode: z
    .enum(['auto', 'immediately', 'at_runtime'])
    .optional()
    .describe(
      'How LoRA adapters passed via diffusion({ lora }) or video({ lora }) are applied. ' +
        "'auto' (default): picked based on weight type — 'at_runtime' for " +
        "quantized weights, 'immediately' for full-precision. " +
        "'immediately': adapter is fused into the model on first use and " +
        'persists across subsequent generation calls until the model is ' +
        'unloaded. ' +
        "'at_runtime': adapter is applied per-call and not persisted; use this mode " +
        'for the LTX Ingredients workflow.'
    ),
  verbosity: z
    .number()
    .optional()
    .describe('Native log verbosity: `0`=ERROR, `1`=WARN, `2`=INFO, `3`=DEBUG. Default 0.'),
  clipLModelSrc: modelSrcInputSchema
    .optional()
    .describe('CLIP-L text encoder model — required for SD3'),
  clipGModelSrc: modelSrcInputSchema
    .optional()
    .describe('CLIP-G text encoder model — required for SDXL and SD3'),
  t5XxlModelSrc: modelSrcInputSchema
    .optional()
    .describe('T5-XXL text encoder model — required for SD3'),
  llmModelSrc: modelSrcInputSchema
    .optional()
    .describe(
      'LLM text encoder model — required for FLUX.2 [klein] (Qwen3), ' +
        'FLUX.3 Image Klein, Qwen-Image-2.1, Fibo 2.0 Edit Turbo and Ideogram 4 (Qwen3-VL), ' +
        'MOSS-Image (Qwen3.5), ' +
        'LTX-2 video (Gemma), ' +
        'and MiniMax-H3 (H3-specific Qwen3-VL).'
    ),
  projectionModelSrc: modelSrcInputSchema
    .optional()
    .describe(
      'Vision projector for the LLM encoder. Required for Qwen-Image-2.1 and ' +
        'Fibo 2.0 Edit Turbo reference editing with the matching GGUF Qwen3-VL encoder; ' +
        'optional for Qwen-Image-2.1 text-to-image. ' +
        'Requires llmModelSrc and diffusion mode.'
    ),
  vaeModelSrc: modelSrcInputSchema
    .optional()
    .describe(
      'VAE decoder model, required for Qwen-Image-2.1, FLUX.2 [klein], FLUX.3 Image Klein, ' +
        'Fibo 2.0 Edit Turbo, ' +
        'Ideogram 4, MOSS-Image, ' +
        'LTX-2 video, and MiniMax-H3 video; optional for SDXL.'
    ),
  highNoiseDiffusionModelSrc: modelSrcInputSchema
    .optional()
    .describe(
      'High-noise diffusion expert — required for Wan 2.2 A14B ' +
        'mixture-of-experts video models, and the only thing that enables the ' +
        'highNoise* / moeBoundary request fields. Omit for single-expert ' +
        'models such as Wan 2.1 and Wan 2.2 TI2V-5B.'
    ),
  uncondModelSrc: modelSrcInputSchema
    .optional()
    .describe(
      'Unconditional diffusion model — Ideogram 4 only. Requires diffusion mode, ' +
        'llmModelSrc (Qwen3-VL), vaeModelSrc, and a JSON-serialized structured ' +
        'caption with explicit bounding boxes as the generation prompt. Plain-text ' +
        "prompts produce degenerate output or the model's placeholder response."
    ),
  tokenizerSrc: modelSrcInputSchema
    .optional()
    .describe(
      'External `tokenizer.json` for the Qwen3.5 text encoder — MOSS-Image only. ' +
        'Requires diffusion mode, llmModelSrc (Qwen3.5) and vaeModelSrc. ' +
        'Layout prompts can be passed as a JSON string.'
    ),
  clipVisionModelSrc: modelSrcInputSchema
    .optional()
    .describe(
      'OpenCLIP ViT-H/14 weights (`clip_vision_h.safetensors`). Required for ' +
        'Wan image-to-video (`img2vid`); omit for text-to-video-only pipelines. ' +
        'Not used by LTX-2 or MiniMax-H3 (their img2vid paths need no ' +
        'CLIP-vision projection).'
    ),
  audioVaeModelSrc: modelSrcInputSchema
    .optional()
    .describe(
      'Audio VAE decoder model — optional for MiniMax-H3 and LTX-2. ' +
        'Enables synchronized audio muxed into the output AVI. ' +
        'Omit for silent video; unsupported by Wan.'
    ),
  embeddingsConnectorsModelSrc: modelSrcInputSchema
    .optional()
    .describe(
      'Text-embedding connector weights — required for LTX-2 video. Its ' +
        'presence selects the LTX-2 video layout (Gemma text encoder via ' +
        '`llmModelSrc` + video VAE via `vaeModelSrc` + these connectors) instead ' +
        'of the Wan layout.'
    ),
  taesdModelSrc: modelSrcInputSchema
    .optional()
    .describe(
      'Tiny autoencoder weights (TAESD `taesd.safetensors`; TAESDXL for SDXL; TAEF2 ' +
        '`taef2.safetensors` for FLUX.2) — image diffusion only. Replaces the full VAE for ' +
        "every encode and decode, so the model's own VAE and `vaeModelSrc` go unused, except " +
        'that FLUX.2 still encodes reference images with `vaeModelSrc`. Required by ' +
        '`coremlTaeDecoderModelSrc` unless the model has a built-in tiny autoencoder (SDXS).'
    ),
  coremlDiffusionModelSrc: modelSrcInputSchema
    .optional()
    .describe(
      'Apple Core ML denoiser sidecar: a compiled `.mlmodelc` directory or a folder of ' +
        '`.mlmodelc` chunks, as a local path or a `registry://` address (a registry folder ' +
        'may end in `/`). Runs the FLUX.2 [klein] 4B denoiser, or the SD 1.x/2.x (SDXS ' +
        'included) or SDXL UNet, on Core ML, which places it on the Neural Engine, GPU or ' +
        "CPU; the GGUF's denoiser weights are skipped and sampling stays on ggml. macOS " +
        'and iOS only, image diffusion only. The export fixes the image sizes it accepts ' +
        '(the SD exports also the batch and the 77-token prompt), so a request at another ' +
        'size fails, and requests with a LoRA are rejected. FLUX.2 text-to-image exports ' +
        "also run `initImageMode: 'initial'` edits; reference editing needs a reference " +
        'export. Set `prediction` when an SD export does not record its prediction type: ' +
        "`'eps'` for the SD 2.1-base sidecar on SD 2.1. The fit check sizes Core ML " +
        'sidecars from their files without loading them. `coremlUnetModelSrc` is an alias; ' +
        'provide only one.'
    ),
  coremlUnetModelSrc: modelSrcInputSchema
    .optional()
    .describe(
      'Alias of `coremlDiffusionModelSrc` for the SD 1.x/2.x (SDXS included) and SDXL ' +
        'UNet: a compiled `.mlmodelc` directory or a folder of `.mlmodelc` chunks. Provide ' +
        'only one of the two. macOS and iOS only, image diffusion only.'
    ),
  coremlTextEncoderModelSrc: modelSrcInputSchema
    .optional()
    .describe(
      'Apple Core ML text encoder sidecar for FLUX.2 [klein] 4B: a folder of compiled ' +
        '`.mlmodelc` chunks of the Qwen3 encoder (or one `.mlmodelc` directory), as a local ' +
        'path or a `registry://` address. Runs the text encoding on Core ML. Requires ' +
        '`llmModelSrc`, whose GGUF then only tokenizes the prompt; its weights are not ' +
        'loaded. macOS and iOS only, image diffusion only.'
    ),
  coremlTaeDecoderModelSrc: modelSrcInputSchema
    .optional()
    .describe(
      'Apple Core ML tiny-autoencoder decoder sidecar: a compiled `.mlmodelc` directory, ' +
        'as a local path or a `registry://` bundle. Decodes latents on Core ML. Needs a ' +
        "tiny autoencoder: SDXS's built-in one or `taesdModelSrc` (TAEF2 for FLUX.2). The " +
        'export fixes the image sizes it decodes. Tiled decoding and image encoding use ' +
        'the ggml tiny autoencoder. macOS and iOS only, image diffusion only.'
    ),
  taehvModelSrc: modelSrcInputSchema
    .optional()
    .describe(
      'taew2_2 streaming pixel decoder (`taew2_2_f16.gguf`) — required for ' +
        "mode: 'world'. Decodes each generated block's latents to RGB frames. " +
        'Rejected in every other mode.'
    ),
  sceneSrc: modelSrcInputSchema
    .optional()
    .describe(
      "Pre-built ABot-World scene pack (`.safetensors`) — mode: 'world' only. " +
        'Supplying it loads the walk session eagerly at loadModel time, so a ' +
        'bad pack fails fast. Omit it to start with no world and build one with ' +
        'worldCreateScene({ ... }), in which case the session activates on the ' +
        'first worldStep. Scene packs are produced by worldCreateScene and are ' +
        'specific to the resolution they were created at.'
    ),
  world: z
    .object({
      seed: z.number().int().optional().describe('Walk RNG seed.'),
      fitSteps: z
        .number()
        .int()
        .min(1)
        .max(1000000)
        .optional()
        .describe(
          'Walk steps covered by memory fit. Defaults to 100; does not limit generation or retained history.'
        ),
      // Mirrors parseAutoOrPositiveInt in the addon's WorldSessionHandlers.cpp:
      // -1 or > 0. Zero and other negatives throw natively at load, after the
      // multi-gigabyte artifacts have already been resolved.
      threads: z
        .union([z.literal(-1), z.number().int().positive()])
        .optional()
        .describe('CPU threads for the session. -1 = auto-detect (default).'),
      backend: z
        .string()
        .min(1)
        .optional()
        .describe(
          'Per-module backend override, e.g. "diffusion=cuda0,vae=cuda1" to keep ' +
            'scene creation off the walk GPU on a multi-GPU host.'
        ),
      // Both are parseIntInRange(..., 0, 1 << 10) natively.
      numFramePerBlock: z
        .number()
        .int()
        .min(0)
        .max(64)
        .optional()
        .describe(
          'Latent frames denoised per step. 0 = model default (3), and 64 is the ' +
            'ceiling. The native parser accepts up to 1024, but that is a range ' +
            'check rather than a memory budget: a block delivers roughly 4x this ' +
            'many decoded frames, so 1024 is ~4096 frames and several GB of raw ' +
            'pixels at 832x480 before any of it is encoded. 64 is ~20x the default ' +
            'and bounds a block at a few hundred MB.'
        ),
      localAttnSize: z
        .number()
        .int()
        .min(0)
        .max(1024)
        .optional()
        .describe(
          'History attention window in latent frames. 0 = engine default (8). ' +
            'With `kvCache` the engine validates this against the compiled KV ' +
            'ring and fails at load on an unsupported combination.'
        ),
      offloadParamsToCpu: z
        .boolean()
        .optional()
        .describe('Keep weights in CPU memory and offload during GPU compute.'),
      paramsBackend: z
        .string()
        .max(4096)
        .optional()
        .describe(
          'Parameter residency for the walk session, independent of graph ' +
            "execution. 'diffusion' is the walk DiT and 'vae' the taehv decoder. " +
            "'diffusion=cpu' stages DiT weights from CPU RAM; 'diffusion=disk' " +
            'reads them from the model file on demand. Disk is never selected ' +
            "automatically, and 'vae=disk' is rejected natively because taehv " +
            'retains its prepared weights across steps. Explicit assignments ' +
            'override offloadParamsToCpu for those modules.'
        ),
      maxVram: z
        // No .max() on the string arm, for the same reason as the flat maxVram
        // above: a constraint makes datamodel-codegen wrap it in a RootModel.
        .union([z.number().finite(), z.string()])
        .optional()
        .describe(
          'VRAM budget in GiB for the walk DiT graph. Positive values set a ' +
            'budget; negative values use free VRAM minus the absolute value as ' +
            'headroom; 0 disables graph cutting. Accepts per-device assignments ' +
            "such as 'cuda0=6,vulkan0=4'. This budgets the DiT graph only — the " +
            'history KV cache and the decoder allocate on top of it. Default: 0.'
        ),
      streamLayers: z
        .boolean()
        .optional()
        .describe(
          'Prefetch and evict DiT layers from CPU RAM. Only takes effect with ' +
            'GPU execution, graph cutting enabled by maxVram, and CPU parameter ' +
            'residency for diffusion. Does not stream from disk; use paramsBackend: ' +
            "'diffusion=disk' for on-demand file reads. Default: false."
        ),
      verbosity: z
        .union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)])
        .optional()
        .describe(
          'Native log level while the session is alive: 0=ERROR, 1=WARN, ' +
            '2=INFO, 3=DEBUG. The level is process-wide and restored on unload.'
        ),
      frameJpegQuality: z
        .number()
        .int()
        .min(0)
        .max(100)
        .optional()
        .describe(
          'Frame encoding. 0 (default) emits lossless PNG; 1..100 emits JPEG at ' +
            'that quality on the standard scale (higher = better quality and ' +
            'larger frames). A block is roughly 14 MB of raw pixels at 832x480 and ' +
            'the default numFramePerBlock — more at a higher resolution or a larger ' +
            'block — so 85 is a good choice whenever frames cross a process or ' +
            'network boundary.'
        ),
      kvCache: z
        .boolean()
        .optional()
        .describe(
          'Per-layer history KV cache (~3.7x fewer frame-passes per block). ' +
            'Costs ~1.2 GB more VRAM but keeps block times flat; without it they ' +
            'ramp from ~1.8 s to ~7.5 s as the recompute window fills.'
        ),
      profile: z.boolean().optional().describe('Per-stage timing logs from the native session.')
    })
    .strict()
    .optional()
    .describe(
      "ABot-World session tuning — mode: 'world' only, rejected in every other " +
        'mode. Session settings reach the addon; fitSteps controls only memory fit.'
    ),
  upscaler: z
    .object({
      type: z
        .literal('esrgan')
        .optional()
        .describe(
          'Type of upscaler to use for post-generation upscaling when requested in diffusion({ upscale }).'
        ),
      modelSrc: modelSrcInputSchema
        .optional()
        .describe(
          'ESRGAN upscaler model (e.g. RealESRGAN_x4plus_anime_6B.pth). ' +
            'Required in diffusion mode when this `upscaler` block is set — ' +
            'configures the post-generation upscaler invoked via diffusion({ upscale }). ' +
            "In `mode: 'upscale'` the primary modelSrc itself is the ESRGAN model, " +
            'so this field is ignored.'
        ),
      tileSize: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
          'ESRGAN upscaler tile size in pixels. Smaller tiles use less VRAM ' +
            'at the cost of more passes.'
        ),
      direct: z
        .boolean()
        .optional()
        .describe(
          'Use direct convolution in the ESRGAN upscaler instead of im2col + ' +
            'GEMM. Faster on some backends, slower on others.'
        ),
      offloadToCpu: z
        .boolean()
        .optional()
        .describe(
          'Keep ESRGAN upscaler weights on CPU and offload them during compute. ' +
            'Trades latency for VRAM headroom on memory-constrained GPUs.'
        ),
      threads: z
        .union([z.literal(-1), z.number().int().positive()])
        .optional()
        .describe('Number of CPU threads dedicated to the ESRGAN upscaler. -1 = auto.')
    })
    .strict()
    .optional()
    .describe(
      'ESRGAN upscaler configuration. In diffusion mode this enables the ' +
        'post-generation upscale path invoked via diffusion({ upscale }) and ' +
        "requires `modelSrc`. In `mode: 'upscale'` only the tuning fields " +
        '(tileSize, direct, offloadToCpu, threads) are honored — ' +
        'the primary modelSrc IS the ESRGAN model in that mode and ' +
        "`modelSrc` here is ignored. In `mode: 'video'` the entire `upscaler` " +
        'object is ignored. Mode-dependent constraints (e.g. `modelSrc` ' +
        'required in diffusion mode) are enforced by the sdcpp-generation ' +
        'plugin at load time, not at the schema layer.'
    )
})

export type SdcppConfig = Omit<
  z.input<typeof sdcppConfigSchema>,
  'control_net_cpu' | 'clip_on_cpu' | 'vae_on_cpu'
>

const PERFORMANCE_LIMIT_KEYS = [
  'performanceMaxWidth',
  'performanceMaxHeight',
  'performanceMaxFrames'
] as const

// The addon rejects a context that declares only some output limits, so the
// schema does too, naming the first missing one.
export function refineSdcppPerformanceLimits(
  config: Pick<SdcppConfig, (typeof PERFORMANCE_LIMIT_KEYS)[number]>,
  ctx: z.RefinementCtx
) {
  const missing = PERFORMANCE_LIMIT_KEYS.filter((key) => config[key] === undefined)
  if (missing.length === 0 || missing.length === PERFORMANCE_LIMIT_KEYS.length) return
  ctx.addIssue({
    code: 'custom',
    path: [missing[0]!],
    message:
      'performanceMaxWidth, performanceMaxHeight and performanceMaxFrames ' +
      'must be supplied together.'
  })
}

export const sdcppLoadConfigSchema = sdcppConfigSchema.superRefine(refineSdcppPerformanceLimits)

export const diffusionStatsSchema = z.object({
  modelLoadMs: z
    .number()
    .optional()
    .describe('Time in milliseconds spent loading the diffusion model.'),
  generationMs: z
    .number()
    .optional()
    .describe('Wall-clock time in milliseconds spent generating the output.'),
  conditionerMs: z
    .number()
    .optional()
    .describe('Time in milliseconds spent conditioning the prompt before denoising.'),
  denoiseMs: z
    .number()
    .optional()
    .describe('Time in milliseconds spent in the diffusion denoising loop.'),
  vaeMs: z
    .number()
    .optional()
    .describe('Time in milliseconds spent decoding diffusion latents with the VAE.'),
  postProcessMs: z
    .number()
    .optional()
    .describe('Time in milliseconds spent encoding, upscaling, muxing, and emitting outputs.'),
  stepsPerSecond: z
    .number()
    .optional()
    .describe('Diffusion denoising throughput in sampling steps per second.'),
  totalGenerationMs: z
    .number()
    .optional()
    .describe('Total generation time in milliseconds across all images in the batch.'),
  totalWallMs: z
    .number()
    .optional()
    .describe('Total wall-clock time in milliseconds including model load and sampling.'),
  totalSteps: z.number().optional().describe('Total number of diffusion sampling steps executed.'),
  totalGenerations: z.number().optional().describe('Total number of generation passes executed.'),
  totalImages: z.number().optional().describe('Total number of images produced.'),
  totalPixels: z
    .number()
    .optional()
    .describe('Total number of pixels generated across all images.'),
  width: z.number().optional().describe('Width in pixels of each generated image.'),
  height: z.number().optional().describe('Height in pixels of each generated image.'),
  seed: z
    .number()
    .optional()
    .describe('Seed that produced these outputs (randomized when not supplied by the caller).')
})

export type DiffusionStats = z.infer<typeof diffusionStatsSchema>

export const videoStatsSchema = diffusionStatsSchema
  .pick({
    modelLoadMs: true,
    generationMs: true,
    conditionerMs: true,
    denoiseMs: true,
    vaeMs: true,
    postProcessMs: true,
    stepsPerSecond: true,
    totalGenerationMs: true,
    totalWallMs: true,
    totalSteps: true,
    totalGenerations: true,
    totalImages: true,
    totalPixels: true,
    width: true,
    height: true,
    seed: true
  })
  .extend({
    totalVideos: z.number().optional().describe('Total number of videos produced.'),
    totalVideoFrames: z.number().optional().describe('Total number of video frames produced.'),
    videoFrames: z.number().optional().describe('Frame count of the most recent generated video.'),
    fps: z
      .number()
      .optional()
      .describe('Frames-per-second metadata for the most recent generated video.'),
    hasAudio: z
      .boolean()
      .optional()
      .describe(
        'True when the output AVI includes a muxed audio track (MiniMax-H3 or LTX-2 loaded ' +
          'with audioVaeModelSrc), false otherwise.'
      ),
    audioSampleRate: z
      .number()
      .optional()
      .describe('Sample rate (Hz) of the muxed audio track; 0 when there is no audio.')
  })

export type VideoStats = z.infer<typeof videoStatsSchema>

export const diffusionStreamResponseSchema = z.object({
  type: z.literal('diffusionStream'),
  requestId: z.string().optional().describe('Identity of the request, on the terminal frame.'),
  step: z.number().optional(),
  totalSteps: z.number().optional(),
  elapsedMs: z.number().optional(),
  data: z.string().optional(),
  outputIndex: z.number().optional(),
  done: z.boolean().optional(),
  stats: diffusionStatsSchema.optional()
})

export type DiffusionStreamResponse = z.infer<typeof diffusionStreamResponseSchema>

export const videoStreamResponseSchema = z.object({
  type: z.literal('videoStream'),
  step: z.number().optional(),
  totalSteps: z.number().optional(),
  elapsedMs: z.number().optional(),
  data: z.string().optional(),
  outputIndex: z.number().optional(),
  done: z.boolean().optional(),
  stats: videoStatsSchema.optional()
})

export type VideoStreamResponse = z.infer<typeof videoStreamResponseSchema>

export const diffusionRequestSchema = z
  .strictObject({
    modelId: z.string().describe('The identifier of the diffusion model to use for generation.'),
    prompt: z.string().describe('Positive prompt describing the image to generate.'),
    negativePrompt: z
      .string()
      .optional()
      .describe('Optional negative prompt describing what to avoid.'),
    width: z
      .number()
      .int()
      .positive()
      .multipleOf(8)
      .optional()
      .describe('Image width in pixels. Multiple of 8; Qwen-Image-2.1 requires a multiple of 32.'),
    height: z
      .number()
      .int()
      .positive()
      .multipleOf(8)
      .optional()
      .describe('Image height in pixels. Multiple of 8; Qwen-Image-2.1 requires a multiple of 32.'),
    steps: z
      .number()
      .int()
      .positive()
      .optional()
      .describe('Number of sampling steps. Overridden by customSigmas.length - 1 when supplied.'),
    cfgScale: z
      .number()
      .optional()
      .describe(
        'Classifier-free guidance scale for SD and Qwen-Image models; typical range 1-20, default 7'
      ),
    imgCfgScale: z
      .number()
      .default(-1)
      .describe(
        'Image CFG scale for img2img/inpaint workflows where the image and prompt should have different guidance weights; defaults to -1 which reuses cfgScale'
      ),
    guidance: z
      .number()
      .optional()
      .describe('Distilled guidance for FLUX models; typical range 1–10, default 3.5'),
    samplingMethod: samplingMethodSchema
      .optional()
      .describe('Sampling algorithm used by the diffusion scheduler.'),
    scheduler: imageScheduleTypeSchema
      .optional()
      .describe('Noise schedule to apply when sampling. Overridden by customSigmas when supplied.'),
    customSigmas: customSigmasSchema
      .optional()
      .describe(
        'Explicit noise schedule, including terminal zero. At least two finite, non-negative ' +
          'float values, strictly decreasing after conversion to float precision. Overrides ' +
          'scheduler and steps; the effective step count is length minus one. ' +
          'Qwen-Image-2.1-Turbo uses its fixed eight-step schedule with Euler and cfgScale: 1.'
      ),
    seed: z
      .number()
      .int()
      .optional()
      .describe('Random seed; when omitted we pick one and return it in stats.'),
    batchCount: z
      .number()
      .int()
      .positive()
      .optional()
      .describe('Number of images to generate in this call.'),
    vaeTiling: z
      .boolean()
      .optional()
      .describe('Enable VAE tiling for large images on constrained VRAM, overriding model config.'),
    vaeTileSize: z
      .union([
        positiveInt32Schema.meta({ title: 'DiffusionVaeTileSize' }),
        z
          .string()
          .regex(/^[0-9]+x[0-9]+$/, { message: 'vaeTileSize must be a WxH string' })
          .refine(
            (value) =>
              value.split('x').every((dimension) => {
                const size = Number(dimension)
                return size > 0 && size <= 2147483647
              }),
            { message: 'vaeTileSize dimensions must be integers between 1 and 2147483647' }
          )
          .meta({ title: 'DiffusionVaeTileSizeSpec' })
      ])
      .optional()
      .describe(
        'VAE tile size in latent units, as a positive integer or a WxH string such as 64x32. ' +
          'Each dimension must be between 1 and 2147483647. ' +
          'For Qwen-Image-2.1 outputs at 2048x2048 or larger, ' +
          'use vaeTiling: true with vaeTileSize: 64 to bound decode memory.'
      ),
    cachePreset: z
      .string()
      .optional()
      .describe('Optional name of a cached sampler preset to reuse.'),
    initImage: base64StringSchema
      .optional()
      .describe(
        'Base64-encoded PNG/JPEG for img2img or reference editing. ' +
          'Qwen-Image-2.1 requires projectionModelSrc for editing and preserves reference alpha. ' +
          'Mutually exclusive with initImages.'
      ),
    initImageMode: z
      .enum(['initial', 'reference'])
      .optional()
      .describe(
        'How initImage conditions the generation; requires initImage. ' +
          "'initial' noises the image by `strength` and denoises it (SDEdit), which opts " +
          'FLUX.2 in to the SD-style edit; with a Core ML denoiser it runs on the ' +
          "text-to-image export at the output size. 'reference' selects reference " +
          'conditioning on a model that supports it; with a Core ML denoiser it needs a ' +
          'reference export at the output size. Either mode keeps the requested width and ' +
          "height; omitted ones come from the image. When omitted, the model's own default " +
          'applies: reference conditioning for FLUX.2, FLUX.3, Qwen-Image-2.1 and Fibo, ' +
          'SDEdit otherwise.'
      ),
    initImages: z
      .array(base64StringSchema)
      .min(1)
      .optional()
      .describe(
        'Ordered base64-encoded PNG/JPEG references for models with reference editing, ' +
          'including FLUX.2, FLUX.3, Qwen-Image-2.1 and Fibo 2.0 Edit Turbo. ' +
          'Native model detection validates support. ' +
          'FLUX.3, Qwen-Image-2.1 and Fibo do not need FLUX.2 @imageN tags or a prediction override; ' +
          'Qwen-Image-2.1 and Fibo require projectionModelSrc, and Qwen-Image-2.1 preserves alpha. ' +
          'Mutually exclusive with initImage.'
      ),
    increaseRefIndex: z
      .boolean()
      .optional()
      .describe(
        'FLUX.2 fusion only. When omitted, the addon default (false) is used. When false, all ' +
          'reference latents share one RoPE index slot and blend via attention (recommended for ' +
          'FLUX.2-klein). When true, each reference gets its own RoPE index slot — use only with ' +
          'text encoders that receive per-image vision tokens.'
      ),
    autoResizeRefImage: z
      .boolean()
      .optional()
      .describe(
        'FLUX.2 only. When omitted, the addon default (true) is used. When true, every reference ' +
          'image (single or fusion) is auto-resized to the target width/height before VAE-encoding. ' +
          'Disable only if the buffers are already at the exact target dimensions.'
      ),
    lora: z
      .string()
      .min(1)
      .regex(ABSOLUTE_PATH_PATTERN, {
        message: 'lora must be an absolute path'
      })
      .optional()
      .describe(
        'Optional local LoRA adapter path to apply for this generation. ' +
          'Must be an absolute filesystem path. ' +
          'Whether the adapter persists across subsequent diffusion() calls is controlled ' +
          'by sdcppConfigSchema.loraApplyMode (set at loadModel time).'
      ),
    strength: z
      .number()
      .min(0)
      .max(1)
      .optional()
      .describe(
        "img2img denoising strength for SDEdit: SD/SDXL, and FLUX.2 with initImageMode: 'initial'. " +
          'Does not control reference-editing strength for FLUX.2, FLUX.3, Qwen-Image-2.1 or Fibo; ' +
          'these models start the target from noise.'
      ),
    upscale: z
      .union([
        z.boolean(),
        z
          .object({
            repeats: z.number().int().positive().optional()
          })
          .strict()
      ])
      .optional()
      .describe(
        'Post-generation ESRGAN upscale. ' +
          '`true` (or `{}` / `{ repeats: 1 }`) runs a single upscale pass at the ' +
          "model's native scale factor (e.g. x4 for RealESRGAN_x4plus). " +
          '`false` is a no-op (same as omitting the field). ' +
          '`{ repeats: N }` runs the upscaler N times sequentially — each pass ' +
          "multiplies the output dimensions by the model's scale factor. When " +
          '`batchCount > 1`, every output image is upscaled independently. ' +
          'Requires the model to be loaded with `upscaler.modelSrc` set in modelConfig. ' +
          'ESRGAN accepts RGB only; Qwen-Image-2.1 RGBA output rejects upscaling.'
      )
  })
  .refine((d) => d.initImage === undefined || d.initImages === undefined, {
    message: 'initImage and initImages are mutually exclusive — pass one or the other, not both.'
  })
  .refine((d) => d.initImageMode === undefined || d.initImage !== undefined, {
    message: 'initImageMode requires initImage; it does not apply to initImages.',
    path: ['initImageMode']
  })

export type DiffusionRequest = z.input<typeof diffusionRequestSchema>

export const diffusionStreamRequestSchema = diffusionRequestSchema
  .extend({
    type: z.literal('diffusionStream')
  })
  .extend(trackedRequestSchema.shape)

export type DiffusionStreamRequest = z.input<typeof diffusionStreamRequestSchema>

type DiffusionClientParamsBase = Omit<DiffusionRequest, 'initImage' | 'initImages'>

export type DiffusionClientParams = DiffusionClientParamsBase &
  (
    | { initImage?: Uint8Array; initImages?: never }
    | { initImage?: never; initImages?: Uint8Array[] }
  )

const videoGenerationBaseSchema = z.strictObject({
  modelId: z
    .string()
    .describe(
      'The identifier of the loaded video model to use for generation. ' +
        'On React Native, the video diffusion models currently shipped by ' +
        'QVAC are too large to load on typical mobile devices.'
    ),
  requestId: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Stable identifier for this in-flight video generation. Optional — falls back to a generated id when the field is missing.'
    ),
  prompt: z.string().describe('Positive prompt describing the video to generate.'),
  negativePrompt: z
    .string()
    .optional()
    .describe('Optional negative prompt describing what to avoid.'),
  lora: z
    .string()
    .min(1)
    .regex(ABSOLUTE_PATH_PATTERN, {
      message: 'lora must be an absolute path'
    })
    .optional()
    .describe('LTX video only. Worker-local absolute path to a LoRA adapter.'),
  loraStrength: z
    .number()
    .min(0)
    .max(10)
    .optional()
    .describe('LTX video only. Runtime LoRA multiplier in [0, 10]; requires lora.'),
  stgScale: z
    .number()
    .min(0)
    .max(10)
    .optional()
    .describe('LTX video only. Spatiotemporal guidance scale in [0, 10].'),
  stgBlock: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('LTX video only. Transformer block skipped for spatiotemporal guidance.'),
  width: z
    .number()
    .int()
    .positive()
    .multipleOf(16)
    .optional()
    .describe(
      'Video width in pixels (must be a multiple of 16). LTX-2, MiniMax-H3 and Wan 2.2 ' +
        'TI2V-5B additionally require a multiple of 32. LTX-2 and MiniMax-H3 are validated ' +
        'against the loaded model before generation; the TI2V requirement is ' +
        'enforced natively, derived from the loaded GGUF rather than its filename.'
    ),
  height: z
    .number()
    .int()
    .positive()
    .multipleOf(16)
    .optional()
    .describe(
      'Video height in pixels (must be a multiple of 16). LTX-2, MiniMax-H3 and Wan 2.2 ' +
        'TI2V-5B additionally require a multiple of 32. LTX-2 and MiniMax-H3 are validated ' +
        'against the loaded model before generation; the TI2V requirement is ' +
        'enforced natively, derived from the loaded GGUF rather than its filename.'
    ),
  videoFrames: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'Frame count validated against the loaded model: Wan uses 4*k+1 (k>=1), ' +
        'LTX-2 uses 8*k+1 (9–257 frames), and MiniMax-H3 uses 17*k+5 (k>=0).'
    ),
  fps: z
    .number()
    .positive()
    .max(120)
    .optional()
    .describe('AVI framerate metadata in frames per second; must be in (0, 120].'),
  seed: z
    .number()
    .int()
    .optional()
    .describe('Random seed; when omitted we pick one and return it in stats.'),
  steps: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Low-noise or single-expert denoising step count.'),
  samplingMethod: samplingMethodSchema
    .optional()
    .describe('Sampling algorithm used by the low-noise diffusion scheduler.'),
  scheduler: videoScheduleTypeSchema
    .optional()
    .describe('Noise schedule to apply for the low-noise diffusion path.'),
  cfgScale: z.number().optional().describe('Classifier-free guidance scale.'),
  flowShift: z.number().optional().describe('Per-request flow-matching guidance shift override.'),
  highNoiseSteps: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'Wan 2.2 A14B high-noise expert step count. Requires a model loaded ' +
        'with modelConfig.highNoiseDiffusionModelSrc; rejected otherwise. ' +
        'Omit to let native routing derive the split from moeBoundary.'
    ),
  highNoiseSampler: samplingMethodSchema
    .optional()
    .describe(
      'Wan 2.2 A14B high-noise expert sampler. Requires a model loaded with ' +
        'modelConfig.highNoiseDiffusionModelSrc; rejected otherwise.'
    ),
  highNoiseScheduler: scheduleTypeSchema
    .optional()
    .describe(
      'Wan 2.2 A14B high-noise expert scheduler. Requires a model loaded with ' +
        'modelConfig.highNoiseDiffusionModelSrc; rejected otherwise.'
    ),
  highNoiseCfgScale: z
    .number()
    .optional()
    .describe(
      'Wan 2.2 A14B high-noise expert CFG scale. Requires a model loaded with ' +
        'modelConfig.highNoiseDiffusionModelSrc; rejected otherwise.'
    ),
  highNoiseFlowShift: z
    .number()
    .optional()
    .describe(
      'Wan 2.2 A14B high-noise expert flow shift override. Requires a model ' +
        'loaded with modelConfig.highNoiseDiffusionModelSrc; rejected otherwise.'
    ),
  moeBoundary: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe(
      'Wan 2.2 A14B mixture-of-experts boundary in [0, 1]. Requires a model ' +
        'loaded with modelConfig.highNoiseDiffusionModelSrc; rejected otherwise.'
    ),
  vaceStrength: z.number().min(0).max(1).optional().describe('Control-frame guidance strength.'),
  controlFrames: z
    .array(base64StringSchema)
    .min(1)
    .optional()
    .describe('Optional array of base64-encoded control-frame images.'),
  vaeTiling: z
    .boolean()
    .optional()
    .describe('Enable VAE tiling for large videos on constrained VRAM.'),
  vaeTileSize: z
    .union([z.number().positive(), z.string().min(1)])
    .optional()
    .describe('VAE tile size override.'),
  vaeTileOverlap: z.number().optional().describe('VAE tile overlap override.'),
  temporalTiling: z
    .boolean()
    .optional()
    .describe(
      'LTX-2 only: tile the video VAE decode along the time axis to cap peak ' +
        'VRAM for HD / long clips. No effect on Wan (spatial-only VAE).'
    ),
  cacheMode: cacheModeSchema.optional().describe('Step-caching algorithm.'),
  cachePreset: z.string().optional().describe('Optional name of a cached sampler preset to reuse.'),
  cacheThreshold: z.number().optional().describe('Direct cache reuse threshold override.')
})

// Single request object with mode-dependent rules expressed via a shared refine.
// Keeping the request schema a plain object (instead of a discriminated union)
// lets the request builder construct the request without an `as` cast that
// would otherwise disable field-level type-checking. The compile-time
// "img2vid requires initImage" guarantee lives on the caller-facing
// discriminated union types below.
const videoRequestObjectSchema = videoGenerationBaseSchema.extend({
  mode: z
    .enum(['txt2vid', 'img2vid'])
    .describe("Generation mode: 'txt2vid' (no source frame) or 'img2vid' (first-frame image)."),
  initImage: base64StringSchema
    .optional()
    .describe(
      'Base64-encoded first-frame image (PNG/JPEG). Required for img2vid; rejected for txt2vid.'
    ),
  strength: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe('img2vid denoise strength in [0, 1]; rejected for txt2vid.'),
  referenceImages: z
    .array(base64StringSchema)
    .length(1)
    .optional()
    .describe(
      'LTX txt2vid only. Exactly one base64-encoded composite reference sheet; requires lora.'
    ),
  referenceAttentionStrength: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe(
      'LTX txt2vid only. Reference denoise-mask strength in [0, 1]; requires referenceImages.'
    ),
  referenceDownscaleFactor: z
    .literal(1)
    .optional()
    .describe('LTX txt2vid only. Reference-image spatial factor; currently exactly 1.')
})

function refineVideoMode(data: z.infer<typeof videoRequestObjectSchema>, ctx: z.RefinementCtx) {
  if (data.mode === 'img2vid' && data.initImage === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['initImage'],
      message: "initImage is required when mode is 'img2vid'."
    })
  }
  if (data.mode === 'txt2vid') {
    if (data.initImage !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['initImage'],
        message: 'initImage is only valid for img2vid.'
      })
    }
    if (data.strength !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['strength'],
        message: 'strength is only valid for img2vid.'
      })
    }
  }
  if (data.mode === 'img2vid') {
    const referenceFields = [
      'referenceImages',
      'referenceAttentionStrength',
      'referenceDownscaleFactor'
    ] as const
    for (const field of referenceFields) {
      if (data[field] === undefined) continue
      ctx.addIssue({
        code: 'custom',
        path: [field],
        message: `${field} is only valid for txt2vid.`
      })
    }
  }
}

export const videoRequestSchema = videoRequestObjectSchema.superRefine(refineVideoMode)

function refineLtxVideoRequest(
  data: z.infer<typeof videoRequestObjectSchema>,
  ctx: z.RefinementCtx
) {
  if (data.width !== undefined && data.width % 32 !== 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['width'],
      message: 'LTX-2 width must be a multiple of 32.'
    })
  }
  if (data.height !== undefined && data.height % 32 !== 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['height'],
      message: 'LTX-2 height must be a multiple of 32.'
    })
  }
  if (
    data.videoFrames !== undefined &&
    (data.videoFrames < 9 || data.videoFrames > 257 || (data.videoFrames - 1) % 8 !== 0)
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['videoFrames'],
      message: 'LTX-2 videoFrames must be at most 257 and satisfy (8*k + 1), where k>=1.'
    })
  }
  if (data.loraStrength !== undefined && data.lora === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['loraStrength'],
      message: 'loraStrength requires lora.'
    })
  }
  if (data.referenceImages !== undefined) {
    if (data.lora === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['referenceImages'],
        message: 'referenceImages requires lora.'
      })
    }
    if (data.videoFrames === undefined || data.videoFrames < 121) {
      ctx.addIssue({
        code: 'custom',
        path: ['videoFrames'],
        message:
          'LTX reference conditioning requires videoFrames to be explicitly set to at least 121.'
      })
    }
  } else {
    for (const field of ['referenceAttentionStrength', 'referenceDownscaleFactor'] as const) {
      if (data[field] === undefined) continue
      ctx.addIssue({
        code: 'custom',
        path: [field],
        message: `${field} requires referenceImages.`
      })
    }
  }
}

export const ltxVideoRequestSchema = videoRequestSchema.superRefine(refineLtxVideoRequest)

export const wanVideoRequestSchema = videoRequestSchema.superRefine((data, ctx) => {
  if (
    data.videoFrames !== undefined &&
    (data.videoFrames < 5 || (data.videoFrames - 1) % 4 !== 0)
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['videoFrames'],
      message: 'Wan videoFrames must be an integer >= 5 of the form (4*k + 1).'
    })
  }
})

export const h3VideoRequestSchema = videoRequestSchema.superRefine((data, ctx) => {
  for (const field of ['width', 'height'] as const) {
    if (data[field] !== undefined && data[field] % 32 !== 0) {
      ctx.addIssue({
        code: 'custom',
        path: [field],
        message: `MiniMax-H3 ${field} must be a multiple of 32.`
      })
    }
  }
  if (
    data.videoFrames !== undefined &&
    (data.videoFrames < 5 || (data.videoFrames - 5) % 17 !== 0)
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['videoFrames'],
      message: 'MiniMax-H3 videoFrames must satisfy 17*k+5, where k>=0.'
    })
  }
  for (const [field, value] of [
    ['fps', 24],
    ['cfgScale', 1],
    ['scheduler', 'discrete']
  ] as const) {
    if (data[field] !== undefined && data[field] !== value) {
      ctx.addIssue({
        code: 'custom',
        path: [field],
        message: `MiniMax-H3 requires ${field} to be ${value}.`
      })
    }
  }
  for (const field of ['controlFrames', 'vaceStrength', 'strength'] as const) {
    if (data[field] !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: [field],
        message: `MiniMax-H3 does not support ${field}.`
      })
    }
  }
})

const nonLtxVideoMask = {
  lora: true,
  loraStrength: true,
  stgScale: true,
  stgBlock: true,
  referenceImages: true,
  referenceAttentionStrength: true,
  referenceDownscaleFactor: true,
  scheduler: true
} as const
const nonLtxVideoSchema = videoRequestObjectSchema.pick(nonLtxVideoMask).loose()
const nonLtxVideoFields = [
  'lora',
  'loraStrength',
  'stgScale',
  'stgBlock',
  'referenceImages',
  'referenceAttentionStrength',
  'referenceDownscaleFactor'
] as const

function refineNonLtxVideoRequest(data: z.infer<typeof nonLtxVideoSchema>, ctx: z.RefinementCtx) {
  for (const field of nonLtxVideoFields) {
    if (data[field] === undefined) continue
    ctx.addIssue({
      code: 'custom',
      path: [field],
      message: `${field} is only supported by LTX video models.`
    })
  }
  if (data.scheduler === 'ltx2') {
    ctx.addIssue({
      code: 'custom',
      path: ['scheduler'],
      message: "scheduler 'ltx2' is only supported by LTX video models."
    })
  }
}

export const nonLtxVideoRequestSchema = nonLtxVideoSchema.superRefine(refineNonLtxVideoRequest)

const wan22MoeMask = {
  highNoiseSteps: true,
  highNoiseSampler: true,
  highNoiseScheduler: true,
  highNoiseCfgScale: true,
  highNoiseFlowShift: true,
  moeBoundary: true
} as const
const wan22MoeSchema = videoGenerationBaseSchema.pick(wan22MoeMask).loose()
const wan22MoeFields = Object.keys(wan22MoeMask) as (keyof typeof wan22MoeMask)[]

function refineSingleExpertVideoRequest(
  data: z.infer<typeof wan22MoeSchema>,
  ctx: z.RefinementCtx
) {
  for (const field of wan22MoeFields) {
    if (data[field] === undefined) continue
    ctx.addIssue({
      code: 'custom',
      path: [field],
      message:
        `${field} is a Wan 2.2 A14B mixture-of-experts parameter and the loaded ` +
        'model has no high-noise expert. Only a model loaded with ' +
        'modelConfig.highNoiseDiffusionModelSrc routes to a second expert; ' +
        'single-expert layouts (Wan 2.1, Wan 2.2 TI2V-5B, LTX-2) do not.'
    })
  }
}

export const singleExpertVideoRequestSchema = wan22MoeSchema.superRefine(
  refineSingleExpertVideoRequest
)

export type VideoRequest = z.input<typeof videoRequestSchema>

export const videoStreamRequestSchema = videoRequestObjectSchema
  .extend({ type: z.literal('videoStream') })
  .extend(trackedRequestSchema.shape)
  .superRefine(refineVideoMode)

export type VideoStreamRequest = z.input<typeof videoStreamRequestSchema>

type VideoClientParamsCommon = Omit<
  VideoRequest,
  | 'requestId'
  | 'mode'
  | 'initImage'
  | 'strength'
  | 'controlFrames'
  | 'lora'
  | 'loraStrength'
  | 'referenceImages'
  | 'referenceAttentionStrength'
  | 'referenceDownscaleFactor'
> & {
  controlFrames?: Uint8Array[]
}

type VideoClientLoraParams =
  { lora?: never; loraStrength?: never } | { lora: string; loraStrength?: number }

export type VideoTxt2vidClientParams =
  | (VideoClientParamsCommon &
      VideoClientLoraParams & {
        mode: 'txt2vid'
        initImage?: never
        strength?: never
        referenceImages?: never
        referenceAttentionStrength?: never
        referenceDownscaleFactor?: never
      })
  | (VideoClientParamsCommon & {
      mode: 'txt2vid'
      initImage?: never
      strength?: never
      lora: string
      loraStrength?: number
      referenceImages: readonly [Uint8Array]
      videoFrames: number
      referenceAttentionStrength?: number
      referenceDownscaleFactor?: 1
    })

export type VideoImg2vidClientParams = VideoClientParamsCommon &
  VideoClientLoraParams & {
    mode: 'img2vid'
    initImage: Uint8Array
    strength?: number
    referenceImages?: never
    referenceAttentionStrength?: never
    referenceDownscaleFactor?: never
  }

export type VideoClientParams = VideoTxt2vidClientParams | VideoImg2vidClientParams

// ============================================
// Standalone ESRGAN upscale (mode: "upscale")
// ============================================

export const upscaleStatsSchema = z.object({
  modelLoadMs: z
    .number()
    .optional()
    .describe('Wall-clock time in milliseconds spent loading the upscaler model.'),
  upscaleMs: z
    .number()
    .optional()
    .describe('Wall-clock time in milliseconds for the most recent upscale job.'),
  totalUpscaleMs: z
    .number()
    .optional()
    .describe('Cumulative upscale time in milliseconds across all jobs.'),
  totalWallMs: z
    .number()
    .optional()
    .describe('Total wall-clock time in milliseconds including model load and upscaling.'),
  totalUpscales: z.number().optional().describe('Cumulative number of upscale calls.'),
  totalImages: z.number().optional().describe('Cumulative number of images produced.'),
  totalPixels: z
    .number()
    .optional()
    .describe('Cumulative number of pixels produced across all images.'),
  width: z.number().optional().describe('Width of the most recent emitted PNG.'),
  height: z.number().optional().describe('Height of the most recent emitted PNG.'),
  repeats: z
    .number()
    .optional()
    .describe('Number of ESRGAN passes used by the most recent upscale job.'),
  backendDevice: z
    .enum(['cpu', 'gpu'])
    .optional()
    .describe(
      'Actual compute device used by the ESRGAN upscaler. ' +
        'Reflects the backend stable-diffusion.cpp selected (e.g. Android `gpu` ' +
        'falls back to `cpu` because the mobile GPU/OpenCL path is unstable).'
    )
})

export type UpscaleStats = z.infer<typeof upscaleStatsSchema>

export const upscaleRequestSchema = z.strictObject({
  modelId: z
    .string()
    .describe(
      'Identifier of the loaded upscaler model. The model must have been loaded ' +
        "with `modelType: 'diffusion'` and `modelConfig.mode: 'upscale'`."
    ),
  image: base64String().min(1).describe('Base64-encoded PNG/JPEG bytes of the source image.'),
  repeats: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'Number of ESRGAN passes to run sequentially. Each pass multiplies ' +
        "dimensions by the model's native scale factor; only the final image " +
        'is emitted (`outputs.length === 1`). Defaults to 1.'
    )
})

export type UpscaleRequest = z.input<typeof upscaleRequestSchema>

export const upscaleStreamRequestSchema = upscaleRequestSchema
  .extend({
    type: z.literal('upscaleStream')
  })
  .extend(trackedRequestSchema.shape)

export type UpscaleStreamRequest = z.input<typeof upscaleStreamRequestSchema>

export const upscaleStreamResponseSchema = z.object({
  type: z.literal('upscaleStream'),
  requestId: z.string().optional().describe('Identity of the request, on the terminal frame.'),
  data: z.string().optional(),
  outputIndex: z.number().optional(),
  done: z.boolean().optional(),
  stats: upscaleStatsSchema.optional()
})

export type UpscaleStreamResponse = z.infer<typeof upscaleStreamResponseSchema>

export type UpscaleClientParams = Omit<UpscaleRequest, 'image'> & {
  image: Uint8Array
}

// ============================================
// ABot-World interactive world sessions (mode: "world")
// ============================================

export const walkKeySchema = z.enum(['W', 'A', 'S', 'D', 'I', 'J', 'K', 'L'])

export type WalkKey = z.infer<typeof walkKeySchema>

/**
 * Keys held for one block, as accepted by the client helpers: an array
 * (`['W', 'J']`), a keys object (`{ W: true }`), or a raw 8-bit mask
 * (bit 0..7 = W,A,S,D,I,J,K,L). All three normalize to the array form
 * before the request goes on the wire.
 */
export type WalkKeysInput =
  number | readonly string[] | Readonly<Record<string, boolean | undefined>>

export const worldStepStatsSchema = z.object({
  modelLoadMs: z
    .number()
    .optional()
    .describe('Time in milliseconds spent loading the DiT, decoder and scene pack.'),
  stepMs: z
    .number()
    .optional()
    .describe('Generation time in milliseconds for this block, excluding frame encoding.'),
  totalStepMs: z
    .number()
    .optional()
    .describe('Cumulative generation time in milliseconds across the session.'),
  totalSteps: z
    .number()
    .int()
    .optional()
    .describe(
      'Number of blocks generated so far in this session; resets when the session reloads.'
    ),
  totalFrames: z
    .number()
    .int()
    .optional()
    .describe('Cumulative frames delivered across the session.'),
  frames: z
    .number()
    .int()
    .optional()
    .describe(
      'Frames delivered for this block — 9 for the first block after a load ' +
        '(decoder warmup), 12 thereafter at the default numFramePerBlock.'
    ),
  width: z.number().int().optional().describe('Frame width in pixels.'),
  height: z.number().int().optional().describe('Frame height in pixels.'),
  actionMask: z
    .number()
    .int()
    .optional()
    .describe('The 8-bit key mask this block was generated under (bit 0..7 = W,A,S,D,I,J,K,L).')
})

export type WorldStepStats = z.infer<typeof worldStepStatsSchema>

export const worldSceneStatsSchema = z.object({
  sceneCreateMs: z
    .number()
    .optional()
    .describe(
      'Wall-clock time in milliseconds for the scene pack: loading the prompt ' +
        'and image encoders, encoding both, and writing the pack.'
    ),
  width: z.number().int().optional().describe('Scene width in pixels, baked into the pack.'),
  height: z.number().int().optional().describe('Scene height in pixels, baked into the pack.')
})

export type WorldSceneStats = z.infer<typeof worldSceneStatsSchema>

export const worldStepRequestSchema = z.strictObject({
  modelId: z
    .string()
    .describe(
      "Identifier of a model loaded with modelConfig.mode: 'world'. The session " +
        'activates on the first step when no sceneSrc was supplied at load.'
    ),
  requestId: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Stable identifier for this in-flight block, for cancel(). Optional on the ' +
        'wire — the server generates one when the field is missing.'
    ),
  keys: z
    .array(walkKeySchema)
    .optional()
    .describe(
      'Keys held for this block. WASD move, IJKL steer the camera; duplicates are ' +
        'collapsed. Omit or pass an empty array to idle.'
    )
})

export type WorldStepRequest = z.input<typeof worldStepRequestSchema>

export const worldStepStreamRequestSchema = worldStepRequestSchema
  .extend({
    type: z.literal('worldStepStream')
  })
  .extend(trackedRequestSchema.shape)

export type WorldStepStreamRequest = z.input<typeof worldStepStreamRequestSchema>

export const worldStepStreamResponseSchema = z.object({
  type: z.literal('worldStepStream'),
  // Same three fields, same names, as diffusionStream and videoStream: the
  // engine's own tick, forwarded rather than dropped.
  //
  // It is NOT mid-block liveness, and cannot be. WorldSessionModel.cpp runs
  // sd_abot_session_step() to completion, delivers every frame, and only then
  // fires its progress callback — exactly once per block, after the frames.
  // So this arrives as an end-of-block summary. A caller wanting a "still
  // working" signal during the 1.8-7.5s a block takes needs an addon change;
  // do not build a hang detector on this.
  step: z
    .number()
    .int()
    .optional()
    .describe(
      "The engine's own `step` counter, forwarded verbatim: blocks completed on " +
        'this session. One tick is emitted per block, after its frames, so this ' +
        'is not progress within a block.'
    ),
  totalSteps: z
    .number()
    .int()
    .optional()
    .describe(
      'Frames DELIVERED by the block that just finished — a final count, not a ' +
        'running one, because the engine emits this after the frames rather than ' +
        'during. Named `totalSteps` only so the wire shape matches videoStream ' +
        'and diffusionStream, where that slot holds a sampler-step total.'
    ),
  elapsedMs: z.number().optional().describe('Milliseconds elapsed within this block so far.'),
  data: z
    .string()
    .optional()
    .describe('Base64 of one decoded frame — PNG, or JPEG when world.frameJpegQuality is 1..100.'),
  frameIndex: z
    .number()
    .int()
    .optional()
    .describe('Zero-based index of this frame within the block.'),
  done: z.boolean().optional(),
  stats: worldStepStatsSchema.optional()
})

export type WorldStepStreamResponse = z.infer<typeof worldStepStreamResponseSchema>

/**
 * Per-axis ceiling for a generated world. Neither the SDK nor the addon bounded
 * these before: the addon checks only "positive multiple of 32", and the pack
 * ceiling in ops/world.ts runs after native generation has already allocated the
 * GPU buffers and written the file, so it cannot prevent the OOM.
 */
export const MAX_SCENE_DIMENSION = 4096

/**
 * Total pixel budget, ~1080p rounded onto the 32 grid. Bounds the product as
 * well as each axis, so 4096x4096 is refused even though both axes pass. The
 * validated 832x480 tier sits 5x under it.
 */
export const MAX_SCENE_PIXELS = 1920 * 1088

/**
 * Ceiling on the ENCODED first frame — what crosses the wire, not what the
 * decoder allocates. Those differ by orders of magnitude for a compressed
 * format, so this is not the decompression-bomb guard; the declared-dimension
 * check in `ops/world.ts` is. This one keeps a multi-megabyte base64 string off
 * the worker in the first place. 3 MB is generous for a frame that ends up at
 * most 1920x1088.
 */
export const MAX_SCENE_IMAGE_BYTES = 3 * 1024 * 1024

/**
 * Base64 characters for `MAX_SCENE_IMAGE_BYTES`, four per three bytes. The
 * ceiling is enforced on the encoded length rather than the decoded one so it
 * costs a string compare instead of a decode — and, since padding only ever
 * shortens the payload, a string within this many characters can never exceed
 * `MAX_SCENE_IMAGE_BYTES` once decoded.
 */
export const MAX_SCENE_IMAGE_BASE64_CHARS = (MAX_SCENE_IMAGE_BYTES / 3) * 4

/**
 * Cross-field ceilings for a scene request. Kept as a named function because
 * both the plain and the stream request schema have to enforce it, and because
 * the pixel budget is a contract worth testing directly.
 */
export function refineWorldSceneBudget(
  value: { width?: number | undefined; height?: number | undefined },
  ctx: z.RefinementCtx
) {
  const width = value.width ?? 832
  const height = value.height ?? 480
  if (width * height > MAX_SCENE_PIXELS) {
    ctx.addIssue({
      code: 'custom',
      path: ['width'],
      message:
        `A ${width}x${height} world is ${width * height} pixels, over the ` +
        `${MAX_SCENE_PIXELS}-pixel ceiling. Scene creation allocates for the full ` +
        'frame before anything can check the result, so this is refused up front.'
    })
  }
  // The encoded-size ceiling is a `.max()` on the field rather than a check here.
}

const worldSceneRequestShape = {
  modelId: z.string().describe("Identifier of a model loaded with modelConfig.mode: 'world'."),
  requestId: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Stable identifier for this scene creation. Note that scene creation cannot ' +
        'be interrupted — the engine exposes no abort hook — so cancelling it stops ' +
        'the SDK from yielding, but the encode runs to completion.'
    ),
  prompt: z
    .string()
    .min(1)
    .describe(
      'Scene prompt, encoded verbatim by umT5-XXL. The reference pipeline prefixes ' +
        'prompts with "| unknown | ".'
    ),
  image: base64String()
    .min(1)
    .max(MAX_SCENE_IMAGE_BASE64_CHARS)
    .describe(
      'Base64 PNG/JPEG bytes of the first frame, up to 3 MB decoded and 8192x8192 ' +
        'pixels. It is cover-scaled and center-cropped to width x height, so a ' +
        'frame larger than the target resolution buys nothing. The pixel ceiling ' +
        'is read from the image header and enforced by the worker before anything ' +
        'decodes it, so a compressed image that expands to gigabytes is refused ' +
        'rather than allocated.'
    ),
  width: z
    .number()
    .int()
    .positive()
    .multipleOf(32)
    .max(MAX_SCENE_DIMENSION)
    .optional()
    .describe(
      'Scene width in pixels, a multiple of 32, at most 4096. Defaults to 832. ' +
        'width x height must also stay within 2088960 pixels (1920x1088). That ' +
        'product rule is a cross-field constraint, so it is NOT expressed in the ' +
        'generated JSON Schema or Python client — those validate each axis only, ' +
        'and the combined limit is enforced by the worker, which rejects the ' +
        'request before any GPU memory is allocated.'
    ),
  height: z
    .number()
    .int()
    .positive()
    .multipleOf(32)
    .max(MAX_SCENE_DIMENSION)
    .optional()
    .describe(
      'Scene height in pixels, a multiple of 32, at most 4096. Defaults to 480. ' +
        'See `width` for the total-pixel ceiling, which bounds the product as ' +
        'well as each axis and is enforced server-side.'
    ),
  returnPack: z
    .boolean()
    .optional()
    .describe(
      'Return the generated scene pack in the response. Off by default: the pack ' +
        'is 10+ MB (a third larger again as base64) and the common ' +
        'create-then-walk-now flow never touches the bytes — the world is already ' +
        'live on the session. Turn it on to persist a world, then pass the saved ' +
        'file back as modelConfig.sceneSrc on a later load to walk it again.'
    )
}

export const worldSceneRequestSchema = z
  .object(worldSceneRequestShape)
  .superRefine(refineWorldSceneBudget)

export type WorldSceneRequest = z.input<typeof worldSceneRequestSchema>

export const worldSceneStreamRequestSchema = z
  .strictObject({
    ...worldSceneRequestShape,
    type: z.literal('worldSceneStream')
  })
  .extend(trackedRequestSchema.shape)
  .superRefine(refineWorldSceneBudget)

export type WorldSceneStreamRequest = z.input<typeof worldSceneStreamRequestSchema>

export const worldSceneStreamResponseSchema = z.object({
  type: z.literal('worldSceneStream'),
  data: z
    .string()
    .optional()
    .describe(
      'Base64 of the finished scene pack (~10 MB). Persist it and pass it back as ' +
        'modelConfig.sceneSrc to walk the same world again later.'
    ),
  done: z.boolean().optional(),
  stats: worldSceneStatsSchema.optional()
})

export type WorldSceneStreamResponse = z.infer<typeof worldSceneStreamResponseSchema>

export type WorldStepClientParams = Omit<WorldStepRequest, 'requestId' | 'keys'> & {
  keys?: WalkKeysInput
}

export type WorldSceneClientParams = Omit<WorldSceneRequest, 'requestId' | 'image'> & {
  image: Uint8Array
}
