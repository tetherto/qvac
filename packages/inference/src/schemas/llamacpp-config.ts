import { z } from 'zod'
import { modelSrcInputSchema } from '@/schemas/model-src-utils'

/**
 * Upper bound for `reasoningBudget`. Mirrors the llm-llamacpp addon, which
 * stores the budget as a 32-bit `int` and rejects values above
 * `std::numeric_limits<int>::max()`.
 */
export const REASONING_BUDGET_MAX = 2147483647

export const VERBOSITY = {
  ERROR: 0,
  WARN: 1,
  INFO: 2,
  DEBUG: 3
} as const

const verbositySchema = z.enum(VERBOSITY)

// Base schema - validates types, all fields optional (for input validation)
export const llmConfigBaseSchema = z.strictObject({
  backend: z
    .array(z.enum(['cuda', 'vulkan', 'metal', 'opencl', 'auto']))
    .min(1)
    .optional()
    .describe(
      "Ordered GPU backend names, such as ['cuda', 'vulkan']. " +
        'Accepted names: cuda, vulkan, metal, opencl, and auto for no preference. ' +
        'If unset, uses the native default order. ' +
        'If none of the specified names has a corresponding available device, selection falls back to the native default order. ' +
        "Use device: 'cpu' for CPU. " +
        "A GPU override cannot be combined with a splitMode other than 'none' or with devices."
    ),
  ctxSize: z
    .number()
    .optional()
    .describe(
      "Context window size in tokens; `0` uses the model's trained context length, shortened down to `fitCtx` when it does not fit in memory. With `parallel >= 2` the slots share this context, so each slot gets a `parallel`-th of it. Default 1024."
    ),
  temperature: z
    .number()
    .min(0)
    .max(2)
    .optional()
    .describe('Sampling temperature (0–2). Default 0.8.'),
  topP: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe('Top-p (nucleus) sampling cutoff (0–1). Default 0.9.'),
  topK: z
    .number()
    .int()
    .min(0)
    .max(128)
    .optional()
    .describe('Top-k sampling — keep only the top K tokens (0–128). Default 40.'),
  seed: z.number().optional().describe('Sampling RNG seed; `-1` (default) picks a random seed.'),
  gpuLayers: z
    .number()
    .optional()
    .describe(
      'Number of model layers to offload to the GPU. Unset by default, which lets the runtime fit the placement to free device memory (offloading every layer when it fits). Setting it pins the layer count and disables that fit.'
    ),
  lora: z
    .string()
    .optional()
    .describe('Path to a LoRA adapter file to apply on top of the base model.'),
  device: z
    .string()
    .optional()
    .describe(
      "Device class to run inference on: `'gpu'`, `'cpu'` or `'npu'`. Default `'gpu'`. `'npu'` is the AMD XDNA2 NPU on Linux x64, which needs XRT 2.25 or newer and read/write access to its /dev/accel node; GPU selection never picks it. With no NPU listed, `'npu'` falls back to the GPU order, then the CPU. It cannot be combined with backend, devices, splitMode (beyond their defaults), mainGpu, rpcServers or finetuning, and a listed NPU that fails to open runs the load on the CPU."
    ),
  predict: z
    .union([
      z.literal(-1), // special: until stop token
      z.literal(-2), // special: until context filled
      z.number().int().min(1) // positive integer: fixed token count
    ])
    .optional()
    .describe('Max tokens to predict. `-1` = until stop token, `-2` = until context filled.'),
  systemPrompt: z
    .string()
    .optional()
    .describe(
      "Prepended as the system message when a request's history carries none; applied on the JS side and never forwarded to the addon. Unset by default, so the model sees the history as sent."
    ),
  loadMode: z
    .enum(['none', 'mmap', 'mlock', 'mmap+mlock', 'dio'])
    .optional()
    .describe(
      "Model loading mode: `'none'`, `'mmap'`, `'mlock'`, `'mmap+mlock'`, or `'dio'`. Unset uses the addon's default (`'mmap'`)."
    ),
  verbosity: verbositySchema
    .optional()
    .describe('Native log verbosity: `0`=ERROR, `1`=WARN, `2`=INFO, `3`=DEBUG. Default 0.'),
  presencePenalty: z
    .number()
    .optional()
    .describe('Presence penalty applied to tokens that have already appeared. Default 0.'),
  frequencyPenalty: z
    .number()
    .optional()
    .describe('Frequency penalty applied to tokens by their frequency so far. Default 0.'),
  repeatPenalty: z
    .number()
    .optional()
    .describe('Repetition penalty applied to repeated tokens. Default 1.1.'),
  stopSequences: z
    .array(z.string())
    .optional()
    .describe(
      'Strings that stop generation when produced (forwarded to the addon as `reverse_prompt`).'
    ),
  parallel: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      'Concurrent sequence slots for continuous batching (1–256). Default 1 (sequential, batching off); `>= 2` enables batched decoding. The slots share one KV cache and each request is limited to `ctxSize / parallel` tokens. With `ctxSize: 0`, auto-fit sizes the whole pool, so each slot gets the fitted context divided by `parallel`.'
    ),
  tools: z
    .boolean()
    .optional()
    .describe("Enable tool calling via the model's jinja chat template. Default false."),
  cacheCheckpoints: z
    .number()
    .int()
    .min(0)
    .max(1024)
    .optional()
    .describe(
      "Prompt-cache checkpoints kept per sequence on hybrid / recurrent models (Qwen3.5, Jamba, DeepSeek V4) and on sliding-window models (Gemma 3/4, gpt-oss) whose context exceeds the window, one per cached request at the end of its history (0–1024). Default 1, which serves the next turn and a regenerate; the newest checkpoint ending at a user message is kept on top of this count, so the next user turn after a tool loop does not reprocess the conversation; editing the user message k-th from the end without reprocessing the whole conversation needs `k + 1`. Regenerates and edits restore a checkpoint only under a caller-managed string `kvCache` key. `0` disables them. Each checkpoint holds a copy of the recurrent or sliding-window state of its sequence in host RAM (on disk with `cacheCheckpointStorage: 'disk'`), up to hundreds of MiB on larger models, so memory grows with this value and with `parallel` unless `cacheCheckpointsMaxBytes` caps it. Model fit checks do not count it. The newest one, and the newest one ending at a user message, are also saved in the `cacheKey` file, so a conversation reloaded in a new process continues from them. Ignored by other models."
    ),
  cacheCheckpointsMaxBytes: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      'Byte budget for the checkpoints kept per sequence; the oldest are dropped until the rest fit. `0` (default) is unlimited. The load fails when the budget cannot hold `cacheCheckpoints` checkpoints of the largest size the context allows (on a sliding-window model, a full window).'
    ),
  cacheCheckpointStorage: z
    .enum(['memory', 'disk'])
    .optional()
    .describe(
      "Where checkpoints and the per-request rollback snapshot are kept: `'memory'` (default) in host RAM, `'disk'` in files under `cacheCheckpointDir`, which it requires."
    ),
  cacheCheckpointDir: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Writable directory for checkpoint files, required with `cacheCheckpointStorage: 'disk'` and rejected without it. The addon writes in a private directory it creates inside it (on Windows, in the directory itself). On mobile, pass the app's cache directory."
    ),
  cacheShareAcrossKeys: z
    .boolean()
    .optional()
    .describe(
      'Let a request reuse the longest prompt prefix another conversation on this model holds. Default false: each request keeps to its own `kvCache` key, and a request without one starts cold. With `true`, callers can tell from prompt-token counts and timing whether another conversation shares their prompt.'
    ),
  cacheRamMib: z
    .number()
    .int()
    .min(0)
    .max(1048576)
    .optional()
    .describe(
      'Host-RAM budget, in MiB, for cached conversations that are not running (0–1048576). Default 0 (off). A conversation the model switches away from (another `kvCache` key, or a slot eviction with `parallel >= 2`) is kept in RAM, so returning to its caller-managed string `kvCache` key skips reading its `cacheKey` file. Model fit checks do not count this memory.'
    ),
  cacheTypeK: z
    .string()
    .optional()
    .describe(
      'KV-cache key quantization type (`f16`, `f32`, `bf16`, `q8_0`, `q4_0`, `f8_e4m3`, …). Unset selects a backend-safe default. `f8_e4m3` has GPU kernels only on CUDA.'
    ),
  cacheTypeV: z
    .string()
    .optional()
    .describe(
      'KV-cache value quantization type (`f16`, `f32`, `bf16`, `q8_0`, `q4_0`, `f8_e4m3`, …); quantizing the value cache requires flash attention. Unset selects a backend-safe default. `f8_e4m3` has GPU kernels only on CUDA.'
    ),
  mainGpu: z
    .union([z.number().int().min(0), z.enum(['integrated', 'dedicated'])])
    .optional()
    .describe(
      "GPU to use on multi-GPU systems: a device index, or `'integrated'`/`'dedicated'` to restrict selection to that class."
    ),
  rpcServers: z
    .string()
    .min(1)
    .refine((value) => {
      const endpoints = value.split(',').map((endpoint) => endpoint.trim())
      return new Set(endpoints).size === endpoints.length
    }, 'RPC server endpoints must be unique')
    .optional()
    .describe(
      'Comma-separated unique native RPC host:port endpoints in device registration order for this load. Requires compatible RPC addon builds and a trusted private network; native traffic is unencrypted and unauthenticated.'
    ),
  devices: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Explicit ordered native device names, for example RPC0,RPC1, or XDNA0 for the AMD XDNA NPU alone, which reports `backendDevice` `'npu'`; naming XDNA0 without a listed NPU fails the load, and a load with XDNA0 in devices, alone or with other devices, cannot finetune. RPC indices enumerate every device in this load's rpcServers endpoint order, starting at RPC0 for each load. Pass exactly those endpoints in that order to getRpcDeviceMap, including on reused workers. tensorSplit weights follow the selected devices order."
    ),
  splitMode: z
    .enum(['none', 'layer', 'tensor'])
    .optional()
    .describe(
      "How to split the model across GPUs: `'none'` (default, single GPU), `'layer'` (pipeline parallelism), or `'tensor'` (EXPERIMENTAL tensor parallelism across selected local or RPC GPUs; requires flash attention, and disables auto-fit, so set `ctxSize` explicitly). `'tensor'` is rejected with the XDNA0 NPU."
    ),
  flashAttention: z
    .enum(['on', 'off', 'auto'])
    .optional()
    .describe(
      "Flash attention: `'on'`, `'off'`, or `'auto'`. With `'auto'`, the backend decides. When unset, the addon defaults to `'off'` for BitNet models and `'on'` for other inference workloads. An explicit value overrides the BitNet default. Finetuning enforces its own setting. `'off'` is incompatible with `splitMode: 'tensor'`."
    ),
  tensorSplit: z
    .string()
    .optional()
    .describe(
      "Proportions for distributing layers/rows across GPUs, e.g. `'1,1'` (equal) or `'3,1'` (75/25)."
    ),
  batchSize: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('Logical maximum batch size, the tokens submitted per decode call. Default 2048.'),
  ubatchSize: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('Physical maximum batch size, the tokens computed in one pass. Default 512.'),
  cpuMoe: z
    .boolean()
    .optional()
    .describe(
      'Keep all Mixture-of-Experts weights on the CPU, freeing accelerator memory for the rest of the model. Mixture-of-Experts models only. Default false.'
    ),
  nCpuMoe: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      'Keep the Mixture-of-Experts weights of the first N layers on the CPU. Mixture-of-Experts models only, and a finer-grained alternative to `cpuMoe`.'
    ),
  kvOffload: z
    .boolean()
    .optional()
    .describe(
      'Whether to hold the KV cache in accelerator memory. Default true. Set false to keep it in system memory, which frees accelerator memory at the cost of decode speed.'
    ),
  repack: z
    .boolean()
    .optional()
    .describe(
      "Repack the weights kept on the CPU for the CPU's optimized kernels. Default true. Set false for a DSpine draft when the model's output head stays on the CPU, since the draft cannot read a repacked head."
    ),
  imageMaxTokens: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      'Upper bound on the tokens one image may occupy. Vision models only. Unset uses the model default.'
    ),
  imageMinTokens: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      'Lower bound on the tokens one image may occupy. Vision models only. Unset uses the model default.'
    ),
  imageMaxMegapixels: z
    .number()
    .int()
    .min(1)
    .max(18_446_744_073_709)
    .optional()
    .describe(
      'Largest image a vision model accepts, in millions of pixels (width × height). Checked against the image header before decoding; larger images are rejected. Vision models only. Default 50.'
    ),
  poll: z
    .number()
    .int()
    .min(0)
    .max(100)
    .optional()
    .describe(
      'CPU polling level, from 0 to 100. If omitted, uses the default native behavior. Higher values may reduce wake latency but consume more CPU during GPU work.'
    ),
  pollBatch: z
    .number()
    .int()
    .min(0)
    .max(100)
    .optional()
    .describe(
      'CPU polling level for batch processing, from 0 to 100. If omitted, uses the default native behavior.'
    ),
  threads: z
    .number()
    .int()
    .optional()
    .describe(
      'CPU threads to use during generation. Unset uses one thread per physical core; a value of 0 or below uses every logical CPU, which is a different and usually larger count.'
    ),
  threadsBatch: z
    .number()
    .int()
    .optional()
    .describe(
      'CPU threads to use during batch and prompt processing. Applies to steps processing several tokens, including parallel decoding and speculative verification. Single-sequence generation uses `threads`.'
    ),
  cpuMask: z
    .string()
    .optional()
    .describe(
      "CPU affinity mask as an arbitrarily long hex string, e.g. `'ff'`. Applies to generation. Unset applies no affinity."
    ),
  cpuMaskBatch: z
    .string()
    .optional()
    .describe(
      'CPU affinity mask for batch and prompt processing, in the same form as `cpuMask`. Unset inherits `cpuMask` when the batch thread count is also unset.'
    ),
  overrideTensor: z
    .string()
    .optional()
    .describe(
      "Buffer type overrides for tensors matching a pattern, as comma-separated `<tensor name pattern>=<buffer type>` entries, e.g. `'blk\\.(1[0-9])\\.ffn_(up|down|gate)_exps=CPU'` to keep those experts in system memory."
    ),
  nCpuFfn: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Keep the dense FFN weights of the first N layers on the CPU.'),
  moeCacheMib: z
    .union([z.number().int().min(0), z.literal('auto')])
    .optional()
    .describe(
      "Persistent accelerator cache for Mixture-of-Experts weights, in MiB. Default `'auto'`, which sizes it during `fit`."
    ),
  moeCacheCpuShare: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe(
      'Share of Mixture-of-Experts cache misses the CPU computes from the experts in system memory instead of uploading them once the cache (`moeCacheMib`) is full, from 0 to 1. Default 0.'
    ),
  prefetchWeights: z
    .union([z.boolean(), z.literal('auto')])
    .optional()
    .describe(
      "Overlap host-to-accelerator weight copies with compute. Default `'auto'`, which enables it for fitted dense models."
    ),
  tensorReadLazy: z
    .enum(['on', 'auto', 'off'])
    .optional()
    .describe(
      "On-demand reading of large tensors such as per-layer embeddings, which requires mmap: `'on'` reads their rows from disk instead of keeping them resident, `'off'` always keeps them resident, `'auto'` (default) applies `'on'` above 4 GiB."
    ),
  coremlFfn: z
    .boolean()
    .optional()
    .describe(
      'Run part of each prompt-processing FFN through a Core ML sidecar on macOS and iOS, with the rest on Metal; decode stays on Metal. Fabric picks the split from the model. Only prompt batches of 256 or more tokens use it, so keep `ubatchSize` at 256 or above. The first load exports and compiles the sidecar into `coremlFfnCache` from the GGUF, and later loads reuse it. The sidecar stays resident beside the GGUF, 3 GB or more on the larger models, and model fit checks do not count it. A model fabric has no Core ML FFN template for, a split GGUF, finetuning, a layer off Metal or a build without Core ML FFN logs a warning and runs on Metal. Default false.'
    ),
  coremlFfnSplit: z
    .string()
    .regex(/^[1-9]\d*x[12]$/, 'Expected METALxN, such as 2048x1 or 8192x2')
    .optional()
    .describe(
      'Overrides the automatic Core ML FFN split as `METALxN`: FFN channels kept on Metal, then Core ML programs per layer (1 or 2). A split the model does not support logs a warning and runs on Metal. Requires `coremlFfn: true`.'
    ),
  coremlFfnCache: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Writable directory for the compiled Core ML FFN programs. Unset uses `$LLAMA_CACHE/coreml-ffn`, else `~/Library/Caches/llama.cpp/coreml-ffn`. Pass an absolute path private to the app: programs already in it are loaded without verification and never pruned. Ignored unless `coremlFfn` or `coremlFfnVision` is true, so it can be set once in device defaults.'
    ),
  coremlFfnVision: z
    .boolean()
    .optional()
    .describe(
      'Run part of the vision encoder FFN through a Core ML sidecar on macOS arm64 and iOS: Qwen3.5-2B and 4B projectors, for images of 256 or more patches. The programs are compiled into `coremlFfnCache`. Other projectors and builds keep the normal FFN, with a warning. Multimodal models only. Default false.'
    ),
  fit: z
    .boolean()
    .optional()
    .describe(
      'Adjust the arguments left unset so the model fits device memory. Default true. It chooses layer offload, tensor split and tensor buffer overrides, and the context size only when `ctxSize` is 0. Setting `gpuLayers` pins the layer count and makes fit abort, leaving every argument unchanged. Incompatible with `splitMode: tensor`, which disables it.'
    ),
  fitTarget: z
    .union([z.number().int().min(0), z.string().regex(/^\d+(,\d+)*$/)])
    .optional()
    .describe(
      "Free margin `fit` aims to leave per device, in MiB. A single value is broadcast across devices; a comma-separated list such as `'1024,512'` sets them individually. Default 1024."
    ),
  fitCtx: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      'Smallest context a `ctxSize: 0` load is shortened to when the trained context does not fit. Default 4096.'
    ),
  openclCacheDir: z
    .string()
    .optional()
    .describe(
      'Writable directory for the OpenCL kernel binary cache; required on Android for fast GPU startup.'
    ),
  reasoningBudget: z
    .number()
    .int()
    .min(-1)
    .max(REASONING_BUDGET_MAX)
    .optional()
    .describe(
      'Reasoning-channel token budget. `-1` (default) unrestricted, `0` disables it, any positive integer caps the reasoning channel at that many tokens (the closing think tag is force-emitted once the budget is spent).'
    ),
  specType: z
    .enum(['none', 'draft-mtp', 'draft-dflash', 'draft-dspark', 'auto'])
    .optional()
    .describe(
      "Speculative decoding, as llama-server's `--spec-type`. `'draft-mtp'` drafts with the model's own multi-token-prediction head, or with an external MTP head given as `draftModelSrc`; the head, when given, otherwise the model, must ship MTP layers, and a head must match the model, or the load fails. `'draft-dflash'` drafts with the DFlash model given as `draftModelSrc`, and `'draft-dspark'` with the DSpark model given as `draftModelSrc`; both require it. `'auto'` reads which of the three from the `draftModelSrc` header, as llama-server does for `-md` without `--spec-type`, and requires it too; the load fails when the header shows none, and a Gemma 4 assistant isn't detected, so give it `'draft-mtp'`. A DFlash or DSpark model made for another model fails the load. `'draft-dflash'` and `'auto'` also run DFlash2, DSpine and LiliCorr drafts, the lattice drafters `specDraftNShort` applies to. The model verifies every draft, so output keeps the distribution of plain decoding. `'none'` (default) decodes one token per step. Works with multimodal prompts, `parallel` and `kvCache`. Completion stats then report `draftTokens` and `draftAcceptedTokens`."
    ),
  specDraftNMax: z
    .number()
    .int()
    .min(1)
    .max(64)
    .optional()
    .describe(
      "Longest draft per step (1–64, default 5 with `'draft-dflash'`, or `'auto'` when it detects a DFlash model, and 3 otherwise). Lowered at load, with a warning, to fit one `ubatchSize` and each sequence’s share of `batchSize`. A DSpark model drafts at most its block size per step. Requires `specType` `'draft-mtp'`, `'draft-dflash'`, `'draft-dspark'` or `'auto'`."
    ),
  specDraftNMin: z
    .number()
    .int()
    .min(0)
    .max(64)
    .optional()
    .describe(
      "Shortest draft worth verifying (0–64, default 0, at most `specDraftNMax`); shorter drafts are dropped. Requires `specType` `'draft-mtp'`, `'draft-dflash'`, `'draft-dspark'` or `'auto'`."
    ),
  specDraftPMin: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe(
      "Minimum draft-head probability for a token to extend the draft (0–1, default 0). With a DSpark model it is the confidence head's threshold: the draft stops at the first token below it, and a DSpark model without a confidence head doesn't draft at all when it is above 0. Requires `specType` `'draft-mtp'`, `'draft-dflash'`, `'draft-dspark'` or `'auto'`."
    ),
  specDraftNShort: z
    .number()
    .int()
    .min(0)
    .max(64)
    .optional()
    .describe(
      "Lattice drafters only (DFlash2, DSpine and LiliCorr drafts): keep this many drafted tokens unless the full draft's expected accepted tokens pay for `specDraftLongCost`. 0 (default) keeps the whole draft; otherwise at least `specDraftNMin`. Greedy drafts only. A nonzero value requires `specType` `'draft-dflash'`, or `'auto'` detecting a DFlash-family draft (the model fit check rejects an MTP head too), and fails the load when fabric throws while initializing the speculative state, such as for a draft that is not a lattice drafter, where llama-server only logs it. A model whose context cannot remove sequence tails still loads without speculation."
    ),
  specDraftLongCost: z
    .number()
    .positive()
    .optional()
    .describe(
      "Cost of a step that verifies the full draft relative to one that verifies `specDraftNShort` tokens (above 0, default 1). Requires `specType` `'draft-mtp'`, `'draft-dflash'`, `'draft-dspark'` or `'auto'`."
    ),
  specDraftTypeK: z
    .string()
    .optional()
    .describe(
      "KV-cache key quantization type of the draft context (`f16`, `q8_0`, `q4_0`, …), as llama-server's `--spec-draft-type-k`. Default `f16`: the draft context keeps its own cache, as large in tokens as the model's, and takes neither `cacheTypeK` nor its backend default. Model fit checks size the draft context with it. Ignored without `specType` `'draft-mtp'`, `'draft-dflash'`, `'draft-dspark'` or `'auto'`."
    ),
  specDraftTypeV: z
    .string()
    .optional()
    .describe(
      "KV-cache value quantization type of the draft context, as llama-server's `--spec-draft-type-v`. Default `f16`, whatever `cacheTypeV` is. Model fit checks size the draft context with it. Ignored without `specType` `'draft-mtp'`, `'draft-dflash'`, `'draft-dspark'` or `'auto'`."
    ),
  projectionModelSrc: modelSrcInputSchema
    .optional()
    .describe(
      'Multimodal projection (mmproj / vision encoder) model source; multimodal models only.'
    ),
  draftModelSrc: modelSrcInputSchema
    .optional()
    .describe(
      "Draft model source, as llama-server's `--spec-draft-model`: the DFlash or DSpark model, required by `specType: 'draft-dflash'` and `'draft-dspark'`, or an external MTP head for `specType: 'draft-mtp'`, such as the MTP quantization of the same model or a Gemma 4 assistant for its Gemma 4 model. `specType: 'auto'` requires it and reads its type from it. Placed like the model (`device`, `gpuLayers`), and model fit checks count its memory. A draft model made for another model fails the load and the fit check. Fit checks answer `unknown` for a split model or a load with `projectionModelSrc`, so they don't read the draft model there."
    ),
  imageTileMode: z
    .enum(['disabled', 'batched', 'sequential'])
    .optional()
    .describe(
      "Qwen3.5-VL multi-tile image encoding mode (multimodal models only): `'sequential'` (default) encodes image tiles one at a time, `'batched'` encodes all tiles in a single batched pass, `'disabled'` does no multi-tile encoding (single tile). Ignored by text-only models."
    ),
  imageNoUpscale: z
    .enum(['on', 'off'])
    .optional()
    .describe(
      "idefics3-style image preprocessing rule (multimodal models only): `'on'` rounds the image's long side up to a whole number of slices and caps it, so an image smaller than the cap keeps its own resolution and becomes far fewer slices; `'off'` always stretches the long side to the cap. When unset, the model's own GGUF value is used; ignored with a warning by models that do not use idefics3-style preprocessing. Changes the number of image tokens (and therefore both accuracy and encode time), so a checkpoint whose GGUF omits the key needs this set to preprocess correctly."
    ),
  mmprojUseGpu: z
    .boolean()
    .optional()
    .describe(
      "Run the multimodal projector (mmproj / vision encoder) on the GPU (multimodal models only). `true` forces GPU, `false` forces CPU. When unset, the backend is auto-selected per device class: GPU on desktop/iOS and Android Adreno 800+; CPU on every other Android GPU (Arm Mali, Adreno <800, and undetectable Adreno tiers), with the LLM layers still on the GPU. On an NPU load (`device: 'npu'` or XDNA0 as the first local device in devices) it runs on a GPU beside the NPU, else the CPU; `true` with no GPU runs it on the NPU. Only honoured when the model itself runs on a GPU or NPU backend — ignored with a warning on CPU."
    )
})

