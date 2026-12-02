// A runtime owner process for the session endpoint tests. It starts the worker
// named by QVAC_WORKER_PATH, loads the test model, mints one token and starts a
// `wait` stream of its own, so it has a request in flight. It writes the
// descriptor, the model id and the worker's process id to <resultFile> and
// stays alive until it is killed.
//
// argv: <resultFile>
import fs from 'node:fs'
import path from 'node:path'
import { loadModel } from '@/client/api/load-model'
import { invokePluginStream } from '@/client/api/invoke-plugin'
import { mintSessionToken } from '@/client/api/mint-session-token'
import { findBareChildren } from './bare-children'

const [resultFile] = process.argv.slice(2)

async function run(): Promise<void> {
  // Next to the result file, in the folder the test removes.
  const modelPath = path.join(path.dirname(resultFile!), 'model.bin')
  fs.writeFileSync(modelPath, '')
  const modelId = await loadModel({ modelType: 'endpoint-test', modelSrc: modelPath })
  const access = await mintSessionToken({
    name: 'streamer',
    grant: ['test.endpoint/wait', 'transcription/transcribeStream']
  })

  const ownStream = invokePluginStream({ modelId, handler: 'wait', params: {} })
  await ownStream.next()
  void ownStream.next().catch(() => {})

  fs.writeFileSync(
    resultFile!,
    JSON.stringify({
      ok: true,
      modelId,
      descriptor: access.descriptor,
      sessionId: access.sessionId,
      workerPids: findBareChildren(process.pid)
    }),
    { mode: 0o600 }
  )
}

run().catch((error: unknown) => {
  fs.writeFileSync(
    resultFile!,
    JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) })
  )
  process.exit(1)
})
