'use strict'

/**
 * Unit tests for the parakeet duplex streaming API:
 *   - ASRGgml.runStreaming(audioStream, streamingConfig?) with engine "parakeet"
 *   - ParakeetInterface.{startStreaming, appendStreamingAudio,
 *                       endStreaming, cancelStreaming}
 *
 * These tests are mock-binding driven (no native dependency) and
 * exercise the JS plumbing only -- they verify that:
 *
 *   - opening a session, pushing chunks, and closing it round-trips
 *     through to the binding's `startStreaming` /
 *     `appendStreamingAudio` / `endStreaming` calls without
 *     buffering the input the way the batched `run()` path does;
 *   - each pushed chunk surfaces one `Output` event through the
 *     wrapper's `onUpdate(...)` channel (incremental, not batched);
 *   - `appendStreamingAudio` resolves the boolean back-pressure signal
 *     the merged binding returns (false iff zero samples decoded);
 *   - `endStreaming` waits for the binding's queue-delivered terminal
 *     RuntimeStats (surfaced as JobEnded) so every drained Output event
 *     is delivered BEFORE the job is marked finished and the wrapper's
 *     response chain (`response.onUpdate(...).await()`) resolves — the
 *     tail-cut regression was the JS wrapper clearing the active job
 *     before undelivered outputs arrived, dropping them; the synthetic
 *     JobEnded built from the teardown object survives only as a
 *     fallback when no native session existed (`cleaned: false`), and
 *     concurrent `endStreaming()` calls join the in-flight teardown
 *     instead of taking that fallback;
 *   - a concurrent run()/runStreaming() during an open session rejects
 *     with the structured STREAMING_SESSION_ACTIVE error;
 *   - cancellation tears the session down via the existing
 *     `cancel(handle)` route the streaming-aware C++ shim wraps;
 *   - calling `appendStreamingAudio` without an active session
 *     throws via `ParakeetInterface`.
 *
 * For end-to-end coverage against a real GGUF, see
 * test/integration/parakeet-duplex-streaming.test.js.
 */

const test = require('brittle')
const ASRGgml = require('../../index.js')
const MockedBinding = require('../mocks/ParakeetMockedBinding.js')
const { wait } = require('../mocks/utils.js')
const { createParakeetModel, getAddon, getJob, pushable } = require('../mocks/createModel.js')

const process = require('bare-process')
global.process = process

function createMockedModel({ onOutput = () => {}, binding = undefined, parakeetConfig = {} } = {}) {
  const { model } = createParakeetModel({
    binding: binding || new MockedBinding(),
    onOutput,
    parakeetConfig: {
      streaming: true,
      streamingChunkMs: 2000,
      ...parakeetConfig
    }
  })
  return model
}

test('runStreaming before load does not activate a response', async (t) => {
  const model = createMockedModel()
  const unloadedStream = pushable()
  unloadedStream.end()

  await t.exception(
    () => model.runStreaming(unloadedStream),
    /not loaded/,
    'Pre-load streaming rejects before starting a response'
  )
  t.absent(getJob(model).active, 'No response remains active after rejection')

  await model.load()
  const loadedStream = pushable()
  const response = await model.runStreaming(loadedStream)
  loadedStream.end()
  await response.await()

  await model.unload()
})

