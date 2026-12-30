import test from 'brittle'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import { spawn } from 'bare-subprocess'
import type { RuntimeExit } from '@/schemas/index'
import {
  endRunRecord,
  getLastExit,
  recordModelLoading,
  recordModelRemoved,
  recordRunCrashed,
  setProcessExits,
  startRunRecord
} from '@/runtime/run-record'
import { getRunDir, releaseRunSlot } from '@/runtime/app-storage'
import { useTempHome, waitUntil } from './fixtures/app-home'

const BARE = Bare.argv[0] ?? 'bare'
const CHILD_SCRIPT = path.resolve(os.cwd(), 'test/dist/test/fixtures/run-record-child.js')

type Mode = 'loading' | 'busy' | 'suspend' | 'close' | 'report' | 'crash'
type Teardown = { teardown(fn: () => void | Promise<void>): void }

function tempDir(t: Teardown): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-last-exit-'))
  t.teardown(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

let runs = 0

/** Runs the engine until it reports, then kills it unless it ends by itself. */
async function runEngine(home: string, mode: Mode): Promise<RuntimeExit | null | undefined> {
  const resultFile = path.join(home, `run-${runs++}.json`)
  const child = spawn(BARE, [CHILD_SCRIPT, mode, home, resultFile], {
    stdio: ['ignore', 'ignore', 'inherit']
  })
  const exited = new Promise<void>((resolve) => child.on('exit', () => resolve()))
  try {
    await waitUntil(() => fs.existsSync(resultFile))
  } finally {
    if (mode !== 'close' && mode !== 'report') child.kill(9)
    await exited
  }
  const result = JSON.parse(fs.readFileSync(resultFile, 'utf8') as unknown as string) as {
    ok: boolean
    error?: string
    exit?: RuntimeExit | null
  }
  if (!result.ok) throw new Error(result.error)
  return result.exit
}

test('last exit: a run killed during a native load names the model, and crashes add up', async (t) => {
  const home = tempDir(t)
  t.is(await runEngine(home, 'crash'), null, 'nothing recorded before the first run')

  const first = await runEngine(home, 'loading')
  t.is(first, undefined)
  t.alike(await runEngine(home, 'crash'), {
    reason: 'unknown',
    consecutiveUnexpectedExits: 2,
    models: [
      {
        modelId: 'model-a',
        modelType: 'fake-model',
        name: 'FAKE_MODEL',
        state: 'loading',
        busy: false
      }
    ]
  })
})

test('last exit: a run killed during a request reports the model busy', async (t) => {
  const home = tempDir(t)
  await runEngine(home, 'busy')
  const exit = await runEngine(home, 'report')
  t.is(exit?.reason, 'unknown')
  t.is(exit?.models[0]?.state, 'ready')
  t.is(exit?.models[0]?.busy, true)
})

test('last exit: a close or a kill while suspended is not a crash', async (t) => {
  const home = tempDir(t)
  await runEngine(home, 'loading')
  await runEngine(home, 'close')
  t.alike(await runEngine(home, 'report'), {
    reason: 'closed',
    consecutiveUnexpectedExits: 0,
    models: []
  })

  await runEngine(home, 'suspend')
  const suspended = await runEngine(home, 'report')
  t.is(suspended?.reason, 'suspended')
  t.is(suspended?.consecutiveUnexpectedExits, 0)
})

test('last exit: a cause the host knows applies only to the process that had it', async (t) => {
  const file = path.join(tempDir(t), 'run.json')
  t.teardown(async () => {
    setProcessExits([])
    await endRunRecord()
  })
  const pid = os.pid()

  startRunRecord(file)
  setProcessExits([{ pid, reason: 'out-of-memory', at: Date.now() - 60_000 }])
  startRunRecord(file)
  t.is(getLastExit()?.reason, 'unknown', 'an end before the run started is an earlier process')

  setProcessExits([{ pid, reason: 'out-of-memory', at: Date.now() + 1000 }])
  startRunRecord(file)
  t.is(getLastExit()?.reason, 'out-of-memory')
  t.is(getLastExit()?.consecutiveUnexpectedExits, 2)

  setProcessExits([{ pid, reason: 'user', at: Date.now() + 1000 }])
  startRunRecord(file)
  t.is(getLastExit()?.consecutiveUnexpectedExits, 0, 'a user ending the app is not a crash')
})

test('last exit: a replacement process takes the folder of the one it replaces', (t) => {
  const home = useTempHome(t)
  t.teardown(() => setProcessExits([]))
  const second = path.join(home, '.qvac/apps/default/run/1')
  fs.mkdirSync(second, { recursive: true })
  startRunRecord(path.join(second, 'run.json'))
  t.is(path.basename(getRunDir()), '0', 'the lowest free one otherwise')
  releaseRunSlot()

  setProcessExits([{ pid: os.pid(), reason: 'crashed', at: Date.now() + 1000 }])
  fs.rmSync(path.join(path.dirname(second), '0', 'run.json'))
  t.is(getRunDir(), second)
  t.is(getLastExit()?.reason, 'crashed')
})

test('last exit: an uncaught exception stays a crash after an orderly close', async (t) => {
  const file = path.join(tempDir(t), 'run.json')
  t.teardown(() => endRunRecord())
  startRunRecord(file)
  await recordModelLoading('gone', 'fake-model', undefined)
  recordModelRemoved('gone')
  await recordModelLoading('kept', 'fake-model', undefined)
  recordRunCrashed()
  await endRunRecord()
  startRunRecord(file)
  t.is(getLastExit()?.reason, 'crashed')
  t.alike(
    getLastExit()?.models.map((model) => model.modelId),
    ['kept']
  )
})

test('last exit: an unreadable record does not stop the engine', async (t) => {
  const file = path.join(tempDir(t), 'run.json')
  t.teardown(() => endRunRecord())
  fs.writeFileSync(file, '{"version":1')
  startRunRecord(file)
  t.is(getLastExit(), undefined)
})
