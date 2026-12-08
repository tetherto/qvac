import test from 'brittle'
import { createErrorResponse } from '@qvac/inference/surface'
import { contractSchema, contractValidate } from './utils/contract-validator'
import Ajv2020 from 'ajv/dist/2020'

function findSchemaTitle(node: unknown, title: string): Record<string, unknown> | undefined {
  if (!node || typeof node !== 'object') return undefined
  const object = node as Record<string, unknown>
  if (object['title'] === title) return object
  for (const child of Object.values(object)) {
    const found = findSchemaTitle(child, title)
    if (found) return found
  }
  return undefined
}

test('contract backend config: ordered arrays and addon allow-lists', (t) => {
  const document: unknown = contractSchema
  for (const modelType of ['LlamacppCompletion', 'LlamacppEmbedding', 'GgmlVla']) {
    const schema = findSchemaTitle(document, `LoadModelSrcRequest${modelType}ModelConfig`)
    t.ok(schema)
    if (!schema) continue
    const validate = new Ajv2020({ strict: false }).compile(schema)
    t.ok(validate({}))
    for (const backend of [['auto'], ['cuda'], ['vulkan', 'cuda'], ['metal', 'opencl']]) {
      t.ok(validate({ backend }))
    }
    for (const backend of [
      'cuda',
      'cuda,vulkan',
      [],
      ['unknown'],
      ['cuda', 'unknown'],
      [''],
      [1]
    ]) {
      t.is(validate({ backend }), false)
    }
    for (const name of ['cpu', 'hip', 'rocm', 'sycl']) {
      t.is(validate({ backend: [name] }), modelType === 'GgmlVla')
    }
  }
})

test('contract diffusion load config: memory controls and removed options', (t) => {
  const document: unknown = contractSchema
  // Validate the built-in branch directly. The outer union also allows custom
  // plugins; its modelType refinement is enforced only by the worker.
  const schema = findSchemaTitle(document, 'LoadModelSrcRequestSdcppGenerationModelConfig')
  t.ok(schema)
  if (!schema) return
  const validate = new Ajv2020({ strict: false }).compile(schema)
  for (const maxVram of [0, -1, 2.5, '6', 'cuda0=6,vulkan0=4']) {
    t.ok(
      validate({
        backend: 'cuda0',
        paramsBackend: 'diffusion=disk',
        maxVram,
        streamLayers: false
      })
    )
  }
  t.ok(validate({ maxVram: 'six' }))
  t.ok(validate({ maxVram: 'cuda0=6,broken' }))
  t.ok(validate({ backend: '' }))
  t.is(validate({ paramsBackend: 'diffusion=cpu,te' }), true)
  for (const key of ['clip_on_cpu', 'vae_on_cpu', 'control_net_cpu']) {
    t.is(validate({ [key]: false }), false)
  }
  t.ok(validate({ unknown_option: true }), 'unrelated unknown fields remain accepted')
  t.is(validate({ streamLayers: 'true' }), false)
})

test('contract diffusion load config: optional vision projector accepts local model sources', (t) => {
  const document: unknown = contractSchema
  const schema = findSchemaTitle(document, 'LoadModelSrcRequestSdcppGenerationModelConfig')
  t.ok(schema)
  if (!schema) return
  const validate = new Ajv2020({ strict: false }).compile(schema)
  t.ok(validate({ llmModelSrc: '/models/encoder.gguf' }), 'text-only loading needs no projector')
  for (const projectionModelSrc of ['/models/projector.gguf', { src: '/models/projector.gguf' }]) {
    t.ok(validate({ llmModelSrc: '/models/encoder.gguf', projectionModelSrc }))
  }
  for (const projectionModelSrc of [false, 123, {}, []]) {
    t.is(validate({ projectionModelSrc }), false)
  }
})

test('contract regeneration preserves four-coordinate OCR boxes', (t) => {
  for (const [bbox, valid] of [
    [[1, 2, 3, 4], true],
    [[1, 2, 3], false],
    [[1, 2, 3, 4, 5], false]
  ] as const) {
    t.is(
      contractValidate('ocrStream.response', { type: 'ocrStream', blocks: [{ text: 'box', bbox }] })
        .valid,
      valid
    )
  }
})

test('contract world load config: memory controls reach generated clients', (t) => {
  const document: unknown = contractSchema
  const schema = findSchemaTitle(document, 'LoadModelSrcRequestSdcppGenerationModelConfigWorld')
  t.ok(schema)
  if (!schema) return
  const validate = new Ajv2020({ strict: false }).compile(schema)

  for (const maxVram of [0, -1, 2.5, '6', 'cuda0=6,vulkan0=4']) {
    t.ok(
      validate({
        paramsBackend: 'diffusion=cpu,vae=cpu',
        maxVram,
        streamLayers: true,
        verbosity: 3
      }),
      `${JSON.stringify(maxVram)} is carried to the addon`
    )
  }
  // The world block is strict, unlike the flat diffusion config above.
  t.is(validate({ streamLayers: 'true' }), false)
  t.is(validate({ verbosity: 4 }), false)
  t.is(validate({ maxVramm: 2 }), false, 'a typo is rejected rather than silently dropped')
})

