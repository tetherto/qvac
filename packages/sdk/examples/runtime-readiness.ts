import {
  QWEN3_600M_INST_Q4,
  close,
  getReadiness,
  loadModel,
  unloadModel,
  watchReadiness,
  type Readiness
} from '@qvac/sdk'

function summary(readiness: Readiness) {
  const completion = readiness.capabilities.find((c) => c.id === 'completion')
  const models = readiness.models.map((m) => `${m.modelId}=${m.state}`).join(', ') || 'none'
  const reason = completion?.reason ? ` (${completion.reason})` : ''
  return (
    `runtime ${readiness.runtime.runtimeId.slice(0, 8)} ${readiness.runtime.state}; ` +
    `completion ${completion?.state ?? 'absent'}${reason}; models: ${models}`
  )
}

const watch = new AbortController()
let modelId: string | undefined
try {
  const before = await getReadiness()
  console.log('▸ Before loading:', summary(before))

  // Prints each change while the model loads and unloads.
  const watching = (async () => {
    for await (const readiness of watchReadiness({ signal: watch.signal })) {
      console.log('  change:', summary(readiness))
    }
  })()

  modelId = await loadModel({ modelSrc: QWEN3_600M_INST_Q4 })
  // Keep the worker running after its last model unloads, so the unloaded
  // state is reported by the same runtime.
  await unloadModel({ modelId, autoClose: false })
  modelId = undefined

  const after = await getReadiness()
  console.log('▸ After unloading:', summary(after))
  watch.abort()
  await watching
} catch (error) {
  console.error('✖', error)
  process.exitCode = 1
} finally {
  watch.abort()
  if (modelId) await unloadModel({ modelId })
  await close()
}
