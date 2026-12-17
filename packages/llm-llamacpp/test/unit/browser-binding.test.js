'use strict'

const test = require('brittle')
const { LlamaInterface } = require('../../addon.js')
const binding = require('../../binding.browser.js')
const LlmLlamacpp = require('../../index.js')
const {
  ensureMessageCacheDirectories,
  ensureParentDirectory
} = require('../../browser/cache-files.js')
const { MOUNTED_FILES_KEY } = require('../../browser/model-files.js')
const { prepareRunData } = require('../../browser/run-data.js')

function instance(output = () => {}) {
  return binding.createInstance({}, {}, output)
}

function delay() {
  return new Promise((resolve) => setTimeout(resolve, 10))
}

function isolatedBinding(createEngine) {
  binding._setEngineFactoryForTest(createEngine)
  return binding
}

function fakeEngine(onRun) {
  return (options) => ({
    FS: {},
    ccall(name, _returnType, _types, args) {
      if (name === 'qvac_web_create') return 1
      if (name === 'qvac_web_run') return onRun(options.qvacEmit, args)
      if (name === 'qvac_web_calc_tokens') return 3
      if (name === 'qvac_web_result') return '{}'
      return 0
    }
  })
}

function cooperativeEngine(options) {
  let nextHandle = 1
  const handles = new Map()
  return {
    FS: {
      mkdirTree() {},
      stat() {
        throw Object.assign(new Error('missing'), { errno: 44 })
      }
    },
    ccall(name, _returnType, _types, args) {
      if (name === 'qvac_web_create') {
        const handle = nextHandle++
        handles.set(handle, { jobs: new Map() })
        return handle
      }
      if (name === 'qvac_web_submit') {
        handles.get(args[0]).jobs.set(args[1], {
          batch: args[2] !== 0,
          input: JSON.parse(args[3]),
          cancelled: false
        })
        return 0
      }
      if (name === 'qvac_web_step') {
        const [id, job] = handles.get(args[0]).jobs.entries().next().value ?? []
        if (id === undefined) return 0
        if (job.cancelled) {
          options.qvacEmit(
            args[0],
            id,
            'Error',
            JSON.stringify({ error: 'Job cancelled', code: 'CANCELLED' })
          )
        } else if (job.batch) {
          for (const item of job.input) {
            const stop = options.qvacEmit(
              args[0],
              id,
              'BatchOutput',
              JSON.stringify({ id: item.id, text: item.id })
            )
            if (stop) job.cancelled = true
          }
          if (job.cancelled) {
            options.qvacEmit(
              args[0],
              id,
              'Error',
              JSON.stringify({ error: 'Job cancelled', code: 'CANCELLED' })
            )
          } else {
            options.qvacEmit(
              args[0],
              id,
              'BatchResult',
              JSON.stringify(job.input.map((item) => ({ id: item.id, text: item.id })))
            )
            options.qvacEmit(args[0], id, 'JobEnded', '{}')
          }
        } else {
          options.qvacEmit(args[0], id, 'Output', 'token')
          options.qvacEmit(args[0], id, 'JobEnded', '{}')
        }
        handles.get(args[0]).jobs.delete(id)
        return handles.get(args[0]).jobs.size
      }
      if (name === 'qvac_web_cancel_job') {
        const job = handles.get(args[0]).jobs.get(args[1])
        if (job) job.cancelled = true
        return 0
      }
      if (name === 'qvac_web_active_slots') return handles.get(args[0]).jobs.size
      if (name === 'qvac_web_cache_request') return 0
      if (name === 'qvac_web_cache_poll') return 0
      if (name === 'qvac_web_destroy') {
        handles.delete(args[0])
        return 0
      }
      if (name === 'qvac_web_result') return '{}'
      return 0
    }
  }
}

async function publicModel(isolated) {
  const model = new LlmLlamacpp({
    files: { model: ['/tmp/test.gguf'] },
    config: { device: 'gpu', ctx_size: '256', parallel: 1 },
    logger: { info() {}, warn() {}, error() {}, debug() {} }
  })
  model.addon = new LlamaInterface(
    isolated,
    { path: '', projectionPath: '', config: { parallel: 1 } },
    model._addonOutputCallback.bind(model)
  )
  await model.addon.activate()
  return model
}

test('browser binding rolls back admission when serialization throws', (t) => {
  const handle = instance()
  const circular = {}
  circular.self = circular

  let error = null
  try {
    binding.runJob(handle, [{ type: 'text', input: '[]', generationParams: circular }])
  } catch (cause) {
    error = cause
  }
  t.ok(/circular/i.test(error?.message))
  t.is(binding.activeJobs(handle), 0)
})

test('browser binding rejects non-finite generation values before admission', (t) => {
  const handle = instance()
  const values = [NaN, Infinity, -Infinity]

  for (let iteration = 0; iteration < 20; iteration++) {
    for (const reasoningBudget of values) {
      let error = null
      try {
        binding.runJob(handle, [
          { type: 'text', input: '[]', generationParams: { reasoning_budget: reasoningBudget } }
        ])
      } catch (cause) {
        error = cause
      }
      t.ok(/reasoning_budget must be a finite number/.test(error?.message))
      t.is(binding.activeJobs(handle), 0)
    }
  }
})

test('browser binding validates inputs before admission', async (t) => {
  let result = '{}'
  let runs = 0
  const isolated = isolatedBinding(() => ({
    FS: {},
    ccall(name, _returnType, _types, args) {
      if (name === 'qvac_web_create') return 1
      if (name === 'qvac_web_validate') {
        const [{ type, generationParams }] = JSON.parse(args[1])
        if (type !== 'text') {
          result = JSON.stringify({
            error: `Unknown input type: ${type}`,
            code: 'INVALID_ARGUMENT'
          })
          return -1
        }
        if (generationParams?.temp === 'invalid') {
          result = JSON.stringify({
            error: 'Expected property temp to be of type number',
            code: 'INVALID_ARGUMENT'
          })
          return -1
        }
      }
      if (name === 'qvac_web_run') runs++
      if (name === 'qvac_web_result') return result
      return 0
    }
  }))
  const events = []
  const handle = isolated.createInstance({}, {}, (...event) => events.push(event))
  await isolated.activate(handle)

  for (let iteration = 0; iteration < 20; iteration++) {
    await t.exception.all(
      () => isolated.runJob(handle, [{ type: 'unknown' }]),
      /Unknown input type: unknown/
    )
    await t.exception.all(
      () =>
        isolated.runJob(handle, [
          { type: 'text', input: '[]', generationParams: { temp: 'invalid' } }
        ]),
      /Expected property temp to be of type number/
    )
    t.is(isolated.activeJobs(handle), 0, `active jobs, iteration ${iteration + 1}`)
    t.is(events.length, 0, `no events, iteration ${iteration + 1}`)
  }
  t.is(runs, 0)
  await isolated.destroyInstance(handle)
})

test('browser admission reserves worker capacity before validation', async (t) => {
  let runs = 0
  let nextHandle = 1
  const isolated = isolatedBinding((options) => ({
    FS: {},
    ccall(name, _returnType, _types, args) {
      if (name === 'qvac_web_create') return nextHandle++
      if (name === 'qvac_web_run') {
        runs++
        return delay().then(() => {
          options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
          return 0
        })
      }
      if (name === 'qvac_web_result') return '{}'
      return 0
    }
  }))

  for (let iteration = 0; iteration < 20; iteration++) {
    const first = await publicModel(isolated)
    const second = await publicModel(isolated)
    const running = first.run([{ role: 'user', content: 'first' }])
    const rejected = second.run([{ role: 'user', content: 'second' }])
    const response = await running
    await t.exception(rejected, /already set or being processed/, `iteration ${iteration + 1}`)
    await response.await()
    t.is(runs, iteration + 1, `only the admitted request ran, iteration ${iteration + 1}`)
    await first.unload()
    await second.unload()
  }
})