test('runStreaming surfaces one Output per pushed chunk and one JobEnded on close', async (t) => {
  const events = []
  const model = createMockedModel({
    onOutput: (addon, event, jobId, output, error) => {
      events.push({ event, jobId, output, error })
    }
  })
  await model.load()

  const audioStream = pushable()
  const response = await model.runStreaming(audioStream)

  // Attach `onUpdate` BEFORE pushing chunks: per-chunk Output events
  // fire on the next tick after each `appendStreamingAudio`, so a
  // handler that's attached after the pushes would miss any update
  // that fired before it landed in the response chain.
  const seenSegments = []
  const updateDone = response
    .onUpdate((items) => {
      for (const seg of Array.isArray(items) ? items : [items]) {
        seenSegments.push(seg)
      }
    })
    .await()

  audioStream.push(new Float32Array(1024))
  audioStream.push(new Float32Array(1024))
  audioStream.push(new Float32Array(1024))
  audioStream.end()

  await updateDone
  await wait()

  const outputEvents = events.filter((e) => e.event === 'Output')
  t.is(outputEvents.length, 3, 'Three Output events for three pushed chunks')
  t.is(seenSegments.length, 3, 'onUpdate sees exactly three segments')
  t.is(
    seenSegments[0].text,
    'Mock streaming chunk 0',
    'First segment text comes from chunk index 0'
  )
  t.is(
    seenSegments[1].text,
    'Mock streaming chunk 1',
    'Second segment text comes from chunk index 1'
  )
  t.is(
    seenSegments[2].text,
    'Mock streaming chunk 2',
    'Third segment text comes from chunk index 2'
  )

  const jobEndedEvents = events.filter((e) => e.event === 'JobEnded')
  t.is(jobEndedEvents.length, 1, 'Exactly one synthetic JobEnded')
  t.ok(
    jobEndedEvents[0].output && typeof jobEndedEvents[0].output === 'object',
    'JobEnded payload is the runtime-stats object placeholder'
  )

  const log = model._mockedBinding._streamingLog
  t.is(log.starts, 1, 'startStreaming called once')
  t.is(log.appends, 3, 'appendStreamingAudio called once per pushed chunk')
  t.is(log.ends, 1, 'endStreaming called once on stream close')
  t.is(log.cancels, 0, 'No cancellations on the happy path')

  await model.unload()
})

test('endStreaming delivers undelivered Output backlog before JobEnded (tail-cut regression)', async (t) => {
  // Drive the wrapper directly: append several chunks and call
  // endStreaming() IMMEDIATELY, while the per-chunk Output events are
  // still queued for asynchronous delivery (process.nextTick in the
  // mock, uv_async in the real binding). Before the fix the wrapper
  // cleared _activeJobId synchronously inside endStreaming, so every
  // not-yet-delivered Output was dropped in _addonOutputCallback
  // (jobId === null) — cutting the tail off streamed transcripts.
  const events = []
  const model = createMockedModel({
    onOutput: (addon, event, jobId, output, error) => {
      events.push({ event, jobId, output, error })
    }
  })
  await model.load()
  const addon = getAddon(model)

  await addon.startStreaming({ chunkMs: 2000 })
  // Fire the appends and the endStreaming in ONE synchronous turn (no
  // awaits in between): the async wrappers hit the binding synchronously,
  // so all three Output events are still queued (undelivered) when
  // endStreaming tears the session down — exactly the fast-feed +
  // immediate-end() shape the SDK repro used.
  await Promise.all([
    addon.appendStreamingAudio(new Float32Array(1024)),
    addon.appendStreamingAudio(new Float32Array(1024)),
    addon.appendStreamingAudio(new Float32Array(1024)),
    addon.endStreaming()
  ])

  const outputEvents = events.filter((e) => e.event === 'Output')
  t.is(outputEvents.length, 3, 'All three backlog Output events were delivered, none dropped')

  const jobEndedEvents = events.filter((e) => e.event === 'JobEnded')
  t.is(jobEndedEvents.length, 1, 'Exactly one terminal JobEnded')
  t.is(
    events
      .filter((e) => e.event === 'Output' || e.event === 'JobEnded')
      .findIndex((e) => e.event === 'JobEnded'),
    3,
    'JobEnded arrives strictly AFTER every drained Output event'
  )
  t.ok(
    jobEndedEvents[0].jobId !== null && jobEndedEvents[0].jobId !== undefined,
    'Terminal event still carries the streaming jobId'
  )
  t.is(jobEndedEvents[0].output.totalSamples, 3072, 'Terminal stats reflect the audio actually fed')

  t.is(
    await addon.status(),
    'listening',
    'Wrapper state machine returned to listening after the drain'
  )

  await model.unload()
})

test('runStreaming waits for failed-input teardown before opening the recovery session', async (t) => {
  const binding = new MockedBinding()
  binding.deferNextStreamingTerminal()

  const model = createMockedModel({ binding })
  await model.load()

  let rejectInput
  const failingStream = {
    [Symbol.asyncIterator]() {
      return {
        next() {
          return new Promise((resolve, reject) => {
            rejectInput = reject
          })
        }
      }
    }
  }

  const firstResponse = await model.runStreaming(failingStream)
  const firstDone = firstResponse.await().catch((error) => error)

  rejectInput(new Error('client stream failed'))
  await wait()

  t.is(binding._streamingLog.ends, 1, 'Failed input started native teardown')

  const recoveryStream = pushable()
  let recoveryStarted = false
  const recoveryStart = model.runStreaming(recoveryStream).then((response) => {
    recoveryStarted = true
    return response
  })

  await wait()
  t.is(recoveryStarted, false, 'Recovery waits while the previous native terminal event is pending')

  binding.flushDeferredStreamingTerminal()
  const recoveryResponse = await recoveryStart

  t.ok(await firstDone, 'The original iterator failure reaches its response')
  t.is(binding._streamingLog.starts, 2, 'Recovery opens after teardown completes')

  recoveryStream.end()
  await recoveryResponse.await()
  await model.unload()
})

