import { type LlmConfig } from '@/schemas/index'

const NATIVE_KEYS: Partial<Record<keyof LlmConfig, string>> = {
  ctxSize: 'ctx_size',
  temperature: 'temp',
  topP: 'top_p',
  topK: 'top_k',
  gpuLayers: 'gpu_layers',
  loadMode: 'load_mode',
  presencePenalty: 'presence_penalty',
  frequencyPenalty: 'frequency_penalty',
  repeatPenalty: 'repeat_penalty',
  stopSequences: 'reverse_prompt',
  cacheCheckpoints: 'cache_checkpoints',
  cacheCheckpointsMaxBytes: 'cache_checkpoints_max_bytes',
  cacheCheckpointStorage: 'cache_checkpoint_storage',
  cacheCheckpointDir: 'cache_checkpoint_dir',
  cacheShareAcrossKeys: 'cache_share_across_keys',
  cacheRamMib: 'cache_ram_mib',
  cacheTypeK: 'cache-type-k',
  cacheTypeV: 'cache-type-v',
  mainGpu: 'main-gpu',
  rpcServers: 'rpc-servers',
  splitMode: 'split-mode',
  flashAttention: 'flash-attn',
  tensorSplit: 'tensor-split',
  batchSize: 'batch-size',
  ubatchSize: 'ubatch-size',
  cpuMoe: 'cpu-moe',
  nCpuMoe: 'n-cpu-moe',
  kvOffload: 'kv-offload',
  repack: 'repack',
  imageMaxTokens: 'image-max-tokens',
  imageMinTokens: 'image-min-tokens',
  imageMaxMegapixels: 'image-max-megapixels',
  pollBatch: 'poll-batch',
  threadsBatch: 'threads-batch',
  cpuMask: 'cpu-mask',
  cpuMaskBatch: 'cpu-mask-batch',
  overrideTensor: 'override-tensor',
  nCpuFfn: 'n-cpu-ffn',
  moeCacheMib: 'moe-cache-mib',
  moeCacheCpuShare: 'moe-cache-cpu-share',
  prefetchWeights: 'prefetch-weights',
  tensorReadLazy: 'tensor-read-lazy',
  coremlFfn: 'coreml-ffn',
  coremlFfnSplit: 'coreml-ffn-split',
  coremlFfnCache: 'coreml-ffn-cache',
  coremlFfnVision: 'coreml-ffn-vision',
  fitTarget: 'fit-target',
  fitCtx: 'fit-ctx',
  reasoningBudget: 'reasoning_budget',
  specType: 'spec_type',
  specDraftNMax: 'spec_draft_n_max',
  specDraftNMin: 'spec_draft_n_min',
  specDraftPMin: 'spec_draft_p_min',
  specDraftNShort: 'spec_draft_n_short',
  specDraftLongCost: 'spec_draft_long_cost',
  specDraftTypeK: 'spec-draft-type-k',
  specDraftTypeV: 'spec-draft-type-v',
  imageTileMode: 'image_tile_mode',
  imageNoUpscale: 'image_no_upscale',
  mmprojUseGpu: 'mmproj-use-gpu'
}

const JS_ONLY_KEYS = new Set(['modelType', 'systemPrompt'])

function toNativeValue(value: unknown): string {
  if (Array.isArray(value)) return value.join(', ')
  return String(value)
}

/** Converts an LlmConfig into the flat string-keyed map the C++ addon expects. */
export function transformLlmConfig(llmConfig: LlmConfig) {
  const transformed: Record<string, string> = {}
  for (const [key, value] of Object.entries(llmConfig)) {
    if (value === undefined || JS_ONLY_KEYS.has(key)) continue
    transformed[NATIVE_KEYS[key as keyof LlmConfig] ?? key] = toNativeValue(value)
  }

  if ('cpu-moe' in transformed) {
    if (transformed['cpu-moe'] === 'true') {
      transformed['cpu-moe'] = ''
    } else {
      delete transformed['cpu-moe']
    }
  }

  const coremlFfn = transformed['coreml-ffn'] === 'true'
  const coremlFfnVision = transformed['coreml-ffn-vision'] === 'true'
  delete transformed['coreml-ffn']
  delete transformed['coreml-ffn-vision']
  if (coremlFfn) transformed['coreml-ffn'] = ''
  if (coremlFfnVision) transformed['coreml-ffn-vision'] = ''
  // A cache directory set in device defaults reaches every LLM load; forward it only with a sidecar on.
  if (!coremlFfn && !coremlFfnVision) delete transformed['coreml-ffn-cache']

  for (const key of ['kv-offload', 'repack']) {
    if (key in transformed) {
      const enabled = transformed[key] === 'true'
      delete transformed[key]
      transformed[enabled ? key : `no-${key}`] = ''
    }
  }

  if (transformed['prefetch-weights'] === 'true') {
    transformed['prefetch-weights'] = '1'
  } else if (transformed['prefetch-weights'] === 'false') {
    transformed['prefetch-weights'] = '0'
  }

  return transformed
}