test('rejectWhenBusy false queues legacy browser requests', async (t) => {
  let runs = 0
  const isolated = isolatedBinding((options) => ({
    FS: {},
    ccall(name, _returnType, _types, args) {
      if (name === 'qvac_web_create') return 1
      if (name === 'qvac_web_run') {
        runs++
        return delay().then(() => {
          options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
          return 0
        })
      }
      if (name === 'qvac_web_result') return '{}'
      return 0
    }
  }))

  const model = await publicModel(isolated)
  for (let iteration = 0; iteration < 20; iteration++) {
    const first = await model.run([{ role: 'user', content: 'first' }])
    const second = await model.run([{ role: 'user', content: 'second' }], { rejectWhenBusy: false })
    await first.await()
    await second.await()
    t.is(runs, (iteration + 1) * 2, `iteration ${iteration + 1}`)
  }
  await model.unload()
})

test('failed browser validation releases its admission reservation', async (t) => {
  let result = '{}'
  const isolated = isolatedBinding((options) => ({
    FS: {},
    ccall(name, _returnType, _types, args) {
      if (name === 'qvac_web_create') return 1
      if (name === 'qvac_web_validate' && JSON.parse(args[1])[0].type !== 'text') {
        result = JSON.stringify({ error: 'invalid input', code: 'INVALID_ARGUMENT' })
        return -1
      }
      if (name === 'qvac_web_run') options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
      if (name === 'qvac_web_result') return result
      return 0
    }
  }))

  for (let iteration = 0; iteration < 20; iteration++) {
    const handle = isolated.createInstance({}, {}, () => {})
    await isolated.activate(handle)
    await t.exception.all(
      () => isolated.runJob(handle, [{ type: 'invalid' }]),
      /invalid input/,
      `iteration ${iteration + 1}`
    )
    t.is(isolated.activeJobs(handle), 0, `reservation released, iteration ${iteration + 1}`)
    await isolated.runJob(handle, [{ type: 'text', input: '[]' }])
    while (isolated.activeJobs(handle) !== 0) await delay()
    t.is(isolated.activeJobs(handle), 0, `valid follow-up settled, iteration ${iteration + 1}`)
    await isolated.destroyInstance(handle)
  }
})

test('browser binding rejects an unactivated handle before admission', async (t) => {
  const isolated = isolatedBinding(
    fakeEngine((emit, [native, id]) => {
      emit(native, id, 'JobEnded', '{}')
      return 0
    })
  )

  for (let iteration = 0; iteration < 20; iteration++) {
    const handle = isolated.createInstance({}, {}, () => {})
    await t.exception.all(
      () => isolated.runJob(handle, [{ type: 'text', input: '[]' }]),
      /Model is not loaded/
    )
    t.is(isolated.activeJobs(handle), 0, `active jobs, iteration ${iteration + 1}`)
    await isolated.activate(handle)
    const admission = await isolated.runJob(handle, [{ type: 'text', input: '[]' }])
    t.is(admission.id, 1, `first id, iteration ${iteration + 1}`)
    await delay()
    await isolated.destroyInstance(handle)
  }
})

test('browser cache paths create their private filesystem parents', (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    const directories = []
    const module = { FS: { mkdirTree: (path) => directories.push(path) } }
    const messages = [
      { cacheKey: '/.qvac/cache/chat/model/config.bin' },
      { baseCacheKey: 'cache/base.bin' },
      { cacheKey: 'root.bin' },
      null
    ]
    const serialized = JSON.stringify(messages)
    messages[0].cacheKey = '/mutated/after-admission.bin'

    ensureMessageCacheDirectories(module, serialized)
    ensureParentDirectory(module, '/cache/manual.bin')
    ensureParentDirectory(module, '')

    t.alike(directories, ['/.qvac/cache/chat/model', '/cache'], `iteration ${iteration + 1}`)
  }
})

test('browser binding cleans cancelled jobs when an output listener throws', async (t) => {
  const terminal = []
  const isolated = isolatedBinding(
    fakeEngine((emit, [handle, id]) => {
      emit(handle, id, 'Output', 'token')
      emit(handle, id, 'JobEnded', '{}')
      return 0
    })
  )
  const handle = isolated.createInstance({}, {}, (_owner, event, _data, error) => {
    if (event === 'Output') throw new Error('listener failed')
    terminal.push({ event, error })
  })
  await isolated.activate(handle)

  for (let iteration = 0; iteration < 20; iteration++) {
    await isolated.runJob(handle, [{ type: 'text', input: '[]' }])
    while (terminal.length <= iteration) await delay()
    t.is(isolated.activeJobs(handle), 0, `iteration ${iteration + 1}`)
    t.is(terminal[iteration].event, 'Error')
    t.is(terminal[iteration].error.message, 'listener failed')
  }
  await isolated.destroyInstance(handle)
})

test('browser binding exposes cancellation while a job has emitted no output', async (t) => {
  const terminals = []
  const isolated = isolatedBinding((options) => ({
    FS: {},
    ccall: (name, _returnType, _types, args) => {
      if (name === 'qvac_web_create') return 1
      if (name === 'qvac_web_run') {
        return (async () => {
          while (!options.qvacCancelled(args[0], args[1])) await delay()
          options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
          return 0
        })()
      }
      if (name === 'qvac_web_result') return '{}'
      return 0
    }
  }))

  for (let iteration = 0; iteration < 20; iteration++) {
    const current = isolated.createInstance({}, {}, (_owner, event) => terminals.push(event))
    await isolated.activate(current)
    const { id } = await isolated.runJob(current, [{ type: 'text', input: '[]', prefill: true }])
    await delay()
    await isolated.cancelJob(current, id)
    while (isolated.activeJobs(current) !== 0) await delay()
    t.is(terminals[iteration], 'JobEnded', `iteration ${iteration + 1}`)
    await isolated.destroyInstance(current)
  }
})

test('browser binding publishes job completion after releasing the engine queue', async (t) => {
  const tokenCounts = []
  let isolated
  let handle
  isolated = isolatedBinding(
    fakeEngine((emit, [native, id]) => {
      emit(native, id, 'JobEnded', '{}')
      return 0
    })
  )
  handle = isolated.createInstance({}, {}, (_owner, event) => {
    if (event === 'JobEnded') tokenCounts.push(isolated.calcTokens(handle, { text: 'hello' }))
  })
  await isolated.activate(handle)

  for (let iteration = 0; iteration < 20; iteration++) {
    await isolated.runJob(handle, [{ type: 'text', input: '[]' }])
    while (tokenCounts.length <= iteration) await delay()
    t.is(await tokenCounts[iteration], 3, `iteration ${iteration + 1}`)
  }
  await isolated.destroyInstance(handle)
})

test('browser run data stages media bytes without JSON expansion', (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    const first = new Uint8Array([0, 1, 127, 128, 254, 255])
    const second = new Uint8Array([9, 8, 7])
    const prepared = prepareRunData([
      { type: 'media', content: first },
      { type: 'media', content: second },
      { type: 'text', input: '[{"role":"user","type":"media","content":""}]' }
    ])

    t.alike(JSON.parse(prepared.json), [
      { type: 'text', input: '[{"role":"user","type":"media","content":""}]' }
    ])
    t.alike(prepared.media, [[first, second]], `iteration ${iteration + 1}`)
    t.ok(prepared.json.length < first.byteLength + second.byteLength + 100)
  }
})

test('browser run data owns bytes from Uint8Array subclasses', (t) => {
  class SharedSliceArray extends Uint8Array {
    slice() {
      return this.subarray()
    }
  }

  for (let iteration = 0; iteration < 20; iteration++) {
    const source = new SharedSliceArray([iteration, 2, 3])
    const prepared = prepareRunData([{ type: 'media', content: source }])
    source[0] = 255

    t.alike(prepared.media[0][0], new Uint8Array([iteration, 2, 3]), `iteration ${iteration + 1}`)
  }
})

test('browser run data preserves media grouping for a batch', (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    const first = new Uint8Array([1, 2])
    const second = new Uint8Array([3, 4])
    const prepared = prepareRunData([
      {
        id: 'a',
        messages: [
          { type: 'media', content: first },
          { type: 'text', input: '[]' }
        ]
      },
      {
        id: 'b',
        messages: [
          { type: 'media', content: second },
          { type: 'text', input: '[]' }
        ]
      }
    ])

    t.alike(JSON.parse(prepared.json), [
      { id: 'a', messages: [{ type: 'text', input: '[]' }] },
      { id: 'b', messages: [{ type: 'text', input: '[]' }] }
    ])
    t.alike(prepared.media, [[first], [second]], `iteration ${iteration + 1}`)
    t.alike(prepared.ids, ['a', 'b'])
  }
})

