'use strict'

// A request's audio source belongs to that request alone. A source that
// resumes after its request was cancelled, or that throws, must not reach
// the next request: no appended audio, no end-of-input that completes it, no
// error that fails it, and no audio left buffered for it to transcribe.
//
// Each case compares the second request against the same audio transcribed
// by a fresh model, so the expectation does not depend on how a mock reports
// its input.

const test = require('brittle')
const ASRGgml = require('../../index.js')
const ParakeetMockedBinding = require('../mocks/ParakeetMockedBinding.js')
const { ParakeetInterface } = require('../../engines/parakeet/parakeet.js')
const {
  MODEL_PATH,
  getDriver,
  createWhisperModel,
  createParakeetModel,
  pushable
} = require('../mocks/createModel.js')
const { transitionCb, wait } = require('../mocks/utils.js')

const process = require('bare-process')
global.process = process

class MossBinding extends ParakeetMockedBinding {
  createInstance(interfaceType, configurationParams, outputCb, stateCb = null) {
    return super.createInstance(
      interfaceType,
      { ...configurationParams, engineType: 'parakeet' },
      outputCb,
      stateCb
    )
  }
}

function createMossModel({ options = {} } = {}) {
  const binding = new MossBinding()
  const model = new ASRGgml({
    files: { model: MODEL_PATH },
    config: { engine: 'moss-transcribe' },
    ...options
  })
  const driver = getDriver(model)
  driver._createAddon = (configurationParams) =>
    new ParakeetInterface(
      binding,
      configurationParams,
      driver._outputCallback.bind(driver),
      transitionCb
    )
  return { model, binding }
}

const ENGINES = [
  ['parakeet', (opts) => createParakeetModel(opts)],
  ['whisper', (opts) => createWhisperModel(opts)],
  ['moss-transcribe', (opts) => createMossModel(opts)]
]

function samples(count) {
  return new Float32Array(count).fill(0.25)
}

// Every output the request emitted, serialized: the Parakeet mock reports
// the samples it transcribed as text, the Whisper mock as `data`.
async function transcript(response) {
  const outputs = []
  await response.onUpdate((output) => outputs.push(JSON.stringify(output))).await()
  return outputs.join(' ')
}

// The transcript, or the error that failed the request, as a value: the
// assertion then reads a stray failure instead of an unhandled rejection.
function settledTranscript(response) {
  return transcript(response).catch((error) => `failed: ${error.message}`)
}

async function reference(create, audio) {
  const { model } = create()
  await model.load()
  try {
    return await transcript(await model.run(audio))
  } finally {
    await model.destroy()
  }
}

// A source that yields its chunks, then throws.
async function* failingSource(chunks, error) {
  for (const chunk of chunks) yield chunk
  await wait(1)
  throw error
}

