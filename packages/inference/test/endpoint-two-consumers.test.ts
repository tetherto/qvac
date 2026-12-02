import test from 'brittle'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import { spawn, type Subprocess } from 'bare-subprocess'

// One runtime host process and two caller processes connected to it at the same
// time, each with the session its token selected. No SDK worker and no model:
// `heartbeat` needs no permission and `loggingStream` needs
// `runtime/loggingStream`, so the two cover a reply, a stream and a refusal.

// The suite runs from the package root, so the compiled children sit here.
const HOST_SCRIPT = path.resolve(os.cwd(), 'test/dist/test/fixtures/endpoint-host.js')
const CONSUMER_SCRIPT = path.resolve(os.cwd(), 'test/dist/test/fixtures/endpoint-consumer.js')
const BARE = Bare.argv[0] ?? 'bare'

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
  /** Home folder of the runtime host. A socket path has a length limit, so it is short. */
  home: string
  startHost(): Promise<{
    host: Child
    access: Record<string, Json>
    closeFile: string
    /** One line "<sessionId> <requestId>" per `wait` stream the engine aborted. */
    abortedFile: string
  }>
  /** Starts a caller process with the descriptor of `access` and returns its result file. */
  startCaller(
    mode: string,
    name: string,
    access: Json,
    ...rest: string[]
  ): {
    child: Child
    resultFile: string
  }
}

