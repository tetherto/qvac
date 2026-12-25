import { embeddingGemma2Tests } from './embeddinggemma2-tests.js'
import { speakerAwareTests } from './speaker-aware-tests.js'
import { decisionTests } from './decision-tests.js'
import { imageEmbeddingTests } from './image-embedding-tests.js'
import { instanceSegmentationTests } from './instance-segmentation-tests.js'
import { rerankTests } from './rerank-tests.js'
import { rpcServerTests } from './rpc-server-tests.js'
// Real SDK tests
import type { Step, TestDefinition } from '@qvac/test-suite'
import { applyPlatformSkips } from './platform-skips.js'
import { batchCompletionTests } from './batch-completion-tests.js'
import { completionTests } from './completion-tests.js'
import { calcTokensTests } from './calc-tokens-tests.js'
import { transcriptionTests } from './transcription-tests.js'
import { transcribeStreamEventsTests } from './transcribe-stream-events-tests.js'
import { embeddingTests } from './embedding-tests.js'
import { vectorIndexTests } from './vector-index-tests.js'
import { translationIndicTransTests } from './translation-indictrans-tests.js'
import { translationBergamotTests } from './translation-bergamot-tests.js'
import { translationBergamotCacheTests } from './translation-bergamot-cache-tests.js'
import { translationLlmTests } from './translation-llm-tests.js'
import { modelInfoTests } from './model-info-tests.js'
import { modelFitTests } from './model-fit-tests.js'
import { kvCacheTests } from './kv-cache-tests.js'
import { kvCacheRestartTests } from './kv-cache-restart-tests.js'
import { errorTests } from './error-tests.js'
import { toolsTests } from './tools-tests.js'
import { deferredToolsTests } from './deferred-tools-tests.js'
import { ocrTests } from './ocr-tests.js'
import { classificationTests } from './classification-tests.js'
import { ttsMossTests } from './tts-moss-tests.js'
import { ttsQwen3TtsTests } from './tts-qwen3-tts-tests.js'
import { ttsTests } from './tts-tests.js'
import { configReloadTests } from './config-reload-tests.js'
import { loggingTests } from './logging-tests.js'
import { registryTests } from './registry-tests.js'
import { shardedModelTests } from './sharded-model-tests.js'
import { glimmerTests } from './glimmer-tests.js'
import { httpEmbeddingTests } from './http-embedding-tests.js'
import { speculativeDecodingTests } from './speculative-decoding-tests.js'
import { parakeetTests } from './parakeet-tests.js'
import { parakeetStreamTests } from './parakeet-stream-tests.js'
import { bciTests } from './bci-tests.js'
import { visionTests } from './vision-tests.js'
import { downloadTests } from './download-tests.js'
import { downloadResilienceTests } from './download-resilience-tests.js'
import { pathTraversalTests } from './path-traversal-tests.js'
import { diffusionTests } from './diffusion-tests.js'
import { worldTests } from './world-tests.js'
import { audioGenTests } from './audio-gen-tests.js'
import { finetuneTests } from './finetune-tests.js'
import { lifecycleTests } from './lifecycle-tests.js'
import { readinessTests } from './readiness-tests.js'
import { configTests } from './config-tests.js'
import { noLingeringBareTests } from './no-lingering-bare-tests.js'
import { workerCrashTests } from './worker-crash-tests.js'
import { wrongModelTests } from './wrong-model-tests.js'
import { checksumTests } from './checksum-tests.js'
import { cancellationTests } from './cancellation-tests.js'
import { sessionTests } from './session-tests.js'
import { sharedRuntimeTests } from './shared-runtime-tests.js'
import { vlaTests } from './vla-tests.js'
import { pluginTests } from './plugin-tests.js'
import { qvacRagTests } from './qvac-rag-tests.js'
import { snapStorageTests } from './snap-storage-tests.js'
import { nativePackagingTests } from './native-packaging-tests.js'
import { systemResourcesTests } from './system-resources-tests.js'

/**
 * Loading the resource behind a key IS the load test, so these declare it under `dependencies`:
 * pre-downloaded, but not preloaded by `dependency`.
 */
const loadsResource = (dep: string): Step[] => [
  { useModel: { deps: [dep], as: 'modelId' } },
  { assert: { on: '$modelId', use: 'expectation' } }
]