export type LlmConfigInput = z.infer<typeof llmConfigBaseSchema>

// Default values - typed as partial of the config
//
// gpuLayers carries no default: any value reads as user intent to qvac-fabric,
// which then aborts its fit instead of placing layers to free device memory.
// Absent emits no `--gpu-layers`, so the addon keeps fabric's own -1 — already
// "every layer" whenever the fit does not run.
//
// systemPrompt carries no default either: a caller that sends no system
// message gets the model's chat template as written, the same prompt any other
// llama.cpp host renders for that history.
export const LLM_CONFIG_DEFAULTS = {
  ctxSize: 1024,
  device: 'gpu',
  imageTileMode: 'sequential',
  cacheShareAcrossKeys: false
} as const satisfies Partial<LlmConfigInput>

// Full schema - applies defaults via transform (no duplication)
// Checked on the config merged with device defaults, before the draft model is downloaded.
export const llmConfigSchema = llmConfigBaseSchema
  .superRefine((data, ctx) => {
    if (data.draftModelSrc && (data.specType ?? 'none') === 'none') {
      ctx.addIssue({
        code: 'custom',
        path: ['draftModelSrc'],
        message:
          "draftModelSrc requires specType 'draft-mtp', 'draft-dflash', 'draft-dspark' or 'auto'."
      })
    }
    // The addon rejects these without a drafter too, but only after the target is downloaded.
    if (
      !data.draftModelSrc &&
      (data.specType === 'draft-dflash' ||
        data.specType === 'draft-dspark' ||
        data.specType === 'auto')
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['draftModelSrc'],
        message: `specType '${data.specType}' requires draftModelSrc.`
      })
    }
    // The addon rejects it too, but only after the target is downloaded.
    if (
      (data.specDraftNShort ?? 0) > 0 &&
      data.specType !== 'draft-dflash' &&
      data.specType !== 'auto'
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['specDraftNShort'],
        message: "specDraftNShort requires specType 'draft-dflash' or 'auto'."
      })
    }
    if (data.coremlFfn !== true && data.coremlFfnSplit !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['coremlFfnSplit'],
        message: 'coremlFfnSplit requires coremlFfn: true.'
      })
    }
  })
  .transform((data) => ({
    ...LLM_CONFIG_DEFAULTS,
    ...data
  }))

