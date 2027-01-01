import test from 'brittle'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SIZE = 17 * 1024 * 1024

test('requests, replies and stream writes over 16 MiB reach the other end', async function (t) {
  t.timeout(60_000)

  process.env['QVAC_WORKER_PATH'] = path.resolve(__dirname, 'fixtures/large-message-worker.mjs')
  const modelDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-large-message-model-'))
  const modelPath = path.join(modelDir, 'model.bin')
  fs.writeFileSync(modelPath, '')

  const { loadModel } = await import('@/client/api/load-model')
  const { invokePlugin } = await import('@/client/api/invoke-plugin')
  const { transcribeStream } = await import('@/client/api/transcribe')
  const { close } = await import('@/client/rpc/rpc-client')

  t.teardown(async () => {
    await close()
    delete process.env['QVAC_WORKER_PATH']
    fs.rmSync(modelDir, { recursive: true, force: true })
  })

  const modelId = await loadModel({ modelType: 'large-message-test', modelSrc: modelPath })

  const params = { data: 'a'.repeat(SIZE) }
  const reply = await invokePlugin<typeof params>({ modelId, handler: 'echo', params })
  t.is(reply.data.length, SIZE, 'a request and its reply')

  const session = await transcribeStream({ modelId })
  session.write(new Uint8Array(SIZE))
  session.end()
  let received = ''
  for await (const text of session) received += text
  t.is(received, String(SIZE), 'one write to a stream')
})
