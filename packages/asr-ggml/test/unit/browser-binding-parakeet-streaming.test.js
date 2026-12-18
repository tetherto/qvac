'use strict'

// Parakeet live streaming in binding.browser.js over a fake engine, driven
// through ASRGgml and ParakeetInterface as the browser build is. The
// WebAssembly build itself is checked in Chrome (docs/browser.md).
const test = require('brittle')
const binding = require('../../binding.browser.js')
const { MOUNTED_FILES_KEY } = require('../../browser/model-files.js')
const { MODEL_PATH, createParakeetModel } = require('../mocks/createModel.js')
const { wait } = require('../mocks/utils.js')
const { FakeFile, fakeEngines } = require('../mocks/browserEngine.js')

const WEBGPU_INFO = {
  backendDevice: 'GPU',
  backendId: 5,
  backendName: 'WebGPU',
  backendDescription: 'WebGPU',
  encoderBackend: 'WebGPU',
  encoderOnCoreml: false,
  modelType: 'eou',
  supportsCacheAwareStreaming: false
}
const QUEUED = 30 * 16000

function segment(text) {
  return { text, toAppend: true, start: 0, end: 1, id: 0, isEndOfTurn: false, startsWord: true }
}

// A fake engine whose Parakeet session reports each step's audio, emits one
// segment per step, and ends with JobEnded on the last step. A step checks
// the cancel flag while `hold` is pending, as the engine does between decode
// windows, and ends the session with Job cancelled when it is set.
function streamingEngines({ failStart = false, failStep = false } = {}) {
  const engines = fakeEngines(binding, {
    run: () => Promise.resolve(0),
    backendInfo: WEBGPU_INFO,
    answer: (name, args, engine) => {
      if (name === 'qvac_web_stream_start') {
        engine.steps ??= []
        if (failStart) {
          engine.result = JSON.stringify({
            error: 'chunkMs 400 is not supported',
            code: 'INTERNAL_ERROR'
          })
          return Promise.resolve(-1)
        }
        engine.session = { options: JSON.parse(args[1]), staged: engine.staged.length, total: 0 }
        return Promise.resolve(0)
      }
      if (name === 'qvac_web_stream_step') return step(engine, args)
      if (name === 'qvac_web_stream_cancel') {
        // The real engine refuses to cancel a session it has already ended.
        if (!engine.session) {
          engine.result = JSON.stringify({ error: 'No active streaming session for this instance' })
          return Promise.resolve(-1)
        }
        engine.options.qvacEmit(
          args[0],
          args[1],
          'Error',
          JSON.stringify({ error: 'Job cancelled' })
        )
        engine.session = null
        return Promise.resolve(0)
      }
      return undefined
    }
  })
  return engines

  async function step(engine, [native, jobId, , end]) {
    const session = engine.session
    if (!session) {
      engine.result = JSON.stringify({ error: 'No active streaming session for this instance' })
      return -1
    }
    const staged = engine.staged.splice(session.staged)
    if (staged.some((chunk) => !chunk.floats)) {
      engine.result = JSON.stringify({ error: 'Parakeet audio was staged as bytes' })
      return -1
    }
    engine.fed = (engine.fed ?? []).concat(staged)
    const samples = staged.reduce((sum, bytes) => sum + bytes.byteLength / 4, 0)
    session.total += samples
    engine.maxStep = Math.max(engine.maxStep ?? 0, samples)
    const emit = (event, data) =>
      engine.options.qvacEmit(native, jobId, event, JSON.stringify(data))
    while (engine.hold) {
      if (engine.options.qvacCancelled(native, jobId)) {
        engine.steps.push({ samples, end: end === 1, cancelled: true })
        emit('Error', { error: 'Job cancelled' })
        engine.session = null
        return 0
      }
      await wait(1)
    }
    engine.steps.push({ samples, end: end === 1 })
    if (failStep) {
      emit('Error', { error: 'feed failed' })
      engine.session = null
      return 0
    }
    emit('Output', [segment(` step ${engine.steps.length}`)])
    if (end === 1) {
      emit('JobEnded', {
        totalTime: 0,
        audioDurationMs: (session.total / 16000) * 1000,
        totalSamples: session.total
      })
      engine.session = null
    }
    return 0
  }
}