/** `loadModel` driven directly, with the source taken from the resource table. */
const loadsWithConfig = (dep: string, modelConfig: Record<string, unknown>): Step[] => [
  { modelSource: { dep, as: 'src' } },
  {
    call: {
      method: 'loadModel',
      params: {
        modelSrc: '$src.modelSrc',
        modelType: '$src.modelType',
        modelConfig
      },
      as: 'loaded'
    }
  },
  { project: { from: '$loaded', path: 'modelId', as: 'modelId' } },
  { assert: { on: '$modelId', use: 'expectation' } }
]

// Model loading tests
export const modelLoadLlm: TestDefinition = {
  testId: 'model-load-llm',
  params: {},
  expectation: { validation: 'type', expectedType: 'string' },
  suites: ['smoke'],
  steps: loadsResource('llm'),
  metadata: {
    category: 'model',
    dependency: 'none',
    dependencies: ['llm'],
    estimatedDurationMs: 60000
  }
}

export const modelLoadLlmLoadModeNone: TestDefinition = {
  testId: 'model-load-llm-load-mode-none',
  params: { loadMode: 'none' },
  expectation: { validation: 'type', expectedType: 'string' },
  steps: loadsWithConfig('llm', { verbosity: 0, ctxSize: 2048, loadMode: '$params.loadMode' }),
  finally: [{ call: { method: 'unloadModel', params: { modelId: '$modelId?' } } }],
  metadata: {
    category: 'model',
    dependency: 'none',
    estimatedDurationMs: 60000
  }
}

// On a host without a listed NPU the addon falls back to the GPU order, then the CPU, so the load
// passes only if the SDK accepts `device: 'npu'` and the addon does not reject it.
export const modelLoadLlmNpuDevice: TestDefinition = {
  testId: 'model-load-llm-npu-device',
  params: {},
  expectation: { validation: 'type', expectedType: 'string' },
  steps: loadsWithConfig('llm', { verbosity: 0, ctxSize: 2048, device: 'npu' }),
  finally: [{ call: { method: 'unloadModel', params: { modelId: '$modelId?' } } }],
  metadata: {
    category: 'model',
    dependency: 'none',
    estimatedDurationMs: 60000
  }
}

// Asserts the validation code, not the key name: a native --no-mmap error names it too.
export const modelLoadLlmLegacyNoMmapRejected: TestDefinition = {
  testId: 'model-load-llm-legacy-no-mmap-rejected',
  params: { noMmap: true },
  expectation: { validation: 'throws-error', errorContains: '50010' },
  steps: [
    { modelSource: { dep: 'llm', as: 'src' } },
    {
      callError: {
        method: 'loadModel',
        params: {
          modelSrc: '$src.modelSrc',
          modelType: '$src.modelType',
          modelConfig: { no_mmap: '$params.noMmap' }
        },
        as: 'err'
      }
    },
    // The code is on the error, not in its message -- and a native --no-mmap complaint would mean
    // the key reached the addon instead of failing SDK validation, which is the regression this
    // test exists for.
    {
      assert: {
        on: '$err',
        named: 'errorMatches',
        with: { code: '50010', messageNotMatching: 'invalid argument|--no-mmap' }
      }
    }
  ],
  metadata: {
    category: 'model',
    dependency: 'none',
    estimatedDurationMs: 1000
  }
}

// Memory storage keeps the test platform-neutral: disk storage needs a writable app directory.
export const modelLoadLlmPromptCacheKeys: TestDefinition = {
  testId: 'model-load-llm-prompt-cache-keys',
  params: {
    cacheCheckpoints: 2,
    cacheCheckpointsMaxBytes: 1073741824,
    cacheCheckpointStorage: 'memory',
    cacheRamMib: 256,
    cacheShareAcrossKeys: false
  },
  expectation: { validation: 'type', expectedType: 'string' },
  steps: loadsWithConfig('llm', {
    verbosity: 0,
    ctxSize: 2048,
    cacheCheckpoints: '$params.cacheCheckpoints',
    cacheCheckpointsMaxBytes: '$params.cacheCheckpointsMaxBytes',
    cacheCheckpointStorage: '$params.cacheCheckpointStorage',
    cacheRamMib: '$params.cacheRamMib',
    cacheShareAcrossKeys: '$params.cacheShareAcrossKeys'
  }),
  finally: [{ call: { method: 'unloadModel', params: { modelId: '$modelId?' } } }],
  metadata: {
    category: 'model',
    dependency: 'none',
    estimatedDurationMs: 60000
  }
}