test('browser run data preserves empty media groups before media prompts', (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    const image = new Uint8Array([1, 2, 3])
    const prepared = prepareRunData([
      { id: 'text', messages: [{ type: 'text', input: '[]' }] },
      {
        id: 'image',
        messages: [
          { type: 'media', content: image },
          { type: 'text', input: '[]' }
        ]
      }
    ])
    t.alike(prepared.media, [[], [image]], `iteration ${iteration + 1}`)
  }
})

test('browser run data enforces native batch id rules', (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    const first = prepareRunData([
      { messages: [{ type: 'text', input: '[]' }] },
      { id: `provided-${iteration}`, messages: [{ type: 'text', input: '[]' }] }
    ])
    const second = prepareRunData([{ messages: [{ type: 'text', input: '[]' }] }])
    t.ok(/^batch-\d+$/.test(first.ids[0]))
    t.is(first.ids[1], `provided-${iteration}`)
    t.unlike(first.ids[0], second.ids[0])

    const messages = []
    for (const run of [
      () =>
        prepareRunData([
          { id: 'same', messages: [] },
          { id: 'same', messages: [] }
        ]),
      () => prepareRunData([{ id: '', messages: [] }]),
      () => prepareRunData([{ id: `batch-${iteration}`, messages: [] }])
    ]) {
      try {
        run()
      } catch (error) {
        messages.push(error.message)
      }
    }
    t.alike(messages, [
      'Duplicate batch prompt id: same',
      'Batch prompt id must be a non-empty string when provided',
      `Batch prompt id prefix 'batch-' is reserved for auto-minted ids: batch-${iteration}`
    ])
  }
})

test('cooperative browser batches preserve prompt ids and terminal order', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    const events = []
    const isolated = isolatedBinding(cooperativeEngine)
    const handle = isolated.createInstance({}, { config: { parallel: 2 } }, (...event) => {
      events.push(event)
    })
    await isolated.activate(handle)
    const admission = await isolated.runJob(handle, [
      { id: 'first', messages: [{ type: 'text', input: '[]' }] },
      { id: 'second', messages: [{ type: 'text', input: '[]' }] }
    ])
    while (isolated.activeJobs(handle) !== 0) await delay()

    t.alike(admission.ids, ['first', 'second'], `ids, iteration ${iteration + 1}`)
    t.alike(
      events.map((event) => event[1]),
      ['BatchOutput', 'BatchOutput', 'BatchResult', 'JobEnded'],
      `event order, iteration ${iteration + 1}`
    )
    t.alike(
      events.slice(0, 2).map((event) => event[2].id),
      ['first', 'second'],
      `stream routing, iteration ${iteration + 1}`
    )
    await isolated.destroyInstance(handle)
  }
})

// Fabric reports a neutral category for an engine failure; the binding chooses
// the code, so the shared engine names no addon. As on the native route, only
// invalid arguments carry a code.
test('cooperative engine error categories become addon error codes', async (t) => {
  // A context overflow keeps the legacy guard message, which the SDK uses to
  // recognize it and read its sizes: the text engine's batch guard, or the
  // multimodal engine's single-sequence guard at parallel 1 and its batch
  // scheduler's guard otherwise.
  const promptOnly =
    'context overflow: prompt tokens 3370 (2100 positions), max context tokens 2048'
  const cached =
    'context overflow: cached tokens 8164 (5200 positions) plus prompt tokens 30 (30 positions) exceed the max context tokens 8192'
  const text = { config: { parallel: 1 } }
  const media = { projectionPath: '/m/mmproj.gguf', config: { parallel: 1 } }
  const mediaBatch = { projectionPath: '/m/mmproj.gguf', config: { parallel: 2 } }
  const overflow = 'context_length_exceeded'
  const previous = globalThis[MOUNTED_FILES_KEY]
  globalThis[MOUNTED_FILES_KEY] = new Map([['/m/mmproj.gguf', { name: 'mmproj.gguf' }]])
  t.teardown(() => {
    if (previous === undefined) delete globalThis[MOUNTED_FILES_KEY]
    else globalThis[MOUNTED_FILES_KEY] = previous
  })
  const cases = [
    ['invalid_argument', '[ General :: InvalidArgument ]', 'invalid_argument failure'],
    [
      overflow,
      undefined,
      promptOnly,
      '[TextLlm] context overflow at batch prefill step: prompt tokens 3370, max context tokens 2048\n'
    ],
    [
      overflow,
      undefined,
      cached,
      '[TextLlm] context overflow at batch prefill step: cached tokens 8164 plus prompt tokens 30 exceed the max context tokens 8192\n'
    ],
    [
      overflow,
      undefined,
      promptOnly,
      '[MtmdLlm] context overflow at prefill step (3370 tokens, 2100 positions, max 2048)\n',
      media
    ],
    [
      overflow,
      undefined,
      cached,
      '[MtmdLlm] context overflow at prefill step: cached 5200 positions / 8164 KV cells plus 30 positions / 30 KV cells of prompt exceed the max context tokens 8192\n',
      media
    ],
    [
      overflow,
      undefined,
      promptOnly,
      '[MtmdLlm] context overflow at batch prefill step: prompt spans 2100 positions / 3370 KV cells, max context tokens 2048\n',
      mediaBatch
    ],
    [
      overflow,
      undefined,
      cached,
      '[MtmdLlm] context overflow at batch prefill step: prompt spans 5230 positions / 8194 KV cells, max context tokens 8192\n',
      mediaBatch
    ],
    // A detail in another form still reaches the caller as an overflow.
    [
      overflow,
      undefined,
      'context overflow: request too large',
      '[TextLlm] context overflow at batch prefill step: request too large\n'
    ],
    ['cancelled', undefined, 'cancelled failure'],
    ['internal', undefined, 'internal failure']
  ]
  for (const [category, code, engineMessage, message = engineMessage, params = text] of cases) {
    const isolated = isolatedBinding((options) => {
      const engine = cooperativeEngine(options)
      // Mounts the projection file of the multimodal cases.
      Object.assign(engine.FS, {
        filesystems: { WORKERFS: { stream_ops: { read() {} } } },
        mount() {},
        unmount() {},
        rmdir() {}
      })
      const ccall = engine.ccall.bind(engine)
      let pending = null
      // The Fabric route submits single jobs cooperatively.
      engine._qvac_web_server_poc = () => 1
      engine.ccall = (name, returnType, types, args) => {
        if (name === 'qvac_web_submit') {
          pending = { handle: args[0], job: args[1] }
          return 0
        }
        if (name === 'qvac_web_active_slots') return pending ? 1 : 0
        if (name === 'qvac_web_step') {
          if (!pending) return 0
          const { handle, job } = pending
          pending = null
          options.qvacEmit(handle, job, 'Error', JSON.stringify({ error: engineMessage, category }))
          return 0
        }
        return ccall(name, returnType, types, args)
      }
      return engine
    })
    const terminals = []
    const handle = isolated.createInstance({}, params, (...event) => {
      if (event[1] === 'Error') terminals.push(event[3])
    })
    await isolated.activate(handle)
    await isolated.runJob(handle, [{ type: 'text', input: '[]' }])
    while (isolated.activeJobs(handle) !== 0) await delay()

    t.is(terminals.length, 1, `${category}: one terminal error`)
    t.is(terminals[0]?.message, message, `${category}: addon message`)
    t.is(terminals[0]?.code, code, `${category}: addon code`)
    t.is('code' in (terminals[0] ?? {}), code !== undefined, `${category}: code presence`)
    await isolated.destroyInstance(handle)
  }
})

