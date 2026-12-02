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
//   streamer Runs a duplex echo, then opens a `wait` stream with the request id
//            SHARED_REQUEST_ID and writes <resultFile>.ready. When
//            <resultFile>.cancel exists it cancels that request, and writes
//            <resultFile> when the stream has ended.
//   other    Cancels SHARED_REQUEST_ID, which another session runs, and opens
//            a duplex request its grant does not cover. Writes both outcomes
//            to <resultFile> and exits.
//   old-protocol
//            Sends `hello` with a protocol version the runtime does not speak,
//            then connects again with the same token and the right version.
//   generated-client
//            Connects with the client class the hrpc builder generated and
//            makes one call of each command. Writes the outcomes to
//            <resultFile> and exits.
//   commands Sends a command outside the contract and requests on commands
//            that do not fit them. Writes the outcomes to <resultFile> and
//            exits.
import Buffer from 'bare-buffer'
import fs from 'bare-fs'
import Pipe from 'bare-pipe'
import RPC from 'bare-rpc'
import c from 'compact-encoding'
import { connectEndpoint } from '@/endpoint/connect'
import {
  ENDPOINT_COMMAND,
  ENDPOINT_PROTOCOL_VERSION,
  helloRequestEncoding,
  parseSessionDescriptor
} from '@/endpoint/protocol'
import EndpointRpc from '../../src/endpoint/spec/hrpc/index.js'
import { LOG_ID } from '@/logging/index'
import { ENDPOINT_MODEL_ID } from './endpoint-plugin'

const SHARED_REQUEST_ID = 'shared-request-id'
const GENERATED_CLIENT_REQUEST_ID = 'generated-client-wait'
const UNKNOWN_PROTOCOL_VERSION = 99
const UNDECLARED_COMMAND = 7

const [mode, descriptorFile, resultFile, otherSessionId] = Bare.argv.slice(2)

type Json = Record<string, unknown>

function report(result: Json): void {
  fs.writeFileSync(resultFile!, JSON.stringify(result))
}

function describeError(error: unknown): Json {
  const e = error as { name?: string; message?: string; reason?: string; terminal?: boolean }
  return { name: e?.name, message: e?.message, reason: e?.reason, terminal: e?.terminal }
}

async function call(
  rpc: RPC,
  request: Json,
  command: number = ENDPOINT_COMMAND.call
): Promise<Json> {
  const req = rpc.request(command)
  req.send(JSON.stringify(request), 'utf-8')
  return JSON.parse((await req.reply('utf-8')) as string) as Json
}

async function firstStreamLine(
  rpc: RPC,
  request: Json,
  command: number = ENDPOINT_COMMAND.callStream
): Promise<Json> {
  const req = rpc.request(command)
  req.send(JSON.stringify(request), 'utf-8')
  let buffer = ''
  for await (const chunk of req.createResponseStream({ encoding: 'utf-8' })) {
    buffer += String(chunk)
    const newline = buffer.indexOf('\n')
    if (newline !== -1) return JSON.parse(buffer.slice(0, newline)) as Json
  }
  return { type: 'ended' }
}

function parseLines(text: string): Json[] {
  return text
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as Json)
}

