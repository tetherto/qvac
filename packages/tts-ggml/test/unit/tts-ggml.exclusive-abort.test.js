'use strict'

// exclusiveRun serializes every synthesis entry point until the response has
// settled and the native side is idle, and an AbortSignal cancels plain and
// streaming requests alike.

const test = require('brittle')
const TTSGgml = require('../../index.js')
const { TTSInterface } = require('../../tts.js')
const MockedBinding = require('../mock/MockedBinding.js')
const process = require('bare-process')

global.process = process

const tick = () => new Promise((resolve) => setTimeout(resolve, 1))
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const settle = (response) =>
  response.await().then(
    () => 'ok',
    (error) => error.message
  )

// A structural signal: Bare has no global AbortController.
function abortable(reason = new Error('Caller aborted')) {
  const listeners = new Set()
  const signal = {
    aborted: false,
    reason,
    addEventListener: (_, listener) => listeners.add(listener),
    removeEventListener: (_, listener) => listeners.delete(listener)
  }
  return {
    signal,
    listeners,
    abort() {
      signal.aborted = true
      for (const listener of [...listeners]) listener()
    }
  }
}

function supertonic(extra = {}) {
  return new TTSGgml({
    engine: TTSGgml.ENGINE_SUPERTONIC,
    files: { supertonicModel: './models/supertonic.gguf' },
    config: { language: 'en', useGPU: false },
    ...extra
  })
}

// A native slot like addon-cpp's single-job scheduler: one job at a time, a
// cancel that stops it, and terminal callbacks that reach JS on their own
// queue, after the cancel's promise.
function scriptedModel(extra = {}) {
  const model = supertonic(extra)
  const native = { busy: false, dispatched: [], cancels: 0, callback: null, addon: null }
  model._createAddon = (_params, callback) => {
    native.callback = callback
    native.addon = {
      activate: async () => {},
      destroyInstance: async () => {},
      cancel: async () => {
        native.cancels++
        if (!native.busy) return
        native.busy = false
        setTimeout(() => callback(native.addon, 'Error', null, 'Job cancelled'), 5)
      },
      runJob: async (data) => {
        if (native.busy) throw new Error('addon is busy')
        native.busy = true
        native.dispatched.push(data.input)
      }
    }
    return native.addon
  }
  native.finish = () => {
    native.busy = false
    native.callback(native.addon, 'Output', { outputArray: new Int16Array([1, 2]) })
    native.callback(native.addon, 'JobEnded', { totalTime: 0.1, totalSamples: 2 })
  }
  return { model, native }
}

test('exclusiveRun: the reviewer reproduction no longer overlaps two runs', async (t) => {
  const model = supertonic({ exclusiveRun: true })
  model._createAddon = (params, callback) =>
    new TTSInterface(new MockedBinding({ jobDelayMs: 20 }), params, callback)
  await model.load()
  const first = await model.run({ input: 'First request.' })
  const second = await model.run({ input: 'Second request.' })
  t.alike(
    await Promise.all([settle(first), settle(second)]),
    ['ok', 'ok'],
    'neither run was replaced as stale nor found the addon busy'
  )
  await model.destroy()
})

test('exclusiveRun: a run waits until the previous response settles', async (t) => {
  const { model, native } = scriptedModel({ exclusiveRun: true })
  await model.load()
  const first = await model.run({ input: 'First.' })
  const pending = model.run({ input: 'Second.' })
  await tick()
  t.alike(native.dispatched, ['First.'], 'the second run waits for the slot')
  native.finish()
  const second = await pending
  t.alike(native.dispatched, ['First.', 'Second.'])
  native.finish()
  t.alike(await Promise.all([settle(first), settle(second)]), ['ok', 'ok'])
  await model.destroy()
})

// One sentence per chunk.
const SMALL_CHUNKS = 5

test('exclusiveRun: plain and streaming requests share one slot', async (t) => {
  const { model, native } = scriptedModel({ exclusiveRun: true })
  await model.load()
  const requests = [
    model.run({ input: 'Plain.' }),
    model.run({ input: 'One. Two.', streamOutput: true, maxChunkScalars: SMALL_CHUNKS }),
    model.runStream('Three.'),
    model.runStreaming(['Four.'], { accumulateSentences: false }),
    model.warmUp('Warm.')
  ]
  await tick()
  t.alike(native.dispatched, ['Plain.'], 'nothing else starts while the plain run synthesizes')
  // The fake addon throws when a job arrives while it is busy, which would
  // fail that request: one job at a time, six jobs in all.
  for (let finished = 1; finished <= 6; finished++) {
    native.finish()
    await tick()
    t.is(native.dispatched.length, Math.min(finished + 1, 6), `${finished} job(s) finished`)
  }
  const [plain, stream, runStream, runStreaming] = await Promise.all(requests.slice(0, 4))
  await requests[4]
  t.alike(
    await Promise.all([plain, stream, runStream, runStreaming].map(settle)),
    ['ok', 'ok', 'ok', 'ok'],
    'no request was replaced as stale or found the addon busy'
  )
  t.alike(
    native.dispatched,
    ['Plain.', 'One.', 'Two.', 'Three.', 'Four.', 'Warm.'],
    'requests run in call order, and a stream keeps its chunks together'
  )
  await model.destroy()
})