export const modelLoadLlmCacheCheckpointsOutOfRangeRejected: TestDefinition = {
  testId: 'model-load-llm-cache-checkpoints-out-of-range-rejected',
  params: { cacheCheckpoints: 1025 },
  expectation: { validation: 'throws-error', errorContains: '50010' },
  steps: [
    { modelSource: { dep: 'llm', as: 'src' } },
    {
      callError: {
        method: 'loadModel',
        params: {
          modelSrc: '$src.modelSrc',
          modelType: '$src.modelType',
          modelConfig: { cacheCheckpoints: '$params.cacheCheckpoints' }
        },
        as: 'err'
      }
    },
    // The addon's own range error would mean the value skipped SDK validation.
    {
      assert: {
        on: '$err',
        named: 'errorMatches',
        with: { code: '50010', messageNotMatching: 'must be an integer between' }
      }
    }
  ],
  metadata: {
    category: 'model',
    dependency: 'none',
    estimatedDurationMs: 1000
  }
}

// The validation code proves the SDK rejected 'rank' before the native load (an addon without its
// own refusal would load it and return garbage vectors); 'pooling' pins which field failed.
export const modelLoadEmbeddingRankPoolingRejected: TestDefinition = {
  testId: 'model-load-embedding-rank-pooling-rejected',
  params: { pooling: 'rank' },
  expectation: { validation: 'throws-error', errorContains: '50010' },
  steps: [
    { modelSource: { dep: 'embeddings', as: 'src' } },
    {
      callError: {
        method: 'loadModel',
        params: {
          modelSrc: '$src.modelSrc',
          modelType: '$src.modelType',
          modelConfig: { pooling: '$params.pooling' }
        },
        as: 'err'
      }
    },
    {
      assert: {
        on: '$err',
        named: 'errorMatches',
        with: { code: '50010', messageContains: 'pooling' }
      }
    }
  ],
  metadata: {
    category: 'model',
    dependency: 'none',
    estimatedDurationMs: 1000
  }
}

export const modelLoadEmbedding: TestDefinition = {
  testId: 'model-load-embedding',
  params: {},
  expectation: { validation: 'type', expectedType: 'string' },
  suites: ['smoke'],
  steps: loadsResource('embeddings'),
  metadata: {
    category: 'model',
    dependency: 'none',
    dependencies: ['embeddings'],
    estimatedDurationMs: 60000
  }
}

export const modelLoadOcr: TestDefinition = {
  testId: 'model-load-ocr',
  params: {},
  expectation: { validation: 'type', expectedType: 'string' },
  suites: ['smoke'],
  steps: loadsResource('ocr'),
  metadata: {
    category: 'model',
    dependency: 'none',
    dependencies: ['ocr'],
    estimatedDurationMs: 90000
  }
}

// Loads OCR_DOCTR_RECOGNIZER with no explicit pipelineType/detectorModelSrc — the
// gap that let QVAC-22514 ship: with only OCR_LATIN (EasyOCR) covered, the
// plugin could assume the EasyOCR pipeline for every recognizer and no e2e
// test noticed. This exercises the auto pipelineType: "doctr" inference and
// DBNet detector derivation on the load path.
export const modelLoadOcrDoctr: TestDefinition = {
  testId: 'model-load-ocr-doctr',
  params: {},
  expectation: { validation: 'type', expectedType: 'string' },
  suites: ['smoke'],
  steps: loadsResource('doctr'),
  metadata: {
    category: 'model',
    dependency: 'none',
    dependencies: ['doctr'],
    estimatedDurationMs: 90000
  }
}

export const modelLoadInvalid: TestDefinition = {
  testId: 'model-load-invalid',
  params: {
    modelType: 'llamacpp-completion',
    modelPath: '/invalid/path/nonexistent-model.gguf'
  },
  expectation: {
    validation: 'throws-error',
    errorContains: 'failed to locate'
  },
  suites: ['smoke'],
  steps: [
    {
      callError: {
        method: 'loadModel',
        params: { modelSrc: '$params.modelPath', modelType: '$params.modelType' },
        as: 'err'
      }
    },
    { project: { from: '$err', path: 'message', as: 'message' } },
    { assert: { on: '$message', use: 'expectation' } }
  ],
  metadata: {
    category: 'model',
    dependency: 'none',
    estimatedDurationMs: 5000
  }
}