function model() {
  const files = (globalThis[MOUNTED_FILES_KEY] ??= new Map())
  files.set(MODEL_PATH, new FakeFile('parakeet-eou.gguf', 1))
  return createParakeetModel({ binding, parakeetConfig: { useGPU: true } }).model
}

async function* chunks(count, size, { paceMs = 0, failAt = -1 } = {}) {
  for (let i = 0; i < count; i++) {
    if (i === failAt) throw new Error('microphone lost')
    yield new Float32Array(size).fill(i / count)
    if (paceMs) await wait(paceMs)
  }
}

async function collect(response) {
  const outputs = []
  for await (const output of response.iterate()) outputs.push(output)
  return outputs
}

test('runStreaming delivers every sample once, in order, and ends with the stats', async (t) => {
  const engines = streamingEngines()
  const asr = model()
  await asr.load()
  const response = await asr.runStreaming(chunks(10, 1600, { paceMs: 2 }), { chunkMs: 160 })
  const outputs = await collect(response)
  const [engine] = engines
  t.ok(outputs.length > 0 && outputs.every((o) => Array.isArray(o)), 'segments arrive as arrays')
  t.is(
    engine.steps.reduce((sum, s) => sum + s.samples, 0),
    16000,
    'every sample reaches the engine'
  )
  t.ok(engine.steps.at(-1).end, 'the last step ends the session')
  t.is(response.stats.totalSamples, 16000)
  t.is(engine.session, null)
  t.is(engine.calls.filter(([name]) => name === 'qvac_web_stream_start').length, 1)
  t.is(JSON.parse(engine.calls.find(([name]) => name === 'qvac_web_stream_start')[2]).chunkMs, 160)
  await asr.destroy()
})

test('a fast source is held to the queued bound and loses nothing', async (t) => {
  const engines = streamingEngines()
  const asr = model()
  await asr.load()
  const [engine] = engines
  // Slow steps: the source would otherwise run ahead without limit.
  engine.hold = null
  const slow = engine.ccall
  engine.ccall = (name, ...rest) => {
    const result = slow(name, ...rest)
    return name === 'qvac_web_stream_step' ? wait(5).then(() => result) : result
  }
  let maxQueued = 0
  let maxWaiting = 0
  const source = (async function* () {
    for await (const chunk of chunks(120, 16000)) {
      const job = asr._driver?.addon?._handle?.job
      maxQueued = Math.max(maxQueued, job?.pendingSamples ?? 0)
      maxWaiting = Math.max(maxWaiting, job?.unread?.length ?? 0)
      yield chunk
    }
  })()
  const response = await asr.runStreaming(source)
  await collect(response)
  t.is(
    engine.steps.reduce((sum, s) => sum + s.samples, 0),
    120 * 16000,
    'nothing dropped'
  )
  t.ok(maxQueued <= QUEUED, `queued ${maxQueued} stays within the bound`)
  t.is(maxWaiting, 0, 'the source is not pulled while an append waits')
  t.ok(engine.maxStep <= QUEUED, 'no step hands the engine more than the bound')
  t.is(response.stats.totalSamples, 120 * 16000)
  await asr.destroy()
})

// Samples the session holds in JavaScript: the count it queues, and the bytes
// its copies own (a view would keep its whole buffer alive).
function queued(job) {
  const owned = new Set((job?.pending ?? []).map((chunk) => chunk.buffer))
  let bytes = 0
  for (const buffer of owned) bytes += buffer.byteLength
  return { samples: job?.pendingSamples ?? 0, bytes }
}

