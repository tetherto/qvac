import test from 'brittle'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Readiness } from '@qvac/inference/surface'

// Real workers, killed. The models are files the fixture's plugin "loads", so
// no native addon runs.

type Test = Parameters<Parameters<typeof test>[1]>[0]
type Caller = Pick<typeof import('../dist/src/index.js'), 'invokePlugin' | 'loadModel'>

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-recovery-'))
process.env['HOME'] = home
process.env['USERPROFILE'] = home
process.env['SNAP_USER_COMMON'] = home
process.env['QVAC_WORKER_PATH'] = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures/recovery-worker.mjs'
)

// The built package: `#rpc` resolves to it, and a source import beside it would
// be a second copy of the client's state.
const sdk = await import('../dist/src/index.js')
const configFile = path.join(home, 'qvac.config.json')
process.env['QVAC_CONFIG_PATH'] = configFile

let files = 0

function useRuntime(t: Test, config: object = {}): void {
  t.timeout(60_000)
  fs.writeFileSync(configFile, JSON.stringify(config))
  t.teardown(() => sdk.close())
}

function modelFile(): string {
  const file = path.join(home, `model-${files++}.bin`)
  fs.writeFileSync(file, 'weights')
  return file
}

function load(caller: Caller, modelSrc: string): Promise<string> {
  return caller.loadModel({ modelSrc, modelType: 'crashable', modelConfig: {} })
}

async function workerPid(caller: Caller, modelId: string): Promise<number> {
  const { value } = await caller.invokePlugin<{ value: number }>({
    modelId,
    handler: 'pid',
    params: {}
  })
  return value
}

async function failure(call: Promise<unknown>): Promise<{ name?: string; recoverable?: boolean }> {
  try {
    await call
  } catch (error) {
    return error as { name?: string; recoverable?: boolean }
  }
  return {}
}

const die = (modelId: string) => sdk.invokePlugin({ modelId, handler: 'die', params: {} })

test('a killed worker is replaced: models and sessions keep working', async (t) => {
  useRuntime(t)
  const shared = modelFile()
  const owned = await load(sdk, shared)
  const session = sdk.openSession({ name: 'kept', grant: ['runtime/loadModel'] })
  const held = await load(session, modelFile())
  await load(session, shared)
  const before = await workerPid(sdk, owned)

  const inFlight = failure(sdk.invokePlugin({ modelId: owned, handler: 'hang', params: {} }))
  await new Promise((resolve) => setTimeout(resolve, 200))
  process.kill(before, 'SIGKILL')
  t.is((await inFlight).name, 'WORKER_CRASHED', 'the call in flight fails and is not sent again')

  t.not(await workerPid(sdk, owned), before, 'the owner calls the same model id')
  t.ok(session.isModelHeld(held))
  t.alike(
    (await sdk.getSessionUsage()).sessions
      .find((usage) => usage.sessionId === session.sessionId)
      ?.models.map((model) => model.modelId)
      .sort(),
    [held, owned].sort(),
    'the session holds its models again, under the same id'
  )
  t.is(
    (await failure(session.downloadAsset({ assetSrc: '/none' }))).name,
    'CAPABILITY_NOT_GRANTED',
    'the session keeps its grant'
  )

  const exit = await sdk.getLastRuntimeExit()
  t.is(exit?.reason, 'unknown')
  t.is(exit?.models.find((model) => model.modelId === owned)?.busy, true)
})

test('an uncaught exception in the worker ends it, and it is replaced', async (t) => {
  useRuntime(t)
  const modelId = await load(sdk, modelFile())
  const before = await workerPid(sdk, modelId)

  const thrown = failure(sdk.invokePlugin({ modelId, handler: 'throw', params: {} }))
  t.is((await thrown).name, 'WORKER_CRASHED')

  t.not(await workerPid(sdk, modelId), before)
  t.is((await sdk.getLastRuntimeExit())?.reason, 'crashed')
})

test('readiness continues on the replacement worker', async (t) => {
  useRuntime(t)
  const modelId = await load(sdk, modelFile())
  const controller = new AbortController()
  const states: Readiness[] = []
  for await (const state of sdk.watchReadiness({ signal: controller.signal })) {
    states.push(state)
    if (states.length === 1) void failure(die(modelId))
    const replaced = states.some((earlier) => earlier.runtime.state === 'stopped')
    const ready = state.models.some((model) => model.modelId === modelId && model.state === 'ready')
    if (replaced && ready) controller.abort()
  }
  const stopped = states.find((state) => state.runtime.state === 'stopped')
  t.is(stopped?.runtime.reason, 'runtime-crashed')
  t.not(states.at(-1)?.runtime.runtimeId, stopped?.runtime.runtimeId)
})