test('exclusiveRun: an aborted run keeps the slot until its native job reported back', async (t) => {
  const { model, native } = scriptedModel({ exclusiveRun: true })
  await model.load()
  const { signal, abort } = abortable()
  const first = await model.run({ input: 'First.', signal })
  const pending = model.run({ input: 'Second.' })
  await tick()
  abort()
  t.is(await settle(first), 'Caller aborted', 'the abort fails the response with its reason')
  t.is(native.cancels, 1, 'the abort cancels the native job')
  t.alike(native.dispatched, ['First.'], 'the next run waits for the cancelled job')
  const second = await pending
  t.alike(native.dispatched, ['First.', 'Second.'])
  native.finish()
  t.is(await settle(second), 'ok', "the cancelled job's late callback did not fail the next run")
  await model.destroy()
})

test('streaming: an already-aborted signal rejects without native dispatch', async (t) => {
  const { model, native } = scriptedModel()
  await model.load()
  const { signal, abort } = abortable()
  abort()
  const responses = [
    await model.run({ input: 'One. Two.', streamOutput: true, signal }),
    await model.runStream('One. Two.', { signal }),
    await model.runStreaming(['One.', 'Two.'], { signal })
  ]
  for (const response of responses) t.is(await settle(response), 'Caller aborted')
  await tick()
  t.alike(native.dispatched, [], 'nothing was synthesized')
  t.is(native.cancels, 0)
  t.is(model._sentenceStream.ctx, null)
  await model.destroy()
})

test('streaming: an abort stops chunk dispatch and cancels the chunk in flight', async (t) => {
  for (const start of [
    (model, signal) =>
      model.run({
        input: 'One. Two. Three.',
        streamOutput: true,
        maxChunkScalars: SMALL_CHUNKS,
        signal
      }),
    (model, signal) =>
      model.runStream('One. Two. Three.', { maxChunkScalars: SMALL_CHUNKS, signal }),
    (model, signal) =>
      model.runStreaming(['One.', 'Two.', 'Three.'], { signal, accumulateSentences: false })
  ]) {
    const { model, native } = scriptedModel()
    await model.load()
    const { signal, listeners, abort } = abortable()
    const response = await start(model, signal)
    const chunks = []
    response.onUpdate((chunk) => chunks.push(chunk.sentenceChunk))
    await tick()
    native.finish()
    await tick()
    t.alike(native.dispatched, ['One.', 'Two.'])
    abort()
    t.is(await settle(response), 'Caller aborted')
    await tick()
    await tick()
    t.is(native.cancels, 1, 'the chunk in flight is cancelled')
    t.alike(native.dispatched, ['One.', 'Two.'], 'no further chunk is dispatched')
    t.alike(chunks, ['One.'], 'only the finished chunk was emitted')
    t.is(model._sentenceStream.ctx, null)
    t.is(listeners.size, 0, 'abort listeners are detached once the response settles')
    await model.destroy()
  }
})

test('without exclusiveRun: an abort does not cancel the stream started right after it', async (t) => {
  const { model, native } = scriptedModel()
  await model.load()
  const { signal, abort } = abortable()
  let release
  const textArrives = new Promise((resolve) => {
    release = resolve
  })
  async function* waitingSource() {
    await textArrives
    yield 'Late.'
  }
  const aborted = await model.runStreaming(waitingSource(), {
    signal,
    accumulateSentences: false
  })
  await tick()
  // The replacement starts in the same turn as the abort, before the
  // aborted request's cancel has run.
  abort()
  const pending = model.runStream('Next.')
  t.is(await settle(aborted), 'Caller aborted')
  const next = await pending
  await tick()
  t.alike(native.dispatched, ['Next.'], 'the replacement dispatched once the abort settled')
  // Long enough for a cancel of the replacement's job to report back.
  await wait(10)
  native.finish()
  t.is(await settle(next), 'ok', "the aborted request's cancel did not reach the replacement")
  t.is(native.cancels, 1)
  release()
  await model.destroy()
})