test('concurrent endStreaming calls join the in-flight teardown without dropping outputs', async (t) => {
  // The first endStreaming removes the native session and waits for its
  // queued terminal event. A second concurrent call used to see
  // cleaned:false, clear the active job, and emit a synthetic JobEnded
  // before the queued outputs arrived — discarding them. It must join
  // the in-flight teardown instead.
  const events = []
  const model = createMockedModel({
    onOutput: (addon, event, jobId, output, error) => {
      events.push({ event, jobId, output, error })
    }
  })
  await model.load()
  const addon = getAddon(model)

  await addon.startStreaming({ chunkMs: 2000 })
  // Appends and BOTH endStreaming calls fire in one synchronous turn, so
  // the duplicate end runs while the first one's backlog is still queued
  // for delivery.
  await Promise.all([
    addon.appendStreamingAudio(new Float32Array(1024)),
    addon.appendStreamingAudio(new Float32Array(1024)),
    addon.appendStreamingAudio(new Float32Array(1024)),
    addon.endStreaming(),
    addon.endStreaming()
  ])

  const outputEvents = events.filter((e) => e.event === 'Output')
  t.is(outputEvents.length, 3, 'All backlog Output events delivered despite the duplicate end')

  const jobEndedEvents = events.filter((e) => e.event === 'JobEnded')
  t.is(jobEndedEvents.length, 1, 'Exactly one terminal JobEnded (no synthetic duplicate)')
  t.is(
    events
      .filter((e) => e.event === 'Output' || e.event === 'JobEnded')
      .findIndex((e) => e.event === 'JobEnded'),
    3,
    'JobEnded still arrives after every drained Output event'
  )
  t.is(model._mockedBinding._streamingLog.ends, 1, 'Binding endStreaming invoked once')

  const idempotent = await addon.endStreaming()
  t.is(idempotent, undefined, 'endStreaming after teardown resolves as a no-op')

  await model.unload()
})

test('runStreaming forwards per-call streamingConfig overrides to the binding', async (t) => {
  const model = createMockedModel()
  await model.load()

  const audioStream = pushable()
  const response = await model.runStreaming(audioStream, {
    chunkMs: 1500,
    rightLookaheadMs: 500
  })
  const updateDone = response.onUpdate(() => {}).await()
  audioStream.push(new Float32Array(512))
  audioStream.end()
  await updateDone

  const lastConfig = model._mockedBinding._streamingLog.lastConfig
  t.ok(lastConfig, 'Mock recorded the streamingConfig from startStreaming')
  t.is(lastConfig.chunkMs, 1500, 'chunkMs override was forwarded')
  t.is(lastConfig.rightLookaheadMs, 500, 'rightLookaheadMs override was forwarded')

  await model.unload()
})

test('runStreaming rejects unknown per-call streaming options', async (t) => {
  const model = createMockedModel()
  await model.load()

  const audioStream = pushable()
  audioStream.end()
  try {
    await model.runStreaming(audioStream, { emitVadEvents: true })
    t.fail('Whisper-vocabulary streaming option should be rejected for parakeet')
  } catch (error) {
    t.is(
      error.code,
      ASRGgml.ERR_CODES.INVALID_CONFIG,
      'Unknown streaming option rejects with INVALID_CONFIG'
    )
  }

  await model.unload()
})

test('appendStreamingAudio resolves the boolean back-pressure signal', async (t) => {
  const model = createMockedModel()
  await model.load()
  const addon = getAddon(model)

  await addon.startStreaming({ chunkMs: 2000 })

  const acceptedNonEmpty = await addon.appendStreamingAudio(new Float32Array(512))
  t.is(acceptedNonEmpty, true, 'Non-empty chunk resolves true')

  const acceptedEmpty = await addon.appendStreamingAudio(new Float32Array(0))
  t.is(acceptedEmpty, false, 'Zero-sample chunk resolves false (nothing decoded)')

  await addon.endStreaming()
  await addon.destroyInstance()
})

