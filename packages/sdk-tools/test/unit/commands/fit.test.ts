import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { FitSettingError, parseSettings, settingsFor } from '@/fit/settings'
import { FIT_REJECTION_HINT, fitRejectionHint, formatCatalog, formatFit } from '@/fit/format'
import { parseCheck } from '@/fit/index'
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

const DEFAULTS = { strategy: 'use-free-memory' } as const

const mac: ModelFitResponse = {
  object: 'model_fit',
  verdict: 'does-not-fit',
  settings: DEFAULTS,
  pools: [
    {
      id: 'host',
      unified: true,
      usedBytes: 35.2 * GIB,
      freeBytes: 17.8 * GIB,
      totalBytes: 24 * GIB,
      reserveBytes: GIB,
      limitBytes: 16.8 * GIB
    }
  ],
  models: [
    {
      model: 'BIG',
      status: 'does-not-fit',
      engineStatus: 'does-not-fit',
      devices: [
        { id: 'MTL0', name: 'MTL0', unified: true, usedBytes: 21.8 * GIB, freeBytes: 17.8 * GIB },
        { id: 'CPU', name: 'CPU', unified: true, usedBytes: 13.4 * GIB, freeBytes: 20 * GIB }
      ],
      stats: { ctxSize: 51200, gpuLayers: 999 },
      reason: 'host needs 36045 MiB, 18842 MiB more than the 17203 MiB available'
    }
  ]
}

const voice: ModelFitResponse['models'][number] = {
  model: 'VOICE',
  status: 'unknown',
  engineStatus: 'unknown',
  devices: [],
  stats: {},
  reason: 'the engine fitter could not size this load'
}

function fitting(check: unknown, model: string): Promise<ModelFitResponse> {
  return Promise.resolve({
    object: 'model_fit',
    verdict: 'fits',
    settings: { ...DEFAULTS, ...(check as object) },
    pools: [],
    models: [{ model, status: 'fits', engineStatus: 'fits', devices: [], stats: {} }]
  })
}

const gpu: ModelFitResponse = {
  object: 'model_fit',
  verdict: 'fits',
  settings: DEFAULTS,
  pools: [
    {
      id: '0000:01:00.0',
      unified: false,
      usedBytes: 7 * GIB,
      freeBytes: 8 * GIB,
      reserveBytes: 0.8 * GIB,
      limitBytes: 7.2 * GIB
    },
    {
      id: 'host',
      unified: true,
      usedBytes: 1 * GIB,
      freeBytes: 30 * GIB,
      reserveBytes: GIB,
      limitBytes: 29 * GIB
    }
  ],
  models: [
    {
      model: 'BIG',
      status: 'fits',
      engineStatus: 'fits',
      devices: [
        { id: '0000:01:00.0', name: 'CUDA0', unified: false, usedBytes: 7 * GIB },
        { id: 'CPU', name: 'CPU', unified: true, usedBytes: 1 * GIB }
      ],
      stats: { ctxSize: 8192, gpuLayers: 36 }
    }
  ]
}

