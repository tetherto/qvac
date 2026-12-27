import test from 'brittle'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const nativeLoadErrorMarker = 'QVAC_REPRO_NATIVE_LOAD_ERROR'

function collectErrorDetails(error: Error | undefined) {
  if (!error) return ''

  const cause = (error as { cause?: unknown }).cause
  const causeMessage = cause instanceof Error ? cause.message : ''
  return `${error.message}\n${causeMessage}`
}

test('loadModel() startup failure carries the worker error as its cause', async function (t) {
  t.timeout(15_000)

  process.env['QVAC_WORKER_PATH'] = path.resolve(
    __dirname,
    'fixtures/native-load-failure-worker.mjs'
  )

  const { loadModel } = await import('@/client/api/load-model')
  const { close } = await import('@/client/rpc/rpc-client')

  t.teardown(async () => {
    try {
      await close()
    } catch {}
    delete process.env['QVAC_WORKER_PATH']
  })

  let startupError: Error | undefined
  try {
    await loadModel({
      modelSrc: '/tmp/qvac-repro-model.gguf',
      modelType: 'llamacpp-completion'
    })
    t.fail('loadModel() resolved unexpectedly - expected worker startup failure')
  } catch (error) {
    startupError = error as Error
  }

  t.ok(startupError, 'expected loadModel() to reject')
  t.is(
    (startupError as { name?: string } | undefined)?.name,
    'WORKER_STARTUP_FAILED',
    `expected WORKER_STARTUP_FAILED, got name=${(startupError as { name?: string } | undefined)?.name}`
  )
  t.ok(
    collectErrorDetails(startupError).includes(nativeLoadErrorMarker),
    'expected SDK error details to include the worker error'
  )
})

for (const [fixture, detail] of [
  ['missing-worker-library.mjs', 'Library not loaded: libexample.1.dylib'],
  ['missing-worker-so.mjs', 'libatomic.so.1: cannot open shared object file']
] as const) {
  test(`heartbeat() reports the missing worker library: ${detail}`, async function (t) {
    t.timeout(15_000)
    process.env['QVAC_WORKER_PATH'] = path.resolve(__dirname, 'fixtures', fixture)

    const { heartbeat } = await import('@/client/api/heartbeat')
    const { close } = await import('@/client/rpc/rpc-client')
    t.teardown(async () => {
      try {
        await close()
      } catch {}
      delete process.env['QVAC_WORKER_PATH']
    })

    try {
      await heartbeat()
      t.fail('expected heartbeat() to reject')
    } catch (error) {
      t.is((error as Error).name, 'WORKER_STARTUP_FAILED')
      const cause = (error as Error).cause as Error & { code?: string }
      t.is(cause.code, 'WORKER_ERROR')
      t.is(cause.message, `CANNOT_LOAD: Cannot load addon: ${detail}`)
    }
  })
}