test('cooperative listener failure cancels only its job and releases it', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    const terminals = []
    const isolated = isolatedBinding(cooperativeEngine)
    const handle = isolated.createInstance(
      {},
      { config: { parallel: 2 } },
      (_owner, event, _data, error) => {
        if (event === 'BatchOutput') throw new Error('listener failed')
        terminals.push({ event, error })
      }
    )
    await isolated.activate(handle)
    await isolated.runJob(handle, [
      { id: 'first', messages: [{ type: 'text', input: '[]' }] },
      { id: 'second', messages: [{ type: 'text', input: '[]' }] }
    ])
    while (isolated.activeJobs(handle) !== 0) await delay()

    t.is(terminals.length, 1, `one terminal, iteration ${iteration + 1}`)
    t.is(terminals[0].event, 'Error', `terminal type, iteration ${iteration + 1}`)
    t.is(terminals[0].error.message, 'listener failed', `error, iteration ${iteration + 1}`)
    t.is(isolated.activeSlots(handle), 0, `slots released, iteration ${iteration + 1}`)
    await isolated.destroyInstance(handle)
  }
})

test('a cooperative cancel that traps after a listener failure reports the retired engine 20x', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    const terminals = []
    const isolated = isolatedBinding((options) => ({
      FS: { mkdirTree() {} },
      ccall(name, _returnType, _types, args) {
        if (name === 'qvac_web_create') return 1
        if (name === 'qvac_web_result') return '{}'
        if (name === 'qvac_web_submit') {
          // Emitted before the job's events are released, so the listener
          // failure is replayed and has to cancel the job explicitly.
          options.qvacEmit(args[0], args[1], 'BatchOutput', JSON.stringify({ id: 'first' }))
        }
        if (name === 'qvac_web_cancel_job') throw new WebAssembly.RuntimeError('unreachable')
        // The job runs until it is cancelled.
        if (name === 'qvac_web_step' || name === 'qvac_web_active_slots') return 1
        return 0
      }
    }))
    const handle = isolated.createInstance(
      {},
      { config: { parallel: 2 } },
      (_owner, event, _data, error) => {
        if (event === 'BatchOutput') throw new Error('listener failed')
        terminals.push({ event, error })
      }
    )
    await isolated.activate(handle)
    await isolated.runJob(handle, [{ id: 'first', messages: [{ type: 'text', input: '[]' }] }])
    while (isolated.activeJobs(handle) !== 0) await delay()

    t.ok(handle.failure, `engine retired, iteration ${iteration + 1}`)
    t.is(terminals.length, 1, `one terminal, iteration ${iteration + 1}`)
    t.is(terminals[0].event, 'Error', `terminal type, iteration ${iteration + 1}`)
    t.is(terminals[0].error, handle.failure, `engine failure reported, iteration ${iteration + 1}`)
    await isolated.destroyInstance(handle)
  }
})

test('a cooperative step that traps after its job ended reports the retired engine over a listener failure 20x', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    const terminals = []
    const isolated = isolatedBinding((options) => {
      let stepped = false
      return {
        FS: { mkdirTree() {} },
        ccall(name, _returnType, _types, args) {
          if (name === 'qvac_web_create') return 1
          if (name === 'qvac_web_result') return '{}'
          if (name === 'qvac_web_step') {
            // The handle's first job has id 1.
            stepped = true
            options.qvacEmit(args[0], 1, 'BatchOutput', JSON.stringify({ id: 'first' }))
            options.qvacEmit(args[0], 1, 'JobEnded', '{}')
          }
          // The job ended in the step; the engine traps right after it.
          if (name === 'qvac_web_active_slots' && stepped) {
            throw new WebAssembly.RuntimeError('unreachable')
          }
          return 0
        }
      }
    })
    const handle = isolated.createInstance(
      {},
      { config: { parallel: 2 } },
      (_owner, event, _data, error) => {
        if (event === 'BatchOutput') throw new Error('listener failed')
        terminals.push({ event, error })
      }
    )
    await isolated.activate(handle)
    await isolated.runJob(handle, [{ id: 'first', messages: [{ type: 'text', input: '[]' }] }])
    while (isolated.activeJobs(handle) !== 0) await delay()

    t.ok(handle.failure, `engine retired, iteration ${iteration + 1}`)
    t.is(terminals.length, 1, `one terminal, iteration ${iteration + 1}`)
    t.is(terminals[0].event, 'Error', `terminal type, iteration ${iteration + 1}`)
    t.is(terminals[0].error, handle.failure, `engine failure reported, iteration ${iteration + 1}`)
    await isolated.destroyInstance(handle)
  }
})

test('a run that ends and then traps reports the retired engine, not success 20x', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    const events = []
    const isolated = isolatedBinding(
      fakeEngine((emit, args) => {
        emit(args[0], args[1], 'Output', 'token')
        emit(args[0], args[1], 'JobEnded', '{}')
        return Promise.reject(new WebAssembly.RuntimeError('unreachable'))
      })
    )
    const handle = isolated.createInstance({}, { config: {} }, (_owner, event, _data, error) => {
      events.push({ event, error })
    })
    await isolated.activate(handle)
    await isolated.runJob(handle, [{ type: 'text', input: '[]' }])
    while (isolated.activeJobs(handle) !== 0) await delay()

    t.ok(handle.failure, `engine retired, iteration ${iteration + 1}`)
    t.alike(
      events.map(({ event }) => event),
      ['Output', 'Error'],
      `no success terminal, iteration ${iteration + 1}`
    )
    t.is(events[1].error, handle.failure, `engine failure reported, iteration ${iteration + 1}`)
    await isolated.destroyInstance(handle)
  }
})

test('a retirement decided before held output is replayed still wins over the listener 20x', async (t) => {
  for (const throws of [true, false]) {
    for (let iteration = 0; iteration < 20; iteration++) {
      const events = []
      const isolated = isolatedBinding((options) => ({
        FS: { mkdirTree() {} },
        ccall(name, _returnType, _types, args) {
          if (name === 'qvac_web_create') return 1
          if (name === 'qvac_web_result') return '{}'
          if (name === 'qvac_web_submit') {
            // Emitted before admission is handed back, so both wait for the
            // replay; the first pump step then traps before it runs.
            options.qvacEmit(args[0], args[1], 'BatchOutput', JSON.stringify({ id: 'first' }))
            options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
          }
          if (name === 'qvac_web_active_slots') return 1
          if (name === 'qvac_web_step') throw new WebAssembly.RuntimeError('unreachable')
          return 0
        }
      }))
      const handle = isolated.createInstance(
        {},
        { config: { parallel: 2 } },
        (_owner, event, _data, error) => {
          events.push({ event, error })
          if (throws && event === 'BatchOutput') throw new Error('listener failed')
        }
      )
      await isolated.activate(handle)
      await isolated.runJob(handle, [{ id: 'first', messages: [{ type: 'text', input: '[]' }] }])
      while (isolated.activeJobs(handle) !== 0) await delay()

      const label = `${throws ? 'throwing' : 'quiet'} listener, iteration ${iteration + 1}`
      t.ok(handle.failure, `engine retired, ${label}`)
      t.alike(
        events.map(({ event }) => event),
        ['BatchOutput', 'Error'],
        `output replayed before the terminal, ${label}`
      )
      const { error } = events[1]
      t.ok(
        error === handle.failure || error instanceof WebAssembly.RuntimeError,
        `engine failure reported, ${label}`
      )
      await isolated.destroyInstance(handle)
    }
  }
})

test('a failed cooperative step does not end a job still waiting to submit', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    const live = new Map()
    let failNextStep = false
    let stepFailing = null
    const isolated = isolatedBinding((options) => ({
      FS: { mkdirTree() {} },
      ccall(name, _returnType, _types, args, ccallOptions) {
        if (name === 'qvac_web_create') return 1
        if (name === 'qvac_web_result') return JSON.stringify({ error: 'step failed' })
        if (name === 'qvac_web_submit') live.set(args[1], 0)
        if (name === 'qvac_web_active_slots') return live.size
        if (name !== 'qvac_web_step') return 0
        if (failNextStep) {
          failNextStep = false
          stepFailing()
          return new Promise((resolve) =>
            setTimeout(() => {
              for (const id of [...live.keys()]) {
                live.delete(id)
                options.qvacEmit(args[0], id, 'Error', JSON.stringify({ error: 'step failed' }))
              }
              resolve(-1)
            }, 20)
          )
        }
        for (const [id, steps] of [...live]) {
          if (steps < 3) {
            live.set(id, steps + 1)
          } else {
            live.delete(id)
            options.qvacEmit(args[0], id, 'JobEnded', '{}')
          }
        }
        return ccallOptions?.async ? Promise.resolve(0) : 0
      }
    }))
    const terminals = new Map()
    const admitted = new Set()
    const handle = isolated.createInstance({}, { config: { parallel: 2 } }, (...event) => {
      const [, type, , , id] = event
      if (type !== 'JobEnded' && type !== 'Error') return
      t.ok(admitted.has(id), `terminal after admission, iteration ${iteration + 1}`)
      terminals.set(id, [...(terminals.get(id) ?? []), type])
    })
    await isolated.activate(handle)
    failNextStep = true
    const failing = new Promise((resolve) => {
      stepFailing = resolve
    })
    const first = await isolated.runJob(handle, [{ type: 'text', input: '[]' }])
    admitted.add(first.id)
    await failing
    const second = await isolated.runJob(handle, [{ type: 'text', input: '[]' }])
    admitted.add(second.id)
    while (isolated.activeJobs(handle) !== 0) await delay()

    t.alike(terminals.get(first.id), ['Error'], `failed job ends, iteration ${iteration + 1}`)
    t.alike(terminals.get(second.id), ['JobEnded'], `queued job runs, iteration ${iteration + 1}`)
    t.is(live.size, 0, `no native job left, iteration ${iteration + 1}`)
    await isolated.destroyInstance(handle)
  }
})

