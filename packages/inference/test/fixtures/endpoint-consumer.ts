// A caller process for the session endpoint tests. It connects to a runtime in
// another process with the connecting half of the endpoint and no engine.
//
// argv: <mode> <descriptorFile> <resultFile> [otherSessionId]
//   watcher  Opens the log stream, writes <resultFile>.ready, appends each log
//            message to <resultFile>.log, and writes <resultFile> when its
//            connection ends.
//   caller   Makes the calls below, writes their outcomes to <resultFile>, then
//            stays connected until it is killed.
//   connect  Connects, writes the outcome to <resultFile>, and exits.
import fs from 'bare-fs'
import Pipe from 'bare-pipe'
import type RPC from 'bare-rpc'
import { connectEndpoint, parseSessionDescriptor } from '@/endpoint/connect'
import { LOG_ID } from '@/logging/index'

const [mode, descriptorFile, resultFile, otherSessionId] = Bare.argv.slice(2)

type Json = Record<string, unknown>

function report(result: Json): void {
  fs.writeFileSync(resultFile!, JSON.stringify(result))
}

function describeError(error: unknown): Json {
  const e = error as { name?: string; message?: string; reason?: string; terminal?: boolean }
  return { name: e?.name, message: e?.message, reason: e?.reason, terminal: e?.terminal }
}

let command = 0

async function call(rpc: RPC, request: Json): Promise<Json> {
  const req = rpc.request(++command)
  req.send(JSON.stringify(request), 'utf-8')
  return JSON.parse((await req.reply('utf-8')) as string) as Json
}

async function firstStreamLine(rpc: RPC, request: Json): Promise<Json> {
  const req = rpc.request(++command)
  req.send(JSON.stringify(request), 'utf-8')
  let buffer = ''
  for await (const chunk of req.createResponseStream({ encoding: 'utf-8' })) {
    buffer += String(chunk)
    const newline = buffer.indexOf('\n')
    if (newline !== -1) return JSON.parse(buffer.slice(0, newline)) as Json
  }
  return { type: 'ended' }
}

async function run(): Promise<void> {
  const descriptor = parseSessionDescriptor(fs.readFileSync(descriptorFile!, 'utf8') as string)
  let connection
  try {
    connection = await connectEndpoint(Pipe.createConnection(descriptor.address), descriptor, {
      client: mode
    })
  } catch (error) {
    report({ connected: false, error: describeError(error) })
    Bare.exit(0)
  }
  const { rpc, sessionId, grant, runtimeId } = connection
  const identity = { connected: true, sessionId, grant, runtimeId }

  if (mode === 'connect') {
    report(identity)
    connection.close()
    Bare.exit(0)
  }

  if (mode === 'watcher') {
    connection.lost.addEventListener('abort', () => {
      report({ ...identity, lost: describeError(connection.lost.reason) })
      Bare.exit(0)
    })
    const req = rpc.request(++command)
    req.send(JSON.stringify({ type: 'loggingStream', id: LOG_ID }), 'utf-8')
    const logs = req.createResponseStream({ encoding: 'utf-8' })
    logs.on('error', () => {})
    let buffer = ''
    logs.on('data', (chunk: unknown) => {
      buffer += String(chunk)
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) continue
        const entry = JSON.parse(line) as { message?: string }
        fs.appendFileSync(`${resultFile!}.log`, `${entry.message ?? line}\n`)
      }
    })
    // A reply on the same connection after the stream request was sent.
    const heartbeat = await call(rpc, { type: 'heartbeat' })
    fs.writeFileSync(`${resultFile!}.ready`, JSON.stringify({ ...identity, heartbeat }))
    return
  }

  if (mode === 'caller') {
    const heartbeat = await call(rpc, { type: 'heartbeat' })
    const logging = await firstStreamLine(rpc, { type: 'loggingStream', id: LOG_ID })
    // Names the other caller's session, which holds the permission.
    const forged = await firstStreamLine(rpc, {
      type: 'loggingStream',
      id: LOG_ID,
      sessionId: otherSessionId
    })
    const openSession = await call(rpc, { type: 'openSession', sessionId: 'made-up' })
    const mint = await call(rpc, { type: 'mintSessionToken', grant: [] })
    const initConfig = await call(rpc, { type: '__init_config', homeDir: '/tmp/elsewhere' })
    report({ ...identity, heartbeat, logging, forged, openSession, mint, initConfig })
    return
  }

  report({ connected: false, error: { message: `unknown mode: ${mode}` } })
  Bare.exit(1)
}

run().catch((error: unknown) => {
  report({ connected: false, error: describeError(error) })
  Bare.exit(1)
})