// Contract-artifact checks: validate representative payloads against the
// exported contract/schema.json (what generated clients consume). The Zod
// round-trip checks for these same schemas live in @qvac/inference's suite; here
// we only assert the exported JSON Schema contract stays faithful to them.

test('contract completion requests: prefill is an optional boolean', (t) => {
  for (const type of ['completionStream', 'completionOrchestrate']) {
    const request = { type, modelId: 'model', history: [], stream: false, kvCache: 'prime' }
    for (const prefill of [undefined, false, true]) {
      const wire = JSON.parse(JSON.stringify({ ...request, prefill }))
      t.ok(contractValidate(`${type}.request`, wire).valid)
    }
    t.is(contractValidate(`${type}.request`, { ...request, prefill: 'true' }).valid, false)
  }
})

test('contract completionStream.response: validates streaming event chunks', (t) => {
  const statsChunk = {
    type: 'completionStream',
    done: true,
    events: [
      {
        type: 'completionStats',
        seq: 0,
        stats: {
          timeToFirstToken: 80,
          tokensPerSecond: 75,
          promptTokensPerSecond: 850,
          cacheTokens: 12,
          backendDevice: 'cpu'
        }
      },
      { type: 'completionDone', seq: 1 }
    ]
  }
  const contract = contractValidate('completionStream.response', statsChunk)
  t.ok(contract.valid, `contract accepts stats + done chunk: ${contract.errors}`)

  const withDevice = (backendDevice: string) => ({
    type: 'completionStream',
    events: [
      { type: 'completionStats', seq: 0, stats: { backendDevice } },
      { type: 'completionDone', seq: 1 }
    ]
  })
  t.ok(contractValidate('completionStream.response', withDevice('npu')).valid)
  t.is(contractValidate('completionStream.response', withDevice('tpu')).valid, false)

  const extraKey = {
    type: 'completionStream',
    events: [{ type: 'completionDone', seq: 0 }],
    extraKey: true
  }
  t.is(
    contractValidate('completionStream.response', extraKey).valid,
    false,
    'strict response object rejects unknown keys in the contract too'
  )
})

test('contract transcribeStream.request: validates duplex request shape', (t) => {
  const minimal = { type: 'transcribeStream', modelId: 'test-model' }
  const contract = contractValidate('transcribeStream.request', minimal)
  t.ok(contract.valid, `contract accepts minimal duplex request: ${contract.errors}`)

  const missingModelId = { type: 'transcribeStream' }
  t.is(contractValidate('transcribeStream.request', missingModelId).valid, false)

  // Zod strips unknown keys instead of rejecting; the contract mirrors that
  // by accepting them (audio travels on the duplex stream, not the request).
  const withExtra = {
    type: 'transcribeStream',
    modelId: 'test-model',
    audioChunk: { type: 'filePath', value: '/tmp/audio.wav' }
  }
  t.is(contractValidate('transcribeStream.request', withExtra).valid, true)
})

test('contract transcribeStream.response: validates text, done, and error stream variants', (t) => {
  const variants: Array<[string, Record<string, unknown>]> = [
    ['text segment', { type: 'transcribeStream', text: 'hello world' }],
    ['done marker', { type: 'transcribeStream', done: true }],
    ['in-stream error', { type: 'transcribeStream', error: 'model failed' }]
  ]

  for (const [label, payload] of variants) {
    const contract = contractValidate('transcribeStream.response', payload)
    t.ok(contract.valid, `contract accepts ${label}: ${contract.errors}`)
  }

  const numericText = { type: 'transcribeStream', text: 42 }
  t.is(contractValidate('transcribeStream.response', numericText).valid, false)
})

test('contract error.response: validates the wire error envelope', (t) => {
  const envelope = JSON.parse(
    JSON.stringify(createErrorResponse(new Error('model crashed')))
  ) as Record<string, unknown>

  const contract = contractValidate('error.response', envelope)
  t.ok(contract.valid, `contract accepts createErrorResponse output: ${contract.errors}`)

  t.is(contractValidate('error.response', { type: 'error' }).valid, false, 'message is required')
})