test('one oversized chunk is copied in bounded pieces and loses nothing', async (t) => {
  const engines = streamingEngines()
  const asr = model()
  await asr.load()
  const [engine] = engines
  engine.hold = null
  const handle = asr._driver.addon._handle
  let peak = { samples: 0, bytes: 0 }
  const measure = () => {
    const now = queued(handle.job)
    peak = { samples: Math.max(peak.samples, now.samples), bytes: Math.max(peak.bytes, now.bytes) }
  }
  const slow = engine.ccall
  engine.ccall = (name, ...rest) => {
    const result = slow(name, ...rest)
    return name === 'qvac_web_stream_step' ? wait(5).then(() => result) : result
  }
  const sampler = setInterval(measure, 1)
  const audio = new Float32Array(120 * 16000).map((_, i) => i)
  const response = await asr.runStreaming(
    (async function* () {
      yield audio
    })()
  )
  await collect(response)
  clearInterval(sampler)
  t.ok(peak.samples <= QUEUED, `queued ${peak.samples} samples stays within the bound`)
  t.ok(peak.bytes <= QUEUED * 4, `owned ${peak.bytes} bytes stays within the bound`)
  t.ok(engine.maxStep <= QUEUED, 'no step hands the engine more than the bound')
  const fed = Float32Array.from(engine.fed.flatMap((bytes) => [...new Float32Array(bytes.buffer)]))
  t.is(fed.length, audio.length, 'every sample fed')
  t.ok(
    fed.every((value, i) => value === audio[i]),
    'in order'
  )
  t.is(response.stats.totalSamples, 120 * 16000)
  await asr.destroy()
})

test('ending while an oversized append waits still feeds all of it', async (t) => {
  const engines = streamingEngines()
  const asr = model()
  await asr.load()
  const handle = asr._driver.addon._handle
  await binding.startStreaming(handle, {})
  const [engine] = engines
  engine.hold = new Promise(() => {})
  const waiting = binding.appendStreamingAudio(handle, {
    type: 'audio',
    input: new Float32Array(4 * QUEUED + 5)
  })
  t.ok(typeof waiting?.then === 'function', 'the rest waits for the engine')
  t.is(queued(handle.job).samples, QUEUED, 'only the bound is copied')
  t.is(binding.endStreaming(handle).totalSamples, 4 * QUEUED + 5)
  const job = handle.job
  engine.hold = null
  t.is(await waiting, true)
  await job.done
  t.is(
    engine.steps.reduce((sum, step) => sum + step.samples, 0),
    4 * QUEUED + 5,
    'every sample fed'
  )
  t.ok(engine.steps.at(-1).end, 'then the session ended')
  t.is(engine.steps.filter((step) => step.end).length, 1, 'once')
  t.ok(engine.maxStep <= QUEUED)
  await asr.destroy()
})

test('a cancel while an oversized append waits releases it and the model streams again', async (t) => {
  const engines = streamingEngines()
  const asr = model()
  await asr.load()
  const handle = asr._driver.addon._handle
  const [engine] = engines
  engine.hold = new Promise(() => {})
  const response = await asr.runStreaming(
    (async function* () {
      yield new Float32Array(4 * QUEUED)
    })()
  )
  const outputs = collect(response).catch(() => {})
  await wait(5)
  const job = handle.job
  t.is(job.unread.length, 1, 'the rest of the chunk waits')
  await asr.cancel()
  await job.done
  t.is(job.unread.length, 0, 'the uncopied rest is dropped')
  await outputs
  t.ok(
    engine.steps.reduce((sum, step) => sum + step.samples, 0) <= QUEUED,
    'at most the copied piece reached the engine'
  )
  t.is(engine.steps.filter((step) => step.end).length, 0)
  engine.hold = null
  const next = await asr.runStreaming(chunks(2, 160))
  await collect(next)
  t.is(next.stats.totalSamples, 320, 'the model streams again')
  await asr.destroy()
})

test('an append beyond the bound waits for the engine and resolves true', async (t) => {
  const engines = streamingEngines()
  const asr = model()
  await asr.load()
  const handle = asr._driver.addon._handle
  await binding.startStreaming(handle, {})
  const [engine] = engines
  engine.hold = new Promise(() => {})
  const first = binding.appendStreamingAudio(handle, {
    type: 'audio',
    input: new Float32Array(QUEUED)
  })
  t.is(first, true, 'within the bound: accepted at once')
  const second = binding.appendStreamingAudio(handle, {
    type: 'audio',
    input: new Float32Array(16)
  })
  t.ok(typeof second?.then === 'function', 'beyond the bound: a promise')
  let settled = false
  second.then(() => (settled = true))
  await wait(20)
  t.absent(settled, 'waits while the engine holds the step')
  engine.hold = null
  t.is(await second, true)
  binding.endStreaming(handle)
  await handle.job?.done
  await asr.destroy()
})

