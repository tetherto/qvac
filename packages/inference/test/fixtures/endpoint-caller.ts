// A caller process of the runtime endpoint tests. It runs no engine.
//
// argv: <mode> <descriptorFile> <resultFile> [extra]
//   watcher    Calls `embed` and `getRuntimeCapabilities`, opens the runtime's
//              log stream and a two-way echo, calls `heartbeat` while both
//              are open, writes <resultFile>.ready and appends each log
//              message to <resultFile>.log. When the log stream fails it reads
//              the echo to its end, makes one more call and writes the three
//              errors to <resultFile>.
//   restricted Makes calls its empty grant does not cover, calls only the
//              owner may make and calls with a signal that already aborted,
//              closes its session and calls once more.
//   connect    Connects, writes the outcome and exits.
//   streamer   Runs a two-way echo, then opens a `wait` stream with the request
//              id SHARED_REQUEST_ID and writes <resultFile>.ready. When
//              <resultFile>.cancel exists it cancels that request.
//   victim     Opens a `wait` stream, writes <resultFile>.ready and waits to be
//              killed.
//   limited    Opens a `wait` stream, then a second one, which its session's
//              limit of one active request refuses. Writes the refusal to
//              <resultFile>.ready and waits to be killed.
//   other      Cancels SHARED_REQUEST_ID, which another session runs, and opens
//              a two-way request its grant does not cover.
//   forger     Opens a log stream naming the session <extra>, which may use it.
//   wrong-version
//              Sends `hello` with a protocol version, and then a protocol name,
//              the runtime does not speak, then a request without a handshake.
//              Connects again with the same token.
//   wrong-proof
//              Completes `hello`, sends a proof made without the token, then
//              connects again with the same token.
//   relayed    Connects through <extra>, another path to the runtime's socket.
//   full       Holds MAX_ENDPOINT_CONNECTIONS connections in the handshake,
//              connects, ends one of them and connects again.
// Every mode writes its outcomes to <resultFile> and exits.
import fs from 'bare-fs'
import Pipe from 'bare-pipe'
import RPC from 'bare-rpc'
import { connectSession, LOG_ID, type EndpointSession } from '@/index'
import { bareEndpointCrypto } from '@/endpoint/bare-crypto'
import {
  ENDPOINT_HELLO,
  ENDPOINT_PROTOCOL,
  ENDPOINT_PROTOCOL_VERSION,
  ENDPOINT_PROVE,
  MAX_ENDPOINT_CONNECTIONS,
  NONCE_BYTES,
  computeProof,
  deriveTokenKeys,
  encodeSessionDescriptor,
  fromHex,
  parseSessionDescriptor,
  toHex,
  type SessionDescriptor
} from '@/endpoint/protocol'
import type { Request } from '@/schemas/index'
import { ENDPOINT_MODEL_ID, ENDPOINT_MODEL_TYPE } from './endpoint-plugin'

const SHARED_REQUEST_ID = 'shared-request-id'

const [mode, descriptorFile, resultFile, extra] = Bare.argv.slice(2)

type Json = Record<string, unknown>

function report(result: Json): void {
  fs.writeFileSync(resultFile!, JSON.stringify(result))
}

function describeError(error: unknown): Json {
  const e = error as Json & { constructor?: { name?: string } }
  return {
    class: e?.constructor?.name,
    name: e?.['name'],
    code: e?.['code'],
    message: e?.['message'],
    reason: e?.['reason'],
    recoverable: e?.['recoverable'],
    typedFields: e?.['typedFields']
  }
}