test('cooperative cache operation does not wait for an unrelated live job', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    const isolated = isolatedBinding(cooperativeEngine)
    const handle = isolated.createInstance({}, { config: { parallel: 2 } }, () => {})
    await isolated.activate(handle)
    await isolated.runJob(handle, [{ type: 'text', input: '[]' }])
    await isolated.discardCache(handle, `/cache/unrelated-${iteration}.bin`)
    t.is(isolated.activeJobs(handle), 1, `job still live, iteration ${iteration + 1}`)
    while (isolated.activeJobs(handle) !== 0) await delay()
    await isolated.destroyInstance(handle)
  }
})

test('browser unload cancels a legacy job waiting for admission', async (t) => {
  const runs = []
  const isolated = isolatedBinding((options) => ({
    FS: {},
    ccall(name, _returnType, _types, args) {
      if (name === 'qvac_web_create') return 1
      if (name === 'qvac_web_run') {
        const input = JSON.parse(args[2])[0].input
        runs.push(input)
        return (async () => {
          while (!options.qvacCancelled(args[0], args[1])) await delay()
          options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
          return 0
        })()
      }
      if (name === 'qvac_web_result') return '{}'
      return 0
    }
  }))

  for (let iteration = 0; iteration < 20; iteration++) {
    const handle = isolated.createInstance({}, {}, () => {})
    await isolated.activate(handle)
    await isolated.runJob(handle, [{ type: 'text', input: 'run1' }])
    await delay()
    const second = isolated.runJob(handle, [{ type: 'text', input: 'run2' }], false)
    const destroyed = isolated.destroyInstance(handle)
    await t.exception.all(() => second, /Job cancelled/)
    await destroyed
    t.alike(runs.slice(iteration, iteration + 1), ['run1'], `iteration ${iteration + 1}`)
    t.is(isolated.activeJobs(handle), 0, `active jobs, iteration ${iteration + 1}`)
  }
})

test('browser active job counts remain scoped to each model', async (t) => {
  const isolated = isolatedBinding(
    fakeEngine(async (emit, [native, id]) => {
      await delay()
      emit(native, id, 'JobEnded', '{}')
      return 0
    })
  )
  const first = isolated.createInstance({}, {}, () => {})
  const second = isolated.createInstance({}, {}, () => {})
  await isolated.activate(first)
  await isolated.activate(second)

  for (let iteration = 0; iteration < 20; iteration++) {
    const admission = await isolated.runJob(first, [{ type: 'text', input: '[]' }])
    t.is(isolated.activeJobs(first), 1, `first model, iteration ${iteration + 1}`)
    t.is(isolated.activeJobs(second), 0, `second model, iteration ${iteration + 1}`)
    await isolated.cancelJob(first, admission.id)
    await delay()
    t.is(isolated.activeJobs(first), 0, `settled iteration ${iteration + 1}`)
  }
  await isolated.destroyInstance(first)
  await isolated.destroyInstance(second)
})

test('invalid browser load config does not load an engine', async (t) => {
  let loads = 0
  const isolated = isolatedBinding(() => {
    loads++
    return {}
  })

  for (let iteration = 0; iteration < 20; iteration++) {
    for (const [params, message] of [
      [{ config: { mmap: 'true' } }, /mmap is not supported/],
      [{ config: { 'lora-scaled': '/m/lora.gguf:0.5' } }, /lora-scaled is not supported/],
      [
        { config: { spec_draft_model: undefined, 'spec-draft-model': '/m/d.gguf' } },
        /must not both be set/
      ],
      [{ path: 'model.gguf' }, /absolute OPFS path, got: model\.gguf/],
      [{ projectionPath: 'mmproj.gguf' }, /absolute OPFS path, got: mmproj\.gguf/],
      [{ config: { lora: 'adapter.gguf' } }, /absolute OPFS path, got: adapter\.gguf/],
      [{ config: { spec_draft_model: 'draft.gguf' } }, /absolute OPFS path, got: draft\.gguf/],
      [
        { config: { spec_draft_model: '/m/draft-00002-of-00002.gguf' } },
        /must be loaded from its first shard/
      ]
    ]) {
      const handle = isolated.createInstance(
        {},
        { path: '/m/model.gguf', config: {}, ...params },
        () => {}
      )
      await t.exception.all(() => isolated.activate(handle), message)
      await isolated.destroyInstance(handle)
    }
    t.is(loads, 0, `iteration ${iteration + 1}`)
  }
})

test('browser engine creation receives the mounted load asset paths', async (t) => {
  const previous = globalThis[MOUNTED_FILES_KEY]
  globalThis[MOUNTED_FILES_KEY] = new Map([
    ['/m/model.gguf', { name: 'model.gguf' }],
    ['/m/mmproj.gguf', { name: 'mmproj.gguf' }],
    ['/m/a,b.gguf', { name: 'a,b.gguf' }],
    ['/m/draft.gguf', { name: 'draft.gguf' }]
  ])
  t.teardown(() => {
    if (previous === undefined) delete globalThis[MOUNTED_FILES_KEY]
    else globalThis[MOUNTED_FILES_KEY] = previous
  })
  const created = []
  const isolated = isolatedBinding(() => ({
    FS: {
      filesystems: { WORKERFS: { stream_ops: { read() {} } } },
      mkdirTree() {},
      mount() {},
      unmount() {},
      rmdir() {}
    },
    ccall(name, _returnType, _types, args) {
      if (name === 'qvac_web_create') {
        created.push(args)
        return 1
      }
      return 0
    }
  }))

  for (let iteration = 0; iteration < 20; iteration++) {
    const handle = isolated.createInstance(
      {},
      {
        path: '/m/model.gguf',
        projectionPath: '/m/mmproj.gguf',
        config: { lora: '/m/a,b.gguf', spec_draft_model: '/m/draft.gguf', parallel: '2' }
      },
      () => {}
    )
    try {
      await isolated.activate(handle)
      const [modelPath, projectionPath, configJson] = created.pop()
      const config = JSON.parse(configJson)
      t.ok(/^\/qvac-files\/\d+\/model\.gguf$/.test(modelPath), modelPath)
      t.ok(/^\/qvac-files\/\d+\/mmproj\.gguf$/.test(projectionPath), projectionPath)
      t.ok(/^"\/qvac-files\/\d+\/a,b\.gguf"$/.test(config.lora), config.lora)
      t.ok(
        /^\/qvac-files\/\d+\/draft\.gguf$/.test(config.spec_draft_model),
        config.spec_draft_model
      )
      t.is(config.parallel, '2')
    } finally {
      await isolated.destroyInstance(handle)
    }
  }
})