for (const [engine, create] of ENGINES) {
  test(`${engine}: a cancelled source that resumes after the next run starts does not reach it`, async (t) => {
    const expected = await reference(create, samples(2))
    const { model } = create()
    await model.load()

    const oldSource = pushable()
    const cancelled = await model.run(oldSource)
    const cancelledSettled = cancelled.await().then(
      () => 'resolved',
      () => 'rejected'
    )
    oldSource.push(samples(3))
    await wait(5)
    await model.cancel()
    t.is(await cancelledSettled, 'rejected', 'the cancelled request fails')

    const fresh = pushable()
    const next = await model.run(fresh)
    const nextText = settledTranscript(next)

    // The old source resumes: more audio, then its end of input.
    oldSource.push(samples(4))
    oldSource.end()
    await wait(20)

    fresh.push(samples(2))
    fresh.end()
    t.is(await nextText, expected, 'the next request transcribes only its own audio')

    await model.destroy()
  })

  test(`${engine}: a run that replaces another does not submit the replaced source's buffered audio`, async (t) => {
    const expected = await reference(create, samples(2))
    const { model } = create({ options: { exclusiveRun: false } })
    await model.load()

    const oldSource = pushable()
    const replaced = await model.run(oldSource)
    const replacedSettled = replaced.await().then(
      () => 'resolved',
      () => 'rejected'
    )
    // The old source buffers a chunk, then pauses without ending.
    oldSource.push(samples(3))
    await wait(5)

    const next = await model.run(samples(2))
    t.is(await replacedSettled, 'rejected', 'the replaced request fails')
    t.is(await settledTranscript(next), expected, 'the new request transcribes only its own audio')

    oldSource.end()
    await model.destroy()
  })

  test(`${engine}: a replaced source that resumes while the replacement starts does not reach it`, async (t) => {
    const expected = await reference(create, samples(2))
    const { model } = create({ options: { exclusiveRun: false } })
    await model.load()

    const oldSource = pushable()
    const replaced = await model.run(oldSource)
    const replacedSettled = replaced.await().then(
      () => 'resolved',
      () => 'rejected'
    )
    oldSource.push(samples(3))
    await wait(5)

    // Every await inside the replacement's run() is a point where the old
    // source can resume: push its next chunk at each one.
    const addon = getDriver(model).addon
    const append = addon.append.bind(addon)
    addon.append = async (data) => {
      if (data?.type === 'audio' && data.input?.byteLength === 0) {
        oldSource.push(samples(4))
        await wait(5)
      }
      return append(data)
    }

    const next = await model.run(samples(2))
    addon.append = append
    t.is(await replacedSettled, 'rejected', 'the replaced request fails')
    t.is(await settledTranscript(next), expected, 'the new request transcribes only its own audio')

    oldSource.end()
    await model.destroy()
  })

  test(`${engine}: a source that throws leaves nothing buffered for the next run`, async (t) => {
    const expected = await reference(create, samples(2))
    const { model } = create()
    await model.load()

    const failed = await model.run(failingSource([samples(3)], new Error('microphone unplugged')))
    await t.exception(
      failed.await(),
      /microphone unplugged/,
      'the failed request reports its source error'
    )

    const next = await model.run(samples(2))
    t.is(await settledTranscript(next), expected, 'the next request transcribes only its own audio')

    await model.destroy()
  })

  test(`${engine}: a source that throws after the next run started does not fail it`, async (t) => {
    const expected = await reference(create, samples(2))
    const { model } = create()
    await model.load()

    const oldSource = pushable()
    const cancelled = await model.run(oldSource)
    const cancelledSettled = cancelled.await().catch(() => {})
    oldSource.push(samples(3))
    await wait(5)
    await model.cancel()
    await cancelledSettled

    const fresh = pushable()
    const next = await model.run(fresh)
    const nextText = settledTranscript(next)

    // The old source's iterator now throws instead of ending.
    oldSource.push({ notAudio: true })
    await wait(20)

    fresh.push(samples(2))
    fresh.end()
    t.is(await nextText, expected, 'the next request is not failed by the old source')

    await model.destroy()
  })
}

// Whisper releases a cancelled session as soon as its response settles, so
// a new session can open while the old source is still running.
test('whisper: a cancelled streaming source does not feed or end the next session', async (t) => {
  const { model, binding } = createWhisperModel({ config: { vadModelPath: MODEL_PATH } })
  await model.load()

  const sessions = []
  const startStreaming = binding.startStreaming.bind(binding)
  binding.startStreaming = (handle, config) => {
    sessions.push({ appends: 0, ended: false })
    return startStreaming(handle, config)
  }
  const appendStreamingAudio = binding.appendStreamingAudio.bind(binding)
  binding.appendStreamingAudio = (handle, data) => {
    sessions[sessions.length - 1].appends++
    return appendStreamingAudio(handle, data)
  }
  const endStreaming = binding.endStreaming.bind(binding)
  binding.endStreaming = (handle) => {
    sessions[sessions.length - 1].ended = true
    return endStreaming(handle)
  }

  const oldSource = pushable()
  const cancelled = await model.runStreaming(oldSource)
  const cancelledSettled = cancelled.await().catch(() => {})
  oldSource.push(samples(3))
  await wait(5)
  await model.cancel()
  await cancelledSettled

  const fresh = pushable()
  const next = await model.runStreaming(fresh)
  const nextSettled = settledTranscript(next)

  oldSource.push(samples(4))
  oldSource.end()
  await wait(20)
  t.is(sessions.length, 2, 'a second session opened')
  t.is(sessions[1].appends, 0, 'the old source appended nothing to the new session')
  t.absent(sessions[1].ended, 'the old source did not end the new session')

  fresh.push(samples(2))
  fresh.end()
  t.absent((await nextSettled).startsWith('failed'), 'the new session completes')
  t.is(sessions[1].appends, 1, 'the new session received only its own audio')

  await model.destroy()
})

test('whisper: a streaming source that throws closes its native session and keeps its error', async (t) => {
  const { model, binding } = createWhisperModel({ config: { vadModelPath: MODEL_PATH } })
  await model.load()

  let starts = 0
  const startStreaming = binding.startStreaming.bind(binding)
  binding.startStreaming = (handle, config) => {
    starts++
    return startStreaming(handle, config)
  }

  const failed = await model.runStreaming(
    failingSource([samples(3)], new Error('microphone unplugged'))
  )
  await t.exception(failed.await(), /microphone unplugged/, 'the request reports its source error')

  const fresh = pushable()
  const next = await model.runStreaming(fresh)
  const nextSettled = settledTranscript(next)
  fresh.push(samples(2))
  fresh.end()
  t.absent((await nextSettled).startsWith('failed'), 'the next session completes')
  t.is(starts, 2, 'a second native session opened')

  await model.destroy()
})
