const assert = require('bare-assert')
const Thread = require('bare-thread')
const binding = require('./binding')

const [scenario, logging] = Bare.argv.slice(2)
const mode = { exit: 0, terminate: 1, cancel: 2, stop: 4, uncancellable: 5 }[scenario]

function worker(slot, workerMode) {
  const data = new Int32Array(new SharedArrayBuffer(12))
  data.set([slot, workerMode, Number(logging)])
  return new Thread('./worker-env-teardown.js', { data: data.buffer })
}

async function waitFor(check, label) {
  const end = Date.now() + 10000
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
}

async function main() {
  // The second environment stays alive while the first one is retired.
  const survivor = worker(1, 3)
  const dying = worker(0, mode)
  let dyingJoined = false
  let survivorJoined = false
  try {
    await waitFor(() => binding.gateStats(0).queued && binding.gateStats(1).queued, 'queued output')

    if (mode === 1) {
      dying.terminate()
      binding.releaseGate(0)
    }
    if (mode === 2) {
      await waitFor(() => binding.gateStats(0).teardown, 'teardown during cancellation')
      binding.releaseGate(0)
    }
    if (mode === 5) {
      await waitFor(() => binding.gateStats(0).late, 'uncancellable worker during teardown')
      assert.equal(binding.gateStats(0).destroyed, 0, 'running model is retained')
      binding.releaseGate(0)
    }
    // join() can block synchronously: the outer Node process owns the watchdog.
    dying.join()
    dyingJoined = true
    const stats = binding.gateStats(0)
    for (const name of [
      'started',
      'queued',
      'teardown',
      'finished',
      'destroyed',
      'late',
      'offLoop',
      'ownersReleased',
      'stopEntered',
      'stopFinished',
      'weightsRead'
    ]) {
      assert.equal(stats[name], 1, name)
    }
    assert.equal(stats.cancelled, mode === 5 ? 0 : 1, 'cancellation when supported')
    assert.equal(stats.callbacksAfterTeardown, 0, 'no output after teardown')
    assert.equal(stats.retiredHandles, 2, 'output and environment handles closed')
    // terminate() requests shutdown; an entry may arrive before the loop
    // processes that request. The teardown marker is the dispatch boundary.
    if (mode !== 1) assert.equal(stats.callbacks, 0, 'pending output was discarded')

    const alive = binding.gateStats(1)
    assert.equal(alive.teardown, 0, 'other environment remains live')
    assert.equal(alive.cancelled, 0, 'other model was not cancelled')
    assert.equal(alive.destroyed, 0, 'other model was not destroyed')
    binding.releaseGate(1)
    await waitFor(() => binding.gateStats(1).callbacks > 0, 'surviving environment output')
    survivor.terminate()
    binding.releaseGate(1)
    survivor.join()
    survivorJoined = true
    assert.equal(binding.gateStats(1).destroyed, 1, 'other environment retires independently')
    assert.equal(binding.gateStats(1).retiredHandles, 2, 'other environment closes both handles')
    console.log('ENV TEARDOWN PASS')
  } finally {
    for (const [thread, slot, joined] of [
      [dying, 0, dyingJoined],
      [survivor, 1, survivorJoined]
    ]) {
      if (joined) continue
      thread.terminate()
      binding.releaseGate(slot)
      thread.join()
    }
  }
}

main().catch((error) => {
  console.error(error)
  Bare.exit(1)
})