describe('formatFit', () => {
  it('gives the answer, then what each memory needs, has available and lacks', () => {
    assert.equal(
      formatFit(mac),
      [
        '✖ BIG does not fit on this machine.',
        '',
        '  Main memory',
        '    Needs:         35.2 GB (graphics 21.8 GB, processor 13.4 GB)',
        '    Available:     16.8 GB',
        '    Kept free:     1.0 GB',
        '    Extra needed:  18.4 GB',
        '',
        '  Config:     51200 tokens of context, 999 layers on graphics',
        '  Judged by:  free memory, keeping 10% of it free, at most 1.0 GB'
      ].join('\n')
    )
  })

  it('names total memory under use-total-memory, and a share under 0.05 GB', () => {
    const text = formatFit({
      ...mac,
      verdict: 'fits',
      settings: { strategy: 'use-total-memory', reserveBytes: 2147483648 },
      pools: [
        { ...mac.pools[0]!, usedBytes: 4 * GIB, reserveBytes: 2 * GIB, limitBytes: 22 * GIB }
      ],
      models: [
        {
          ...mac.models[0]!,
          status: 'fits',
          devices: [
            { id: 'MTL0', name: 'MTL0', unified: true, usedBytes: 3.99 * GIB },
            { id: 'CPU', name: 'CPU', unified: true, usedBytes: 0.01 * GIB }
          ]
        }
      ]
    })
    assert.equal(
      text,
      [
        '✔ BIG fits on this machine.',
        '',
        '  Main memory',
        '    Needs:      4.0 GB (graphics 4.0 GB, processor under 0.1 GB)',
        '    Available:  22.0 GB',
        '    Kept free:  2.0 GB',
        '',
        '  Config:     51200 tokens of context, 999 layers on graphics',
        '  Judged by:  total memory, keeping 2.0 GB free'
      ].join('\n')
    )
  })

  it('gives a graphics card with its own memory a block of its own', () => {
    assert.equal(
      formatFit(gpu),
      [
        '✔ BIG fits on this machine.',
        '',
        '  Graphics card CUDA0',
        '    Needs:      7.0 GB',
        '    Available:  7.2 GB',
        '    Kept free:  0.8 GB',
        '',
        '  Main memory',
        '    Needs:      1.0 GB',
        '    Available:  29.0 GB',
        '    Kept free:  1.0 GB',
        '',
        '  Config:     8192 tokens of context, 36 layers on graphics',
        '  Judged by:  free memory, keeping 10% of it free, at most 1.0 GB'
      ].join('\n')
    )
  })

  it('says when a memory has no figure to judge against', () => {
    const text = formatFit({
      ...mac,
      verdict: 'unknown',
      pools: [{ id: 'host', unified: true, usedBytes: 35.2 * GIB }],
      models: [
        {
          ...mac.models[0]!,
          status: 'unknown',
          reason: 'a device reported no memory figure to judge against'
        }
      ]
    })
    assert.equal(
      text,
      [
        '? BIG could not be measured on this machine: a device reported no memory figure to judge against.',
        '',
        '  Main memory',
        '    Needs:      35.2 GB (graphics 21.8 GB, processor 13.4 GB)',
        '    Available:  unknown, the device reported no memory figure',
        '',
        '  Config:     51200 tokens of context, 999 layers on graphics',
        '  Judged by:  free memory, keeping 10% of it free, at most 1.0 GB'
      ].join('\n')
    )
  })

  it('says in one sentence why a model could not be measured', () => {
    const text = formatFit({ ...mac, verdict: 'unknown', pools: [], models: [voice] })
    assert.equal(
      text,
      [
        '? VOICE could not be measured on this machine: the engine fitter could not size this load.',
        '',
        '  Judged by:  free memory, keeping 10% of it free, at most 1.0 GB'
      ].join('\n')
    )
  })

  it('lists what each model needs, then judges every memory for the set', () => {
    const text = formatFit({ ...mac, models: [mac.models[0]!, voice] })
    assert.equal(
      text,
      [
        '✖ All 2 models together do not fit on this machine.',
        '',
        '  BIG',
        '    Main memory:  35.2 GB (graphics 21.8 GB, processor 13.4 GB)',
        '    Config:       51200 tokens of context, 999 layers on graphics',
        '',
        '  VOICE',
        '    Could not be measured: the engine fitter could not size this load',
        '',
        '  Main memory',
        '    Needs:         35.2 GB, plus what VOICE needs',
        '    Available:     16.8 GB',
        '    Kept free:     1.0 GB',
        '    Extra needed:  18.4 GB',
        '',
        '  Judged by:  free memory, keeping 10% of it free, at most 1.0 GB'
      ].join('\n')
    )
  })
})

describe('assessCatalog', () => {
  it('judges every SDK constant by name with no serve.models alias loaded', async () => {
    const judged: { model: string; aliases: number }[] = []
    const report = await assessCatalog(parseSettings([]), undefined, (serveConfig, [only]) => {
      judged.push({ model: only!.model, aliases: serveConfig.models.size })
      return fitting({}, only!.model)
    })

    assert.deepEqual(
      judged.map((entry) => entry.model),
      catalogModels()
    )
    assert.ok(judged.every((entry) => entry.aliases === 0))
    assert.equal(report.withVerdict.length, judged.length)
    assert.deepEqual(report.settings, DEFAULTS)
  })

  it('passes the fit settings to every assessment', async () => {
    const seen: unknown[] = []
    await assessCatalog(
      parseSettings([]),
      undefined,
      (_serveConfig, [only], check) => {
        seen.push(check)
        return fitting(check, only!.model)
      },
      { reserveBytes: 2048 }
    )
    assert.ok(seen.every((check) => (check as { reserveBytes: number }).reserveBytes === 2048))
  })
})