test('without exclusiveRun: a request started during an abort waits for the cancelled job', async (t) => {
  const { model, native } = scriptedModel()
  await model.load()
  const { signal, abort } = abortable()
  const aborted = await model.runStream('One. Two.', { maxChunkScalars: SMALL_CHUNKS, signal })
  await tick()
  t.alike(native.dispatched, ['One.'])
  abort()
  const pending = model.run({ input: 'Next.' })
  t.is(await settle(aborted), 'Caller aborted')
  await tick()
  t.alike(native.dispatched, ['One.'], 'nothing dispatches before the cancelled job reports back')
  await wait(10)
  const next = await pending
  t.alike(native.dispatched, ['One.', 'Next.'])
  native.finish()
  t.is(await settle(next), 'ok', "the cancelled job's late report did not fail the replacement")
  t.is(native.cancels, 1, 'the abort cancelled only the job in flight')
  await model.destroy()
})

test('without exclusiveRun: a request aborted while an earlier abort settles never starts native work', async (t) => {
  const { model, native } = scriptedModel()
  await model.load()
  const first = abortable()
  const second = abortable(new Error('Second aborted'))
  const aborted = await model.run({ input: 'First.', signal: first.signal })
  t.alike(native.dispatched, ['First.'])
  first.abort()
  // Starts while the first job is still being cancelled, so it waits.
  const pending = model.run({ input: 'Second.', signal: second.signal })
  await tick()
  second.abort()
  t.is(await settle(aborted), 'Caller aborted')
  // Long enough for the first job's cancel to report back and the wait to end.
  await wait(10)
  const waited = await pending
  t.is(await settle(waited), 'Second aborted')
  await tick()
  t.alike(native.dispatched, ['First.'], 'the second request never reached runJob')
  t.is(native.busy, false, 'nothing is left synthesizing without a cancel to stop it')
  const next = await model.run({ input: 'Third.' })
  native.finish()
  t.is(await settle(next), 'ok', 'the addon is free for the next request')
  await model.destroy()
})

test('without exclusiveRun: a stream aborted while an earlier abort settles dispatches no chunk', async (t) => {
  const { model, native } = scriptedModel()
  await model.load()
  const first = abortable()
  const second = abortable(new Error('Second aborted'))
  const aborted = await model.run({ input: 'First.', signal: first.signal })
  first.abort()
  const stream = await model.runStream('One. Two.', {
    maxChunkScalars: SMALL_CHUNKS,
    signal: second.signal
  })
  await tick()
  second.abort()
  t.is(await settle(aborted), 'Caller aborted')
  t.is(await settle(stream), 'Second aborted')
  await wait(10)
  t.alike(native.dispatched, ['First.'], "the stream's first chunk never reached runJob")
  t.is(native.busy, false)
  t.is(model._sentenceStream.ctx, null)
  await model.destroy()
})

test('without exclusiveRun: an already-aborted request leaves the active one running', async (t) => {
  for (const start of [
    (model, signal) => model.run({ input: 'Aborted.', signal }),
    (model, signal) => model.run({ input: 'Aborted.', streamOutput: true, signal }),
    (model, signal) => model.runStream('Aborted.', { signal }),
    (model, signal) => model.runStreaming(['Aborted.'], { signal })
  ]) {
    const { model, native } = scriptedModel()
    await model.load()
    const active = await model.run({ input: 'Active.' })
    const { signal, abort } = abortable()
    abort()
    const rejected = await start(model, signal)
    t.is(await settle(rejected), 'Caller aborted')
    native.finish()
    t.is(await settle(active), 'ok', 'the active request was not replaced as stale')
    t.alike(native.dispatched, ['Active.'], 'the aborted request dispatched nothing')
    t.is(native.cancels, 0, 'the aborted request cancelled nothing')
    await model.destroy()
  }
})