/** Runs `body` with child processes that are killed, and folders that are removed, however it ends. */
async function withProcesses(
  t: { fail(message: string): void },
  body: (processes: Processes) => Promise<void>
): Promise<void> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qv-'))
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'qv-work-'))
  const children: Child[] = []

  const processes: Processes = {
    home,
    async startHost() {
      const resultFile = path.join(work, 'host.json')
      const host = start(HOST_SCRIPT, [home, resultFile])
      children.push(host)
      const minted = await resultOf(resultFile, 'the host to mint')
      if (minted['ok'] !== true) throw new Error(`the host failed: ${String(minted['error'])}`)
      return {
        host,
        access: minted['access'] as Record<string, Json>,
        closeFile: `${resultFile}.close`,
        abortedFile: `${resultFile}.aborted`
      }
    },
    startCaller(mode, name, access, ...rest) {
      const descriptorFile = path.join(work, `${name}.descriptor`)
      fs.writeFileSync(descriptorFile, access['descriptor'] as string, { mode: 0o600 })
      const resultFile = path.join(work, `${name}.json`)
      const child = start(CONSUMER_SCRIPT, [mode, descriptorFile, resultFile, ...rest])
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

test('two caller processes share one runtime, each as its own session', async (t) => {
  t.timeout(60_000)

  await withProcesses(t, async ({ startHost, startCaller }) => {
    const { host, access } = await startHost()

    const watcherProcess = startCaller('watcher', 'watcher', access['watcher']!)
    const watcher = await resultOf(`${watcherProcess.resultFile}.ready`, 'the watcher to connect')
    const callerProcess = startCaller(
      'caller',
      'caller',
      access['caller']!,
      watcher['sessionId'] as string
    )
    const caller = await resultOf(callerProcess.resultFile, 'the caller to finish its calls')

    t.comment('one runtime, two sessions')
    t.is(watcher['runtimeId'], access['watcher']!['runtimeId'])
    t.is(caller['runtimeId'], watcher['runtimeId'], 'both callers reached the same runtime')
    t.is(watcher['sessionId'], access['watcher']!['sessionId'], 'the watcher runs as its token')
    t.is(caller['sessionId'], access['caller']!['sessionId'], 'the caller runs as its token')
    t.not(caller['sessionId'], watcher['sessionId'])
    t.alike(watcher['grant'], ['runtime/loggingStream'])
    t.alike(caller['grant'], [])

    t.comment('grants')
    t.is((caller['heartbeat'] as Json)['type'], 'heartbeat', 'a call that needs no permission runs')
    t.is((watcher['heartbeat'] as Json)['type'], 'heartbeat')
    const refused = caller['logging'] as Json
    t.is(refused['name'], 'CAPABILITY_NOT_GRANTED', 'the log stream is outside the caller grant')
    t.is((refused['typedFields'] as Json)['required'], 'runtime/loggingStream')

    t.comment('the runtime host sets the session of a connection')
    const forged = caller['forged'] as Json
    t.is(
      forged['name'],
      'CAPABILITY_NOT_GRANTED',
      'naming a session that holds the permission changes nothing'
    )
    t.is((forged['typedFields'] as Json)['sessionId'], caller['sessionId'])
    t.is((caller['openSession'] as Json)['name'], 'OWNER_ONLY', 'a connection opens no sessions')
    t.is((caller['mint'] as Json)['name'], 'OWNER_ONLY', 'a connection mints no tokens')
    t.is(
      (caller['initConfig'] as Json)['type'],
      'error',
      'a connection sends no host control messages'
    )

    t.comment('a token opens one session, once')
    const reused = await resultOf(
      startCaller('connect', 'reused', access['caller']!).resultFile,
      'the reused token to be answered'
    )
    t.is(reused['connected'], false)
    t.is((reused['error'] as Json)['name'], 'SESSION_TOKEN_REJECTED')

    t.comment('one caller is killed; the other keeps its stream')
    forceKill(callerProcess.child)
    await callerProcess.child.exited
    const logFile = `${watcherProcess.resultFile}.log`
    const closedLine = `Session closed: ${String(caller['sessionId'])}`
    await waitUntil(
      () => fs.existsSync(logFile) && readText(logFile).includes(closedLine),
      'the watcher to see the caller session close'
    )
    t.pass('the runtime closed the killed caller session, and the watcher stream reported it')
    t.ok(watcherProcess.child.alive(), 'the watcher process is still running')
    t.absent(fs.existsSync(watcherProcess.resultFile), 'the watcher has not lost its connection')

    t.comment('the runtime host is killed')
    forceKill(host)
    await host.exited
    const lost = (
      await resultOf(watcherProcess.resultFile, 'the watcher to report the lost connection')
    )['lost'] as Json
    t.is(lost['name'], 'ENDPOINT_CONNECTION_LOST')
    t.is(lost['reason'], 'runtime-lost')
    t.is(lost['terminal'], true)
  })
})

const SHARED_REQUEST_ID = 'shared-request-id'

test('a cancel and a duplex request run as the session of their connection', async (t) => {
  t.timeout(60_000)

  await withProcesses(t, async ({ startHost, startCaller }) => {
    const { access, abortedFile } = await startHost()

    const streamerProcess = startCaller('streamer', 'streamer', access['streamer']!)
    const streamer = await resultOf(
      `${streamerProcess.resultFile}.ready`,
      'the streamer to get the first chunk of its stream'
    )

    t.comment('duplex')
    t.is(
      (streamer['echoed'] as Json[]).map((line) => line['text']).join(''),
      'ab',
      'the input sent after the request came back on the response stream'
    )

    t.comment('another session cancels the same request id')
    const other = await resultOf(
      startCaller('other', 'other', access['other']!).resultFile,
      'the other caller to finish its calls'
    )
    t.is((other['cancel'] as Json)['cancelled'], 0, 'it cancels nothing')
    t.absent(fs.existsSync(abortedFile), 'the stream of the first session keeps running')
    const refused = (other['duplex'] as Json[])[0]!
    t.is(refused['name'], 'CAPABILITY_NOT_GRANTED', 'a duplex request outside the grant is refused')
    t.is((refused['typedFields'] as Json)['required'], 'transcription/transcribeStream')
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
    t.is(
      (done['heartbeat'] as Json)['type'],
      'heartbeat',
      'the connection serves a call after the cancel'
    )
  })
})

test('a caller killed during a request has that request cancelled', async (t) => {
  t.timeout(60_000)

  await withProcesses(t, async ({ startHost, startCaller }) => {
    const { host, access, abortedFile } = await startHost()

    const streamerProcess = startCaller('streamer', 'streamer', access['streamer']!)
    const streamer = await resultOf(
      `${streamerProcess.resultFile}.ready`,
      'the streamer to get the first chunk of its stream'
    )
    forceKill(streamerProcess.child)
    await streamerProcess.child.exited

    const abortedLine = `${String(streamer['sessionId'])} ${SHARED_REQUEST_ID}\n`
    await waitUntil(
      () => fs.existsSync(abortedFile) && readText(abortedFile) === abortedLine,
      'the engine to abort the stream of the killed caller'
    )
    t.pass('the engine aborted the request the killed caller left running')

    const later = await resultOf(
      startCaller('connect', 'later', access['other']!).resultFile,
      'a later caller to connect'
    )
    t.is(later['connected'], true, 'the runtime accepts another caller afterwards')
    t.ok(host.alive(), 'the runtime host is still running')
  })
})

test('a hello with an unknown protocol version is refused and spends no token', async (t) => {
  t.timeout(60_000)

  await withProcesses(t, async ({ startHost, startCaller }) => {
    const { access } = await startHost()
    const result = await resultOf(
      startCaller('old-protocol', 'old', access['caller']!).resultFile,
      'the caller with the unknown version to finish'
    )

    const refused = result['refused'] as Json
    t.is(refused['code'], 'ENDPOINT_PROTOCOL_INCOMPATIBLE', 'the refusal names the cause')
    t.is(
      refused['closedAfterRequest'],
      true,
      'the runtime closes a connection that sends a request without a session'
    )
    const second = result['second'] as Json
    t.is(second['connected'], true, 'the same token connects with a supported version')
    t.is(second['sessionId'], access['caller']!['sessionId'])
  })
})

test('the client class the hrpc builder generated runs every command of the contract', async (t) => {
  t.timeout(60_000)

  await withProcesses(t, async ({ startHost, startCaller }) => {
    const { access, abortedFile } = await startHost()
    const result = await resultOf(
      startCaller('generated-client', 'generated', access['streamer']!).resultFile,
      'the generated client to finish its calls'
    )

    t.is(result['sessionId'], access['streamer']!['sessionId'], '`hello` opens the token session')
    t.alike(result['grant'], ['test.endpoint/wait', 'transcription/transcribeStream'])
    t.is(result['runtimeId'], access['streamer']!['runtimeId'])
    t.is((result['heartbeat'] as Json)['type'], 'heartbeat', '`call` returns the response JSON')
    t.is(
      (result['echoed'] as Json[]).map((line) => line['text']).join(''),
      'ab',
      '`call-duplex` returns the input written after the request'
    )
    t.is(
      ((result['firstLine'] as Json)['result'] as Json)['n'],
      1,
      '`call-stream` yields the first line of the answer'
    )

    // The hrpc runtime sends no cancel frame. Destroying the response stream
    // is all it does, and the engine has to stop the handler on that.
    const abortedLine = `${String(result['sessionId'])} generated-client-wait\n`
    await waitUntil(
      () => fs.existsSync(abortedFile) && readText(abortedFile) === abortedLine,
      'the engine to abort the stream the generated client destroyed'
    )
    t.pass('the engine aborted the handler when the client destroyed its stream')
    t.is((result['afterStream'] as Json)['type'], 'heartbeat', 'the connection serves a later call')
  })
})

test('a connection is refused a command outside the contract and a request that does not fit its command', async (t) => {
  t.timeout(60_000)

  await withProcesses(t, async ({ startHost, startCaller }) => {
    const { access } = await startHost()
    const result = await resultOf(
      startCaller('commands', 'commands', access['caller']!).resultFile,
      'the caller to finish its requests'
    )

    t.is(
      (result['outsideContract'] as Json)['code'],
      'RPC_UNKNOWN_REQUEST_TYPE',
      'command 7 is not in the contract'
    )

    const streamOnCall = result['streamOnCall'] as Json
    t.is(streamOnCall['type'], 'error', 'a stream request on `call` is answered with one reply')
    t.is(streamOnCall['name'], 'PLUGIN_HANDLER_TYPE_MISMATCH')

    const replyOnCallStream = result['replyOnCallStream'] as Json
    t.is(
      replyOnCallStream['type'],
      'error',
      'a reply request on `call-stream` is answered on the stream'
    )
    t.is(replyOnCallStream['name'], 'PLUGIN_HANDLER_TYPE_MISMATCH')

    const bodyOnCallDuplex = result['bodyOnCallDuplex'] as Json
    t.is(
      bodyOnCallDuplex['type'],
      'error',
      'a request body on `call-duplex` is answered on the stream'
    )
    t.is(bodyOnCallDuplex['name'], 'PLUGIN_HANDLER_TYPE_MISMATCH')

    t.is((result['heartbeat'] as Json)['type'], 'heartbeat', 'the connection serves a later call')
  })
})

test('a runtime that closes ends its connections and removes its socket', async (t) => {
  t.timeout(60_000)

  await withProcesses(t, async ({ home, startHost, startCaller }) => {
    const { host, access, closeFile } = await startHost()
    const watcherProcess = startCaller('watcher', 'watcher', access['watcher']!)
    await resultOf(`${watcherProcess.resultFile}.ready`, 'the watcher to connect')

    const endpointDir = path.join(home, '.qvac', 'ep')
    if (os.platform() !== 'win32') {
      t.is(fs.readdirSync(endpointDir).length, 1, 'the runtime listens on one socket file')
      t.is(fs.statSync(endpointDir).mode & 0o777, 0o700, 'only the user can use the directory')
    }

    fs.writeFileSync(closeFile, '')
    await host.exited
    const lost = (
      await resultOf(watcherProcess.resultFile, 'the watcher to report the lost connection')
    )['lost'] as Json
    t.is(lost['name'], 'ENDPOINT_CONNECTION_LOST')
    if (os.platform() !== 'win32') {
      t.is(fs.readdirSync(endpointDir).length, 0, 'the socket file is gone')
    }

    t.comment('a token of the closed runtime opens nothing')
    const late = await resultOf(
      startCaller('connect', 'late', access['unused']!).resultFile,
      'the late caller to fail'
    )
    t.is(late['connected'], false)
    t.is((late['error'] as Json)['name'], 'ENDPOINT_CONNECT_FAILED')
  })
})
