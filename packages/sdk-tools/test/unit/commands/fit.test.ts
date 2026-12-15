import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { FitSettingError, parseSettings, settingsFor } from '@/fit/settings'
import { FIT_REJECTION_HINT, fitRejectionHint, formatCatalog, formatFit } from '@/fit/format'
import { assessCatalog, catalogModels } from '@/fit/catalog'
import type { ModelFitResponse } from '@/serve/core/fit'

const GIB = 1024 ** 3

describe('parseSettings', () => {
  it('reads a setting for every model and one for a named model', () => {
    const settings = parseSettings(['ctxSize=8192', 'big:ctxSize=0'])
    assert.deepEqual(settingsFor(settings, 'big', 'llm'), { ctxSize: 0 })
    assert.deepEqual(settingsFor(settings, 'small', 'llm'), { ctxSize: 8192 })
  })

  it('applies a setting for a model type to the models of that type only', () => {
    const settings = parseSettings(['llm:ctxSize=0', 'verbosity=1'])
    assert.deepEqual(settingsFor(settings, 'big', 'llm'), { verbosity: 1, ctxSize: 0 })
    assert.deepEqual(settingsFor(settings, 'voice', 'tts'), { verbosity: 1 })
  })

  it('lets a model setting win over its type and over every model, whatever the order', () => {
    const settings = parseSettings(['big:ctxSize=0', 'llm:ctxSize=4096', 'ctxSize=8192'])
    assert.deepEqual(settingsFor(settings, 'big', 'llm'), { ctxSize: 0 })
    assert.deepEqual(settingsFor(settings, 'small', 'llm'), { ctxSize: 4096 })
  })

  it('nests dotted keys and merges siblings', () => {
    const settings = parseSettings([
      'contextParams.flashAttention=true',
      'contextParams.useGpu=false'
    ])
    assert.deepEqual(settings.all, { contextParams: { flashAttention: true, useGpu: false } })
  })

  it('takes a value as JSON when it parses, as a string otherwise', () => {
    const settings = parseSettings([
      'language=en',
      'projectionModelSrc=MMPROJ_X',
      'stop=["a","b"]',
      'temperature=0.5'
    ])
    assert.deepEqual(settings.all, {
      language: 'en',
      projectionModelSrc: 'MMPROJ_X',
      stop: ['a', 'b'],
      temperature: 0.5
    })
  })

  it('splits the model at the last colon, so an alias may hold one', () => {
    const settings = parseSettings(['qwen:8b:ctxSize=2048'])
    assert.deepEqual(settingsFor(settings, 'qwen:8b', 'llm'), { ctxSize: 2048 })
  })

  it('refuses a setting with no value, an empty model or an empty key', () => {
    for (const setting of ['ctxSize', ':ctxSize=1', 'big:=1', 'a..b=1']) {
      assert.throws(() => parseSettings([setting]), FitSettingError, setting)
    }
  })
})

const fitted: ModelFitResponse = {
  object: 'model_fit',
  verdict: 'does-not-fit',
  pools: [{ id: 'host', unified: true, usedBytes: 19 * GIB, freeBytes: 17 * GIB }],
  models: [
    {
      model: 'BIG',
      status: 'fits',
      devices: [
        { id: 'MTL0', name: 'MTL0', unified: true, usedBytes: 16 * GIB, freeBytes: 17 * GIB }
      ],
      stats: { ctxSize: 8192, gpuLayers: 36 }
    },
    {
      model: 'VOICE',
      status: 'unknown',
      devices: [],
      stats: {},
      reason: 'the engine fitter could not size this load'
    }
  ]
}

