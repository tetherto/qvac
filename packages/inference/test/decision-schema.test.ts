import test from 'brittle'
import {
  decideParamsSchema,
  decisionConfigSchema,
  decisionInfoSchema,
  decisionLoadConfigSchema,
  decisionResultSchema,
  loadModelOptionsToRequestSchema,
  loadModelSrcRequestSchema,
  deviceConfigDefaultsSchema,
  ModelType
} from '@/schemas/index'
import { resolveModelConfigWithContext } from '@/runtime/model-config-utils'
import {
  transformDecisionConfig,
  transformDecisionInfo
} from '@/plugins/builtin/llamacpp-decision/helpers'

const questions = {
  team: {
    type: 'choice',
    instructions: 'Which team?',
    criteria: { billing: null, technical: 'Bugs' }
  },
  urgency: { type: 'score', instructions: 'How urgent?', criteria: ['low', { level: 'high' }] },
  refund: { type: 'noul', instructions: 'A refund is requested.', criteria: null },
  fixed: { type: 'noul', instructions: null }
}

test('Decision requests preserve structured states, files and batch shape', (t) => {
  const single = {
    modelId: 'openjev',
    state: { text: 'Refund', history: [null, true, 1] },
    questions,
    files: ['data:image/png;base64,AAAA']
  }
  t.alike(decideParamsSchema.parse(single), single)
  const batch = {
    modelId: 'openjev',
    states: ['text', 0, false, null, [{ role: 'user', content: 'Refund' }]],
    questions
  }
  t.alike(decideParamsSchema.parse(batch), batch)
  const imageOnly = { modelId: 'openjev', state: null, questions, files: single.files }
  t.alike(decideParamsSchema.parse(imageOnly), imageOnly)
  for (const input of [
    { modelId: 'openjev', state: 'x', states: ['x'], questions },
    { modelId: 'openjev', questions },
    { ...single, state: { bad: undefined } },
    { ...single, state: { bad: BigInt(1) } },
    { ...single, files: ['/tmp/image.png'] },
    { ...single, maxLen: 512 },
    { ...single, headMaxLen: 128 },
    { ...single, questions: { team: { ...questions.team, optionOrder: [0, 1] } } },
    { ...single, questions: { team: { ...questions.team, criteria: ['billing'] } } },
    {
      ...single,
      questions: { refund: { ...questions.refund, labels: { false: 'n', true: 'y' } } }
    },
    { ...single, questions: { refund: { ...questions.refund, instructions: '' } } },
    { ...single, questions: { q: { type: 'unknown', instructions: 'x' } } }
  ]) {
    t.absent(decideParamsSchema.safeParse(input).success)
  }
})

test('Decision results carry upstream answers with camelCase usage', (t) => {
  const result = {
    model: 'lev',
    answers: {
      team: { type: 'choice', choice: 'billing', probabilities: { billing: 0.7 }, confidence: 0.6 },
      urgency: {
        type: 'score',
        score: 1.4,
        legend: { '0': 'low', '1': { level: 'high' } },
        probabilities: { '0': 0.6, '1': 0.4 },
        confidence: 0.3
      },
      refund: { type: 'noul', noul: 0.25 }
    },
    usage: { inputTokens: 40, outputTokens: 0 }
  }
  t.alike(decisionResultSchema.parse(result), result)
  t.absent(
    decisionResultSchema.safeParse({ ...result, usage: { input_tokens: 40, output_tokens: 0 } })
      .success
  )
})

test('Decision config maps to the addon and keeps unset keys away from it', (t) => {
  const config = {
    device: 'cpu' as const,
    gpuLayers: 0,
    ctxSize: 4096,
    batchSize: 2048,
    ubatchSize: 512,
    threads: 0,
    parallel: 2,
    imageMaxMegapixels: 4,
    audioMaxSeconds: 30,
    verbosity: 3,
    openclCacheDir: '/tmp/opencl'
  }
  t.alike(transformDecisionConfig(decisionConfigSchema.parse(config), '/tmp/mmproj.gguf'), {
    device: 'cpu',
    gpu_layers: '0',
    ctx_size: '4096',
    batch_size: '2048',
    ubatch_size: '512',
    threads: '0',
    parallel: '2',
    image_max_megapixels: '4',
    audio_max_seconds: '30',
    verbosity: '3',
    mmproj: '/tmp/mmproj.gguf',
    openclCacheDir: '/tmp/opencl'
  })
  t.alike(transformDecisionConfig(decisionConfigSchema.parse({ device: 'gpu' })), {
    device: 'gpu'
  })
  t.alike(
    transformDecisionConfig(decisionConfigSchema.parse({ device: 'cpu', batchSize: undefined })),
    { device: 'cpu' }
  )
  for (const bad of [
    { device: 'cuda' },
    { device: 'cpu', threads: 1.5 },
    { device: 'cpu', threads: -1 },
    { device: 'cpu', parallel: 0 },
    { device: 'cpu', splitMode: 'layer' },
    { device: 'cpu', flashAttention: 'off' },
    { device: 'cpu', poll: 50 },
    { device: 'cpu', mmproj: '/tmp/mmproj.gguf' }
  ]) {
    t.absent(decisionConfigSchema.safeParse(bad).success)
  }
  const loaded = loadModelOptionsToRequestSchema.parse({
    modelSrc: '/tmp/openjev.gguf',
    modelType: ModelType.llamacppDecision,
    modelConfig: { ...config, projectionModelSrc: '/tmp/mmproj.gguf' }
  })
  t.alike(loaded.modelConfig, { ...config, projectionModelSrc: '/tmp/mmproj.gguf' })
  t.ok(loadModelSrcRequestSchema.safeParse(loaded).success)
})