export type LlmConfig = z.infer<typeof llmConfigSchema>

// Base schema - validates types, all fields optional (for input validation)
export const embedConfigBaseSchema = z.strictObject({
  ctxSize: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'Runtime context size in tokens. Unset uses the model trained context size. Lower it to bound memory for long-context models.'
    ),
  projectionModelSrc: modelSrcInputSchema
    .optional()
    .describe(
      'Projection model for image and audio embeddings, such as EmbeddingGemma 2 mmproj. Omit for text-only use.'
    ),
  imageMaxTokens: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'Maximum image token budget. Unset keeps the projector default. Each input must fit in batchSize.'
    ),
  imageMinTokens: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Minimum image token budget. Must not exceed imageMaxTokens.'),
  mmprojNoAudio: z
    .boolean()
    .optional()
    .describe('Skip the audio encoder. Defaults to false. Audio is rejected when enabled.'),
  mmprojUseGpu: z
    .boolean()
    .optional()
    .describe(
      'Projector GPU override. Unset follows the addon device policy; ignored when the model runs on CPU.'
    ),
  imageMaxMegapixels: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Maximum image size before decoding. Defaults to 50 megapixels.'),
  audioMaxSeconds: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Maximum audio duration before decoding. Defaults to 600 seconds.'),
  poll: z
    .number()
    .int()
    .min(0)
    .max(100)
    .optional()
    .describe(
      'CPU polling level, from 0 to 100. If omitted, uses the default native behavior. Higher values may reduce wake latency but consume more CPU during GPU work.'
    ),
  pollBatch: z
    .number()
    .int()
    .min(0)
    .max(100)
    .optional()
    .describe(
      'CPU polling level for batch processing, from 0 to 100. If omitted, uses the default native behavior.'
    ),
  backend: z
    .array(z.enum(['cuda', 'vulkan', 'metal', 'opencl', 'auto']))
    .min(1)
    .optional()
    .describe(
      "Ordered GPU backend names, such as ['cuda', 'vulkan']. " +
        'Accepted names: cuda, vulkan, metal, opencl, and auto for no preference. ' +
        'If unset, uses the native default order. ' +
        'If none of the specified names has a corresponding available device, selection falls back to the native default order. ' +
        "Use device: 'cpu' for CPU. " +
        "A GPU override cannot be combined with splitMode: 'layer'."
    ),
  gpuLayers: z
    .number()
    .int()
    .optional()
    .describe('Number of model layers to offload to the GPU. Default 99 (offload all).'),
  device: z
    .enum(['gpu', 'cpu'])
    .optional()
    .describe("Device to run inference on: `'gpu'` or `'cpu'`. Default `'gpu'`."),
  batchSize: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('Tokens processed per batch (input throughput). Default 1024.'),
  pooling: z
    .enum(['none', 'mean', 'cls', 'last'])
    .optional()
    .describe(
      "Pooling strategy collapsing token embeddings into one sequence vector: `'none'`, `'mean'`, `'cls'`, or `'last'`. Unset uses the model default."
    ),
  attention: z
    .enum(['causal', 'non-causal'])
    .optional()
    .describe("Attention type: `'causal'` or `'non-causal'`. Unset uses the model default."),
  embdNormalize: z
    .number()
    .int()
    .optional()
    .describe(
      'Embedding normalization: `-1` none, `0` max-abs int16, `1` taxicab, `2` euclidean, `>2` p-norm. Default 2 (euclidean).'
    ),
  flashAttention: z
    .enum(['on', 'off', 'auto'])
    .optional()
    .describe("Flash attention: `'on'`, `'off'`, or `'auto'`. Default `'auto'`."),
  mainGpu: z
    .union([z.number().int().min(0), z.enum(['integrated', 'dedicated'])])
    .optional()
    .describe(
      "GPU to use on multi-GPU systems: a device index, or `'integrated'`/`'dedicated'` to restrict selection to that class."
    ),
  splitMode: z
    .enum(['none', 'layer'])
    .optional()
    .describe(
      "How to split the model across GPUs: `'none'` (default, single GPU) or `'layer'` (pipeline parallelism)."
    ),
  tensorSplit: z
    .string()
    .optional()
    .describe(
      "Proportions for distributing layers/rows across GPUs, e.g. `'1,1'` (equal) or `'3,1'` (75/25)."
    ),
  verbosity: verbositySchema
    .optional()
    .describe('Native log verbosity: `0`=ERROR, `1`=WARN, `2`=INFO, `3`=DEBUG. Default 0.'),
  openclCacheDir: z
    .string()
    .optional()
    .describe(
      'Writable directory for the OpenCL kernel binary cache; required on Android for fast GPU startup.'
    )
})

