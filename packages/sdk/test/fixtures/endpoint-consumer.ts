// A caller process for the session endpoint tests. It reads a descriptor from
// stdin and connects with the SDK's `connectSession`.
//
// argv: <mode> <resultFile>
//   watcher  Opens the log stream, writes <resultFile>.ready, appends each log
//            message to <resultFile>.log, and writes <resultFile> when the
//            stream ends with an error.
//   caller   Makes the calls below, writes their outcomes to <resultFile>, then
//            stays connected until it is killed.
import fs from 'node:fs'
import { connectSession } from '@/client/endpoint/connect-session'
import { SDK_LOG_ID } from '@/logging'
import { findBareChildren } from './bare-children'

const [mode, resultFile] = process.argv.slice(2)

type Json = Record<string, unknown>

function report(result: Json): void {
  fs.writeFileSync(resultFile!, JSON.stringify(result))
}

function describeError(error: unknown): Json {
  const e = error as {
    name?: string
    message?: string
    reason?: string
    terminal?: boolean
    required?: string | null
    sessionId?: string
  }
  return {
    className: e?.constructor?.name,
    name: e?.name,
    message: e?.message,
    reason: e?.reason,
    terminal: e?.terminal,
    required: e?.required,
    sessionId: e?.sessionId
  }
}

async function outcome(work: () => Promise<unknown>): Promise<Json> {
  try {
    return { ok: true, value: await work() }
  } catch (error) {
    return { ok: false, error: describeError(error) }
  }
}

async function readStdin(): Promise<string> {
  let text = ''
  for await (const chunk of process.stdin) text += String(chunk)
  return text
}

async function run(): Promise<void> {
  const session = await connectSession(await readStdin(), { client: mode })
  const identity = { connected: true, sessionId: session.sessionId, grant: session.grant }

  if (mode === 'watcher') {
    const logs = session.loggingStream({ id: SDK_LOG_ID })
    // The stream request is sent when the first entry is asked for, so ask
    // before the reply call whose answer marks this process as ready.
    let pending = logs.next()
    const heartbeat = await outcome(() => session.heartbeat())
    fs.writeFileSync(`${resultFile!}.ready`, JSON.stringify({ ...identity, heartbeat }))
    try {
      for (let next = await pending; !next.done; next = await pending) {
        fs.appendFileSync(`${resultFile!}.log`, `${next.value.message}\n`)
        pending = logs.next()
      }
      report({ ...identity, ended: true })
    } catch (error) {
      const later = await outcome(() => session.heartbeat())
      report({
        ...identity,
        lost: describeError(error),
        later,
        // A connected process must not start a runtime of its own.
        workers: findBareChildren(process.pid).length
      })
    }
    process.exit(0)
  }

  if (mode === 'caller') {
    const heartbeat = await outcome(() => session.heartbeat())
    const logging = await outcome(async () => {
      for await (const entry of session.loggingStream({ id: SDK_LOG_ID })) return entry
      return undefined
    })
    const loadModel = await outcome(() =>
      session.loadModel({ modelSrc: '/no/such/model.bin', modelType: 'endpoint-test' })
    )
    const capabilities = await outcome(async () => (await session.getRuntimeCapabilities()).length)
    report({
      ...identity,
      heartbeat,
      logging,
      loadModel,
      capabilities,
      workers: findBareChildren(process.pid).length
    })
    // Stay connected until the test kills this process.
    setInterval(() => {}, 1000)
    return
  }

  throw new Error(`unknown mode: ${mode}`)
}

run().catch((error: unknown) => {
  report({ connected: false, error: describeError(error) })
  process.exit(1)
})
