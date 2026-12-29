'use strict'

/**
 * Parakeet's Core ML surface on the JS side: the `coreml` switch,
 * `coremlCache` and the `coreml*` keys reach the binding verbatim and are
 * validated first, `activate()` awaits the native load the binding runs on a
 * worker thread, and `getCoremlStatus()` / `coremlPrewarm()` parse the
 * engines' JSON.
 */

const test = require('brittle')
const process = require('bare-process')
const ASRGgml = require('../../index.js')
const { ParakeetInterface } = require('../../engines/parakeet/parakeet.js')
const { ERR_CODES_PARAKEET } = require('../../lib/error.js')
const MockedBinding = require('../mocks/ParakeetMockedBinding.js')
const {
  MODEL_PATH,
  createParakeetModel,
  createWhisperModel,
  getDriver,
  pushable
} = require('../mocks/createModel.js')

global.process = process

function buildParams(parakeetConfig = {}) {
  const model = new ASRGgml({
    files: { model: MODEL_PATH },
    config: { engine: 'parakeet', parakeetConfig }
  })
  return getDriver(model)._buildConfigurationParams()
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

// The native activate returns a Promise for Parakeet: the load runs on a
// worker thread. This binding lets a test hold that load open. Like the
// native worker, which keeps its own reference to the model, the load
// still completes when the instance was destroyed meanwhile.
class DeferredActivateBinding extends MockedBinding {
  constructor() {
    super()
    this.load = deferred()
    this.activateCalls = 0
  }

  activate(handle) {
    this.activateCalls++
    return this.load.promise.then(() => {
      if (handle === this._handle) super.activate(handle)
    })
  }
}

const STATUS = {
  schema: 1,
  engine: 'parakeet',
  cache_dir: '/tmp/coreml',
  generation: { supported: true, reason: null },
  stages: [{ stage: 'diarizer-358', function: 'f358', state: 'ready', route: 'generated' }]
}
const PREWARM = {
  group: 'prewarm',
  success: true,
  nothing_to_prepare: false,
  slots: [{ stage: 'diarizer-358', state: 'ready' }],
  skipped_route_none: []
}

class CoremlBinding extends MockedBinding {
  constructor({ attribution = false } = {}) {
    super()
    this.attribution = attribution
    this.prewarmCalls = []
  }

  getCoremlStatus(handle) {
    if (handle !== this._handle) throw new Error('Invalid handle')
    const report = { model: JSON.stringify(STATUS) }
    if (this.attribution) report.speakerAttribution = '{}'
    return report
  }

  async coremlPrewarm(handle, options) {
    if (handle !== this._handle) throw new Error('Invalid handle')
    this.prewarmCalls.push(options)
    return { model: JSON.stringify(PREWARM) }
  }
}

const COREML_KEYS = [
  'coreml',
  'coremlCache',
  'coremlUse',
  'coremlGenerate',
  'coremlWait',
  'coremlComputeUnits',
  'coremlPrewarm',
  'coremlStrictWaitMs',
  'coremlMemoryBudgetBytes'
]

function coremlParams(params) {
  const picked = {}
  for (const key of COREML_KEYS) {
    if (Object.hasOwn(params, key)) picked[key] = params[key]
  }
  return picked
}

test('Core ML keys are accepted and forwarded verbatim', (t) => {
  const keys = {
    coreml: true,
    coremlCache: '/tmp/coreml',
    coremlUse: 'auto',
    coremlGenerate: 'never',
    coremlWait: 'construct',
    coremlComputeUnits: 'cpu_and_ane',
    coremlPrewarm: 'all',
    coremlStrictWaitMs: 5000,
    coremlMemoryBudgetBytes: 4294967296
  }
  t.alike(coremlParams(buildParams(keys)), keys)
})

test('Core ML switch: unset, false and true reach the binding as given', (t) => {
  t.alike(
    coremlParams(buildParams()),
    {},
    'unset forwards nothing: the native side uses prebuilt sidecars and never generates'
  )
  t.alike(coremlParams(buildParams({ coreml: false })), { coreml: false }, 'false: ggml only')
  t.alike(
    coremlParams(buildParams({ coreml: false, coremlCache: '/tmp/coreml', coremlUse: 'off' })),
    { coreml: false, coremlCache: '/tmp/coreml', coremlUse: 'off' },
    'an agreeing coremlUse is accepted; the native side drops the cache directory'
  )
  t.alike(coremlParams(buildParams({ coreml: true })), { coreml: true }, 'true: env cache dir')
})

test('Core ML options are validated before the native instance exists', (t) => {
  const cases = [
    [{ coreml: 'yes' }, /coreml must be a boolean$/],
    [{ coreml: { wait: 'call' } }, /coreml must be a boolean; the advanced options are flat keys/],
    [{ coremlCache: 7 }, /coremlCache must be a string/],
    [{ useCoreML: true }, /useCoreML is not a valid/],
    [{ coremlCacheDir: '/tmp' }, /coremlCacheDir is not a valid/],
    [{ coremlUse: 'on' }, /coremlUse must be one of/],
    [{ coremlWait: 'always' }, /coremlWait must be one of/],
    [{ coremlComputeUnits: 'ane' }, /coremlComputeUnits must be one of/],
    [{ coremlPrewarm: true }, /coremlPrewarm must be one of/],
    [{ coremlStrictWaitMs: -1 }, /coremlStrictWaitMs must be a non-negative integer/],
    [{ coremlStrictWaitMs: 1.5 }, /coremlStrictWaitMs must be a non-negative integer/],
    [
      { coremlMemoryBudgetBytes: 2 ** 53 },
      /coremlMemoryBudgetBytes must be a non-negative integer/
    ],
    [{ coremlGenerate: 'background' }, /requires coreml: true/],
    [{ coreml: false, coremlGenerate: 'background' }, /requires coreml: true/],
    [{ coreml: false, coremlUse: 'require' }, /coreml: false conflicts with coremlUse "require"/],
    [{ coreml: false, coremlUse: 'auto' }, /coreml: false conflicts with coremlUse "auto"/]
  ]
  for (const [parakeetConfig, pattern] of cases) {
    try {
      buildParams(parakeetConfig)
      t.fail(`accepted ${JSON.stringify(parakeetConfig)}`)
    } catch (err) {
      t.is(err.code, ERR_CODES_PARAKEET.INVALID_CONFIG, JSON.stringify(parakeetConfig))
      t.ok(pattern.test(err.message), `${err.message} matches ${pattern}`)
    }
  }
})

test('coreml with an explicit generate policy is accepted', (t) => {
  t.execution(() => buildParams({ coreml: true, coremlGenerate: 'background' }))
  t.execution(() => buildParams({ coreml: true, coremlGenerate: 'never' }))
  t.execution(() => buildParams({ coremlGenerate: 'never', coremlUse: 'off' }))
  t.execution(() => buildParams({ coreml: false, coremlGenerate: 'never' }))
})

test('Clean Mode with Core ML is forwarded for the engine to decide', (t) => {
  // The engine serves Clean Mode only from a dual-mode sidecar and never
  // generates one; with coremlUse 'require' and none staged, the native load
  // fails. The JS side accepts the combination and forwards both.
  for (const coremlUse of [undefined, 'auto', 'require']) {
    const keys = { coreml: true, ...(coremlUse ? { coremlUse } : {}) }
    const params = buildParams({ cleanMode: true, ...keys })
    t.is(params.cleanMode, true, `cleanMode with ${JSON.stringify(keys)}`)
    t.alike(coremlParams(params), keys)
  }
})

test('reload validates Core ML options too', async (t) => {
  const { model } = createParakeetModel()
  await model.load()
  await t.exception(
    model.reload({ parakeetConfig: { coremlUse: 'maybe' } }),
    /coremlUse must be one of/
  )
  await t.exception(
    model.reload({ parakeetConfig: { coreml: false, coremlUse: 'require' } }),
    /coreml: false conflicts with coremlUse/
  )
  await model.destroy()
})

test('load() waits for the native load and keeps the event loop running', async (t) => {
  const binding = new DeferredActivateBinding()
  const { model } = createParakeetModel({ binding })

  let loaded = false
  const loading = model.load().then(() => {
    loaded = true
  })
  // The event loop turns while the native load is still running.
  await new Promise((resolve) => setTimeout(resolve, 20))
  t.is(binding.activateCalls, 1)
  t.is(loaded, false, 'load() is still pending while the native load runs')

  binding.load.resolve()
  await loading
  t.is(loaded, true)
  t.is(await getDriver(model).addon.status(), 'listening')
  await model.destroy()
})

test('jobs and streaming are refused while the model is loading', async (t) => {
  const binding = new DeferredActivateBinding()
  const addon = new ParakeetInterface(binding, { engineType: 'parakeet' }, () => {})
  const activation = addon.activate()

  await t.exception(addon.runJob({ type: 'audio', input: new Float32Array(4) }), /still loading/)
  await t.exception(addon.startStreaming({}), /still loading/)
  await t.exception(
    addon.append({ type: 'end of job' }),
    /still loading/,
    'end-of-input does not submit the buffered job either'
  )
  await t.exception(addon.coremlPrewarm(), /still loading/)

  binding.load.resolve()
  await activation
  t.ok(await addon.runJob({ type: 'audio', input: new Float32Array(4) }))
  await addon.destroyInstance()
})

test('a batch run() started while the model is loading is refused before it reads audio', async (t) => {
  const binding = new DeferredActivateBinding()
  const { model } = createParakeetModel({ binding })
  const loading = model.load()

  // A source that is still open while the model loads and ends after it.
  const source = pushable()
  source.push(new Float32Array(1600).fill(0.25))
  let reads = 0
  const counted = {
    async *[Symbol.asyncIterator]() {
      for await (const chunk of source) {
        reads++
        yield chunk
      }
    }
  }

  let refused = null
  let response = null
  try {
    response = await model.run(counted)
  } catch (err) {
    refused = err
  }
  await new Promise((resolve) => setTimeout(resolve, 20))
  const readsWhileLoading = reads

  binding.load.resolve()
  await loading
  source.end()
  const outcome = response
    ? await response.await().then(
        () => 'the run was accepted after the load finished',
        (err) => `the run failed later: ${err.message}`
      )
    : 'refused'

  t.ok(refused && /still loading/.test(refused.message), `run() is refused (${outcome})`)
  t.is(readsWhileLoading, 0, 'the source is not read while the model loads')
  await model.destroy()
})

test('a failed native load rejects load() with FAILED_TO_ACTIVATE', async (t) => {
  const binding = new DeferredActivateBinding()
  const { model } = createParakeetModel({ binding })
  const loading = model.load()
  binding.load.reject(new Error('GGUF has no encoder weights'))

  try {
    await loading
    t.fail('load() resolved')
  } catch (err) {
    t.is(err.code, ERR_CODES_PARAKEET.FAILED_TO_ACTIVATE)
    t.ok(/GGUF has no encoder weights/.test(err.message), 'keeps the native message')
  }
  t.is(model.getState().weightsLoaded, false)
})

test('destroying the instance during the load rejects activate()', async (t) => {
  const binding = new DeferredActivateBinding()
  const addon = new ParakeetInterface(binding, { engineType: 'parakeet' }, () => {})
  const activation = addon.activate()
  await addon.destroyInstance()
  binding.load.resolve()

  try {
    await activation
    t.fail('activate() resolved')
  } catch (err) {
    t.is(err.code, ERR_CODES_PARAKEET.FAILED_TO_ACTIVATE)
    t.ok(/destroyed while the model was loading/.test(err.message))
  }
  t.is(await addon.status(), 'idle', 'the destroyed state is kept')
})

test('getCoremlStatus() parses the engine JSON once the model is loaded', async (t) => {
  const { model } = createParakeetModel({ binding: new CoremlBinding() })
  t.is(model.getCoremlStatus(), null, 'null before load()')

  await model.load()
  const status = model.getCoremlStatus()
  t.alike(status, { model: STATUS })
  t.absent('speakerAttribution' in status, 'no diarizer without speakerAttribution')

  await model.unload()
  t.is(model.getCoremlStatus(), null, 'null after unload()')
  await model.destroy()
})

test('getCoremlStatus() reports the speaker-attribution diarizer', async (t) => {
  const { model } = createParakeetModel({ binding: new CoremlBinding({ attribution: true }) })
  await model.load()
  t.alike(model.getCoremlStatus(), { model: STATUS, speakerAttribution: {} })
  await model.destroy()
})

test('a native null status (engine not loaded) maps to null', async (t) => {
  class NullStatusBinding extends CoremlBinding {
    getCoremlStatus() {
      return null
    }
  }
  const { model } = createParakeetModel({ binding: new NullStatusBinding() })
  await model.load()
  t.is(model.getCoremlStatus(), null)
  await model.destroy()
})

test('coremlPrewarm() forwards its options and parses the group result', async (t) => {
  const binding = new CoremlBinding()
  const { model } = createParakeetModel({ binding })
  await model.load()

  t.alike(await model.coremlPrewarm({ scope: 'all', wait: true }), { model: PREWARM })
  t.alike(await model.coremlPrewarm(), { model: PREWARM })
  t.alike(binding.prewarmCalls, [{ scope: 'all', wait: true }, {}])

  await t.exception(model.coremlPrewarm({ scope: 'everything' }), /scope must be one of/)
  await t.exception(model.coremlPrewarm({ wait: 'yes' }), /wait must be a boolean/)
  await t.exception(
    model.coremlPrewarm({ group: 'x' }),
    /group is not a valid coremlPrewarm option/
  )
  await model.destroy()
})

// Like the native binding: destroyInstance() stops a waiting prewarm, and the
// prewarm's worker, which owns the model until it returns, settles it later.
class WaitingPrewarmBinding extends CoremlBinding {
  constructor() {
    super()
    this.pendingPrewarm = null
  }

  coremlPrewarm(handle, options) {
    if (handle !== this._handle) throw new Error('Invalid handle')
    this.prewarmCalls.push(options)
    this.pendingPrewarm = deferred()
    return this.pendingPrewarm.promise
  }

  destroyInstance(handle) {
    super.destroyInstance(handle)
    const pending = this.pendingPrewarm
    if (!pending) return
    setTimeout(
      () => pending.reject(new Error('coremlPrewarm: stopped because the model was unloaded')),
      20
    )
  }
}

test('unload() and reload() return once a waiting coremlPrewarm() has stopped', async (t) => {
  const binding = new WaitingPrewarmBinding()
  const { model } = createParakeetModel({ binding })

  for (const teardown of ['unload', 'reload']) {
    await model.load()
    let settled = false
    const prewarm = model.coremlPrewarm({ wait: true }).then(
      () => null,
      (err) => err
    )
    void prewarm.then(() => {
      settled = true
    })
    await (teardown === 'unload' ? model.unload() : model.reload({ parakeetConfig: {} }))
    t.ok(settled, `the prewarm settled before ${teardown}() resolved`)
    const err = await prewarm
    t.is(err && err.code, ERR_CODES_PARAKEET.FAILED_TO_GET_STATUS)
    t.ok(err && /model was unloaded/.test(err.message), 'it reports the teardown')
    binding.pendingPrewarm = null
  }
  await model.destroy()
})

test('Core ML status and prewarm are Parakeet only', async (t) => {
  const { model } = createWhisperModel({ config: { whisperConfig: { language: 'en' } } })
  await model.load()
  t.is(model.getCoremlStatus(), null)
  try {
    await model.coremlPrewarm()
    t.fail('coremlPrewarm resolved on whisper')
  } catch (err) {
    t.is(err.code, ASRGgml.ERR_CODES.NOT_SUPPORTED)
  }
  await model.destroy()
})
