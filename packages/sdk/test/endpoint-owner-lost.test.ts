import test from 'brittle'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isAlive } from './fixtures/bare-children'
import {
  ENDPOINT_WORKER_SCRIPT,
  resultOf,
  startConsumer,
  startNodeFixture,
  waitUntil,
  type Json
} from './fixtures/endpoint-processes'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const OWNER_SCRIPT = path.resolve(__dirname, 'fixtures/endpoint-owner.ts')

// The owner of the runtime is a process of its own here, so the test can kill
// it. The owner and a connected caller each have a stream running when that
// happens.

test('a killed owner leaves no worker running and ends the connected session', async function (t) {
  t.timeout(90_000)

  // The worker keeps its socket under its home folder, and a socket path has a
  // length limit, so the home is a short path.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qv-'))
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'qv-work-'))

  const owner = startNodeFixture(OWNER_SCRIPT, work, 'owner', {
    SNAP_USER_COMMON: home,
    QVAC_WORKER_PATH: ENDPOINT_WORKER_SCRIPT
  })
  let workerPids: number[] = []
  let streamer: ReturnType<typeof startConsumer> | undefined

  t.teardown(async () => {
    owner.child.kill('SIGKILL')
    streamer?.child.kill('SIGKILL')
    await Promise.all([owner.exited, streamer?.exited])
    for (const pid of workerPids) {
      if (isAlive(pid)) process.kill(pid, 'SIGKILL')
    }
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(work, { recursive: true, force: true })
  })

  const started = await resultOf(owner.resultFile, 'the owner to mint a token')
  t.is(started['ok'], true, String(started['error'] ?? 'the owner started'))
  workerPids = started['workerPids'] as number[]
  t.is(workerPids.length, 1, 'the owner runs one worker')

  streamer = startConsumer(
    work,
    'streamer',
    'streamer',
    started['descriptor'] as string,
    started['modelId'] as string
  )
  await resultOf(`${streamer.resultFile}.ready`, 'the caller to get the first chunk of its stream')

  owner.child.kill('SIGKILL')
  await owner.exited

  await waitUntil(() => !isAlive(workerPids[0]!), 'the worker to exit after its owner')
  t.pass('the worker exited when its owner was killed')

  const ended = await resultOf(streamer.resultFile, 'the caller to report the lost connection')
  const lost = (ended['end'] as Json)['error'] as Json
  t.is(lost['className'], 'EndpointConnectionLostError', 'the running stream fails')
  t.is(lost['reason'], 'runtime-lost')
  t.is(lost['terminal'], true)
  const later = (ended['later'] as Json)['error'] as Json
  t.is(later['className'], 'EndpointConnectionLostError', 'a later call fails with the same error')
  t.is(ended['workers'], 0, 'the caller started no worker after losing the runtime')
})
