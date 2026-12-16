'use strict'

const test = require('brittle')
const { WorldGround3D } = require('../../index')

function deferred() {
  let resolve
  const promise = new Promise((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function emptyResult() {
  return {
    width: 1,
    height: 1,
    intrinsics: new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]),
    intrinsicsSource: 'predicted',
    detections: []
  }
}

// The native cancel is asynchronous and targets the job slot, not a job:
// one that lands after its job ended would cancel the next. A stand-in addon
// holds the cancel back until the first job has ended and the second is
// queued, then checks that the second job is admitted only after it.
test('WorldGround3D admits a queued job only after a pending cancel lands', async function (t) {
  const model = new WorldGround3D({
    modelPath: 'head.gguf',
    textModelPath: 'text.gguf',
    mmprojPath: 'mmproj.gguf'
  })
  const cancel = deferred()
  const events = []
  model.addon = {
    runJob(input) {
      events.push(`run ${input.text}`)
      return Promise.resolve(true)
    },
    cancel() {
      events.push('cancel issued')
      return cancel.promise.then(() => events.push('cancel landed'))
    },
    unload() {
      return Promise.resolve()
    }
  }
  const end = (result) => {
    model.onEvent('Output', [result], null)
    model.onEvent('JobEnded', {}, null)
  }
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

  const first = model.infer(new Uint8Array(1), { kind: 'referring', text: 'a' })
  await flush()
  const cancelled = model.cancel()
  const second = model.infer(new Uint8Array(1), { kind: 'referring', text: 'b' })
  await flush()
  end(emptyResult())
  await first
  await flush()
  t.alike(events, ['run a', 'cancel issued'], 'b waits for the cancel')

  cancel.resolve()
  await cancelled
  await flush()
  t.alike(events, ['run a', 'cancel issued', 'cancel landed', 'run b'])
  end(emptyResult())
  await second
  await model.destroy()
})

// Under a job scheduler the native runJob resolves with the job id; the
// interface keeps its boolean admission.
test('ClassificationInterface.runJob resolves a boolean admission', async function (t) {
  const { ClassificationInterface } = require('../../addon')
  const admissions = [2, true, false]
  const binding = {
    createInstance: () => ({}),
    runJob: () => Promise.resolve(admissions.shift())
  }
  const addon = new ClassificationInterface(binding, { path: 'model.gguf' }, () => {}, null, {
    disableNativeLogger: true
  })
  t.is(await addon.runJob({}), true)
  t.is(await addon.runJob({}), true)
  t.is(await addon.runJob({}), false)
})
