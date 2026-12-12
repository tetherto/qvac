const Thread = require('bare-thread')
const binding = require('./binding')

const [slot, mode, logging] = new Int32Array(Thread.self.data)
if (logging && slot === 0) binding.setLogger(() => {})
const handle = binding.createGatedInstance(
  slot,
  () => binding.recordCallback(slot),
  mode === 2 || mode === 4,
  mode === 5
)
// Cover both streams retained by a model and an incomplete shard retained by
// the JS wrapper when destroyInstance races an outstanding native owner.
binding.loadWeights(handle, { filename: 'weights', chunk: new Uint8Array([42]), completed: true })
binding.loadWeights(handle, { filename: 'partial', chunk: new Uint8Array([7]), completed: false })
binding.runJob(handle, 'gated')
// This native barrier keeps JS output pending until runtime teardown.
binding.waitQueued(slot)

if (mode === 2) {
  binding.cancelJob(handle)
  binding.destroyInstance(handle)
  binding.waitCancelling(slot)
}
if (mode === 4) {
  binding.cancelAndDropOwner(handle)
  binding.destroyInstance(handle)
  binding.releaseGate(slot)
  binding.waitStopping(slot)
}
if (mode === 1 || mode === 3) {
  binding.waitLoop(slot)
  if (mode === 3) setInterval(() => {}, 1000)
} else {
  Bare.exit(0)
}
