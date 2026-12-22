import test from 'brittle'

import {
  DEFAULT_MODEL_FIT_POLICY,
  DEFAULT_MODEL_FIT_SETTINGS,
  configFitWithDeprecatedKeys,
  loadFitWithDeprecatedKeys,
  loadModelFitSchema,
  modelFitConfigSchema,
  modelFitPolicySchema,
  refusesLoad,
  resolveModelFitPolicy,
  resolveModelFitSettings,
  runsProbe
} from '@/schemas/model-fit-settings'
import { assessModelFitInputSchema } from '@/schemas/assess-model-fit'
import { loadModelOptionsToRequestSchema, loadModelSrcRequestSchema } from '@/schemas/load-model'
import { validateConfig } from '@/config/config-utils'
import { ModelType } from '@/schemas'

test('modelFit.policy: the schema takes the three policies and nothing else', (t) => {
  for (const policy of ['log', 'refuse', 'off']) {
    t.is(modelFitPolicySchema.safeParse(policy).success, true, policy)
  }

  t.is(modelFitPolicySchema.safeParse('none').success, false)
  t.is(modelFitPolicySchema.safeParse(true).success, false)
})

test('modelFit: each setting takes its values and nothing else', (t) => {
  const accepts = (value: object) => modelFitConfigSchema.safeParse(value).success

  t.ok(accepts({ strategy: 'use-free-memory' }))
  t.ok(accepts({ strategy: 'use-total-memory' }))
  t.absent(accepts({ strategy: 'use-all-memory' }))
  t.ok(accepts({ reserveBytes: 0 }))
  t.ok(accepts({ reserveBytes: 4 * 1024 ** 3 }))
  t.absent(accepts({ reserveBytes: -1 }))
  t.absent(accepts({ reserveBytes: 1.5 }))
  t.ok(accepts({ stubBudgetMs: 1000 }))
  t.absent(accepts({ stubBudgetMs: 0 }))
  t.absent(accepts({ usableShare: 0.9 }), 'an unknown key')
  t.absent(accepts({ engineVerdict: 'respect' }), 'the engine answer is not a setting')
})

test('modelFit: a load takes every setting but stubBudgetMs', (t) => {
  t.ok(loadModelFitSchema.safeParse({ policy: 'refuse', reserveBytes: 2048 }).success)
  t.absent(loadModelFitSchema.safeParse({ stubBudgetMs: 1000 }).success)
})

test('modelFit: a call overrides the config, which overrides the default', (t) => {
  t.alike(DEFAULT_MODEL_FIT_SETTINGS, { strategy: 'use-free-memory' })
  t.alike(resolveModelFitSettings(undefined, undefined), DEFAULT_MODEL_FIT_SETTINGS)
  t.alike(resolveModelFitSettings(undefined, { reserveBytes: 70 }), {
    strategy: 'use-free-memory',
    reserveBytes: 70
  })
  t.alike(
    resolveModelFitSettings(
      { reserveBytes: 0 },
      { strategy: 'use-total-memory', reserveBytes: 70 }
    ),
    { strategy: 'use-total-memory', reserveBytes: 0 }
  )

  t.is(DEFAULT_MODEL_FIT_POLICY, 'log')
  t.is(resolveModelFitPolicy(undefined, undefined), 'log')
  t.is(resolveModelFitPolicy(undefined, 'refuse'), 'refuse')
  t.is(resolveModelFitPolicy('off', 'refuse'), 'off')
})

test('modelFit.policy: only off skips the probe', (t) => {
  t.is(runsProbe('log'), true)
  t.is(runsProbe('refuse'), true)
  t.is(runsProbe('off'), false)
})

test('modelFit.policy: only a measured refusal under refuse blocks the load', (t) => {
  t.is(refusesLoad('refuse', 'does-not-fit'), true)
  t.is(refusesLoad('refuse', 'unknown'), false)
  t.is(refusesLoad('refuse', 'fits'), false)
  t.is(refusesLoad('refuse', undefined), false)
  t.is(refusesLoad('log', 'does-not-fit'), false)
  t.is(refusesLoad('off', 'does-not-fit'), false)
})