test('a session the engine refuses rejects runStreaming, and the next one starts', async (t) => {
  const engines = streamingEngines({ failStart: true })
  const asr = model()
  await asr.load()
  const handle = asr._driver.addon._handle
  const outputCb = handle.outputCb
  const events = []
  handle.outputCb = (owner, event, data, error) => {
    events.push(event)
    outputCb(owner, event, data, error)
  }
  const error = await asr.runStreaming(chunks(2, 160)).catch((e) => e)
  t.ok(/chunkMs 400 is not supported/.test(error?.message), error?.message)
  await wait(5)
  t.alike(events, [], 'reported by the rejected start only, as natively')
  const [engine] = engines
  t.is(engine.calls.filter(([name]) => name === 'qvac_web_stream_step').length, 0, 'no audio sent')
  engine.ccall = (
    (ccall) =>
    (name, ...rest) => {
      if (name === 'qvac_web_stream_start') {
        engine.session = { options: JSON.parse(rest[2][1]), staged: engine.staged.length, total: 0 }
        engine.calls.push([name, ...rest[2]])
        engine.result = JSON.stringify({ sliceSamples: 16000 })
        return Promise.resolve(0)
      }
      return ccall(name, ...rest)
    }
  )(engine.ccall)
  const response = await asr.runStreaming(chunks(2, 160))
  await collect(response)
  t.is(response.stats.totalSamples, 320, 'the next session runs')
  await asr.destroy()
})

// As natively: cancel() removes the session, so the source's next append
// finds none and the driver ends the response with the stats so far. Unlike
// native, whose cancel() waits forever for a terminal event the session never
// queues, cancel() resolves once the engine has ended the session.
test('cancel during a step fails the session with Job cancelled, 20 times', async (t) => {
  const engines = streamingEngines()
  const asr = model()
  await asr.load()
  const [engine] = engines
  const handle = asr._driver.addon._handle
  const outputCb = handle.outputCb
  let terminals = 0
  handle.outputCb = (owner, event, data, error) => {
    if (event === 'Error' || event === 'JobEnded') terminals++
    outputCb(owner, event, data, error)
  }
  for (let round = 0; round < 20; round++) {
    terminals = 0
    engine.hold = new Promise(() => {})
    const response = await asr.runStreaming(chunks(50, 1600, { paceMs: 1 }))
    const settled = response.await().then(
      () => 'resolved',
      (error) => error.message
    )
    await wait(10)
    await asr.cancel()
    t.ok(engine.steps.at(-1).cancelled, 'the step saw the cancel')
    t.is(terminals, 1, 'the engine ended the session once')
    t.is(
      await settled,
      'Job cancelled',
      'appends that fail during the cancel do not end it another way'
    )
    engine.hold = null
    const next = await asr.runStreaming(chunks(2, 160))
    await collect(next)
    t.is(next.stats.totalSamples, 320)
  }
  await asr.destroy()
})

test('cancel during the final flush ends the session as Job cancelled', async (t) => {
  const engines = streamingEngines()
  const asr = model()
  await asr.load()
  const [engine] = engines
  const handle = asr._driver.addon._handle
  const events = []
  const outputCb = handle.outputCb
  handle.outputCb = (owner, event, data, error) => {
    events.push(event)
    outputCb(owner, event, data, error)
  }
  const response = await asr.runStreaming(chunks(3, 160))
  engine.hold = new Promise(() => {})
  await wait(20)
  await asr.cancel()
  await t.exception(() => response.await(), /cancel/i)
  t.is(events.filter((e) => e === 'Error' || e === 'JobEnded').length, 1, 'one terminal event')
  engine.hold = null
  await asr.destroy()
})