test('concurrent run() during an open streaming session rejects with STREAMING_SESSION_ACTIVE', async (t) => {
  const model = createMockedModel()
  await model.load()

  const audioStream = pushable()
  const response = await model.runStreaming(audioStream)

  try {
    await model.run(new Float32Array(256))
    t.fail('run() must not queue behind an open streaming session')
  } catch (error) {
    t.is(
      error.code,
      ASRGgml.ERR_CODES.STREAMING_SESSION_ACTIVE,
      'run() rejects with the structured STREAMING_SESSION_ACTIVE error'
    )
    t.is(
      error.constructor.name,
      'QvacErrorAddonASRGgml',
      'The rejection uses the unified error class'
    )
  }

  audioStream.end()
  await response.await()
  await model.unload()
})

test('appendStreamingAudio without an active session throws', async (t) => {
  const model = createMockedModel()
  await model.load()
  const addon = getAddon(model)

  const samples = new Float32Array(512)

  await t.exception(
    () => addon.appendStreamingAudio(samples),
    /No active streaming session/,
    'Throws when no startStreaming has been issued yet'
  )

  await model.unload()
})

test('cancel after startStreaming tears down the session at the binding layer', async (t) => {
  // This exercises the C++ `cancelWithStreaming` wrapper's contract
  // at the binding level: a `cancel(handle)` call on an instance
  // with an active streaming session must (a) tear the session down
  // and (b) bump the cancellations log. We drive the lower-level
  // `addon.startStreaming` / `addon.appendStreamingAudio` directly
  // because the wrapper's cancel goes through the response-chain
  // promise dance (`_onCancelComplete`) which is already covered by
  // `test/unit/parakeet-addon.test.js` and would deadlock without a
  // binding-side synthetic Error to unblock it -- noise we don't
  // need for the duplex-cleanup assertion.
  const model = createMockedModel()
  await model.load()
  const addon = getAddon(model)

  await addon.startStreaming({ chunkMs: 2000 })
  await addon.appendStreamingAudio(new Float32Array(1024))
  await wait()

  t.ok(model._mockedBinding._streamingActive, 'Streaming session active before cancel')

  model._mockedBinding.cancel(addon._handle)

  const log = model._mockedBinding._streamingLog
  t.is(log.starts, 1, 'startStreaming called once')
  t.is(log.appends, 1, 'appendStreamingAudio called once before cancel')
  t.is(log.cancels, 1, 'cancel invoked the streaming-aware tear-down once')
  t.absent(
    model._mockedBinding._streamingActive,
    'Mock binding flipped streamingActive=false after cancel'
  )

  // Bypass `model.unload()` because we cancelled at the binding
  // level (without firing a synthetic terminal event); the wrapper's
  // cancel-await dance has nothing to resolve. `destroyInstance` is
  // the framework-level escape hatch for that case.
  await addon.destroyInstance()
})

test('endStreaming on a binding with no active session is a no-op', async (t) => {
  const model = createMockedModel()
  await model.load()
  const addon = getAddon(model)

  // Drive the lower-level entry point directly -- this is what the
  // streaming-aware destroyInstance / cancel paths fall back to.
  // The C++ wrapper returns { cleaned, audioDurationMs, totalSamples }
  // so JS can populate the synthetic JobEnded payload with the audio
  // duration captured by the streaming processor; with no active
  // session, `cleaned` is false and the timing fields are zero.
  const result = model._mockedBinding.endStreaming(addon._handle)
  t.is(
    typeof result,
    'object',
    'Mock returns the same { cleaned, audioDurationMs, totalSamples } shape as the C++ wrapper'
  )
  t.is(result.cleaned, false, 'cleaned is false when no streaming session was active')
  t.is(result.audioDurationMs, 0, 'no session = no audio observed')
  t.is(result.totalSamples, 0, 'no session = no samples observed')

  await addon.destroyInstance()
})