export const modelUnload: TestDefinition = {
  testId: 'model-unload',
  params: { shouldClearStorage: false },
  expectation: { validation: 'type', expectedType: 'string' },
  suites: ['smoke'],
  steps: [
    { useModel: { deps: ['llm'], as: 'modelId' } },
    {
      call: {
        method: 'unloadModel',
        params: { modelId: '$modelId', clearStorage: '$params.shouldClearStorage' },
        as: 'unloaded'
      }
    },
    { assert: { on: '$modelId', use: 'expectation' } }
  ],
  metadata: { category: 'model', dependency: 'llm', estimatedDurationMs: 5000 }
}

export const modelLoadConcurrent: TestDefinition = {
  testId: 'model-load-concurrent',
  params: {
    models: [
      { type: 'llamacpp-completion', constant: 'LLAMA_3_2_1B_INST_Q4_0' },
      { type: 'llamacpp-embedding', constant: 'GTE_LARGE_FP16' }
    ]
  },
  expectation: { validation: 'type', expectedType: 'array' },
  suites: ['smoke'],
  steps: [
    // The executor loaded the two in a loop; `useModel` with two deps is the same sequence through
    // the same table.
    { useModel: { deps: ['llm', 'embeddings'], as: 'modelIds' } },
    { assert: { on: '$modelIds', use: 'expectation' } }
  ],
  metadata: {
    category: 'model',
    dependency: 'none',
    dependencies: ['llm', 'embeddings'],
    estimatedDurationMs: 120000,
    expectedCount: 2
  }
}

export const modelReloadLlm: TestDefinition = {
  testId: 'model-reload-llm',
  params: {},
  expectation: { validation: 'type', expectedType: 'string' },
  steps: loadsResource('llm'),
  metadata: {
    category: 'model',
    dependency: 'llm',
    estimatedDurationMs: 15000
  }
}

export const modelSwitchLlm: TestDefinition = {
  testId: 'model-switch-llm',
  params: {},
  expectation: { validation: 'type', expectedType: 'string' },
  steps: [
    { useModel: { deps: ['llm'], as: 'first' } },
    { call: { method: 'unloadModel', params: { modelId: '$first' }, as: 'unloaded' } },
    { modelSource: { dep: 'llm', as: 'src' } },
    {
      call: {
        method: 'loadModel',
        params: {
          modelSrc: '$src.modelSrc',
          modelType: '$src.modelType',
          modelConfig: { verbosity: 0, ctxSize: 2048 }
        },
        as: 'loaded'
      }
    },
    { project: { from: '$loaded', path: 'modelId', as: 'modelId' } },
    { assert: { on: '$modelId', use: 'expectation' } }
  ],
  metadata: {
    category: 'model',
    dependency: 'llm',
    estimatedDurationMs: 90000
  }
}

export const modelReloadAfterError: TestDefinition = {
  testId: 'model-reload-after-error',
  params: {},
  expectation: { validation: 'type', expectedType: 'string' },
  steps: [
    { useModel: { deps: ['llm'], as: 'first' } },
    { call: { method: 'unloadModel', params: { modelId: '$first' }, as: 'unloaded' } },
    { modelSource: { dep: 'llm', as: 'src' } },
    {
      call: {
        method: 'loadModel',
        params: {
          modelSrc: '$src.modelSrc',
          modelType: '$src.modelType',
          modelConfig: { verbosity: 0, ctxSize: 2048 }
        },
        as: 'loaded'
      }
    },
    { project: { from: '$loaded', path: 'modelId', as: 'modelId' } },
    { assert: { on: '$modelId', use: 'expectation' } }
  ],
  metadata: {
    category: 'model',
    dependency: 'llm',
    estimatedDurationMs: 70000
  }
}