test('a failing source rejects with its own error and the next session starts', async (t) => {
  streamingEngines()
  const asr = model()
  await asr.load()
  const response = await asr.runStreaming(chunks(10, 160, { failAt: 4 }))
  await t.exception(() => response.await(), /microphone lost/)
  const next = await asr.runStreaming(chunks(2, 160))
  await collect(next)
  t.is(next.stats.totalSamples, 320)
  await asr.destroy()
})

test('a failed step ends the session once with its error and frees waiting appends', async (t) => {
  streamingEngines({ failStep: true })
  const asr = model()
  await asr.load()
  const handle = asr._driver.addon._handle
  const events = []
  handle.outputCb = (_owner, event) => events.push(event)
  await binding.startStreaming(handle, {})
  t.is(
    binding.appendStreamingAudio(handle, { type: 'audio', input: new Float32Array(QUEUED) }),
    true
  )
  const waiting = binding.appendStreamingAudio(handle, {
    type: 'audio',
    input: new Float32Array(16)
  })
  t.is(await waiting, true, 'released when the session ends')
  await wait(10)
  t.alike(events, ['Error'])
  t.absent(handle.job, 'the session is gone')
  t.exception(
    () => binding.appendStreamingAudio(handle, { type: 'audio', input: new Float32Array(16) }),
    /No active streaming session/
  )
  await asr.destroy()
})

test('append and end follow the Bare binding', async (t) => {
  streamingEngines()
  const asr = model()
  await asr.load()
  const handle = asr._driver.addon._handle
  const append = (input) => binding.appendStreamingAudio(handle, { type: 'audio', input })
  t.is(append(new Float32Array(0)), false, 'an empty chunk without a session is false')
  t.exception(() => append(new Float32Array(4)), /No active streaming session/)
  t.alike(binding.endStreaming(handle), { cleaned: false, audioDurationMs: 0, totalSamples: 0 })
  await binding.startStreaming(handle, {})
  t.exception.all(() => append(new Uint8Array(4)), /Float32Array/)
  t.exception(() => binding.startStreaming(handle, {}), /already active/)
  const view = new Float32Array([9, 1, 2, 9]).subarray(1, 3)
  t.is(append(view), true)
  view[0] = 7
  const events = []
  handle.outputCb = (_owner, event, data) => events.push([event, data])
  t.alike(binding.endStreaming(handle), { cleaned: true, audioDurationMs: 0.125, totalSamples: 2 })
  await handle.job?.done
  await wait(5)
  t.is(events.at(-1)[0], 'JobEnded')
  t.is(events.at(-1)[1].totalSamples, 2, 'the copy taken at append time')
  await asr.destroy()
})

test('session options reach the engine as the Bare binding reads them', async (t) => {
  const engines = streamingEngines()
  const asr = model()
  await asr.load()
  const handle = asr._driver.addon._handle
  await binding.startStreaming(handle, {
    chunkMs: 560,
    energyVadThresholdDb: -Infinity,
    diarizationThreshold: NaN,
    historyMs: undefined,
    language: 'a\ud800'
  })
  const options = engines[0].session.options
  t.is(options.chunkMs, 560)
  t.alike(options.energyVadThresholdDb, { $number: '-Infinity' })
  t.alike(options.diarizationThreshold, { $number: 'NaN' })
  t.alike(options.historyMs, { $undefined: true })
  t.is(options.language, 'a\ufffd', 'a lone surrogate becomes U+FFFD')
  t.is(options.jobId, handle.job.id)
  binding.endStreaming(handle)
  await handle.job?.done
  await asr.destroy()
})

test('an engine that dies mid-session ends it once, and a reload starts again', async (t) => {
  const engines = streamingEngines()
  const asr = model()
  await asr.load()
  const [engine] = engines
  const handle = asr._driver.addon._handle
  const events = []
  const outputCb = handle.outputCb
  handle.outputCb = (owner, event, data, error) => {
    events.push(event)
    outputCb(owner, event, data, error)
  }
  const ccall = engine.ccall
  engine.ccall = (name, ...rest) => {
    if (name === 'qvac_web_stream_step') {
      return Promise.reject(new WebAssembly.RuntimeError('unreachable'))
    }
    return ccall(name, ...rest)
  }
  const response = await asr.runStreaming(chunks(3, 160))
  await t.exception(() => response.await(), /unreachable|terminated/)
  t.is(events.filter((e) => e === 'Error' || e === 'JobEnded').length, 1, 'one terminal event')
  await asr.unload()
  await asr.load()
  t.is(engines.length, 2, 'a fresh engine')
  const next = await asr.runStreaming(chunks(2, 160))
  await collect(next)
  t.is(next.stats.totalSamples, 320)
  await asr.destroy()
})