test('Media limits need a projector', (t) => {
  t.ok(
    decisionLoadConfigSchema.safeParse({ projectionModelSrc: 'mmproj.gguf', audioMaxSeconds: 5 })
      .success
  )
  for (const key of ['imageMaxMegapixels', 'audioMaxSeconds']) {
    const parsed = decisionLoadConfigSchema.safeParse({ [key]: 1 })
    t.absent(parsed.success, `${key} without projectionModelSrc`)
    t.ok(parsed.error?.issues.some((issue) => issue.path[0] === key))
    t.absent(
      decisionLoadConfigSchema.safeParse({ projectionModelSrc: '', [key]: 1 }).success,
      `${key} with an empty projectionModelSrc`
    )
    const fractional = decisionLoadConfigSchema.safeParse({
      projectionModelSrc: 'mmproj.gguf',
      [key]: 0.5
    })
    t.absent(fractional.success, `fractional ${key}`)
  }
})

test('Decision model info maps the addon capabilities to camelCase', (t) => {
  const info = transformDecisionInfo({
    decision_type: 'lev',
    noul: 'expected_rating',
    joint: false,
    shared_prefix: true,
    images: false,
    audio: false,
    score_levels: { min: 2, max: 10 },
    score: 'expected_level',
    max_json_depth: 128,
    n_ctx: 8192,
    max_input_tokens: 2047,
    model: 'lev.gguf'
  })
  t.alike(info, {
    decisionType: 'lev',
    noul: 'expected_rating',
    joint: false,
    sharedPrefix: true,
    images: false,
    audio: false,
    scoreLevels: { min: 2, max: 10 },
    score: 'expected_level',
    maxJsonDepth: 128,
    ctxSize: 8192,
    maxInputTokens: 2047,
    model: 'lev.gguf'
  })
  t.ok(decisionInfoSchema.safeParse(info).success)
})

test('Decision models load without a device and resolves GPU before calling the addon', (t) => {
  const context = { runtime: 'node' as const, platform: 'darwin' as const }
  for (const modelConfig of [undefined, {}, { device: undefined }, { threads: 0 }]) {
    const request = loadModelOptionsToRequestSchema.parse({
      modelSrc: '/tmp/openjev.gguf',
      modelType: ModelType.llamacppDecision,
      ...(modelConfig === undefined ? {} : { modelConfig })
    })
    t.ok(loadModelSrcRequestSchema.safeParse(request).success)
    t.alike(request.modelConfig, modelConfig)
    const resolved = resolveModelConfigWithContext<Parameters<typeof transformDecisionConfig>[0]>(
      ModelType.llamacppDecision,
      request.modelConfig ?? {},
      context,
      []
    )
    t.is(transformDecisionConfig(resolved).device, 'gpu')
    if (modelConfig?.threads !== undefined) t.is(resolved.threads, modelConfig.threads)
  }
})

test('Decision device patterns and explicit device choices override the GPU default', (t) => {
  const context = { runtime: 'node' as const, platform: 'darwin' as const }
  const defaults = { [ModelType.llamacppDecision]: { threads: 2 } }
  t.alike(deviceConfigDefaultsSchema.parse(defaults), defaults)
  const patterns = [
    {
      name: 'CPU device',
      match: {},
      defaults: { [ModelType.llamacppDecision]: { device: 'cpu' as const } }
    }
  ]
  const resolve = (config: Record<string, unknown>, withPattern = false) =>
    resolveModelConfigWithContext<Parameters<typeof transformDecisionConfig>[0]>(
      ModelType.llamacppDecision,
      config,
      context,
      withPattern ? patterns : []
    )
  t.is(transformDecisionConfig(resolve({ device: 'cpu' })).device, 'cpu')
  t.is(transformDecisionConfig(resolve({}, true)).device, 'cpu')
  t.is(transformDecisionConfig(resolve({ device: 'gpu' }, true)).device, 'gpu')
})
