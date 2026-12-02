import test from 'brittle'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import Sidecar from 'bare-sidecar'
import { findBareChildren } from './fixtures/bare-children'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SDK_DIR = path.resolve(__dirname, '..')
const CONSUMER_SCRIPT = path.resolve(__dirname, 'fixtures/endpoint-consumer.ts')
const BARE_CALLER_SCRIPT = path.resolve(__dirname, 'fixtures/endpoint-bare-caller.mjs')

// The SDK host path of the session endpoint: this process owns one worker, and
// other processes connect to it with `connectSession`, each as the session its
// token selected: two on Node and one on Bare. The worker's only plugin needs
// no native addon.

type Json = Record<string, unknown>

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function waitUntil(condition: () => boolean, what: string, timeoutMs = 20_000) {
  const start = Date.now()
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`)
    await sleep(25)
  }
}

async function resultOf(file: string, what: string): Promise<Json> {
  await waitUntil(() => fs.existsSync(file) && fs.statSync(file).size > 0, what)
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Json
}

interface Caller {
  child: ChildProcess
  exited: Promise<void>
  resultFile: string
}

test('two processes connect to one worker, each as its own session', async function (t) {
  t.timeout(90_000)

  // The worker keeps its socket under its home folder, and a socket path has a
  // length limit, so the home is a short path. SNAP_USER_COMMON is the variable
  // the client reads the home folder from before the user's own.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qv-'))
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'qv-work-'))
  const previousHome = process.env['SNAP_USER_COMMON']
  process.env['SNAP_USER_COMMON'] = home
  process.env['QVAC_WORKER_PATH'] = path.resolve(__dirname, 'fixtures/endpoint-worker.mjs')

  const { mintSessionToken } = await import('@/client/api/mint-session-token')
  const { openSession } = await import('@/client/session')
  const { close } = await import('@/client/rpc/rpc-client')
  const { resetSessionRegistry } = await import('@/client/session-registry')
  const { OwnerOnlyError, SessionGrantInvalidError } = await import('@/index')

  const callers: Caller[] = []
  // The descriptor goes to the caller on its stdin, where no other process reads it.
  const startCaller = (mode: string, name: string, descriptor: string): Caller => {
    const resultFile = path.join(work, `${name}.json`)
    const child = spawn(process.execPath, ['--import', 'tsx', CONSUMER_SCRIPT, mode, resultFile], {
      cwd: SDK_DIR,
      stdio: ['pipe', 'inherit', 'inherit'],
      env: { ...process.env, QVAC_WORKER_PATH: '' }
    })
    child.stdin!.end(descriptor)
    const exited = new Promise<void>((resolve) => child.on('exit', () => resolve()))
    const caller = { child, exited, resultFile }
    callers.push(caller)
    return caller
  }

  const bareProcesses: Sidecar[] = []

  t.teardown(async () => {
    for (const bareProcess of bareProcesses) bareProcess.kill('SIGKILL')
    for (const caller of callers) caller.child.kill('SIGKILL')
    await Promise.all(callers.map((caller) => caller.exited))
    resetSessionRegistry()
    await close()
    delete process.env['QVAC_WORKER_PATH']
    if (previousHome === undefined) delete process.env['SNAP_USER_COMMON']
    else process.env['SNAP_USER_COMMON'] = previousHome
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(work, { recursive: true, force: true })
  })

  const watcherAccess = await mintSessionToken({
    name: 'watcher',
    grant: ['runtime/loggingStream']
  })
  const callerAccess = await mintSessionToken({ name: 'caller', grant: [] })
  t.is(callerAccess.runtimeId, watcherAccess.runtimeId, 'both tokens come from one runtime')
  t.not(callerAccess.sessionId, watcherAccess.sessionId)

  const watcherProcess = startCaller('watcher', 'watcher', watcherAccess.descriptor)
  const watcher = await resultOf(`${watcherProcess.resultFile}.ready`, 'the watcher to connect')
  const callerProcess = startCaller('caller', 'caller', callerAccess.descriptor)
  const caller = await resultOf(callerProcess.resultFile, 'the caller to finish its calls')

  t.comment('one worker, two connected sessions')
  t.is(findBareChildren(process.pid).length, 1, 'the owner runs one worker')
  t.is(caller['workers'], 0, 'the caller started no worker of its own')
  t.is(watcher['sessionId'], watcherAccess.sessionId, 'the watcher runs as its token')
  t.is(caller['sessionId'], callerAccess.sessionId, 'the caller runs as its token')
  t.alike(watcher['grant'], ['runtime/loggingStream'])
  t.alike(caller['grant'], [])

  t.comment('grants')
  t.is((caller['heartbeat'] as Json)['ok'], true, 'a call that needs no permission runs')
  t.is((watcher['heartbeat'] as Json)['ok'], true)
  t.is((caller['capabilities'] as Json)['ok'], true)
  const refusedStream = (caller['logging'] as Json)['error'] as Json
  t.is(refusedStream['className'], 'CapabilityNotGrantedError', 'the log stream is refused')
  t.is(refusedStream['required'], 'runtime/loggingStream')
  t.is(refusedStream['sessionId'], callerAccess.sessionId)
  const refusedLoad = (caller['loadModel'] as Json)['error'] as Json
  t.is(refusedLoad['className'], 'CapabilityNotGrantedError', 'loading a model is refused')
  t.is(refusedLoad['required'], 'runtime/loadModel')

  t.comment('minting is the owner only')
  const ownSession = openSession({ name: 'in-process' })
  await ownSession.opened
  await t.exception(
    mintSessionToken({ grant: [] }, { sessionId: ownSession.sessionId }),
    OwnerOnlyError as unknown as new () => Error,
    'a session cannot mint'
  )
  await ownSession.close()
  await t.exception(
    mintSessionToken({ grant: ['transcription/teleport'] }),
    SessionGrantInvalidError as unknown as new () => Error,
    'a grant the worker cannot give fails at mint'
  )

  t.comment('a process on Bare connects with the same SDK call')
  const bareAccess = await mintSessionToken({ name: 'bare-caller', grant: [] })
  const bareResultFile = path.join(work, 'bare.json')
  const bareProcess = new Sidecar(BARE_CALLER_SCRIPT, [bareResultFile], {
    stdio: ['pipe', 'inherit', 'inherit']
  })
  bareProcesses.push(bareProcess)
  bareProcess.stdin!.end(bareAccess.descriptor)
  const bareCaller = await resultOf(bareResultFile, 'the Bare caller to finish its calls')
  t.is(bareCaller['onBare'], true)
  t.is(bareCaller['sessionId'], bareAccess.sessionId, 'the Bare caller runs as its token')
  t.is((bareCaller['heartbeat'] as Json)['ok'], true)
  t.is((bareCaller['capabilities'] as Json)['ok'], true)
  const bareRefusedLoad = (bareCaller['loadModel'] as Json)['error'] as Json
  t.is(bareRefusedLoad['className'], 'CapabilityNotGrantedError')
  t.is((bareCaller['afterClose'] as Json)['ok'], false, 'a closed session makes no calls')
  t.is(findBareChildren(process.pid).length, 1, 'the owner still runs one worker')

  t.comment('one caller is killed; the other keeps its stream')
  callerProcess.child.kill('SIGKILL')
  await callerProcess.exited
  const logFile = `${watcherProcess.resultFile}.log`
  const closedLine = `Session closed: ${callerAccess.sessionId}`
  await waitUntil(
    () => fs.existsSync(logFile) && fs.readFileSync(logFile, 'utf8').includes(closedLine),
    'the watcher to see the caller session close'
  )
  t.pass('the worker closed the killed caller session, and the watcher stream reported it')
  t.absent(fs.existsSync(watcherProcess.resultFile), 'the watcher has not lost its connection')

  t.comment('the owner closes the runtime')
  await close()
  const ended = await resultOf(
    watcherProcess.resultFile,
    'the watcher to report the lost connection'
  )
  const lost = ended['lost'] as Json
  t.is(lost['className'], 'EndpointConnectionLostError')
  t.is(lost['reason'], 'runtime-lost')
  t.is(lost['terminal'], true)
  const later = (ended['later'] as Json)['error'] as Json
  t.is(later['className'], 'EndpointConnectionLostError', 'a later call fails with the same error')
  t.is(ended['workers'], 0, 'the watcher started no worker after losing the runtime')
})