test('streaming: an abort stops the sentence accumulator pulling a live source', async (t) => {
  const { model, native } = scriptedModel()
  await model.load()
  const { signal, abort } = abortable()
  const source = {
    pulls: 0,
    closed: false,
    waiting: [],
    push(value) {
      const next = source.waiting.shift()
      if (next) next({ value, done: false })
    },
    [Symbol.asyncIterator]() {
      return {
        next() {
          source.pulls++
          return new Promise((resolve) => source.waiting.push(resolve))
        },
        return() {
          source.closed = true
          return Promise.resolve({ value: undefined, done: true })
        }
      }
    }
  }
  const response = await model.runStreaming(source, { signal, flushAfterMs: 5 })
  source.push('One.')
  await tick()
  await tick()
  t.alike(native.dispatched, ['One.'], 'accumulation is on for an async iterable')
  native.finish()
  source.push('Two, still')
  await tick()
  abort()
  t.is(await settle(response), 'Caller aborted')
  const pullsAtAbort = source.pulls
  t.ok(source.closed, 'the source is asked to close')
  // A live source keeps producing after the abort; nothing pulls it now.
  source.push(' going.')
  source.push('Three.')
  await wait(20)
  t.is(source.pulls, pullsAtAbort, 'the source is not pulled after the abort')
  t.alike(native.dispatched, ['One.'], 'the buffered fragment is not flushed by the idle timer')
  await model.destroy()
})

test('streaming: an abort closes a source that is waiting for text, without accumulation', async (t) => {
  const { model, native } = scriptedModel()
  await model.load()
  const { signal, abort } = abortable()
  const source = {
    pulls: 0,
    closed: false,
    waiting: [],
    [Symbol.asyncIterator]() {
      return {
        next() {
          source.pulls++
          return new Promise((resolve) => source.waiting.push(resolve))
        },
        return() {
          source.closed = true
          return Promise.resolve({ value: undefined, done: true })
        }
      }
    }
  }
  const response = await model.runStreaming(source, { signal, accumulateSentences: false })
  await tick()
  t.is(source.pulls, 1, 'the stream is waiting on the source')
  abort()
  t.ok(source.closed, 'the abort closes the source while next() is pending')
  t.is(await settle(response), 'Caller aborted')
  // A fragment that arrives after the abort is not synthesized.
  source.waiting.shift()?.({ value: 'Late.', done: false })
  await wait(10)
  t.is(source.pulls, 1, 'the source is not pulled again')
  t.alike(native.dispatched, [], 'nothing was dispatched')
  await model.destroy()
})

test('without exclusiveRun: a request replaced while an earlier abort settles never starts native work', async (t) => {
  const { model, native } = scriptedModel()
  await model.load()
  const first = abortable()
  const aborted = await model.run({ input: 'First.', signal: first.signal })
  first.abort()
  // B and C both start while A's job is still being cancelled; C replaces B.
  const pendingB = model.run({ input: 'Second.', signal: abortable().signal })
  const pendingC = model.run({ input: 'Third.' })
  t.is(await settle(aborted), 'Caller aborted')
  await wait(10)
  const [second, third] = await Promise.all([pendingB, pendingC])
  t.not(await settle(second), 'ok', 'the replaced request fails')
  t.alike(native.dispatched, ['First.', 'Third.'], 'only the current request reached runJob')
  native.finish()
  t.is(await settle(third), 'ok', 'the replacement is not failed with "addon is busy"')
  await model.destroy()
})

test('streaming: a failed chunk closes the text source', async (t) => {
  const { model, native } = scriptedModel()
  await model.load()
  native.addon.runJob = async () => {
    throw new Error('native failure')
  }
  const source = {
    closed: false,
    [Symbol.asyncIterator]() {
      return {
        next: () => Promise.resolve({ value: 'Hello.', done: false }),
        return() {
          source.closed = true
          return Promise.resolve({ value: undefined, done: true })
        }
      }
    }
  }
  const response = await model.runStreaming(source, { accumulateSentences: false })
  t.not(await settle(response), 'ok', 'the stream fails')
  t.ok(source.closed, 'the source is closed when synthesis fails')
  await model.destroy()
})

test('destroy and reload started together leave no live addon on a destroyed instance', async (t) => {
  const { model } = scriptedModel()
  await model.load()
  let created = 0
  let destroyed = 0
  const spawn = model._createAddon
  model._createAddon = (...args) => {
    created++
    const addon = spawn(...args)
    const destroyInstance = addon.destroyInstance
    addon.destroyInstance = async () => {
      destroyed++
      await wait(5)
      return destroyInstance()
    }
    return addon
  }
  const results = await Promise.allSettled([model.reload({}), model.destroy()])
  t.is(results[1].status, 'fulfilled', 'destroy completes')
  t.ok(model.state.destroyed, 'the instance is destroyed')
  t.is(model.addon, null, 'no addon is left loaded')
  t.is(created, destroyed, 'every addon the reload spawned was released')
  t.absent(model.state.weightsLoaded, 'weights are not reported loaded')
  const late = await model.reload({}).then(
    () => 'ok',
    (error) => error.message
  )
  t.ok(/destroyed/.test(late), 'a reload after destroy is refused')
})
