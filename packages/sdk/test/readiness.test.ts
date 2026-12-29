import test from 'brittle'
import type { Readiness } from '@qvac/inference/surface'
import { waitForBareChildren } from './fixtures/bare-children'

// Real workers: the worker reports readiness, and the client reports the
// worker's end, which the worker cannot.

async function collect(
  watch: AsyncGenerator<Readiness>,
  states: Readiness[],
  firstState: () => void
): Promise<void> {
  for await (const readiness of watch) {
    states.push(readiness)
    if (states.length === 1) firstState()
  }
}

function startWatch(watch: AsyncGenerator<Readiness>) {
  const states: Readiness[] = []
  let started!: () => void
  const first = new Promise<void>((resolve) => {
    started = resolve
  })
  const done = collect(watch, states, started)
  return { states, first, done }
}

test('a fresh worker is active with every contract registered and no model', async function (t) {
  t.timeout(30_000)
  delete process.env['QVAC_WORKER_PATH']

  const { getReadiness } = await import('@/client/api/readiness')
  const { getRuntimeCapabilities } = await import('@/client/api/get-runtime-capabilities')
  const { openSession } = await import('@/client/session')
  const { close } = await import('@/client/rpc/rpc-client')
  const { resetSessionRegistry } = await import('@/client/session-registry')
  t.teardown(async () => {
    resetSessionRegistry()
    await close()
  })

  const readiness = await getReadiness()
  t.is(readiness.runtime.state, 'active')
  t.ok(readiness.runtime.runtimeId.length > 0)
  t.alike(readiness.models, [])
  const declared = await getRuntimeCapabilities()
  t.alike(
    readiness.capabilities.map((c) => `${c.id}@${c.version}`),
    declared.map((c) => `${c.id}@${c.version}`),
    'readiness lists every contract the worker declares'
  )
  t.ok(
    readiness.capabilities.every((c) => c.state === 'registered' && c.modelIds.length === 0),
    'a declared contract is not ready before a model provides it'
  )

  const session = openSession({ name: 'readiness' })
  t.is(
    (await session.getReadiness()).runtime.runtimeId,
    readiness.runtime.runtimeId,
    'a session sees the same runtime'
  )
  await session.close()
})

test('a killed worker is reported as stopped and the watch goes on with a new id', async function (t) {
  t.timeout(60_000)
  delete process.env['QVAC_WORKER_PATH']

  const { watchReadiness } = await import('@/client/api/readiness')
  const { close } = await import('@/client/rpc/rpc-client')
  t.teardown(async () => {
    try {
      await close()
    } catch {}
  })

  const controller = new AbortController()
  const states: Readiness[] = []
  const watch = watchReadiness({ signal: controller.signal })
  states.push((await watch.next()).value as Readiness)
  const runtimeId = states[0]!.runtime.runtimeId

  for (const pid of await waitForBareChildren(process.pid)) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }
  for await (const state of watch) {
    states.push(state)
    if (state.runtime.runtimeId !== runtimeId) controller.abort()
  }

  const last = states.findLast((state) => state.runtime.runtimeId === runtimeId)!
  t.is(last.runtime.state, 'stopped')
  t.is(last.runtime.reason, 'runtime-crashed')
  t.is(last.runtime.recoverable, true, 'a new runtime can start')
  t.is(last.runtime.runtimeId, runtimeId, 'it names the runtime that ended')
  t.ok(last.runtime.errorCode !== undefined, 'the crash error code is reported')
  t.ok(
    last.capabilities.every((c) => c.state === 'registered' && c.reason === 'runtime-crashed'),
    'no capability of the ended runtime is ready'
  )

  const next = states.at(-1)!
  t.not(next.runtime.runtimeId, runtimeId, 'the replacement runtime has a new id')
  t.is(next.runtime.state, 'active')
})

test('closing the client ends the watch as a shutdown', async function (t) {
  t.timeout(30_000)
  delete process.env['QVAC_WORKER_PATH']

  const { watchReadiness } = await import('@/client/api/readiness')
  const { close } = await import('@/client/rpc/rpc-client')

  const watch = startWatch(watchReadiness())
  await watch.first
  await close()
  await watch.done

  const last = watch.states[watch.states.length - 1]!
  t.is(last.runtime.state, 'stopped')
  t.is(last.runtime.reason, 'runtime-shutdown')
})

test('closing a session ends its watch without reporting the runtime stopped', async function (t) {
  t.timeout(30_000)
  delete process.env['QVAC_WORKER_PATH']

  const { getReadiness } = await import('@/client/api/readiness')
  const { openSession } = await import('@/client/session')
  const { close } = await import('@/client/rpc/rpc-client')
  const { resetSessionRegistry } = await import('@/client/session-registry')
  t.teardown(async () => {
    resetSessionRegistry()
    await close()
  })

  const session = openSession({ name: 'readiness-watch' })
  const watch = startWatch(session.watchReadiness())
  await watch.first
  await session.close()
  await watch.done

  t.ok(
    watch.states.every((s) => s.runtime.state === 'active'),
    'the session watch reports no stopped runtime'
  )
  t.is((await getReadiness()).runtime.state, 'active', 'the runtime keeps running')
})

test('aborting the watch ends it without a stopped state', async function (t) {
  t.timeout(30_000)
  delete process.env['QVAC_WORKER_PATH']

  const { watchReadiness } = await import('@/client/api/readiness')
  const { close } = await import('@/client/rpc/rpc-client')
  t.teardown(async () => {
    await close()
  })

  const controller = new AbortController()
  const watch = startWatch(watchReadiness({ signal: controller.signal }))
  await watch.first
  controller.abort()
  await watch.done

  t.is(watch.states.length, 1)
  t.is(watch.states[0]!.runtime.state, 'active')
})