test('healthy unload retains failed filesystem cleanup for retry', async (t) => {
  const engines = new Set()
  let failUnmount = false
  const isolated = isolatedBinding(() => {
    return {
      FS: {
        unmount: () => {
          if (failUnmount) {
            failUnmount = false
            throw new Error('unmount failed')
          }
        },
        rmdir: () => {}
      },
      ccall(name) {
        if (name === 'qvac_web_create') return 1
        if (name === 'qvac_web_result') return '{}'
        return 0
      }
    }
  })

  for (let iteration = 0; iteration < 20; iteration++) {
    const failed = isolated.createInstance({}, {}, () => {})
    await isolated.activate(failed)
    t.absent(engines.has(failed.engine.module), `fresh engine iteration ${iteration + 1}`)
    engines.add(failed.engine.module)
    failed.mounts.push(`/qvac-files/${iteration}`)
    failUnmount = true
    await t.exception.all(() => isolated.destroyInstance(failed), /unmount failed/)
    t.ok(failed.engine, `engine retained iteration ${iteration + 1}`)
    t.alike(
      failed.mounts,
      [{ mountpoint: `/qvac-files/${iteration}`, mounted: true }],
      `mount retained iteration ${iteration + 1}`
    )
    await isolated.destroyInstance(failed)
    t.is(failed.engine, null, `retry detached iteration ${iteration + 1}`)
    t.alike(failed.mounts, [], `retry cleared mount iteration ${iteration + 1}`)

    const recovered = isolated.createInstance({}, {}, () => {})
    await isolated.activate(recovered)
    // The retry released the engine, so the next load gets a fresh one.
    t.absent(engines.has(recovered.engine.module), `fresh engine after retry ${iteration + 1}`)
    engines.add(recovered.engine.module)
    await isolated.destroyInstance(recovered)
    t.is(recovered.engine, null, `recovered iteration ${iteration + 1}`)
  }
})

test('ordinary destroy failures retain native resources and remain retryable', async (t) => {
  let failDestroy = false
  const engines = new Set()
  const isolated = isolatedBinding(() => {
    return {
      FS: { unmount: () => {}, rmdir: () => {} },
      ccall(name) {
        if (name === 'qvac_web_create') return 1
        if (name === 'qvac_web_destroy' && failDestroy) {
          failDestroy = false
          return -1
        }
        if (name === 'qvac_web_result') return JSON.stringify({ error: 'destroy failed' })
        return 0
      }
    }
  })

  for (let iteration = 0; iteration < 20; iteration++) {
    const failed = isolated.createInstance({}, {}, () => {})
    await isolated.activate(failed)
    t.absent(engines.has(failed.engine.module), `fresh engine iteration ${iteration + 1}`)
    engines.add(failed.engine.module)
    failed.mounts.push(`/qvac-files/${iteration}`)
    failDestroy = true
    await t.exception.all(() => isolated.destroyInstance(failed), /destroy failed/)
    t.ok(failed.engine, `engine retained iteration ${iteration + 1}`)
    t.is(failed.native, 1, `native handle retained iteration ${iteration + 1}`)
    t.alike(
      failed.mounts,
      [`/qvac-files/${iteration}`],
      `mount retained iteration ${iteration + 1}`
    )
    await isolated.destroyInstance(failed)
    t.is(failed.engine, null, `retry detached iteration ${iteration + 1}`)
    t.is(failed.native, 0, `retry cleared native handle iteration ${iteration + 1}`)
    t.alike(failed.mounts, [], `retry cleared mount iteration ${iteration + 1}`)

    const recovered = isolated.createInstance({}, {}, () => {})
    await isolated.activate(recovered)
    // The retry released the engine, so the next load gets a fresh one.
    t.absent(engines.has(recovered.engine.module), `fresh engine after retry ${iteration + 1}`)
    engines.add(recovered.engine.module)
    await isolated.destroyInstance(recovered)
    t.is(recovered.engine, null, `recovered iteration ${iteration + 1}`)
  }
})

test('fatal destroy failures poison only their engine generation', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    let loads = 0
    const isolated = isolatedBinding(() => {
      const fatal = loads++ === 0
      return {
        FS: {
          unmount: () => {
            if (fatal) throw new Error('poisoned unmount')
          },
          rmdir: () => {
            if (fatal) throw new Error('poisoned rmdir')
          }
        },
        ccall(name) {
          if (name === 'qvac_web_create') return 1
          if (name === 'qvac_web_destroy' && fatal) {
            throw new WebAssembly.RuntimeError('destroy aborted')
          }
          if (name === 'qvac_web_result') return '{}'
          return 0
        }
      }
    })

    const failed = isolated.createInstance({}, {}, () => {})
    await isolated.activate(failed)
    failed.mounts.push(`/qvac-files/${iteration}`)
    await isolated.destroyInstance(failed)
    t.is(failed.engine, null, `detached iteration ${iteration + 1}`)
    t.is(failed.mounts.length, 0, `mounts cleared iteration ${iteration + 1}`)

    const recovered = isolated.createInstance({}, {}, () => {})
    await isolated.activate(recovered)
    await isolated.destroyInstance(recovered)
    t.is(loads, 2, `fresh engine iteration ${iteration + 1}`)
  }
})

test('poisoned engines suppress unsafe filesystem cleanup errors', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    const isolated = isolatedBinding(() => ({
      FS: {
        unmount: () => {
          throw new Error('poisoned unmount')
        },
        rmdir: () => {
          throw new Error('poisoned rmdir')
        }
      },
      ccall(name) {
        if (name === 'qvac_web_create') return 1
        if (name === 'qvac_web_run') throw new WebAssembly.RuntimeError('aborted')
        if (name === 'qvac_web_result') return '{}'
        return 0
      }
    }))
    const handle = isolated.createInstance({}, {}, () => {})
    await isolated.activate(handle)
    handle.mounts.push(`/qvac-files/${iteration}`)
    await isolated.runJob(handle, [{ type: 'text', input: '[]' }])
    while (isolated.activeJobs(handle) !== 0) await delay()
    await isolated.destroyInstance(handle)
    t.is(handle.engine, null, `iteration ${iteration + 1}`)
  }
})

test('fatal WebAssembly errors invalidate only their engine generation', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    let loads = 0
    const terminal = []
    const isolated = isolatedBinding((options) => {
      const fatal = loads++ === 0
      return {
        FS: {},
        ccall(name, _returnType, _types, args) {
          if (name === 'qvac_web_create') return 1
          if (name === 'qvac_web_run') {
            if (fatal) throw new WebAssembly.RuntimeError('aborted')
            options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
            return 0
          }
          if (name === 'qvac_web_calc_tokens') return 3
          if (name === 'qvac_web_result') return '{}'
          return 0
        }
      }
    })
    const failed = isolated.createInstance({}, {}, (_owner, event, _data, error) => {
      terminal.push({ event, error })
    })
    await isolated.activate(failed)
    await isolated.runJob(failed, [{ type: 'text', input: '[]' }])
    while (terminal.length < 1) await delay()
    t.is(terminal[0].event, 'Error', `fatal terminal, iteration ${iteration + 1}`)
    t.is(terminal[0].error.message, 'aborted')
    await t.exception.all(
      () => isolated.runJob(failed, [{ type: 'text', input: '[]' }]),
      /engine terminated/
    )
    t.is(terminal.length, 1, `no rejected-job event, iteration ${iteration + 1}`)
    t.is(isolated.activeJobs(failed), 0, `no rejected active job, iteration ${iteration + 1}`)
    await t.exception.all(() => isolated.calcTokens(failed, { text: 'hello' }), /engine terminated/)
    await isolated.destroyInstance(failed)

    const recovered = isolated.createInstance({}, {}, (_owner, event) => terminal.push({ event }))
    await isolated.activate(recovered)
    await isolated.runJob(recovered, [{ type: 'text', input: '[]' }])
    while (terminal.length < 2) await delay()
    t.is(terminal[1].event, 'JobEnded', `fresh terminal, iteration ${iteration + 1}`)
    t.is(loads, 2, `fresh engine created, iteration ${iteration + 1}`)
    await isolated.destroyInstance(recovered)
  }
})

test('browser calcTokens fails fast while the engine queue is busy', async (t) => {
  const isolated = isolatedBinding(
    fakeEngine(async (emit, [native, id]) => {
      await delay()
      emit(native, id, 'JobEnded', '{}')
      return 0
    })
  )
  const handle = isolated.createInstance({}, {}, () => {})
  await isolated.activate(handle)
  const admission = await isolated.runJob(handle, [{ type: 'text', input: '[]' }])

  for (let iteration = 0; iteration < 20; iteration++) {
    let error = null
    try {
      await isolated.calcTokens(handle, { text: 'hello' })
    } catch (cause) {
      error = cause
    }
    t.is(error?.code, 'RUN_BUSY', `iteration ${iteration + 1}`)
  }
  await isolated.cancelJob(handle, admission.id)
  await delay()
  t.is(isolated.activeJobs(handle), 0)
  await isolated.destroyInstance(handle)
})