export const modelLoadInferredType: TestDefinition = {
  testId: 'model-load-inferred-type',
  params: {},
  expectation: { validation: 'type', expectedType: 'string' },
  suites: ['smoke'],
  steps: [
    { modelSource: { dep: 'llm', as: 'src' } },
    // Deliberately no modelType: the SDK must infer it from the descriptor.
    {
      call: {
        method: 'loadModel',
        params: { modelSrc: '$src.modelSrc', modelConfig: { verbosity: 0, ctxSize: 2048 } },
        as: 'loaded'
      }
    },
    { project: { from: '$loaded', path: 'modelId', as: 'modelId' } },
    { assert: { on: '$modelId', use: 'expectation' } }
  ],
  metadata: {
    category: 'model',
    dependency: 'none',
    estimatedDurationMs: 60000
  }
}

export const modelLoadMissingTypeStringSrc: TestDefinition = {
  testId: 'model-load-missing-type-string-src',
  params: { modelPath: '/invalid/path/nonexistent-model.gguf' },
  expectation: {
    validation: 'throws-error',
    errorContains: 'modelType is required'
  },
  suites: ['smoke'],
  steps: [
    // A plain-string modelSrc with no modelType has nothing to infer from, so the SDK must reject
    // it rather than guess.
    {
      callError: {
        method: 'loadModel',
        params: { modelSrc: '$params.modelPath' },
        as: 'err'
      }
    },
    { project: { from: '$err', path: 'message', as: 'message' } },
    { assert: { on: '$message', use: 'expectation' } }
  ],
  metadata: {
    category: 'model',
    dependency: 'none',
    estimatedDurationMs: 2000
  }
}

export const modelLifecycleNmt: TestDefinition = {
  testId: 'model-lifecycle-nmt',
  params: { text: 'Hello, how are you today?' },
  expectation: { validation: 'type', expectedType: 'string' },
  steps: [
    { useModel: { deps: ['bergamot-en-fr'], as: 'first' } },
    {
      call: {
        method: 'translate',
        collect: 'text',
        params: { modelId: '$first', text: '$params.text', modelType: 'nmt', stream: false },
        as: 'run1'
      }
    },
    { project: { from: '$run1', path: 'text', as: 'text1' } },
    { assert: { on: '$text1', named: 'nonEmptyText' } },
    { call: { method: 'unloadModel', params: { modelId: '$first' }, as: 'unloaded' } },
    { modelSource: { dep: 'bergamot-en-fr', as: 'src' } },
    {
      call: {
        method: 'loadModel',
        params: {
          modelSrc: '$src.modelSrc',
          modelType: '$src.modelType',
          modelConfig: { engine: 'Bergamot', from: 'en', to: 'fr' }
        },
        as: 'loaded'
      }
    },
    { project: { from: '$loaded', path: 'modelId', as: 'second' } },
    {
      call: {
        method: 'translate',
        collect: 'text',
        params: {
          modelId: '$second',
          text: 'Good morning, nice to meet you.',
          modelType: 'nmt',
          stream: false
        },
        as: 'run2'
      }
    },
    { project: { from: '$run2', path: 'text', as: 'text2' } },
    { assert: { on: '$text2', named: 'nonEmptyText' } },
    { assert: { on: '$text2', use: 'expectation' } }
  ],
  metadata: {
    category: 'model',
    dependency: 'none',
    dependencies: ['bergamot-en-fr'],
    estimatedDurationMs: 180000
  }
}

