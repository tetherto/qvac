import test from 'brittle'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { findBareChildren } from './fixtures/bare-children'
import {
  ENDPOINT_WORKER_SCRIPT,
  resultOf,
  sleep,
  startConsumer,
  type Child,
  type Json
} from './fixtures/endpoint-processes'

// The SDK host path of the session endpoint for requests that last: a stream
// that one session cancels, a duplex request, and a caller process that is
// killed while its stream runs. The worker's only plugin needs no native addon.

const WAIT_PERMISSION = 'test.endpoint/wait'
const DUPLEX_PERMISSION = 'transcription/transcribeStream'
const SHARED_REQUEST_ID = 'shared-request-id'

test('a connected session cancels only its own requests and runs duplex requests', async function (t) {
  t.timeout(90_000)

  // The worker keeps its socket under its home folder, and a socket path has a
  // length limit, so the home is a short path. SNAP_USER_COMMON is the variable
  // the client reads the home folder from before the user's own.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qv-'))
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'qv-work-'))
  const previousHome = process.env['SNAP_USER_COMMON']
  process.env['SNAP_USER_COMMON'] = home
  process.env['QVAC_WORKER_PATH'] = ENDPOINT_WORKER_SCRIPT
  const modelPath = path.join(work, 'model.bin')
  fs.writeFileSync(modelPath, '')

  const { mintSessionToken } = await import('@/client/api/mint-session-token')
  const { loadModel } = await import('@/client/api/load-model')
  const { invokePlugin } = await import('@/client/api/invoke-plugin')
  const { close } = await import('@/client/rpc/rpc-client')
  const { resetSessionRegistry } = await import('@/client/session-registry')

  const callers: Child[] = []
  const start = (mode: string, name: string, descriptor: string, modelId: string): Child => {
    const caller = startConsumer(work, mode, name, descriptor, modelId)
    callers.push(caller)
    return caller
  }

  t.teardown(async () => {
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

  const modelId = await loadModel({ modelType: 'endpoint-test', modelSrc: modelPath })
  // The `wait` streams the worker's engine has aborted, as "<sessionId> <requestId>".
  const abortedStreams = async () =>
    (await invokePlugin<{ aborted: string[] }>({ modelId, handler: 'waitAborts', params: {} }))
      .aborted

  const streamerAccess = await mintSessionToken({
    name: 'streamer',
    grant: [WAIT_PERMISSION, DUPLEX_PERMISSION]
  })
  const otherAccess = await mintSessionToken({ name: 'other', grant: [WAIT_PERMISSION] })
  const killedAccess = await mintSessionToken({
    name: 'killed',
    grant: [WAIT_PERMISSION, DUPLEX_PERMISSION]
  })

  const streamerProcess = start('streamer', 'streamer', streamerAccess.descriptor, modelId)
  const streamer = await resultOf(
    `${streamerProcess.resultFile}.ready`,
    'the streamer to get the first chunk of its stream'
  )

  t.comment('duplex')
  t.alike(
    streamer['echoed'],
    { ok: true, value: 'ab' },
    'the input written after the request came back'
  )
  t.is(((streamer['first'] as Json)['value'] as Json)['done'], false, 'the stream is running')

  t.comment('another session cancels the same request id')
  const other = await resultOf(
    start('other', 'other', otherAccess.descriptor, modelId).resultFile,
    'the other caller to finish its calls'
  )
  t.is((other['cancel'] as Json)['ok'], true)
  t.alike(await abortedStreams(), [], 'it cancelled nothing')
  t.is((other['duplex'] as Json)['ok'], false, 'a duplex request outside the grant fails')

  t.comment('the session that owns the request cancels it')
  fs.writeFileSync(`${streamerProcess.resultFile}.cancel`, '')
  const done = await resultOf(streamerProcess.resultFile, 'the cancelled stream to end')
  t.is((done['cancel'] as Json)['ok'], true)
  t.alike(await abortedStreams(), [`${streamerAccess.sessionId} ${SHARED_REQUEST_ID}`])
  t.is((done['later'] as Json)['ok'], true, 'the session makes a call after the cancel')

  t.comment('a caller process is killed while its stream runs')
  const killedProcess = start('streamer', 'killed', killedAccess.descriptor, modelId)
  await resultOf(`${killedProcess.resultFile}.ready`, 'the second streamer to start its stream')
  killedProcess.child.kill('SIGKILL')
  await killedProcess.exited
  const killedEntry = `${killedAccess.sessionId} ${SHARED_REQUEST_ID}`
  let aborted = await abortedStreams()
  const deadline = Date.now() + 10_000
  while (!aborted.includes(killedEntry) && Date.now() < deadline) {
    await sleep(50)
    aborted = await abortedStreams()
  }
  t.ok(aborted.includes(killedEntry), 'the worker aborted the stream the killed caller left')
  t.is(findBareChildren(process.pid).length, 1, 'the owner still runs one worker')
})