/** Opens a duplex request, sends `chunks` and returns every line of the answer. */
async function duplexLines(rpc: RPC, request: Json, chunks: string[]): Promise<Json[]> {
  const req = rpc.request(ENDPOINT_COMMAND.callDuplex)
  const input = req.createRequestStream()
  const output = req.createResponseStream({ encoding: 'utf-8' })
  input.on('error', () => {})
  input.write(JSON.stringify(request), 'utf-8')
  for (const chunk of chunks) input.write(chunk, 'utf-8')
  input.end()
  let text = ''
  for await (const chunk of output) text += String(chunk)
  return parseLines(text)
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function helloWithUnknownVersion(address: string, token: Uint8Array): Promise<Json> {
  const pipe = Pipe.createConnection(address)
  pipe.on('error', () => {})
  // The pipe allows half-open connections, so the runtime closing its side
  // arrives here as the end of its data.
  const closed = new Promise<void>((resolve) => {
    pipe.once('end', () => resolve())
    pipe.once('close', () => resolve())
  })
  const rpc = new RPC(pipe)
  const hello = rpc.request(ENDPOINT_COMMAND.hello)
  hello.send(
    c.encode(helloRequestEncoding, {
      protocol: UNKNOWN_PROTOCOL_VERSION,
      token,
      client: 'old-protocol'
    }) as never
  )
  let refusal: Json = { answered: true }
  try {
    await hello.reply()
  } catch (error) {
    const e = error as { code?: string; message?: string }
    refusal = { code: e.code, message: e.message }
  }
  // A request on a connection without a session is not answered: the runtime
  // closes the connection.
  const req = rpc.request(ENDPOINT_COMMAND.call)
  req.send(JSON.stringify({ type: 'heartbeat' }), 'utf-8')
  req.reply('utf-8').catch(() => {})
  const closedAfterRequest = await Promise.race([
    closed.then(() => true),
    sleep(3000).then(() => false)
  ])
  pipe.destroy()
  return { ...refusal, closedAfterRequest }
}

const bytes = (value: Json): Uint8Array => Buffer.from(JSON.stringify(value))
const text = (chunk: Uint8Array): string => Buffer.from(chunk).toString()

/**
 * The calls of a client that uses the class the hrpc builder generated, on
 * the hrpc runtime. That runtime has no cancel frame; it stops a stream by
 * destroying its end.
 */
async function runGeneratedClient(address: string, token: Uint8Array): Promise<Json> {
  const pipe = Pipe.createConnection(address)
  pipe.on('error', () => {})
  const rpc = new EndpointRpc(pipe)

  const hello = await rpc.hello({
    protocol: ENDPOINT_PROTOCOL_VERSION,
    token,
    client: 'generated-client'
  })
  const heartbeat = JSON.parse(text(await rpc.call(bytes({ type: 'heartbeat' })))) as Json

  const duplex = rpc.callDuplex()
  duplex.write(bytes({ type: 'transcribeStream', modelId: ENDPOINT_MODEL_ID }))
  duplex.write(Buffer.from('a'))
  duplex.write(Buffer.from('b'))
  duplex.end()
  let echoed = ''
  for await (const chunk of duplex) echoed += text(chunk)

  const waiting = rpc.callStream(
    bytes({
      type: 'pluginInvokeStream',
      modelId: ENDPOINT_MODEL_ID,
      handler: 'wait',
      params: {},
      requestId: GENERATED_CLIENT_REQUEST_ID
    })
  )
  waiting.on('error', () => {})
  let buffered = ''
  let firstLine: Json | undefined
  // Leaving the loop destroys the stream, which is how this client stops it.
  for await (const chunk of waiting) {
    buffered += text(chunk)
    const newline = buffered.indexOf('\n')
    if (newline === -1) continue
    firstLine = JSON.parse(buffered.slice(0, newline)) as Json
    break
  }

  const afterStream = JSON.parse(text(await rpc.call(bytes({ type: 'heartbeat' })))) as Json
  pipe.destroy()
  return {
    sessionId: hello.sessionId,
    grant: hello.grant,
    runtimeId: hello.runtimeId,
    heartbeat,
    echoed: parseLines(echoed),
    firstLine,
    afterStream
  }
}

async function run(): Promise<void> {
  const descriptor = parseSessionDescriptor(fs.readFileSync(descriptorFile!, 'utf8') as string)

  if (mode === 'generated-client') {
    report(await runGeneratedClient(descriptor.address, descriptor.token))
    Bare.exit(0)
  }

  if (mode === 'old-protocol') {
    const refused = await helloWithUnknownVersion(descriptor.address, descriptor.token)
    let second: Json
    try {
      const retry = await connectEndpoint(Pipe.createConnection(descriptor.address), descriptor)
      second = { connected: true, sessionId: retry.sessionId }
      retry.close()
    } catch (error) {
      second = { connected: false, error: describeError(error) }
    }
    report({ refused, second })
    Bare.exit(0)
  }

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
    const req = rpc.request(ENDPOINT_COMMAND.callStream)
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

  if (mode === 'streamer') {
    const echoed = await duplexLines(
      rpc,
      { type: 'transcribeStream', modelId: ENDPOINT_MODEL_ID },
      ['a', 'b']
    )

    const req = rpc.request(ENDPOINT_COMMAND.callStream)
    req.send(
      JSON.stringify({
        type: 'pluginInvokeStream',
        modelId: ENDPOINT_MODEL_ID,
        handler: 'wait',
        params: {},
        requestId: SHARED_REQUEST_ID
      }),
      'utf-8'
    )
    const stream = req.createResponseStream({ encoding: 'utf-8' })
    let text = ''
    let streamError: Json | undefined
    const ended = new Promise<void>((resolve) => {
      stream.on('error', (error: unknown) => {
        streamError = describeError(error)
      })
      stream.on('close', () => resolve())
    })
    stream.on('data', (chunk: unknown) => {
      const first = text === ''
      text += String(chunk)
      if (first) fs.writeFileSync(`${resultFile!}.ready`, JSON.stringify({ ...identity, echoed }))
    })

    const cancelFile = `${resultFile!}.cancel`
    while (!fs.existsSync(cancelFile)) await sleep(25)
    const cancel = await call(rpc, {
      type: 'cancel',
      operation: 'request',
      requestId: SHARED_REQUEST_ID
    })
    await ended
    // The connection and the session outlive the cancelled request.
    const heartbeat = await call(rpc, { type: 'heartbeat' })
    report({ ...identity, cancel, lines: parseLines(text), streamError, heartbeat })
    connection.close()
    Bare.exit(0)
  }

  if (mode === 'commands') {
    const outsideContract = await call(rpc, { type: 'heartbeat' }, UNDECLARED_COMMAND).then(
      () => ({ answered: true }) as Json,
      (error: unknown) => {
        const e = error as { code?: string; message?: string }
        return { code: e.code, message: e.message } as Json
      }
    )
    const streamOnCall = await call(rpc, { type: 'loggingStream', id: LOG_ID })
    const replyOnCallStream = await firstStreamLine(rpc, { type: 'heartbeat' })
    const bodyOnCallDuplex = await firstStreamLine(
      rpc,
      { type: 'heartbeat' },
      ENDPOINT_COMMAND.callDuplex
    )
    // The connection and the session outlive the refused requests.
    const heartbeat = await call(rpc, { type: 'heartbeat' })
    report({
      ...identity,
      outsideContract,
      streamOnCall,
      replyOnCallStream,
      bodyOnCallDuplex,
      heartbeat
    })
    connection.close()
    Bare.exit(0)
  }

  if (mode === 'other') {
    const cancel = await call(rpc, {
      type: 'cancel',
      operation: 'request',
      requestId: SHARED_REQUEST_ID
    })
    const duplex = await duplexLines(
      rpc,
      { type: 'transcribeStream', modelId: ENDPOINT_MODEL_ID },
      ['a']
    )
    report({ ...identity, cancel, duplex })
    connection.close()
    Bare.exit(0)
  }

  report({ connected: false, error: { message: `unknown mode: ${mode}` } })
  Bare.exit(1)
}

run().catch((error: unknown) => {
  report({ connected: false, error: describeError(error) })
  Bare.exit(1)
})