export type EmbedConfigInput = z.infer<typeof embedConfigBaseSchema>

function refineEmbedLoadConfig(config: EmbedConfigInput, ctx: z.RefinementCtx) {
  if (
    config.imageMinTokens !== undefined &&
    config.imageMaxTokens !== undefined &&
    config.imageMinTokens > config.imageMaxTokens
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['imageMinTokens'],
      message: 'imageMinTokens must not exceed imageMaxTokens.'
    })
  }

  if (config.projectionModelSrc) return
  for (const key of [
    'imageMinTokens',
    'imageMaxTokens',
    'imageMaxMegapixels',
    'audioMaxSeconds',
    'mmprojNoAudio',
    'mmprojUseGpu'
  ] as const) {
    if (config[key] !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message: `${key} requires projectionModelSrc.`
      })
    }
  }
}

export const embedLoadConfigSchema = embedConfigBaseSchema.superRefine(refineEmbedLoadConfig)

// Default values - typed as partial of the config
export const EMBED_CONFIG_DEFAULTS = {
  gpuLayers: 99,
  device: 'gpu',
  batchSize: 1024
} as const satisfies Partial<EmbedConfigInput>

// Full schema - validates then applies defaults via transform
export const embedConfigSchema = embedConfigBaseSchema.transform((data) => ({
  ...EMBED_CONFIG_DEFAULTS,
  ...data
}))

export type EmbedConfig = z.infer<typeof embedConfigSchema>