// Export all tests as array
const catalog: TestDefinition[] = [
  // Model tests (first section)
  modelLoadLlm,
  modelLoadLlmLoadModeNone,
  modelLoadLlmNpuDevice,
  modelLoadLlmLegacyNoMmapRejected,
  modelLoadLlmPromptCacheKeys,
  modelLoadLlmCacheCheckpointsOutOfRangeRejected,
  modelLoadEmbedding,
  modelLoadEmbeddingRankPoolingRejected,
  modelLoadOcr,
  modelLoadOcrDoctr,
  modelLoadInvalid,
  modelUnload,
  modelLoadConcurrent,
  modelReloadLlm,

  // Parakeet transcription tests
  ...parakeetTests,
  ...speakerAwareTests,
  ...parakeetStreamTests,

  // Completion tests
  ...completionTests,
  ...calcTokensTests,
  ...batchCompletionTests,

  // Transcription tests
  ...transcriptionTests,

  // BCI (neural-signal) transcription tests
  ...bciTests,

  // transcribeStream VAD + endOfTurn event tests
  ...transcribeStreamEventsTests,

  // Embedding tests
  ...embeddingTests,
  ...embeddingGemma2Tests,

  // Vector index tests (embed + TurboVec index)
  ...vectorIndexTests,

  // Translation: IndicTrans2 (EN↔HI)
  ...translationIndicTransTests,

  // Translation: Bergamot (EN→FR, EN→ES)
  ...translationBergamotTests,

  // Translation: Bergamot cache reload regression
  ...translationBergamotCacheTests,

  // Translation: LLM (open-vocabulary via from/to)
  ...translationLlmTests,

  // Sharded model tests
  ...shardedModelTests,

  // HTTP embedding tests
  ...httpEmbeddingTests,
  ...speculativeDecodingTests,

  // Model info tests (includes both registry-side and loaded-model introspection)
  ...modelInfoTests,

  // Model fit tests (pre-download assessment, and the probe the load ran)
  ...modelFitTests,

  // KV cache tests
  ...kvCacheTests,
  ...kvCacheRestartTests,

  // Error tests
  ...errorTests,

  // Tools tests
  ...toolsTests,
  ...deferredToolsTests,

  // Muse Glimmer tests (local only until the model is in the catalog)
  ...glimmerTests,

  // OCR tests
  ...ocrTests,

  // Classification tests
  ...classificationTests,
  ...decisionTests,
  ...rerankTests,
  ...imageEmbeddingTests,
  ...instanceSegmentationTests,

  // TTS tests
  ...ttsTests,
  ...ttsMossTests,
  ...ttsQwen3TtsTests,

  // Config reload tests
  ...configReloadTests,

  // Logging tests
  ...loggingTests,

  // Registry tests
  ...registryTests,

  // Vision tests
  ...visionTests,

  // Download tests (cancel isolation)
  ...downloadTests,

  // Download resilience: survive suspend/resume + network drop (QVAC-21225)
  ...downloadResilienceTests,

  // Sources and names that would resolve outside the cache are refused
  ...pathTraversalTests,

  // Diffusion tests
  ...diffusionTests,

  // ABot-World interactive world sessions (desktop GPU only)
  ...worldTests,

  // Audio generation tests (desktop-only)
  ...audioGenTests,

  // Finetuning tests
  ...finetuneTests,

  // Lifecycle tests (suspend/resume)
  ...rpcServerTests,
  ...lifecycleTests,
  ...readinessTests,

  // Registry-download config tests (retries + stream timeout)
  ...configTests,

  // Wrong-model error tests
  ...wrongModelTests,

  // A model descriptor's sha256Checksum is enforced or refused
  ...checksumTests,

  // No-lingering-bare regression tests
  ...noLingeringBareTests,

  // A worker process that ends without warning, and the replacement the next call starts
  ...workerCrashTests,

  // Typed cancel outcomes + KvCacheSession rollback e2e
  ...cancellationTests,

  // Caller sessions: scoped cancel, model leases, owner-only shutdown
  ...sessionTests,

  // One runtime used by other processes through session tokens
  ...sharedRuntimeTests,

  // VLA (SmolVLA + π₀.₅) — the π₀.₅ GGUF is too large for the Device Farm
  // infra, so the catalog keeps it off mobile; see catalog/platform-skips.ts.
  ...vlaTests,

  // Custom plugin system tests (custom-echo-plugin, error paths)
  ...pluginTests,

  // @qvac/rag with a real embeddings model, in the worker (Bare) and in the consumer (Node)
  ...qvacRagTests,

  // Strict Snap storage-path conformance
  ...snapStorageTests,

  // Build-time packaging commands with a second Bare worker beside the SDK worker
  ...nativePackagingTests,

  // Local hardware capabilities and on-demand usage sampling
  ...systemResourcesTests,

  // Additional model tests
  modelSwitchLlm,
  modelReloadAfterError,
  modelLoadInferredType,
  modelLoadMissingTypeStringSrc,

  // NMT model lifecycle test
  modelLifecycleNmt
]

// Platform policy is data on the definitions, not a registration inside each consumer entry -- see
// `platform-skips.ts` for why, and for the rules.
applyPlatformSkips(catalog)

export const tests = catalog