describe('formatFit', () => {
  it('shows each model with its context and rows, the reason when unknown, and the pools', () => {
    const text = formatFit(fitted)
    assert.match(text, /✔ BIG {2}fits · context 8192 · 36 GPU layers/)
    assert.match(text, /MTL0 +16\.00 GiB of 17\.00 GiB free/)
    assert.match(text, /\? VOICE {2}unknown — the engine fitter could not size this load/)
    assert.match(text, /✖ Loaded together: does-not-fit/)
    assert.match(text, /host +19\.00 GiB of 17\.00 GiB free/)
  })

  it('shows the reason a model whose devices each fit does not fit', () => {
    const reason =
      'devices sharing one pool need more than 90% of its free memory: host 19642 MiB of 18104 MiB free'
    const text = formatFit({
      ...fitted,
      models: [{ ...fitted.models[0]!, status: 'does-not-fit', reason }]
    })
    assert.match(text, /✖ BIG {2}does-not-fit · context 8192 · 36 GPU layers — devices sharing/)
  })

  it('names the last block the verdict when there is one model', () => {
    const text = formatFit({ ...fitted, verdict: 'fits', models: [fitted.models[0]!] })
    assert.match(text, /✔ Verdict: fits/)
    assert.doesNotMatch(text, /Loaded together/)
  })
})

describe('assessCatalog', () => {
  it('judges every SDK constant by name with no serve.models alias loaded', async () => {
    const judged: { model: string; aliases: number }[] = []
    const report = await assessCatalog(parseSettings([]), undefined, (serveConfig, [only]) => {
      judged.push({ model: only!.model, aliases: serveConfig.models.size })
      return Promise.resolve({
        object: 'model_fit',
        verdict: 'fits',
        pools: [],
        models: [{ model: only!.model, status: 'fits', devices: [], stats: {} }]
      })
    })

    assert.deepEqual(
      judged.map((entry) => entry.model),
      catalogModels()
    )
    assert.ok(judged.every((entry) => entry.aliases === 0))
    assert.equal(report.withVerdict.length, judged.length)
  })
})

describe('formatCatalog', () => {
  it('lists models with a verdict apart from those without, each with its reason', () => {
    const text = formatCatalog({
      object: 'model_fit_catalog',
      withVerdict: [
        {
          model: 'BIG',
          verdict: 'fits',
          pools: fitted.pools,
          devices: [],
          stats: { ctxSize: 131072, gpuLayers: 25 }
        }
      ],
      withoutVerdict: [
        { model: 'VOICE', reason: 'the engine fitter could not size this load' },
        { model: 'TTS', reason: 'no ttsEngine', code: 'PLUGIN_LOAD_CONFIG_VALIDATION_FAILED' },
        { model: 'MMPROJ', reason: 'cannot be read', code: 'MODEL_FIT_REJECTED' },
        { model: 'VAE', reason: 'cannot be read', code: 'MODEL_FIT_REJECTED' }
      ]
    })
    assert.match(
      text,
      /Models with a verdict \(1\)\n {2}✔ BIG {2}fits {2}19\.00 GiB · context 131072/
    )
    assert.match(text, /Models without a verdict \(2\)/)
    assert.match(text, /\? VOICE {2}the engine fitter could not size this load/)
    assert.match(text, /\? TTS {2}PLUGIN_LOAD_CONFIG_VALIDATION_FAILED: no ttsEngine/)
    assert.ok(
      text.endsWith(
        `Rejected by the engine fitter (2)\n  ${FIT_REJECTION_HINT}\n  ? MMPROJ  cannot be read\n  ? VAE  cannot be read`
      )
    )
  })

  it('leaves out the rejected heading when nothing was rejected', () => {
    const text = formatCatalog({
      object: 'model_fit_catalog',
      withVerdict: [],
      withoutVerdict: [{ model: 'VOICE', reason: 'the engine fitter could not size this load' }]
    })
    assert.doesNotMatch(text, /Rejected by the engine fitter/)
  })
})

describe('fitRejectionHint', () => {
  it('answers an engine fitter rejection with the hint', () => {
    const rejection = new Error('sdcpp-generation: the engine fitter could not assess this load')
    rejection.name = 'MODEL_FIT_REJECTED'
    assert.equal(fitRejectionHint(rejection), FIT_REJECTION_HINT)
  })

  it('gives no hint for any other error', () => {
    const invalid = new Error('modelConfig validation failed')
    invalid.name = 'PLUGIN_LOAD_CONFIG_VALIDATION_FAILED'
    assert.equal(fitRejectionHint(invalid), undefined)
    assert.equal(fitRejectionHint('MODEL_FIT_REJECTED'), undefined)
  })
})