test('a session that ends while an append waits releases the append', async (t) => {
  streamingEngines()
  const asr = model()
  await asr.load()
  const handle = asr._driver.addon._handle
  const started = binding.startStreaming(handle, {})
  t.is(
    binding.appendStreamingAudio(handle, { type: 'audio', input: new Float32Array(QUEUED) }),
    true
  )
  const waiting = binding.appendStreamingAudio(handle, {
    type: 'audio',
    input: new Float32Array(16)
  })
  // Cancelled before the engine ran any of its queued work.
  await binding.cancel(handle)
  t.is(await waiting, true)
  t.is(await started, true, 'the start settles too; the terminal event says why')
  await asr.destroy()
})

test('the final flush feeds a backlog larger than one step before ending', async (t) => {
  const engines = streamingEngines()
  const asr = model()
  await asr.load()
  const handle = asr._driver.addon._handle
  await binding.startStreaming(handle, {})
  const [engine] = engines
  engine.hold = new Promise(() => {})
  const append = () =>
    binding.appendStreamingAudio(handle, { type: 'audio', input: new Float32Array(QUEUED) })
  append()
  const waiting = append()
  t.ok(typeof waiting?.then === 'function')
  t.alike(binding.endStreaming(handle), {
    cleaned: true,
    audioDurationMs: 60000,
    totalSamples: 2 * QUEUED
  })
  engine.hold = null
  await handle.job?.done
  t.is(
    engine.steps.reduce((sum, step) => sum + step.samples, 0),
    2 * QUEUED,
    'every sample fed'
  )
  t.ok(engine.steps.at(-1).end, 'then the session ended')
  t.ok(engine.maxStep <= QUEUED)
  await asr.destroy()
})

test('a feed that fails while the source is idle ends the session at once', async (t) => {
  streamingEngines({ failStep: true })
  const asr = model()
  await asr.load()
  const handle = asr._driver.addon._handle
  const events = []
  handle.outputCb = (_owner, event, _data, error) => events.push([event, error])
  await binding.startStreaming(handle, {})
  // One append the failing step takes whole; nothing more is sent.
  t.is(binding.appendStreamingAudio(handle, { type: 'audio', input: new Float32Array(160) }), true)
  await wait(50)
  t.alike(events, [['Error', 'feed failed']], 'delivered without another append')
  t.absent(handle.job, 'the session is gone')
  await asr.destroy()
})

// A refused start delivers no terminal event, so a cancel() or end made while
// the engine was starting the session must not wait for one.
test('cancel and end during a start the engine refuses settle', async (t) => {
  const engines = streamingEngines({ failStart: true })
  const asr = model()
  await asr.load()
  const [engine] = engines
  const ccall = engine.ccall
  engine.ccall = (name, ...rest) =>
    name === 'qvac_web_stream_start'
      ? wait(30).then(() => ccall(name, ...rest))
      : ccall(name, ...rest)
  const addon = asr._driver.addon
  for (const stop of [() => asr.cancel(), () => addon.endStreaming()]) {
    const started = addon.startStreaming({}).catch((error) => error)
    await wait(5)
    const settled = await Promise.race([stop().then(() => 'settled'), wait(500).then(() => 'hung')])
    t.is(settled, 'settled')
    t.ok(/chunkMs 400 is not supported/.test((await started)?.message))
  }
  await asr.destroy()
})