test('endStreaming terminal JobEnded carries the streamed audio stats', async (t) => {
  const events = []
  const model = createMockedModel({
    onOutput: (addon, event, jobId, output, error) => {
      events.push({ event, jobId, output, error })
    }
  })
  await model.load()

  const audioStream = pushable()
  const response = await model.runStreaming(audioStream, { chunkMs: 1000 })
  const updateDone = response.onUpdate(() => {}).await()
  audioStream.push(new Float32Array(1024))
  audioStream.push(new Float32Array(1024))
  audioStream.end()
  await updateDone
  await wait()

  const jobEnded = events.find((e) => e.event === 'JobEnded')
  t.ok(jobEnded, 'Terminal JobEnded delivered on endStreaming')
  t.ok(
    typeof jobEnded.output.audioDurationMs === 'number' && jobEnded.output.audioDurationMs > 0,
    'Terminal JobEnded carries the streamed audio duration'
  )
  t.ok(
    typeof jobEnded.output.totalSamples === 'number' && jobEnded.output.totalSamples > 0,
    'Terminal JobEnded carries the streamed sample count'
  )

  await model.unload()
})

// Natively, a cancelled live session queues no terminal event. cancel() must
// still return, the response must fail with Job cancelled whatever the source
// does next, and the model must run and stream again, with nothing reported as
// cancelled that was not.
test('a live session cancelled natively settles, and the model runs and streams again', async (t) => {
  for (const next of ['yields', 'ends', 'throws']) {
    const model = createMockedModel()
    await model.load()
    let release
    const gate = new Promise((resolve) => (release = resolve))
    async function* source() {
      yield new Float32Array(1024)
      await gate
      if (next === 'throws') throw new Error('microphone lost')
      if (next === 'yields') yield new Float32Array(1024)
    }
    const response = await model.runStreaming(source())
    const settled = response.await().then(
      () => 'resolved',
      (error) => error.message
    )
    await wait(20)
    const cancelled = model.cancel().then(() => 'returned')
    await wait(10)
    release()
    const outcome = await Promise.race([settled, wait(1000).then(() => 'still pending')])
    t.is(outcome, 'Job cancelled', `source ${next}: the response fails with Job cancelled`)
    t.is(
      await Promise.race([cancelled, wait(1000).then(() => 'still pending')]),
      'returned',
      `source ${next}: cancel() returns`
    )
    const run = await model.run(new Float32Array(16000))
    t.is(
      await run.await().then(
        () => 'ok',
        (error) => error.message
      ),
      'ok',
      `source ${next}: the next run is not reported as cancelled`
    )
    async function* again() {
      yield new Float32Array(1024)
    }
    const stream = await model.runStreaming(again())
    t.is(
      await stream.await().then(
        () => 'ok',
        (error) => error.message
      ),
      'ok',
      `source ${next}: the model streams again`
    )
    await model.unload()
  }
})

// The response can fail with Job cancelled while the addon's cancel is still
// tearing the session down. A run started then must wait for that teardown, not
// reach an addon that still holds the cancelled job.
class SlowCancelBinding extends MockedBinding {
  async cancel(handle) {
    await wait(100)
    return super.cancel(handle)
  }
}

test('run() and runStreaming() after the response fails, while the cancel is still running, wait for it', async (t) => {
  for (const nextRun of ['run', 'runStreaming']) {
    for (const next of ['yields', 'ends', 'throws']) {
      const model = createMockedModel({ binding: new SlowCancelBinding() })
      await model.load()
      let release
      const gate = new Promise((resolve) => (release = resolve))
      async function* source() {
        yield new Float32Array(1024)
        await gate
        if (next === 'throws') throw new Error('microphone lost')
        if (next === 'yields') yield new Float32Array(1024)
      }
      const response = await model.runStreaming(source())
      await wait(20)
      const cancelled = model.cancel()
      await wait(10)
      release()
      t.is(
        await response.await().then(
          () => 'resolved',
          (error) => error.message
        ),
        'Job cancelled',
        `source ${next}: the response fails before the cancel returns`
      )
      const started =
        nextRun === 'run'
          ? model.run(new Float32Array(16000))
          : model.runStreaming(
              (async function* () {
                yield new Float32Array(1024)
              })()
            )
      const outcome = await started.then(
        (r) =>
          r.await().then(
            () => 'ok',
            (error) => `response: ${error.message}`
          ),
        (error) => `rejected: ${error.message}`
      )
      t.is(outcome, 'ok', `source ${next}: ${nextRun} waits for the cancel, then runs`)
      await cancelled
      await model.unload()
    }
  }
})