test('contract finetune.request: validates run and control operations', (t) => {
  const runRequest = {
    type: 'finetune',
    modelId: 'm1',
    options: {
      trainDatasetDir: '/tmp/train.jsonl',
      validation: { type: 'none' },
      outputParametersDir: '/tmp/out'
    },
    withProgress: true
  }
  const runContract = contractValidate('finetune.request', runRequest)
  t.ok(runContract.valid, `contract accepts run request: ${runContract.errors}`)

  const pauseRequest = { type: 'finetune', modelId: 'model-pause', operation: 'pause' }
  const pauseContract = contractValidate('finetune.request', pauseRequest)
  t.ok(pauseContract.valid, `contract accepts pause control request: ${pauseContract.errors}`)

  const datasetWithoutPath = {
    type: 'finetune',
    modelId: 'model-invalid',
    operation: 'start',
    options: {
      trainDatasetDir: '/tmp/train.jsonl',
      validation: { type: 'dataset' },
      outputParametersDir: '/tmp/out'
    }
  }
  t.is(
    contractValidate('finetune.request', datasetWithoutPath).valid,
    false,
    'dataset validation without path is rejected by the contract too'
  )
})

test('contract finetune:progress.response: validates progress updates', (t) => {
  const progress = {
    type: 'finetune:progress',
    modelId: 'model-progress',
    isTrain: true,
    loss: 1.25,
    lossUncertainty: null,
    accuracy: 0.75,
    accuracyUncertainty: null,
    globalSteps: 3,
    currentEpoch: 1,
    currentBatch: 2,
    totalBatches: 9,
    elapsedMs: 1500,
    etaMs: 2500,
    is_train: true,
    loss_uncertainty: null,
    accuracy_uncertainty: null,
    global_steps: 3,
    current_epoch: 1,
    current_batch: 2,
    total_batches: 9,
    elapsed_ms: 1500,
    eta_ms: 2500
  }
  const contract = contractValidate('finetune:progress.response', progress)
  t.ok(contract.valid, `contract accepts nullable progress fields: ${contract.errors}`)

  const badLoss = { type: 'finetune:progress', modelId: 'model-progress', loss: 'high' }
  t.is(contractValidate('finetune:progress.response', badLoss).valid, false)
})

test('contract finetune.response: validates terminal stats payload', (t) => {
  const terminal = {
    type: 'finetune',
    status: 'COMPLETED',
    stats: {
      trainLoss: 0.8,
      trainAccuracy: 0.9,
      globalSteps: 12,
      epochsCompleted: 2,
      train_loss: 0.8,
      train_accuracy: 0.9,
      global_steps: 12,
      epochs_completed: 2
    }
  }
  const contract = contractValidate('finetune.response', terminal)
  t.ok(contract.valid, `contract accepts terminal stats payload: ${contract.errors}`)
})

test('contract diffusion request carries custom schedules and VAE tile sizes', (t) => {
  const request = {
    type: 'diffusionStream',
    modelId: 'qwen-turbo',
    prompt: 'A red teapot.',
    customSigmas: [1, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0],
    cfgScale: 1,
    samplingMethod: 'euler',
    vaeTiling: true,
    vaeTileSize: 64
  }
  t.ok(contractValidate('diffusionStream.request', request).valid)
  for (const customSigmas of [[], [0], [-1, 0], [Number.MAX_VALUE, 0], ['1', 0]]) {
    t.is(contractValidate('diffusionStream.request', { ...request, customSigmas }).valid, false)
  }
  for (const vaeTileSize of [1, 2147483647, '64x32']) {
    t.ok(contractValidate('diffusionStream.request', { ...request, vaeTileSize }).valid)
  }
  for (const vaeTileSize of [0, 64.5, 2147483648, '64', 'garbage', '64.5x32']) {
    t.is(contractValidate('diffusionStream.request', { ...request, vaeTileSize }).valid, false)
  }
})

test('contract completionStream: topLogprobs and continueFinalMessage requests, scored content deltas', (t) => {
  const request = {
    type: 'completionStream',
    modelId: 'model',
    history: [
      { role: 'user', content: 'Which agent?' },
      { role: 'assistant', content: '{"agent": "' }
    ],
    stream: true,
    generationParams: { continueFinalMessage: true, topLogprobs: 5, predict: 1 }
  }
  t.ok(contractValidate('completionStream.request', request).valid)
  for (const topLogprobs of [0, 51, 1.5]) {
    const invalid = { ...request, generationParams: { topLogprobs } }
    t.is(contractValidate('completionStream.request', invalid).valid, false, String(topLogprobs))
  }

  const entry = { id: 12, text: ' research', logprob: -0.4 }
  const delta = { type: 'contentDelta', seq: 0, text: ' research' }
  const chunk = (logprobs: unknown) => ({
    type: 'completionStream',
    events: [{ ...delta, logprobs }]
  })
  const accepted = contractValidate(
    'completionStream.response',
    chunk([{ ...entry, topLogprobs: [entry] }])
  )
  t.ok(accepted.valid, `contract accepts a scored contentDelta: ${accepted.errors}`)
  t.is(contractValidate('completionStream.response', chunk([entry])).valid, false)
})