test('an engine that dies while a session starts rejects runStreaming, and a reload streams again', async (t) => {
  const engines = streamingEngines()
  const asr = model()
  await asr.load()
  const [engine] = engines
  const ccall = engine.ccall
  engine.ccall = (name, ...rest) => {
    if (name === 'qvac_web_stream_start') {
      engine.ccall = ccall
      return Promise.reject(new WebAssembly.RuntimeError('unreachable'))
    }
    return ccall(name, ...rest)
  }
  let read = 0
  async function* counted() {
    for await (const chunk of chunks(3, 160)) {
      read++
      yield chunk
    }
  }
  await t.exception(
    () => asr.runStreaming(counted()),
    /unreachable|terminated/,
    'the start rejects, as a refused start does'
  )
  t.is(read, 0, 'no audio is read from the source')
  await asr.unload()
  await asr.load()
  t.is(engines.length, 2, 'a fresh engine')
  const next = await asr.runStreaming(chunks(2, 160))
  await collect(next)
  t.is(next.stats.totalSamples, 320)
  await asr.destroy()
})

test('a cancel while a session starts settles, and the model streams again', async (t) => {
  const engines = streamingEngines()
  const asr = model()
  await asr.load()
  const [engine] = engines
  const ccall = engine.ccall
  let releaseStart
  engine.ccall = (name, ...rest) => {
    if (name === 'qvac_web_stream_start') {
      engine.ccall = ccall
      return new Promise((resolve) => {
        releaseStart = () => resolve(ccall(name, ...rest))
      })
    }
    return ccall(name, ...rest)
  }
  const starting = asr.runStreaming(chunks(3, 160)).then(
    (response) =>
      response.await().then(
        () => 'resolved',
        (error) => error.message
      ),
    (error) => error.message
  )
  await wait(10)
  const cancelled = asr.cancel()
  releaseStart()
  await cancelled
  t.is(await starting, 'Job cancelled')
  const next = await asr.runStreaming(chunks(2, 160))
  await collect(next)
  t.is(next.stats.totalSamples, 320)
  await asr.destroy()
})

test('a source that ends or fails while the cancel is in flight still ends as Job cancelled, once, and the next stream runs', async (t) => {
  const engines = streamingEngines()
  const asr = model()
  await asr.load()
  const [engine] = engines
  const handle = asr._driver.addon._handle
  const outputCb = handle.outputCb
  let terminals = 0
  handle.outputCb = (owner, event, data, error) => {
    if (event === 'Error' || event === 'JobEnded') terminals++
    outputCb(owner, event, data, error)
  }
  for (const next of ['ends', 'throws']) {
    for (let round = 0; round < 5; round++) {
      terminals = 0
      let releaseStep
      engine.hold = new Promise((resolve) => (releaseStep = resolve))
      let releaseSource
      const gate = new Promise((resolve) => (releaseSource = resolve))
      async function* source() {
        yield new Float32Array(1600)
        await gate
        if (next === 'throws') throw new Error('microphone lost')
      }
      const response = await asr.runStreaming(source())
      const settled = response.await().then(
        () => 'resolved',
        (error) => error.message
      )
      await wait(10)
      const cancelled = asr.cancel()
      releaseSource()
      await wait(10)
      releaseStep()
      engine.hold = null
      await cancelled
      t.is(await settled, 'Job cancelled', `${next}: Job cancelled`)
      t.is(terminals, 1, `${next}: one terminal event`)
      const again = await asr.runStreaming(chunks(2, 160))
      await collect(again)
      t.is(again.stats.totalSamples, 320, `${next}: the next stream runs`)
    }
  }
  await asr.destroy()
})

test('a live Parakeet step does not keep its audio in JavaScript while the engine runs it', (t) => {
  const { spawnSync } = require('bare-subprocess')
  const path = require('bare-path')
  const probe = path.join(__dirname, '..', 'mocks', 'audio-retention-probe.js')
  const result = spawnSync(Bare.argv[0], ['--expose-gc', probe, 'parakeet-stream'], {
    timeout: 30000
  })
  const output = result.stdout.toString().trim().split('\n').at(-1)
  t.alike(JSON.parse(output), {
    mode: 'parakeet-stream',
    event: 'JobEnded',
    alive: false,
    inputAlive: null
  })
})