// Under Asyncify a sync ccall that suspends returns a Promise; these engines
// suspend on every call to the named export.
function suspendingEngine(suspending, log) {
  return () => ({
    FS: {
      mkdirTree() {},
      unmount: () => log.push('unmount'),
      rmdir() {},
      stat() {
        throw Object.assign(new Error('missing'), { errno: 44 })
      }
    },
    ccall(name) {
      if (name === 'qvac_web_create') return 1
      if (name === 'qvac_web_result') return '{}'
      if (name === suspending) {
        log.push(`${name} started`)
        return delay().then(() => {
          log.push(`${name} finished`)
          return 0
        })
      }
      if (name === 'qvac_web_cache_poll') log.push('poll')
      return 0
    }
  })
}

test('browser unload waits for a destroy that suspends 20x', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    const log = []
    const isolated = isolatedBinding(suspendingEngine('qvac_web_destroy', log))
    const handle = isolated.createInstance({}, {}, () => {})
    await isolated.activate(handle)
    handle.mounts.push({ mountpoint: `/qvac-files/suspend-${iteration}`, mounted: true })
    await isolated.destroyInstance(handle)
    t.alike(
      log,
      ['qvac_web_destroy started', 'qvac_web_destroy finished', 'unmount'],
      `iteration ${iteration + 1}`
    )
  }
})

test('a model still unloads after another model crashes their shared engine 20x', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    let trap = false
    let nextHandle = 1
    const isolated = isolatedBinding(() => ({
      FS: { mkdirTree() {}, unmount() {}, rmdir() {} },
      ccall(name, _returnType, _types, args) {
        if (name === 'qvac_web_create') return nextHandle++
        if (name === 'qvac_web_result') return '{}'
        if (name === 'qvac_web_step') {
          if (trap && args[0] === 1) {
            trap = false
            const error = new Error('unreachable')
            error.name = 'RuntimeError'
            throw error
          }
          return new Promise((resolve) => setTimeout(() => resolve(1), 20))
        }
        return 0
      }
    }))
    const crashing = isolated.createInstance({}, { config: { parallel: 2 } }, () => {})
    const sibling = isolated.createInstance({}, { config: { parallel: 2 } }, () => {})
    await isolated.activate(crashing)
    await isolated.activate(sibling)
    await isolated.runJob(crashing, [{ type: 'text', input: '[]' }])
    await isolated.runJob(sibling, [{ type: 'text', input: '[]' }])
    trap = true
    // Poll on a zero timer: it fires before the pump's next turn, which would
    // otherwise settle the sibling's job, as an app reacting to the crash would.
    while (!crashing.failure) await new Promise((resolve) => setTimeout(resolve, 0))
    t.is(sibling.jobs.size, 1, `iteration ${iteration + 1}: the sibling's job is still live`)

    await isolated.destroyInstance(sibling)
    t.is(sibling.engine, null, `iteration ${iteration + 1}: the sibling released the engine`)
    t.is(sibling.jobs.size, 0, `iteration ${iteration + 1}: the sibling's job settled`)
    await isolated.destroyInstance(crashing)
  }
})

test('cooperative cache operations wait for a cache request that suspends 20x', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    const log = []
    const isolated = isolatedBinding(suspendingEngine('qvac_web_cache_request', log))
    const handle = isolated.createInstance({}, { config: { parallel: 2 } }, () => {})
    await isolated.activate(handle)
    await isolated.discardCache(handle, `/cache/suspend-${iteration}.bin`)
    t.alike(
      log,
      ['qvac_web_cache_request started', 'qvac_web_cache_request finished', 'poll'],
      `iteration ${iteration + 1}`
    )
    await isolated.destroyInstance(handle)
  }
})

test('a synchronous engine call that suspends retires the engine', async (t) => {
  const isolated = isolatedBinding(suspendingEngine('qvac_web_active_slots', []))
  const handle = isolated.createInstance({}, { config: { parallel: 2 } }, () => {})
  await isolated.activate(handle)
  await t.exception(
    isolated.runJob(handle, [{ type: 'text', input: '[]' }]),
    /qvac_web_active_slots suspended in a synchronous engine call/
  )
  await t.exception(
    isolated.runJob(handle, [{ type: 'text', input: '[]' }]),
    /must be loaded again/
  )
  await isolated.destroyInstance(handle)
})

test('browser run data rejects media paths and keeps byte markers', async (t) => {
  const pathCases = [
    [{ role: 'user', type: 'media', content: '/images/cat.png' }],
    [{ role: 'user', content: [{ type: 'media', content: '/images/cat.png' }] }]
  ]
  const escapedInputs = [
    '[{"role":"user","\\u0074ype":"\\u006dedia","content":"/x.png"}]',
    '[{"role":"user","content":[{"type":"\\u006dedia","content":"/x.png"}]}]'
  ]
  for (const input of [
    ...pathCases.map((messages) => JSON.stringify(messages)),
    ...escapedInputs
  ]) {
    const item = { type: 'text', input }
    await t.exception.all(() => prepareRunData([item]), /Media paths are not supported/)
    await t.exception.all(
      () => prepareRunData([{ messages: [item] }]),
      /Media paths are not supported/
    )
  }
  const markers = [
    { role: 'user', type: 'media', content: '' },
    { role: 'user', content: [{ type: 'media' }, { type: 'text', text: 'what is this?' }] },
    { role: 'user', content: 'a "media" mention in text' }
  ]
  const prepared = prepareRunData([
    { type: 'media', content: Uint8Array.of(1) },
    { type: 'media', content: Uint8Array.of(2) },
    { type: 'text', input: JSON.stringify(markers) }
  ])
  t.is(prepared.media[0].length, 2)
})

test('browser binding runJob queues by default like native 20x', async (t) => {
  const isolated = isolatedBinding(
    fakeEngine(async (emit, [native, id]) => {
      await delay()
      emit(native, id, 'JobEnded', '{}')
      return 0
    })
  )
  const handle = isolated.createInstance({}, {}, () => {})
  await isolated.activate(handle)
  for (let iteration = 0; iteration < 20; iteration++) {
    const first = await isolated.runJob(handle, [{ type: 'text', input: '[]' }])
    const second = await isolated.runJob(handle, [{ type: 'text', input: '[]' }])
    t.ok(first.accepted && second.accepted, `both admitted ${iteration + 1}`)
    while (isolated.activeJobs(handle) !== 0) await delay()
  }
  await t.exception(
    (async () => {
      await isolated.runJob(handle, [{ type: 'text', input: '[]' }])
      await isolated.runJob(handle, [{ type: 'text', input: '[]' }], true)
    })(),
    /already set or being processed/
  )
  while (isolated.activeJobs(handle) !== 0) await delay()
  await isolated.destroyInstance(handle)
})

test('a cancel that lands before submit survives an engine cancel that suspends 20x', async (t) => {
  const isolated = isolatedBinding((options) => {
    const engine = cooperativeEngine(options)
    const ccall = engine.ccall
    engine.ccall = function (name, returnType, types, args) {
      if (name !== 'qvac_web_cancel_job') return ccall.call(this, name, returnType, types, args)
      return delay().then(() => ccall.call(this, name, returnType, types, args))
    }
    return engine
  })
  for (let iteration = 0; iteration < 20; iteration++) {
    const handle = isolated.createInstance({}, { config: { parallel: 2 } }, () => {})
    await isolated.activate(handle)
    const admission = isolated.runJob(handle, [{ type: 'text', input: '[]' }])
    const id = [...handle.jobs.keys()].at(-1)
    const cancelled = isolated.cancelJob(handle, id)
    t.ok((await admission).accepted, `admitted ${iteration + 1}`)
    await cancelled
    t.is(handle.failure, null, `engine kept ${iteration + 1}`)
    await isolated.destroyInstance(handle)
  }
})

