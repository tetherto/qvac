// The owner process of the runtime endpoint tests: a Bare process that runs
// the engine with an addon-free plugin and shares it through the public API.
//
// argv: <homeDir> <resultFile> [close-while-minting]
//   Mints one token per entry of TOKENS and writes what `mintSessionToken`
//   returned to <resultFile> as JSON. Appends "<sessionId> <requestId>" to
//   <resultFile>.aborted for each `wait` stream the engine aborts. Then stays
//   alive until it is killed, or until <resultFile>.close exists, when it
//   closes the runtime and exits. Each time <resultFile>.usage appears it
//   removes it and writes what `getSessionUsage` returned to
//   <resultFile>.usage.json.
//
//   With close-while-minting it closes the runtime while the first mint is in
//   progress, connects with that mint's descriptor if it returned one, writes
//   both outcomes and the files left in the socket directory, and exits.
import fs from 'bare-fs'
import path from 'bare-path'
import {
  close,
  connectSession,
  getSessionUsage,
  heartbeat,
  mintSessionToken,
  registerPlugins
} from '@/index'
import { setConfig } from '@/runtime/state'
import { initialize } from '@/runtime/lifecycle'
import { registerModel, type AnyModel } from '@/runtime/model-registry'
import {
  DUPLEX_PERMISSION,
  EMBED_PERMISSION,
  ENDPOINT_MODEL_ID,
  ENDPOINT_MODEL_TYPE,
  WAIT_PERMISSION,
  makeEndpointPlugin
} from './endpoint-plugin'

const [homeDir, resultFile, mode] = Bare.argv.slice(2)

const TOKENS = [
  { name: 'watcher', grant: [EMBED_PERMISSION, 'runtime/loggingStream', DUPLEX_PERMISSION] },
  { name: 'restricted', grant: [] },
  { name: 'unused', grant: [] },
  { name: 'streamer', grant: [WAIT_PERMISSION, DUPLEX_PERMISSION] },
  { name: 'other', grant: [WAIT_PERMISSION] },
  { name: 'victim', grant: [WAIT_PERMISSION] },
  { name: 'spare', grant: [] },
  {
    name: 'limited',
    grant: [WAIT_PERMISSION],
    limits: { maxActiveRequests: 1, maxQueuedRequests: 0 }
  }
]

async function run(): Promise<void> {
  initialize({ homeDir })
  setConfig({ loggerConsoleOutput: false })
  registerPlugins([
    makeEndpointPlugin((sessionId, requestId) => {
      fs.appendFileSync(`${resultFile!}.aborted`, `${sessionId ?? 'owner'} ${requestId}\n`)
    })
  ])
  // The test model is registered as loaded, so no model file is needed.
  registerModel(ENDPOINT_MODEL_ID, {
    model: { load: async () => {}, unload: async () => {} } as unknown as AnyModel,
    path: '/tmp/endpoint-test.bin',
    config: {},
    modelType: ENDPOINT_MODEL_TYPE as never
  })

  if (mode === 'close-while-minting') return closeWhileMinting()

  const access: Record<string, unknown> = {}
  for (const token of TOKENS) access[token.name] = await mintSessionToken(token)
  fs.writeFileSync(resultFile!, JSON.stringify({ ok: true, access }))

  const closeFile = `${resultFile!}.close`
  const usageFile = `${resultFile!}.usage`
  const poll = setInterval(() => {
    if (fs.existsSync(usageFile)) {
      fs.rmSync(usageFile)
      void getSessionUsage().then((usage) =>
        fs.writeFileSync(`${usageFile}.json`, JSON.stringify(usage))
      )
    }
    if (!fs.existsSync(closeFile)) return
    clearInterval(poll)
    void close().then(() => Bare.exit(0))
  }, 50)
}

async function closeWhileMinting(): Promise<void> {
  // Starts the runtime first, so close() interrupts the listener's start and
  // not the runtime's, which refuses every request waiting on it.
  await heartbeat()
  const minting = mintSessionToken({ grant: [] })
  await close()
  let mint: Record<string, unknown>
  let connect: Record<string, unknown> | undefined
  try {
    const { descriptor } = await minting
    mint = { minted: true }
    try {
      const session = await connectSession(descriptor, { timeoutMs: 2000 })
      await session.close()
      connect = { connected: true }
    } catch (error) {
      connect = { connected: false, reason: (error as { reason?: string }).reason }
    }
  } catch (error) {
    mint = { minted: false, code: (error as { code?: number }).code }
  }
  const endpointDir = path.join(homeDir!, '.qvac', 'runtimes')
  const leftFiles = fs.existsSync(endpointDir) ? fs.readdirSync(endpointDir) : []
  fs.writeFileSync(resultFile!, JSON.stringify({ ok: true, mint, connect, leftFiles }))
  Bare.exit(0)
}

run().catch((error: unknown) => {
  fs.writeFileSync(
    resultFile!,
    JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) })
  )
  Bare.exit(1)
})