describe('formatCatalog', () => {
  it('lists models with an answer apart from those without, each with its reason', () => {
    const text = formatCatalog({
      object: 'model_fit_catalog',
      settings: DEFAULTS,
      withVerdict: [
        {
          model: 'BIG',
          verdict: 'fits',
          pools: [{ id: 'host', unified: true, usedBytes: 19 * GIB, limitBytes: 21.6 * GIB }],
          devices: [],
          stats: { ctxSize: 131072, gpuLayers: 25 }
        },
        {
          model: 'HUGE',
          verdict: 'does-not-fit',
          pools: [{ id: 'host', unified: true, usedBytes: 40 * GIB, limitBytes: 21.6 * GIB }],
          devices: [],
          stats: {}
        },
        {
          model: 'SPLIT',
          verdict: 'fits',
          pools: gpu.pools,
          devices: gpu.models[0]!.devices,
          stats: {}
        }
      ],
      withoutVerdict: [
        { model: 'VOICE', reason: 'the engine fitter could not size this load' },
        { model: 'TTS', reason: 'no ttsEngine', code: 'PLUGIN_LOAD_CONFIG_VALIDATION_FAILED' },
        { model: 'MMPROJ', reason: 'cannot be read', code: 'MODEL_FIT_REJECTED' },
        { model: 'VAE', reason: 'cannot be read', code: 'MODEL_FIT_REJECTED' }
      ]
    })
    assert.equal(
      text,
      [
        'Judged by:  free memory, keeping 10% of it free, at most 1.0 GB',
        '',
        'Models with an answer (3)',
        '  ✔ BIG fits: needs 19.0 GB, 21.6 GB available',
        '  ✖ HUGE does not fit: needs 40.0 GB, 21.6 GB available',
        '  ✔ SPLIT fits: Graphics card CUDA0 needs 7.0 GB, 7.2 GB available; Main memory needs 1.0 GB, 29.0 GB available',
        '',
        'Models that could not be measured (2)',
        '  ? VOICE: the engine fitter could not size this load',
        '  ? TTS: PLUGIN_LOAD_CONFIG_VALIDATION_FAILED: no ttsEngine',
        '',
        'Rejected by the engine (2)',
        `  ${FIT_REJECTION_HINT}`,
        '  ? MMPROJ: cannot be read',
        '  ? VAE: cannot be read'
      ].join('\n')
    )
  })

  it('leaves out the rejected heading and the settings when nothing was judged', () => {
    const text = formatCatalog({
      object: 'model_fit_catalog',
      withVerdict: [],
      withoutVerdict: [{ model: 'VOICE', reason: 'the engine fitter could not size this load' }]
    })
    assert.doesNotMatch(text, /Rejected by the engine/)
    assert.doesNotMatch(text, /Judged by/)
  })
})

describe('parseCheck', () => {
  const base = { projectRoot: '/', models: ['BIG'], set: [] }

  it('passes only the settings given', () => {
    assert.deepEqual(parseCheck(base), {})
    assert.deepEqual(parseCheck({ ...base, strategy: 'use-total-memory', reserveBytes: '2048' }), {
      strategy: 'use-total-memory',
      reserveBytes: 2048
    })
  })

  it('refuses a value the SDK does not take, naming the ones it does', () => {
    assert.throws(
      () => parseCheck({ ...base, strategy: 'all' }),
      /--strategy takes "use-free-memory" or "use-total-memory", not "all"/
    )
    for (const reserveBytes of ['-1', '1.5', '', '1e9', 'lots']) {
      assert.throws(
        () => parseCheck({ ...base, reserveBytes }),
        /--reserve-bytes takes a whole number of bytes/,
        reserveBytes
      )
    }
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