test('cooperative cancel survives an engine cancel that suspends 20x', async (t) => {
  const isolated = isolatedBinding((options) => {
    const engine = cooperativeEngine(options)
    const ccall = engine.ccall
    engine.ccall = function (name, returnType, types, args) {
      if (name === 'qvac_web_step')
        return delay().then(() => ccall.call(this, name, returnType, types, args))
      if (name !== 'qvac_web_cancel_job') return ccall.call(this, name, returnType, types, args)
      return delay().then(() => ccall.call(this, name, returnType, types, args))
    }
    return engine
  })
  for (let iteration = 0; iteration < 20; iteration++) {
    const handle = isolated.createInstance({}, { config: { parallel: 2 } }, () => {})
    await isolated.activate(handle)
    const admission = await isolated.runJob(handle, [{ type: 'text', input: '[]' }])
    await isolated.cancelJob(handle, admission.id)
    t.is(handle.failure, null, `engine kept ${iteration + 1}`)
    const next = await isolated.runJob(handle, [{ type: 'text', input: '[]' }])
    t.ok(next.accepted, `next run admitted ${iteration + 1}`)
    while (isolated.activeJobs(handle) !== 0) await delay()
    await isolated.destroyInstance(handle)
  }
})

test('a cancelled admission stops counting as busy before the engine reaches it 20x', async (t) => {
  let gate = null
  const isolated = isolatedBinding((options) => {
    const engine = cooperativeEngine(options)
    const ccall = engine.ccall
    engine.ccall = function (name, returnType, types, args) {
      if (name === 'qvac_web_step' && gate) {
        return gate.promise.then(() => ccall.call(this, name, returnType, types, args))
      }
      if (name === 'qvac_web_run') {
        options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
        return 0
      }
      return ccall.call(this, name, returnType, types, args)
    }
    return engine
  })
  const cooperative = isolated.createInstance({}, { config: { parallel: 2 } }, () => {})
  const queued = isolated.createInstance({}, {}, () => {})
  const other = isolated.createInstance({}, {}, () => {})
  await isolated.activate(cooperative)
  await isolated.activate(queued)
  await isolated.activate(other)
  for (let iteration = 0; iteration < 20; iteration++) {
    let open
    gate = { promise: new Promise((resolve) => (open = resolve)) }
    await isolated.runJob(cooperative, [{ type: 'text', input: '[]' }])
    // The cooperative step is now suspended, holding the engine queue.
    await delay()
    const waiting = isolated.runJob(queued, [{ type: 'text', input: '[]' }], false)
    await isolated.cancel(queued)
    const next = isolated.runJob(other, [{ type: 'text', input: '[]' }], true)
    gate = null
    open()
    await t.exception.all(() => waiting, /Job cancelled/, `cancelled ${iteration + 1}`)
    t.ok((await next).accepted, `other model not busy ${iteration + 1}`)
    while (isolated.activeJobs(other) !== 0 || isolated.activeJobs(cooperative) !== 0) {
      await delay()
    }
  }
  await isolated.destroyInstance(cooperative)
  await isolated.destroyInstance(queued)
  await isolated.destroyInstance(other)
})

test('a run or cache discard made right after activate() waits for the model 20x', async (t) => {
  const calls = []
  const isolated = isolatedBinding((options) => {
    const engine = cooperativeEngine(options)
    const ccall = engine.ccall
    engine.ccall = function (name, returnType, types, args) {
      if (name === 'qvac_web_create' || name === 'qvac_web_activate') calls.push(name)
      if (name === 'qvac_web_activate') {
        return delay().then(() => ccall.call(this, name, returnType, types, args))
      }
      if (name === 'qvac_web_run') {
        calls.push(name)
        options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
        return 0
      }
      if (name === 'qvac_web_submit' || name === 'qvac_web_discard_cache') calls.push(name)
      return ccall.call(this, name, returnType, types, args)
    }
    return engine
  })
  for (let iteration = 0; iteration < 20; iteration++) {
    for (const parallel of [1, 2]) {
      calls.length = 0
      const handle = isolated.createInstance({}, { config: { parallel } }, () => {})
      const activated = isolated.activate(handle)
      const admission = isolated.runJob(handle, [{ type: 'text', input: '[]' }], false)
      const discarded = parallel === 1 ? isolated.discardCache(handle, '/cache/state.bin') : null
      await activated
      t.ok((await admission).accepted, `parallel ${parallel} run admitted ${iteration + 1}`)
      await discarded
      while (isolated.activeJobs(handle) !== 0) await delay()
      const run = parallel === 1 ? 'qvac_web_run' : 'qvac_web_submit'
      t.alike(
        calls.slice(0, parallel === 1 ? 4 : 3),
        parallel === 1
          ? ['qvac_web_create', 'qvac_web_activate', run, 'qvac_web_discard_cache']
          : ['qvac_web_create', 'qvac_web_activate', run],
        `parallel ${parallel} order ${iteration + 1}`
      )
      await isolated.destroyInstance(handle)
    }
  }
})

test('a prompt submitted while another decodes keeps its first token 20x', async (t) => {
  let nextHandle = 1
  const jobs = new Map()
  const isolated = isolatedBinding((options) => ({
    FS: { mkdirTree() {} },
    ccall(name, _returnType, _types, args) {
      if (name === 'qvac_web_create') return nextHandle++
      if (name === 'qvac_web_submit') {
        const tokens = JSON.parse(args[3])[0].input.includes('second')
          ? ['B1', 'B2', 'B3']
          : ['A1', 'A2', 'A3', 'A4', 'A5', 'A6']
        jobs.set(args[1], tokens)
        // The engine suspends during admission, so the pump's next step is
        // queued behind it and runs as soon as the submission settles.
        return new Promise((resolve) => setTimeout(() => resolve(0), 5))
      }
      if (name === 'qvac_web_step') {
        for (const [id, tokens] of [...jobs]) {
          options.qvacEmit(args[0], id, 'Output', tokens.shift())
          if (tokens.length === 0) {
            options.qvacEmit(args[0], id, 'JobEnded', '{}')
            jobs.delete(id)
          }
        }
        return jobs.size
      }
      if (name === 'qvac_web_active_slots') return jobs.size
      if (name === 'qvac_web_result') return '{}'
      return 0
    }
  }))

  for (let iteration = 0; iteration < 20; iteration++) {
    const model = new LlmLlamacpp({
      files: { model: ['/tmp/test.gguf'] },
      config: { device: 'gpu', ctx_size: '256', parallel: 2 },
      logger: { info() {}, warn() {}, error() {}, debug() {} }
    })
    model.addon = new LlamaInterface(
      isolated,
      { path: '', projectionPath: '', config: { parallel: 2 } },
      model._addonOutputCallback.bind(model)
    )
    await model.addon.activate()
    const first = await model.run([{ role: 'user', content: 'first' }])
    const second = await model.run([{ role: 'user', content: 'second' }])
    await first.await()
    await second.await()
    t.alike(first.output, ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'], `first prompt ${iteration + 1}`)
    t.alike(
      second.output,
      ['B1', 'B2', 'B3'],
      `second prompt keeps its first token ${iteration + 1}`
    )
    await model.unload()
  }
})

test('browser Logprobs events reach the response before the token text', async (t) => {
  const logprobs = {
    type: 'token_logprobs',
    id: 7,
    text: 'a',
    logprob: -0.1,
    topLogprobs: [{ id: 7, text: 'a', logprob: -0.1 }]
  }
  const isolated = isolatedBinding(
    fakeEngine((emit, [native, id]) => {
      emit(native, id, 'Logprobs', JSON.stringify(logprobs))
      emit(native, id, 'Output', 'a')
      emit(native, id, 'JobEnded', '{}')
      return 0
    })
  )
  const model = await publicModel(isolated)
  const seen = []
  const response = await model.run([{ role: 'user', content: 'hi' }], {
    generationParams: { top_logprobs: 1 }
  })
  response.on('logprobs', (entry) => seen.push(['logprobs', entry]))
  response.onUpdate((text) => seen.push(['output', text]))
  await response.await()

  t.alike(seen, [
    ['logprobs', logprobs],
    ['output', 'a']
  ])
  t.alike(response.logprobs, [logprobs])
  await model.unload()
})