test('a server log subscription continues on the replacement worker', async (t) => {
  useRuntime(t, { loggerLevel: 'debug' })
  const modelId = await load(sdk, modelFile())
  let logs = 0
  const unsubscribe = sdk.subscribeServerLogs(() => logs++)
  t.teardown(unsubscribe)
  while (logs === 0) await load(sdk, modelFile())

  await failure(die(modelId))
  await workerPid(sdk, modelId)
  const before = logs
  while (logs === before) await load(sdk, modelFile())
  t.ok(logs > before)
})

test('a model that crashes the worker again while it loads is set aside; others work', async (t) => {
  useRuntime(t)
  const badFile = modelFile()
  const bad = await load(sdk, badFile)
  const good = await load(sdk, modelFile())
  fs.writeFileSync(badFile, 'crash')

  t.is((await failure(die(bad))).name, 'WORKER_CRASHED')
  // First, as it waits for the crash of the load. A call to the other model could be in flight then.
  t.is((await failure(workerPid(sdk, bad))).name, 'MODEL_HANDLE_INVALIDATED')
  t.ok(await workerPid(sdk, good), 'the other model loads')

  fs.writeFileSync(badFile, 'weights')
  t.is(await load(sdk, badFile), bad)
  t.ok(await workerPid(sdk, bad), 'an explicit load brings it back')
})

test('a model that crashes the worker twice in a row while it answers is set aside', async (t) => {
  useRuntime(t)
  const bad = await load(sdk, modelFile())
  const good = await load(sdk, modelFile())
  t.is((await failure(die(bad))).name, 'WORKER_CRASHED')
  t.is((await failure(die(bad))).name, 'WORKER_CRASHED')
  t.is((await failure(workerPid(sdk, bad))).name, 'MODEL_HANDLE_INVALIDATED')
  t.ok(await workerPid(sdk, good))
})

test('recovery stops after three losses with no completed request', async (t) => {
  useRuntime(t)
  const ids = [
    await load(sdk, modelFile()),
    await load(sdk, modelFile()),
    await load(sdk, modelFile())
  ]
  t.is((await failure(die(ids[0]!))).recoverable, true)
  t.is((await failure(die(ids[1]!))).recoverable, true)
  t.is((await failure(die(ids[2]!))).recoverable, false)
  t.is((await failure(workerPid(sdk, ids[0]!))).name, 'MODEL_HANDLE_INVALIDATED')

  const again = await load(sdk, modelFile())
  t.ok(await workerPid(sdk, again), 'an explicit load starts over')
})

test('a completed request ends a row of losses', async (t) => {
  useRuntime(t)
  const modelId = await load(sdk, modelFile())
  for (let round = 0; round < 4; round++) {
    t.is((await failure(die(modelId))).recoverable, true, `loss ${round}`)
    t.ok(await workerPid(sdk, modelId))
  }
})

test('a model unloaded during recovery does not come back', async (t) => {
  useRuntime(t)
  const kept = await load(sdk, modelFile())
  const dropped = await load(sdk, modelFile())
  await failure(die(kept))
  t.alike(await sdk.unloadModel({ modelId: dropped }), { released: true, unloaded: true })
  await workerPid(sdk, kept)
  const { models } = await sdk.getReadiness()
  t.alike(
    models.filter((model) => model.state === 'ready').map((model) => model.modelId),
    [kept]
  )
})

test('a worker that Ctrl-C stopped is not replaced', async (t) => {
  useRuntime(t)
  const modelId = await load(sdk, modelFile())
  const session = sdk.openSession()
  await session.opened
  const inFlight = failure(sdk.invokePlugin({ modelId, handler: 'hang', params: {} }))
  process.kill(await workerPid(sdk, modelId), 'SIGINT')
  t.is((await inFlight).recoverable, false)
  t.is((await failure(workerPid(sdk, modelId))).name, 'MODEL_HANDLE_INVALIDATED')
  t.is((await failure(session.getReadiness())).name, 'SESSION_INVALIDATED')

  const again = await load(sdk, modelFile())
  t.ok(await workerPid(sdk, again), 'an explicit load starts over')
})

test('close during recovery ends it', async (t) => {
  useRuntime(t)
  const modelId = await load(sdk, modelFile())
  await failure(die(modelId))
  const waiting = failure(workerPid(sdk, modelId))
  await sdk.close()
  t.is((await waiting).name, 'WORKER_SHUTDOWN')
  t.is((await failure(workerPid(sdk, modelId))).name, 'MODEL_HANDLE_INVALIDATED')
})

test('recovery: manual leaves models and sessions ended', async (t) => {
  useRuntime(t, { recovery: 'manual' })
  const modelId = await load(sdk, modelFile())
  const session = sdk.openSession()
  await session.opened
  await failure(die(modelId))
  t.is((await failure(workerPid(sdk, modelId))).name, 'MODEL_HANDLE_INVALIDATED')
  t.is((await failure(session.getReadiness())).name, 'SESSION_INVALIDATED')
})