async function outcome(call: () => Promise<unknown>): Promise<Json> {
  try {
    return { ok: true, value: await call() }
  } catch (error) {
    return { ok: false, error: describeError(error) }
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const asRequest = (request: Json) => request as unknown as Request

const waitRequest = (requestId: string, sessionId?: string) =>
  asRequest({
    type: 'pluginInvokeStream',
    modelId: ENDPOINT_MODEL_ID,
    handler: 'wait',
    params: {},
    requestId,
    ...(sessionId && { sessionId })
  })

async function connectOutcome(descriptor: string): Promise<Json> {
  try {
    const session = await connectSession(descriptor, { client: mode })
    const result = {
      connected: true,
      sessionId: session.sessionId,
      grant: session.grant,
      runtimeId: session.runtimeId
    }
    await session.close()
    return result
  } catch (error) {
    return { connected: false, error: describeError(error) }
  }
}

async function echo(session: EndpointSession, chunks: string[]): Promise<Json[]> {
  const call = session.duplex(asRequest({ type: 'transcribeStream', modelId: ENDPOINT_MODEL_ID }))
  for (const chunk of chunks) call.input.write(chunk)
  call.input.end()
  const lines: Json[] = []
  for await (const line of call.responses) lines.push(line as Json)
  return lines
}

async function runWatcher(session: EndpointSession): Promise<Json> {
  const embed = await session.request(
    asRequest({ type: 'embed', modelId: ENDPOINT_MODEL_ID, text: 'four' })
  )
  const capabilities = await session.request(asRequest({ type: 'getRuntimeCapabilities' }))
  const logs = session.stream(asRequest({ type: 'loggingStream', id: LOG_ID }))
  // Left open, so the runtime going away ends it with its input still open.
  const echoing = session.duplex(
    asRequest({ type: 'transcribeStream', modelId: ENDPOINT_MODEL_ID })
  )
  echoing.input.write('a')
  await echoing.responses.next()
  const heartbeat = await session.request(asRequest({ type: 'heartbeat' }))
  fs.writeFileSync(
    `${resultFile!}.ready`,
    JSON.stringify({
      sessionId: session.sessionId,
      grant: session.grant,
      embed,
      capabilities,
      heartbeat
    })
  )
  let streamError: Json | undefined
  try {
    for await (const log of logs) {
      fs.appendFileSync(`${resultFile!}.log`, `${String((log as Json)['message'])}\n`)
    }
  } catch (error) {
    streamError = describeError(error)
  }
  let duplexError: Json | undefined
  try {
    for await (const _ of echoing.responses) void _
  } catch (error) {
    duplexError = describeError(error)
  }
  const later = await outcome(() => session.request(asRequest({ type: 'heartbeat' })))
  return { sessionId: session.sessionId, streamError, duplexError, later }
}

async function runRestricted(session: EndpointSession): Promise<Json> {
  const call = (request: Json) => outcome(() => session.request(asRequest(request)))
  const heartbeat = await call({ type: 'heartbeat' })
  const embed = await call({ type: 'embed', modelId: ENDPOINT_MODEL_ID, text: 'four' })
  const logging = await outcome(async () => {
    for await (const log of session.stream(asRequest({ type: 'loggingStream', id: LOG_ID }))) {
      return log
    }
    return undefined
  })
  const load = await call({
    type: 'loadModel',
    modelSrc: '/tmp/endpoint-test.bin',
    modelType: ENDPOINT_MODEL_TYPE
  })
  const mint = await call({ type: 'mintSessionToken', grant: [] })
  const openSession = await call({ type: 'openSession', sessionId: 'made-up' })
  const suspend = await call({ type: 'suspend' })
  const aborted = { aborted: true, addEventListener() {}, removeEventListener() {} }
  // Sent, the request would be refused; not sent, it fails as aborted.
  const abortedRequest = await outcome(() =>
    session.request(asRequest({ type: 'embed', modelId: ENDPOINT_MODEL_ID, text: 'four' }), {
      signal: aborted
    })
  )
  const abortedStream = await outcome(async () => {
    const answers: unknown[] = []
    for await (const answer of session.stream(waitRequest('aborted'), { signal: aborted })) {
      answers.push(answer)
    }
    return answers
  })
  await session.close()
  const afterClose = await call({ type: 'heartbeat' })
  return {
    sessionId: session.sessionId,
    grant: session.grant,
    heartbeat,
    embed,
    logging,
    load,
    mint,
    openSession,
    suspend,
    abortedRequest,
    abortedStream,
    afterClose
  }
}

async function runStreamer(session: EndpointSession): Promise<Json> {
  const echoed = await echo(session, ['a', 'b'])
  const waiting = session.stream(waitRequest(SHARED_REQUEST_ID))
  const first = await waiting.next()
  fs.writeFileSync(
    `${resultFile!}.ready`,
    JSON.stringify({ sessionId: session.sessionId, echoed, first: first.value })
  )
  const ended = outcome(async () => {
    for await (const _ of waiting) void _
  })
  while (!fs.existsSync(`${resultFile!}.cancel`)) await sleep(25)
  const cancel = await session.request(
    asRequest({ type: 'cancel', operation: 'request', requestId: SHARED_REQUEST_ID })
  )
  const stream = await ended
  // The connection and the session outlive the cancelled request.
  const heartbeat = await session.request(asRequest({ type: 'heartbeat' }))
  return { sessionId: session.sessionId, cancel, stream, heartbeat }
}

async function runVictim(session: EndpointSession): Promise<Json> {
  const waiting = session.stream(waitRequest(SHARED_REQUEST_ID))
  await waiting.next()
  fs.writeFileSync(`${resultFile!}.ready`, JSON.stringify({ sessionId: session.sessionId }))
  await new Promise(() => {})
  return {}
}

async function runLimited(session: EndpointSession): Promise<Json> {
  const waiting = session.stream(waitRequest('limited-1'))
  await waiting.next()
  const refused = await outcome(async () => {
    for await (const answer of session.stream(waitRequest('limited-2'))) return answer
    return undefined
  })
  fs.writeFileSync(
    `${resultFile!}.ready`,
    JSON.stringify({ sessionId: session.sessionId, refused })
  )
  await new Promise(() => {})
  return {}
}

async function runOther(session: EndpointSession): Promise<Json> {
  const cancel = await session.request(
    asRequest({ type: 'cancel', operation: 'request', requestId: SHARED_REQUEST_ID })
  )
  const duplex = await echo(session, ['a'])
  return { sessionId: session.sessionId, cancel, duplex }
}

async function runForger(session: EndpointSession): Promise<Json> {
  const forged = await outcome(async () => {
    const logs = session.stream(asRequest({ type: 'loggingStream', id: LOG_ID, sessionId: extra! }))
    for await (const log of logs) return log
    return undefined
  })
  return { sessionId: session.sessionId, forged }
}

// ---- bare-rpc without the client of this package ----

interface RawConnection {
  pipe: Pipe
  rpc: RPC
  /** Resolves when the runtime has ended the connection. */
  closed: Promise<boolean>
}

function rawConnection(address: string): RawConnection {
  const pipe = Pipe.createConnection(address)
  pipe.on('error', () => {})
  const closed = new Promise<boolean>((resolve) => {
    pipe.once('end', () => resolve(true))
    pipe.once('close', () => resolve(true))
  })
  return { pipe, rpc: new RPC(pipe, () => {}), closed }
}

async function rawCall(rpc: RPC, body: Json): Promise<Json> {
  const req = rpc.request(0)
  req.send(JSON.stringify(body), 'utf-8')
  try {
    return JSON.parse(String(await req.reply('utf-8'))) as Json
  } catch (error) {
    return { unanswered: true, code: (error as { code?: string }).code }
  }
}

const closedWithin = (connection: RawConnection) =>
  Promise.race([connection.closed, sleep(3000).then(() => false)])

function hello(descriptor: SessionDescriptor, overrides: Json, nonce: string): Json {
  const { tokenId } = deriveTokenKeys(fromHex(descriptor.token)!, bareEndpointCrypto.hmac)
  return {
    type: ENDPOINT_HELLO,
    protocol: ENDPOINT_PROTOCOL,
    version: ENDPOINT_PROTOCOL_VERSION,
    tokenId: toHex(tokenId),
    nonce,
    ...overrides
  }
}

async function runWrongVersion(text: string): Promise<Json> {
  const descriptor = parseSessionDescriptor(text)
  const nonce = toHex(bareEndpointCrypto.randomBytes(NONCE_BYTES))

  const first = rawConnection(descriptor.address)
  const version = await rawCall(first.rpc, hello(descriptor, { version: 99 }, nonce))
  const closedAfterRefusal = await closedWithin(first)
  first.pipe.destroy()

  const second = rawConnection(descriptor.address)
  const name = await rawCall(second.rpc, hello(descriptor, { protocol: 'another' }, nonce))
  second.pipe.destroy()

  const third = rawConnection(descriptor.address)
  const early = await rawCall(third.rpc, { type: 'heartbeat' })
  const closedAfterEarlyRequest = await closedWithin(third)
  third.pipe.destroy()

  return {
    version,
    name,
    early,
    closedAfterRefusal,
    closedAfterEarlyRequest,
    retry: await connectOutcome(text)
  }
}

async function runWrongProof(text: string): Promise<Json> {
  const descriptor = parseSessionDescriptor(text)
  const { hmac } = bareEndpointCrypto
  const { key } = deriveTokenKeys(fromHex(descriptor.token)!, hmac)
  const nonce = toHex(bareEndpointCrypto.randomBytes(NONCE_BYTES))
  const connection = rawConnection(descriptor.address)
  const answer = await rawCall(connection.rpc, hello(descriptor, {}, nonce))
  const runtimeNonce = String(answer['nonce'])
  const runtimeProved =
    answer['proof'] === computeProof(hmac, key, 'runtime', descriptor.address, nonce, runtimeNonce)
  // A key that was not derived from the token.
  const proof = computeProof(
    hmac,
    new Uint8Array(32),
    'caller',
    descriptor.address,
    nonce,
    runtimeNonce
  )
  const refused = await rawCall(connection.rpc, { type: ENDPOINT_PROVE, proof })
  const closedAfterRefusal = await closedWithin(connection)
  connection.pipe.destroy()
  return { runtimeProved, refused, closedAfterRefusal, retry: await connectOutcome(text) }
}

async function runFull(text: string): Promise<Json> {
  const descriptor = parseSessionDescriptor(text)
  const held: RawConnection[] = []
  for (let i = 0; i < MAX_ENDPOINT_CONNECTIONS; i++) {
    const connection = rawConnection(descriptor.address)
    // An answer to `hello` means the runtime counts the connection.
    await rawCall(
      connection.rpc,
      hello(descriptor, {}, toHex(bareEndpointCrypto.randomBytes(NONCE_BYTES)))
    )
    held.push(connection)
  }
  const atLimit = await connectOutcome(text)
  const freed = held.pop()!
  freed.pipe.destroy()
  await freed.closed
  // The runtime frees the slot when it sees the close, which can come after
  // this side's close; `capacity` is recoverable, so a caller retries.
  let afterOneEnded = await connectOutcome(text)
  for (
    let i = 0;
    i < 40 && (afterOneEnded['error'] as Json | undefined)?.['reason'] === 'capacity';
    i++
  ) {
    await new Promise<void>((resolve) => setTimeout(resolve, 50))
    afterOneEnded = await connectOutcome(text)
  }
  for (const connection of held) connection.pipe.destroy()
  return { atLimit, afterOneEnded }
}

async function run(): Promise<void> {
  const text = fs.readFileSync(descriptorFile!, 'utf8') as unknown as string

  if (mode === 'connect') return report(await connectOutcome(text))
  if (mode === 'wrong-version') return report(await runWrongVersion(text))
  if (mode === 'wrong-proof') return report(await runWrongProof(text))
  if (mode === 'full') return report(await runFull(text))
  if (mode === 'relayed') {
    // The alias reaches the runtime's socket, as a process that passes the
    // messages on would. The runtime's proof covers the address it listens on.
    const relayed = encodeSessionDescriptor({ ...parseSessionDescriptor(text), address: extra! })
    return report({
      throughAlias: await connectOutcome(relayed),
      retry: await connectOutcome(text)
    })
  }

  const session = await connectSession(text, { client: mode })
  if (mode === 'watcher') report(await runWatcher(session))
  else if (mode === 'restricted') report(await runRestricted(session))
  else if (mode === 'streamer') report(await runStreamer(session))
  else if (mode === 'victim') report(await runVictim(session))
  else if (mode === 'limited') report(await runLimited(session))
  else if (mode === 'other') report(await runOther(session))
  else if (mode === 'forger') report(await runForger(session))
  else throw new Error(`unknown mode: ${mode}`)
  await session.close()
}

run().then(
  () => Bare.exit(0),
  (error: unknown) => {
    report({ failed: true, error: describeError(error) })
    Bare.exit(1)
  }
)