test('modelFit: the deprecated config keys fill modelFit with a warning', (t) => {
  t.alike(configFitWithDeprecatedKeys({ modelFit: { policy: 'log' } }), {
    modelFit: { policy: 'log' },
    warnings: []
  })
  t.alike(configFitWithDeprecatedKeys({ modelFitPolicy: 'refuse', fitStubBudgetMs: 1000 }), {
    modelFit: { policy: 'refuse', stubBudgetMs: 1000 },
    warnings: [
      '"modelFitPolicy" is deprecated. Use "modelFit.policy".',
      '"fitStubBudgetMs" is deprecated. Use "modelFit.stubBudgetMs".'
    ]
  })
  t.alike(
    configFitWithDeprecatedKeys({
      modelFitPolicy: 'refuse',
      fitStubBudgetMs: 1000,
      modelFit: { policy: 'off', reserveBytes: 2048 }
    }).modelFit,
    { policy: 'off', stubBudgetMs: 1000, reserveBytes: 2048 },
    'modelFit wins'
  )
})

test('modelFit: a config with the deprecated keys still validates', (t) => {
  const config = validateConfig({ modelFitPolicy: 'refuse', fitStubBudgetMs: 1000 })
  t.is(config.modelFitPolicy, 'refuse')
  t.is(config.fitStubBudgetMs, 1000)
  t.alike(validateConfig({ modelFit: { reserveBytes: 2048 } }).modelFit, { reserveBytes: 2048 })
})

test('modelFit: the deprecated load option sets the policy with a warning', (t) => {
  t.alike(loadFitWithDeprecatedKeys({ modelFit: { reserveBytes: 2048 } }), {
    modelFit: { reserveBytes: 2048 },
    warnings: []
  })
  t.alike(loadFitWithDeprecatedKeys({ modelFitPolicy: 'refuse' }), {
    modelFit: { policy: 'refuse' },
    warnings: ['"modelFitPolicy" is deprecated. Use "modelFit.policy".']
  })
  t.alike(
    loadFitWithDeprecatedKeys({ modelFitPolicy: 'refuse', modelFit: { policy: 'off' } }).modelFit,
    { policy: 'off' },
    'modelFit wins'
  )
})

test('assessModelFit input: takes the check settings beside the models', (t) => {
  const models = [{ modelSrc: 'model.gguf', modelType: ModelType.llamacppCompletion }]
  t.ok(
    assessModelFitInputSchema.safeParse({
      models,
      strategy: 'use-total-memory',
      reserveBytes: 2048
    }).success
  )
  t.absent(assessModelFitInputSchema.safeParse({ models, reserveBytes: -1 }).success)
  t.absent(assessModelFitInputSchema.safeParse({ models, policy: 'refuse' }).success)
})

test('loadModelSrcRequestSchema: carries modelFit and rejects an unknown value', (t) => {
  const request = {
    type: 'loadModel',
    modelType: ModelType.llamacppCompletion,
    modelSrc: 'model.gguf',
    modelConfig: {},
    modelFit: { policy: 'refuse', reserveBytes: 2048 }
  }

  const result = loadModelSrcRequestSchema.safeParse(request)
  t.is(result.success, true)
  if (result.success) t.alike(result.data.modelFit, { policy: 'refuse', reserveBytes: 2048 })

  t.absent(
    loadModelSrcRequestSchema.safeParse({ ...request, modelFit: { policy: 'none' } }).success
  )
  t.ok(loadModelSrcRequestSchema.safeParse({ ...request, modelFitPolicy: 'refuse' }).success)
  t.absent(loadModelSrcRequestSchema.safeParse({ ...request, modelFitPolicy: 'none' }).success)
  t.absent(loadModelSrcRequestSchema.safeParse({ ...request, fitPolicy: 'refuse' }).success)
})

test('loadModelOptionsToRequestSchema: carries the deprecated modelFitPolicy into the request', (t) => {
  for (const modelType of [ModelType.llamacppCompletion, 'my-plugin']) {
    const request = loadModelOptionsToRequestSchema.parse({
      modelType,
      modelSrc: 'model.gguf',
      modelFitPolicy: 'refuse'
    })
    t.is(request.modelFitPolicy, 'refuse', modelType)
  }
})

test('loadModelOptionsToRequestSchema: carries modelFit from options into the request', (t) => {
  const request = loadModelOptionsToRequestSchema.parse({
    modelType: ModelType.llamacppCompletion,
    modelSrc: 'model.gguf',
    modelFit: { policy: 'off' }
  })

  t.alike(request.modelFit, { policy: 'off' })
})

test('loadModelOptionsToRequestSchema: an unset modelFit stays absent from the request', (t) => {
  const request = loadModelOptionsToRequestSchema.parse({
    modelType: ModelType.llamacppCompletion,
    modelSrc: 'model.gguf'
  })

  t.absent(request.modelFit)
})