test('after a native live cancel, a source that never yields again does not block the next run', async (t) => {
  const model = createMockedModel()
  await model.load()
  async function* stalled() {
    yield new Float32Array(1024)
    await new Promise(() => {})
  }
  const response = await model.runStreaming(stalled())
  const settled = response.await().then(
    () => 'resolved',
    (error) => error.message
  )
  await wait(20)
  await model.cancel()
  t.is(await settled, 'Job cancelled')
  const run = await Promise.race([
    model.run(new Float32Array(16000)).then((r) => r.await().then(() => 'ok')),
    wait(1000).then(() => 'blocked')
  ])
  t.is(run, 'ok', 'the next run is not held by the stalled source')
  await model.unload()
})

test('two overlapping cancels of a native live session both return, and the model runs again', async (t) => {
  const model = createMockedModel()
  await model.load()
  async function* source() {
    yield new Float32Array(1024)
    await wait(50)
    yield new Float32Array(1024)
  }
  const response = await model.runStreaming(source())
  const settled = response.await().then(
    () => 'resolved',
    (error) => error.message
  )
  await wait(20)
  const both = await Promise.race([
    Promise.all([model.cancel(), model.cancel()]).then(() => 'returned'),
    wait(1000).then(() => 'still pending')
  ])
  t.is(both, 'returned')
  t.is(await settled, 'Job cancelled')
  const run = await model.run(new Float32Array(16000))
  t.is(
    await run.await().then(
      () => 'ok',
      (error) => error.message
    ),
    'ok'
  )
  await model.unload()
})

async function* stalledAfterOne() {
  yield new Float32Array(1024)
  await new Promise(() => {})
}

test('after unload() of a stalled native live session, load() and run() work', async (t) => {
  const model = createMockedModel()
  await model.load()
  const response = await model.runStreaming(stalledAfterOne())
  response.await().catch(() => {})
  await wait(20)
  const unloaded = await Promise.race([
    model.unload().then(() => 'returned'),
    wait(1000).then(() => 'still pending')
  ])
  t.is(unloaded, 'returned')
  await model.load()
  const run = await Promise.race([
    model.run(new Float32Array(16000)).then((r) => r.await().then(() => 'ok')),
    wait(1000).then(() => 'blocked')
  ])
  t.is(run, 'ok', 'the stalled session does not hold the reloaded model')
  await model.unload()
})

test('stop() during a native live session returns', async (t) => {
  const model = createMockedModel()
  await model.load()
  const response = await model.runStreaming(stalledAfterOne())
  response.await().catch(() => {})
  await wait(20)
  const stopped = await Promise.race([
    getAddon(model)
      .stop()
      .then(() => 'returned'),
    wait(1000).then(() => 'still pending')
  ])
  t.is(stopped, 'returned')
  await getAddon(model).destroyInstance()
})

test('stop() overlapping a cancel() of a native live session returns with it', async (t) => {
  const model = createMockedModel()
  await model.load()
  const response = await model.runStreaming(stalledAfterOne())
  response.await().catch(() => {})
  await wait(20)
  const both = await Promise.race([
    Promise.all([getAddon(model).cancel(), getAddon(model).stop()]).then(() => 'returned'),
    wait(1000).then(() => 'still pending')
  ])
  t.is(both, 'returned')
  await getAddon(model).destroyInstance()
})

test('run() and runStreaming() right after an unawaited native live cancel() wait, then run', async (t) => {
  for (const next of ['run', 'runStreaming']) {
    const model = createMockedModel()
    await model.load()
    const response = await model.runStreaming(stalledAfterOne())
    response.await().catch(() => {})
    await wait(20)
    void model.cancel()
    const outcome = await Promise.race([
      next === 'run'
        ? model.run(new Float32Array(16000)).then((r) => r.await().then(() => 'ok'))
        : model
            .runStreaming(
              (async function* () {
                yield new Float32Array(1024)
              })()
            )
            .then((r) => r.await().then(() => 'ok')),
      wait(1000).then(() => 'blocked')
    ])
    t.is(outcome, 'ok', `${next} after the cancel`)
    await model.unload()
  }
})

test('destroy() of a stalled native live session returns', async (t) => {
  const model = createMockedModel()
  await model.load()
  const response = await model.runStreaming(stalledAfterOne())
  response.await().catch(() => {})
  await wait(20)
  const destroyed = await Promise.race([
    model.destroy().then(() => 'returned'),
    wait(1000).then(() => 'still pending')
  ])
  t.is(destroyed, 'returned')
})
