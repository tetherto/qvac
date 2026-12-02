// A runtime host process for the session endpoint tests: the engine with
// addon-free plugins and the endpoint enabled, no SDK worker.
//
// argv: <homeDir> <resultFile>
//   Mints one token per entry of TOKENS and writes the descriptors to
//   <resultFile> as JSON. Appends "<sessionId> <requestId>" to
//   <resultFile>.aborted for each `wait` stream the engine aborts. Then stays
//   alive until it is killed, or until <resultFile>.close exists, when it
//   closes the engine and exits.
import fs from 'bare-fs'
import { setConfig } from '@/runtime/state'
import { initialize } from '@/runtime/lifecycle'
import { close } from '@/dispatch'
import { registerPlugins } from '@/plugins/index'
import { registerModel, type AnyModel } from '@/runtime/model-registry'
import { enableSessionEndpoint, mintSessionToken } from '@/endpoint/index'
import { makeFakePlugin } from './fake-plugin'
import {
  DUPLEX_PERMISSION,
  ENDPOINT_MODEL_ID,
  ENDPOINT_MODEL_TYPE,
  WAIT_PERMISSION,
  makeEndpointPlugin
} from './endpoint-plugin'

const [homeDir, resultFile] = Bare.argv.slice(2)

const TOKENS = [
  { name: 'watcher', grant: ['runtime/loggingStream'] },
  { name: 'caller', grant: [] },
  { name: 'unused', grant: [] },
  { name: 'streamer', grant: [WAIT_PERMISSION, DUPLEX_PERMISSION] },
  { name: 'other', grant: [WAIT_PERMISSION] }
]

async function run(): Promise<void> {
  initialize({ homeDir })
  setConfig({ loggerConsoleOutput: false })
  registerPlugins([
    makeFakePlugin('fake'),
    makeEndpointPlugin((sessionId, requestId) => {
      fs.appendFileSync(`${resultFile!}.aborted`, `${sessionId ?? 'owner'} ${requestId}\n`)
    })
  ])
  registerModel(ENDPOINT_MODEL_ID, {
    model: { load: async () => {}, unload: async () => {} } as unknown as AnyModel,
    path: '/tmp/endpoint-test.bin',
    config: {},
    modelType: ENDPOINT_MODEL_TYPE as never
  })
  enableSessionEndpoint()

  const access: Record<string, unknown> = {}
  for (const token of TOKENS) access[token.name] = await mintSessionToken(token)
  fs.writeFileSync(resultFile!, JSON.stringify({ ok: true, access }))

  const closeFile = `${resultFile!}.close`
  const poll = setInterval(() => {
    if (!fs.existsSync(closeFile)) return
    clearInterval(poll)
    void close().then(() => Bare.exit(0))
  }, 50)
}

run().catch((error: unknown) => {
  fs.writeFileSync(
    resultFile!,
    JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) })
  )
  Bare.exit(1)
})
