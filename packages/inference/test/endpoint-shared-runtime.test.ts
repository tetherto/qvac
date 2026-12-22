import test from 'brittle'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import Pipe from 'bare-pipe'
import { spawn, type Subprocess } from 'bare-subprocess'
import { connectSession } from '@/index'
import { encodeSessionDescriptor, parseSessionDescriptor } from '@/endpoint/protocol'
import { refuseCallerConnection } from '@/endpoint/caller-connection'
import { ERROR_CODES } from '@/schemas/errors'
import { embeddingOf } from './fixtures/endpoint-plugin'

// One owner process that runs the engine and shares it with `mintSessionToken`,
// and caller processes connected to it at the same time, each as the session
// its token opened. The plugin needs no native addon.

// The suite runs from the package root, so the compiled children sit here.
const fixture = (name: string) => path.resolve(os.cwd(), `test/dist/test/fixtures/${name}.js`)
const OWNER_SCRIPT = fixture('endpoint-owner')
const CALLER_SCRIPT = fixture('endpoint-caller')
const LIFECYCLE_FIRST_SCRIPT = fixture('endpoint-lifecycle-first')
const BARE = Bare.argv[0] ?? 'bare'

const SHARED_REQUEST_ID = 'shared-request-id'

type Json = Record<string, unknown>

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function waitUntil(condition: () => boolean, what: string, timeoutMs = 15_000) {
  const start = Date.now()
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`)
    await sleep(25)
  }
}

function readText(file: string): string {
  return fs.readFileSync(file, 'utf8') as unknown as string
}

async function resultOf(file: string, what: string): Promise<Json> {
  // The child writes the file in one call; a read between create and write sees it empty.
  await waitUntil(() => fs.existsSync(file) && fs.statSync(file).size > 0, what)
  return JSON.parse(readText(file)) as Json
}

const errorOf = (outcome: unknown): Json => ((outcome as Json)['error'] ?? {}) as Json
const typedOf = (outcome: unknown): Json => (errorOf(outcome)['typedFields'] ?? {}) as Json

interface Child {
  process: Subprocess
  exited: Promise<void>
  alive: () => boolean
}

function start(script: string, args: string[]): Child {
  const child = spawn(BARE, [script, ...args], { stdio: ['ignore', 'ignore', 'inherit'] })
  let alive = true
  const exited = new Promise<void>((resolve) =>
    child.on('exit', () => {
      alive = false
      resolve()
    })
  )
  return { process: child, exited, alive: () => alive }
}

// Ends the process without letting it run any shutdown code, as a crash does.
function forceKill(child: Child): void {
  os.kill(child.process.pid, 'SIGKILL')
}

interface Processes {
  /** Home folder of the owner. A socket path has a length limit, so it is short. */
  home: string
  /** Folder for the files the processes exchange with the test. */
  work: string
  startOwner(): Promise<{
    owner: Child
    /** What `mintSessionToken` returned, by token name. */
    access: Record<string, Json>
    closeFile: string
    /** One line "<sessionId> <requestId>" per `wait` stream the engine aborted. */
    abortedFile: string
    /** Created to ask the owner for `getSessionUsage`; the answer is `<usageFile>.json`. */
    usageFile: string
  }>
  /** Runs the owner process in `mode` and returns what it wrote. */
  runOwner(mode: string): Promise<Json>
  /** Starts a caller process with the descriptor of `access` and returns its result file. */
  startCaller(mode: string, access: Json, ...rest: string[]): { child: Child; resultFile: string }
}

/** Runs `body` with child processes that are killed, and folders that are removed, however it ends. */
async function withProcesses(
  t: { fail(message: string): void },
  body: (processes: Processes) => Promise<void>
): Promise<void> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qv-'))
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'qv-work-'))
  const children: Child[] = []
  let callers = 0

  const processes: Processes = {
    home,
    work,
    async startOwner() {
      const resultFile = path.join(work, 'owner.json')
      const owner = start(OWNER_SCRIPT, [home, resultFile])
      children.push(owner)
      const minted = await resultOf(resultFile, 'the owner to mint')
      if (minted['ok'] !== true) throw new Error(`the owner failed: ${String(minted['error'])}`)
      return {
        owner,
        access: minted['access'] as Record<string, Json>,
        closeFile: `${resultFile}.close`,
        abortedFile: `${resultFile}.aborted`,
        usageFile: `${resultFile}.usage`
      }
    },
    async runOwner(mode) {
      const resultFile = path.join(work, `owner-${mode}.json`)
      const owner = start(OWNER_SCRIPT, [home, resultFile, mode])
      children.push(owner)
      return resultOf(resultFile, `the owner to finish ${mode}`)
    },
    startCaller(mode, access, ...rest) {
      const name = `${mode}-${callers++}`
      const descriptorFile = path.join(work, `${name}.descriptor`)
      fs.writeFileSync(descriptorFile, access['descriptor'] as string, { mode: 0o600 })
      const resultFile = path.join(work, `${name}.json`)
      const child = start(CALLER_SCRIPT, [mode, descriptorFile, resultFile, ...rest])
      children.push(child)
      return { child, resultFile }
    }
  }

  try {
    await body(processes)
  } catch (error) {
    t.fail(error instanceof Error ? error.message : String(error))
  } finally {
    for (const child of children) if (child.alive()) forceKill(child)
    await Promise.all(children.map((child) => child.exited))
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(work, { recursive: true, force: true })
  }
}

test('two caller processes share one runtime, each limited to its grant', async (t) => {
  t.timeout(60_000)

  await withProcesses(t, async ({ startOwner, startCaller }) => {
    const { owner, access } = await startOwner()

    const watcherProcess = startCaller('watcher', access['watcher']!)
    const watcher = await resultOf(`${watcherProcess.resultFile}.ready`, 'the watcher to connect')
    const restricted = await resultOf(
      startCaller('restricted', access['restricted']!).resultFile,
      'the restricted caller to finish its calls'
    )

    t.comment('one runtime, two sessions')
    t.is(watcher['sessionId'], access['watcher']!['sessionId'], 'the watcher runs as its token')
    t.is(restricted['sessionId'], access['restricted']!['sessionId'])
    t.alike(watcher['grant'], [
      'embedding/embed',
      'runtime/loggingStream',
      'transcription/transcribeStream'
    ])
    t.alike(restricted['grant'], [], 'the session reports the grant the owner gave the token')

    t.comment('granted calls')
    t.alike(
      (watcher['embed'] as Json)['embedding'],
      embeddingOf('four'),
      'embed runs on the runtime'
    )
    const capabilities = (watcher['capabilities'] as Json)['capabilities'] as Json[]
    t.ok(
      capabilities.some((capability) => capability['id'] === 'embedding'),
      'the capability report'
    )
    t.is((watcher['heartbeat'] as Json)['type'], 'heartbeat', 'a reply while a stream is open')
    t.is(
      ((restricted['heartbeat'] as Json)['value'] as Json)['type'],
      'heartbeat',
      'a call that needs no permission runs with an empty grant'
    )

    t.comment('refused calls')
    t.is(errorOf(restricted['embed'])['code'], ERROR_CODES.CAPABILITY_NOT_GRANTED)
    t.is(typedOf(restricted['embed'])['required'], 'embedding/embed')
    t.is(typedOf(restricted['embed'])['sessionId'], restricted['sessionId'])
    t.is(errorOf(restricted['logging'])['code'], ERROR_CODES.CAPABILITY_NOT_GRANTED, 'a stream')
    t.is(typedOf(restricted['load'])['required'], 'runtime/loadModel')
    t.is(errorOf(restricted['mint'])['code'], ERROR_CODES.OWNER_ONLY, 'a caller mints no tokens')
    t.is(errorOf(restricted['openSession'])['code'], ERROR_CODES.OWNER_ONLY, 'nor opens sessions')
    t.is(errorOf(restricted['suspend'])['code'], ERROR_CODES.OWNER_ONLY, 'nor suspends the runtime')

    t.comment('a signal that aborted before the call')
    t.is(errorOf(restricted['abortedRequest'])['name'], 'AbortError', 'the request is not sent')
    t.alike(
      restricted['abortedStream'],
      { ok: true, value: [] },
      'the stream is not sent and yields nothing'
    )

    t.comment('a caller that closes its session')
    t.is(errorOf(restricted['afterClose'])['class'], 'EndpointConnectionLostError')
    t.is(errorOf(restricted['afterClose'])['recoverable'], false)
    const logFile = `${watcherProcess.resultFile}.log`
    const closedLine = `Session closed: ${String(restricted['sessionId'])}`
    await waitUntil(
      () => fs.existsSync(logFile) && readText(logFile).includes(closedLine),
      'the watcher to see the restricted session close'
    )
    t.pass('the runtime closed that session, and the stream of the other caller reported it')
    t.absent(fs.existsSync(watcherProcess.resultFile), 'the watcher has not lost its connection')

    t.comment('a token opens one session, once')
    const reused = await resultOf(
      startCaller('connect', access['restricted']!).resultFile,
      'the reused token to be answered'
    )
    t.is(reused['connected'], false)
    t.is(errorOf(reused)['class'], 'SessionTokenRejectedError')

    t.comment('the runtime sets the session of a connection')
    const forger = await resultOf(
      startCaller('forger', access['spare']!, watcher['sessionId'] as string).resultFile,
      'the forger to finish'
    )
    t.is(
      errorOf(forger['forged'])['code'],
      ERROR_CODES.CAPABILITY_NOT_GRANTED,
      'naming a session that holds the permission changes nothing'
    )
    t.is(typedOf(forger['forged'])['sessionId'], forger['sessionId'])

    t.comment('the owner process is killed')
    forceKill(owner)
    await owner.exited
    const lost = await resultOf(watcherProcess.resultFile, 'the watcher to report the lost runtime')
    t.is((lost['streamError'] as Json)['class'], 'EndpointConnectionLostError', 'the stream fails')
    t.is(
      (lost['duplexError'] as Json)['class'],
      'EndpointConnectionLostError',
      'an open two-way stream fails the same way'
    )
    t.is(errorOf(lost['later'])['class'], 'EndpointConnectionLostError', 'and a later call')
  })
})

test('a cancel, a two-way stream and a killed caller reach only their own session', async (t) => {
  t.timeout(60_000)

  await withProcesses(t, async ({ startOwner, startCaller }) => {
    const { owner, access, abortedFile } = await startOwner()

    const streamerProcess = startCaller('streamer', access['streamer']!)
    const streamer = await resultOf(
      `${streamerProcess.resultFile}.ready`,
      'the streamer to get the first chunk of its stream'
    )

    t.comment('two-way stream')
    t.is(
      (streamer['echoed'] as Json[]).map((line) => line['text'] ?? '').join(''),
      'ab',
      'the input sent after the request came back on the response stream'
    )
    t.is(((streamer['first'] as Json)['result'] as Json)['n'], 1, 'the first chunk of a stream')

    t.comment('another session cancels the same request id')
    const other = await resultOf(
      startCaller('other', access['other']!).resultFile,
      'the other caller to finish its calls'
    )
    t.is((other['cancel'] as Json)['cancelled'], 0, 'it cancels nothing')
    t.absent(fs.existsSync(abortedFile), 'the stream of the first session keeps running')
    const refused = (other['duplex'] as Json[])[0]!
    t.is(refused['code'], ERROR_CODES.CAPABILITY_NOT_GRANTED, 'a two-way request outside the grant')
    t.is((refused['typedFields'] as Json)['sessionId'], other['sessionId'])

    t.comment('the session that owns the request cancels it')
    fs.writeFileSync(`${streamerProcess.resultFile}.cancel`, '')
    const done = await resultOf(streamerProcess.resultFile, 'the cancelled stream to end')
    t.is((done['cancel'] as Json)['cancelled'], 1)
    t.is(
      readText(abortedFile),
      `${String(streamer['sessionId'])} ${SHARED_REQUEST_ID}\n`,
      'the engine aborted the handler of that session and request'
    )
    t.is((done['heartbeat'] as Json)['type'], 'heartbeat', 'the connection serves a later call')

    t.comment('a caller is killed during a request')
    const victimProcess = startCaller('victim', access['victim']!)
    const victim = await resultOf(`${victimProcess.resultFile}.ready`, 'the victim to start')
    forceKill(victimProcess.child)
    await victimProcess.child.exited
    const abortedLine = `${String(victim['sessionId'])} ${SHARED_REQUEST_ID}\n`
    await waitUntil(
      () => fs.existsSync(abortedFile) && readText(abortedFile).endsWith(abortedLine),
      'the engine to abort the stream of the killed caller'
    )
    t.pass('the engine aborted the request the killed caller left running')
    const later = await resultOf(
      startCaller('connect', access['unused']!).resultFile,
      'a later caller to connect'
    )
    t.is(later['connected'], true, 'the runtime accepts another caller afterwards')
    t.ok(owner.alive(), 'the owner process is still running')
  })
})

test('a session’s limit refuses its extra request, and a killed caller leaves no usage behind', async (t) => {
  t.timeout(60_000)

  await withProcesses(t, async ({ startOwner, startCaller }) => {
    const { access, abortedFile, usageFile } = await startOwner()
    const usage = async (): Promise<Json[]> => {
      fs.rmSync(`${usageFile}.json`, { force: true })
      fs.writeFileSync(usageFile, '')
      return (await resultOf(`${usageFile}.json`, 'the owner to report usage'))[
        'sessions'
      ] as Json[]
    }

    const limitedProcess = startCaller('limited', access['limited']!)
    const limited = await resultOf(`${limitedProcess.resultFile}.ready`, 'the limited caller')
    const sessionId = String(limited['sessionId'])

    t.comment('the second request of a session limited to one')
    t.is(errorOf(limited['refused'])['code'], ERROR_CODES.SESSION_LIMIT_EXCEEDED)
    t.is(typedOf(limited['refused'])['limit'], 'maxActiveRequests')
    t.is(typedOf(limited['refused'])['recoverable'], true, 'the caller may try again later')

    t.comment('the owner’s usage report')
    const session = (await usage()).find((entry) => entry['sessionId'] === sessionId)
    t.alike(session?.['limits'], { maxActiveRequests: 1, maxQueuedRequests: 0 })
    t.is(session?.['activeRequests'], 1)
    t.is(session?.['queuedRequests'], 0)
    t.alike(
      (session?.['requests'] as Json[]).map((request) => request['requestId']),
      ['limited-1'],
      'the refused request is not in the report'
    )

    t.comment('the caller is killed during its request')
    forceKill(limitedProcess.child)
    await limitedProcess.child.exited
    await waitUntil(
      () => fs.existsSync(abortedFile) && readText(abortedFile).includes(`${sessionId} limited-1`),
      'the engine to abort the request of the killed caller'
    )
    let left: Json[] = await usage()
    while (left.some((entry) => entry['sessionId'] === sessionId)) {
      await sleep(50)
      left = await usage()
    }
    t.pass('the lost session is gone from the usage report')
  })
})

test('a connection that breaks the contract is refused and spends no token', async (t) => {
  t.timeout(60_000)

  await withProcesses(t, async ({ work, startOwner, startCaller }) => {
    const { access } = await startOwner()
    const run = (mode: string, token: string, ...rest: string[]) =>
      resultOf(startCaller(mode, access[token]!, ...rest).resultFile, `the ${mode} caller`)

    t.comment('protocol version and name')
    const version = await run('wrong-version', 'restricted')
    t.is((version['version'] as Json)['code'], ERROR_CODES.ENDPOINT_PROTOCOL_INCOMPATIBLE)
    t.is((version['name'] as Json)['code'], ERROR_CODES.ENDPOINT_PROTOCOL_INCOMPATIBLE)
    t.is(version['closedAfterRefusal'], true, 'the runtime ends a connection it refused')
    t.is(
      (version['early'] as Json)['code'],
      ERROR_CODES.ENDPOINT_PROTOCOL_INCOMPATIBLE,
      'a request before the handshake is refused'
    )
    t.is(version['closedAfterEarlyRequest'], true)
    t.is((version['retry'] as Json)['connected'], true, 'the same token still connects')
    t.is((version['retry'] as Json)['sessionId'], access['restricted']!['sessionId'])

    t.comment('a caller that does not hold the token')
    const proof = await run('wrong-proof', 'unused')
    t.is(proof['runtimeProved'], true, 'the runtime proves that it holds the token')
    t.is((proof['refused'] as Json)['code'], ERROR_CODES.SESSION_TOKEN_REJECTED)
    t.is(proof['closedAfterRefusal'], true)
    t.is((proof['retry'] as Json)['connected'], true, 'a wrong proof does not spend the token')

    if (os.platform() !== 'win32') {
      t.comment('a runtime reached at another address than the descriptor names')
      const alias = path.join(work, 'alias')
      fs.symlinkSync(
        parseSessionDescriptor(access['spare']!['descriptor'] as string).address,
        alias
      )
      const relayed = await run('relayed', 'spare', alias)
      t.is((relayed['throughAlias'] as Json)['connected'], false)
      t.is(errorOf(relayed['throughAlias'])['reason'], 'wrong-runtime')
      t.is((relayed['retry'] as Json)['connected'], true, 'and the caller sent no proof of its own')
    }
  })
})

test('a runtime at its connection limit refuses a caller with reason capacity', async (t) => {
  t.timeout(60_000)

  await withProcesses(t, async ({ startOwner, startCaller }) => {
    const { access } = await startOwner()
    const full = await resultOf(
      startCaller('full', access['unused']!).resultFile,
      'the caller to fill the runtime'
    )
    const atLimit = full['atLimit'] as Json
    t.is(atLimit['connected'], false)
    t.is(errorOf(atLimit)['code'], ERROR_CODES.ENDPOINT_CONNECT_FAILED)
    t.is(errorOf(atLimit)['reason'], 'capacity')
    t.is(errorOf(atLimit)['recoverable'], true)
    t.is(
      (full['afterOneEnded'] as Json)['connected'],
      true,
      'the same token connects once a connection has ended'
    )
  })
})

test('an owner that closes its runtime ends the connections and removes the socket', async (t) => {
  t.timeout(60_000)

  await withProcesses(t, async ({ home, startOwner, startCaller }) => {
    const { owner, access, closeFile } = await startOwner()
    const watcherProcess = startCaller('watcher', access['watcher']!)
    await resultOf(`${watcherProcess.resultFile}.ready`, 'the watcher to connect')

    const endpointDir = path.join(home, '.qvac', 'runtimes')
    if (os.platform() !== 'win32') {
      t.is(fs.readdirSync(endpointDir).length, 1, 'the runtime listens on one socket file')
      t.is(fs.statSync(endpointDir).mode & 0o777, 0o700, 'only the user can use the directory')
    }

    fs.writeFileSync(closeFile, '')
    await owner.exited
    const lost = await resultOf(watcherProcess.resultFile, 'the watcher to report the lost runtime')
    t.is((lost['streamError'] as Json)['class'], 'EndpointConnectionLostError')
    if (os.platform() !== 'win32') {
      t.is(fs.readdirSync(endpointDir).length, 0, 'the socket file is gone')
    }

    t.comment('a token of the closed runtime opens nothing')
    const late = await resultOf(
      startCaller('connect', access['unused']!).resultFile,
      'the late caller to fail'
    )
    t.is(late['connected'], false)
    t.is(errorOf(late)['class'], 'EndpointConnectFailedError', 'and no runtime is started for it')
    t.is(errorOf(late)['reason'], 'unreachable')
  })
})

test('a caller reaches the runtime that replaced a killed one only with a descriptor the new owner minted', async (t) => {
  t.timeout(60_000)

  await withProcesses(t, async ({ work, startOwner, startCaller }) => {
    const first = await startOwner()
    const watcherProcess = startCaller('watcher', first.access['watcher']!)
    await resultOf(`${watcherProcess.resultFile}.ready`, 'the watcher to connect')

    forceKill(first.owner)
    await first.owner.exited
    const lost = await resultOf(watcherProcess.resultFile, 'the watcher to report the lost runtime')
    t.is(errorOf(lost['later'])['class'], 'EndpointConnectionLostError')
    t.is(errorOf(lost['later'])['recoverable'], false, 'the caller needs a new descriptor')

    fs.rmSync(path.join(work, 'owner.json'))
    const second = await startOwner()
    t.not(
      second.access['unused']!['runtimeId'],
      first.access['unused']!['runtimeId'],
      'the replacement is a new start of the runtime'
    )

    t.comment('a descriptor of the killed runtime opens no session on its replacement')
    const stale = await resultOf(
      startCaller('connect', first.access['unused']!).resultFile,
      'the caller with the old descriptor to fail'
    )
    t.is(stale['connected'], false)
    t.is(errorOf(stale)['class'], 'EndpointConnectFailedError')

    t.comment('a descriptor the new owner minted does')
    const fresh = await resultOf(
      startCaller('connect', second.access['unused']!).resultFile,
      'the caller with the new descriptor to connect'
    )
    t.is(fresh['connected'], true)
    t.is(fresh['sessionId'], second.access['unused']!['sessionId'])
    t.is(fresh['runtimeId'], second.access['unused']!['runtimeId'], 'on the replacement runtime')
  })
})

test('a runtime closed while its first mint is in progress leaves nothing listening', async (t) => {
  t.timeout(60_000)

  await withProcesses(t, async ({ runOwner }) => {
    const result = await runOwner('close-while-minting')
    t.is(result['ok'], true, String(result['error'] ?? ''))
    t.alike(
      result['mint'],
      { minted: false, code: ERROR_CODES.SESSION_ENDPOINT_UNAVAILABLE },
      'the mint fails and starts no listener'
    )
    if (os.platform() !== 'win32') t.alike(result['leftFiles'], [], 'no socket file is left')
  })
})

test('a process that loads the runtime lifecycle first can mint a token', async (t) => {
  t.timeout(60_000)

  await withProcesses(t, async ({ home, work }) => {
    const resultFile = path.join(work, 'lifecycle-first.json')
    start(LIFECYCLE_FIRST_SCRIPT, [home, resultFile])
    const result = await resultOf(resultFile, 'the lifecycle-first owner to finish')
    t.is(result['ok'], true, String(result['error'] ?? ''))
    t.is(result['minted'], true)
  })
})

test('connecting fails within the time limit when the handshake does not finish', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qv-'))
  const address = path.join(dir, 'silent')
  const accepted: Pipe[] = []
  // Accepts connections and never answers.
  const server = Pipe.createServer((pipe) => accepted.push(pipe))
  await new Promise<void>((resolve) => server.listen(address, () => resolve()))
  t.teardown(async () => {
    for (const pipe of accepted) pipe.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const descriptor = encodeSessionDescriptor({ address, token: 'ab'.repeat(32), runtimeId: 'r' })
  const started = Date.now()
  await t.exception(
    () => connectSession(descriptor, { timeoutMs: 300 }),
    /\(timeout\)/,
    'the connect fails with reason timeout'
  )
  t.ok(Date.now() - started < 2000, 'within the time limit')
  try {
    await connectSession(descriptor, { timeoutMs: 300 })
  } catch (error) {
    t.is((error as { recoverable?: boolean }).recoverable, true, 'a timeout is recoverable')
  }
})

test('a connection the runtime refuses past its connection limit fails as capacity', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qv-'))
  const address = path.join(dir, 'full')
  // Refuses every connection, as the listener does past its connection limit.
  const server = Pipe.createServer((pipe) => {
    refuseCallerConnection(pipe, { onClosed: () => {} })
  })
  await new Promise<void>((resolve) => server.listen(address, () => resolve()))
  t.teardown(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const descriptor = encodeSessionDescriptor({ address, token: 'ab'.repeat(32), runtimeId: 'r' })
  const error = (await connectSession(descriptor, { timeoutMs: 2000 }).catch(
    (caught: unknown) => caught
  )) as { code?: number; reason?: string; recoverable?: boolean }
  t.is(error.code, ERROR_CODES.ENDPOINT_CONNECT_FAILED, 'an EndpointConnectFailedError')
  t.is(error.reason, 'capacity')
  t.is(error.recoverable, true, 'the token is unused, so connecting again can succeed')
})

test('a connection closed on accept fails as unreachable', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qv-'))
  const address = path.join(dir, 'full')
  // Closes every connection as it accepts it, without a refusal.
  const server = Pipe.createServer((pipe) => {
    pipe.on('error', () => {})
    pipe.destroy()
  })
  await new Promise<void>((resolve) => server.listen(address, () => resolve()))
  t.teardown(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const descriptor = encodeSessionDescriptor({ address, token: 'ab'.repeat(32), runtimeId: 'r' })
  const error = (await connectSession(descriptor, { timeoutMs: 2000 }).catch(
    (caught: unknown) => caught
  )) as { code?: number; reason?: string }
  t.is(error.code, ERROR_CODES.ENDPOINT_CONNECT_FAILED, 'an EndpointConnectFailedError')
  t.is(error.reason, 'unreachable')
  t.is((error as { recoverable?: boolean }).recoverable, false)
})

test('a socket that opens after the time limit sends no handshake', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qv-'))
  const address = path.join(dir, 'late')
  const accepted: Pipe[] = []
  const received: string[] = []
  const server = Pipe.createServer((pipe) => {
    accepted.push(pipe)
    pipe.on('data', (data: unknown) => received.push(String(data)))
    pipe.on('error', () => {})
  })
  await new Promise<void>((resolve) => server.listen(address, () => resolve()))
  t.teardown(async () => {
    for (const pipe of accepted) pipe.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const descriptor = encodeSessionDescriptor({ address, token: 'ab'.repeat(32), runtimeId: 'r' })
  const connecting = connectSession(descriptor, { timeoutMs: 0 })
  // Holding the thread past the time limit makes the timer run before the
  // event loop reports the open socket: the event loop runs due timers first.
  const until = Date.now() + 50
  while (Date.now() < until) {
    // Busy wait: no callback may run until the time limit has passed.
  }
  await t.exception(() => connecting, /\(timeout\)/, 'the connect fails with reason timeout')
  await new Promise<void>((resolve) => setTimeout(resolve, 300))
  t.alike(received, [], 'the socket that opened late sent nothing, so a token stays unused')
})
