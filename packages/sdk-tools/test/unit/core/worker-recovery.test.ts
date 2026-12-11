import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { SDK_CLIENT_ERROR_CODES } from '@qvac/sdk'
import { createLogger } from '@/logger'
import { createModelRegistry } from '@/serve/core/model-registry'
import {
  createLoadManager,
  ModelLoadTimeoutError,
  type LoadManager
} from '@/serve/core/load-manager'
import {
  createWorkerRecovery,
  type WatchFn,
  type WatchState
} from '@/serve/core/worker-recovery'
import { unloadModel } from '@/serve/core/lifecycle'
import { WorkerBackoffError, WorkerLostError } from '@/serve/core/worker-errors'

const logger = createLogger('silent')

const ACTIVE: WatchState = { runtime: { state: 'active' } }
const CRASHED: WatchState = { runtime: { state: 'stopped', reason: 'runtime-crashed' } }
const SHUTDOWN: WatchState = { runtime: { state: 'stopped', reason: 'runtime-shutdown' } }

function crash(): Error {
  return Object.assign(new Error('worker crashed'), {
    code: SDK_CLIENT_ERROR_CODES.WORKER_CRASHED
  })
}

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
}

interface Item {
  state?: WatchState
  error?: unknown
  done?: boolean
}

interface FakeWatch {
  send: (state: WatchState) => void
  fail: (error: unknown) => void
}

function fakeWatches() {
  const opened: FakeWatch[] = []
  const watch: WatchFn = (signal) => {
    const items: Item[] = []
    const waiting: Array<(item: Item) => void> = []
    const push = (item: Item): void => {
      const next = waiting.shift()
      if (next) next(item)
      else items.push(item)
    }
    signal.addEventListener('abort', () => push({ done: true }), { once: true })
    opened.push({ send: (state) => push({ state }), fail: (error) => push({ error }) })
    const take = (item: Item): Promise<IteratorResult<WatchState>> => {
      if (item.error !== undefined) return Promise.reject(item.error)
      if (item.done === true) return Promise.resolve({ done: true, value: undefined })
      return Promise.resolve({ done: false, value: item.state! })
    }
    const iterator: AsyncIterator<WatchState> = {
      next: () => {
        const item = items.shift()
        if (item) return take(item)
        return new Promise<Item>((resolve) => waiting.push(resolve)).then(take)
      }
    }
    return { [Symbol.asyncIterator]: () => iterator }
  }
  return { watch, opened, last: () => opened.at(-1)! }
}

function setup(
  opts: {
    lazy?: boolean
    timeoutMs?: number
    sleep?: () => Promise<void>
  } = {}
) {
  const registry = createModelRegistry()
  for (const alias of ['a', 'b']) {
    registry.register(alias, {
      modelSrc: `hyper://example.invalid/${alias}`,
      sdkType: 'llamacpp',
      endpointCategory: 'chat',
      config: {}
    })
  }
  const watches = fakeWatches()
  const env = { clock: 1_000_000, active: true }
  const sdkLoads: string[] = []
  const unloaded: string[] = []
  const held = new Map<string, ReturnType<typeof deferred<string>>>()
  const toHold = new Set<string>()
  let manager: LoadManager | undefined
  const recovery = createWorkerRecovery({
    registry,
    logger,
    lazy: opts.lazy ?? false,
    isPreload: () => true,
    isRuntimeActive: () => env.active,
    load: (alias, beforeStart) => manager!.load(alias, undefined, { beforeStart }),
    watch: watches.watch,
    now: () => env.clock,
    sleep:
      opts.sleep ??
      ((ms) => {
        env.clock += ms
        return Promise.resolve()
      })
  })
  manager = createLoadManager(
    registry,
    logger,
    { concurrency: 4, timeoutMs: opts.timeoutMs ?? null },
    () => (load) => {
      const alias = String(load.modelSrc).split('/').pop()!
      sdkLoads.push(alias)
      if (!toHold.delete(alias)) return Promise.resolve(`sdk-${alias}`)
      const gate = deferred<string>()
      held.set(alias, gate)
      return gate.promise
    },
    {
      recovery,
      unload: (id) => {
        unloaded.push(id)
        return Promise.resolve()
      }
    }
  )

  async function loadReady(...aliases: string[]): Promise<void> {
    for (const alias of aliases) {
      const before = sdkLoads.length
      const loading = manager!.load(alias)
      await flush()
      // No SDK load yet: it waits for the first state of a new watch.
      if (sdkLoads.length === before) watches.last().send(ACTIVE)
      await loading
    }
  }

  return {
    registry,
    recovery,
    manager,
    watches,
    env,
    sdkLoads,
    unloaded,
    loadReady,
    hold: (alias: string) => toHold.add(alias),
    held: (alias: string) => held.get(alias)!
  }
}

describe('worker recovery', () => {
  it('resets both loads waiting on a watch that crashes before its first state, once', async () => {
    const t = setup()
    const loads = ['a', 'b'].map((alias) => t.manager.load(alias).catch((err: unknown) => err))
    await flush()
    assert.equal(t.watches.opened.length, 1)

    t.watches.last().fail(crash())
    for (const err of await Promise.all(loads)) {
      assert.equal((err as { code?: number }).code, SDK_CLIENT_ERROR_CODES.WORKER_CRASHED)
    }
    assert.equal(t.recovery.generation(), 1)
    assert.equal(t.recovery.retryAfterMs(), 1000)
    for (const alias of ['a', 'b']) {
      assert.equal(t.registry.getEntry(alias)?.state, t.registry.STATES.IDLE)
      assert.equal(t.recovery.isLost(alias), true)
    }

    t.recovery.begin()
    await flush()
    t.watches.last().send(ACTIVE)
    await flush()
    assert.deepEqual(t.sdkLoads, ['a', 'b'])
    for (const alias of ['a', 'b']) {
      assert.equal(t.registry.getEntry(alias)?.state, t.registry.STATES.READY)
      assert.equal(t.recovery.isLost(alias), false)
    }
  })

  it('counts a watch start rejected for its config once and leaves the waiting loads in error', async () => {
    const t = setup()
    const loads = ['a', 'b'].map((alias) => t.manager.load(alias).catch(() => {}))
    await flush()
    t.watches.last().fail(new Error('invalid config'))
    await Promise.all(loads)

    assert.equal(t.recovery.generation(), 1)
    assert.equal(t.recovery.retryAfterMs(), 1000)
    for (const alias of ['a', 'b']) {
      assert.equal(t.registry.getEntry(alias)?.state, t.registry.STATES.ERROR)
      assert.equal(t.recovery.isLost(alias), false)
    }
  })

  it('counts nothing when the server stops while the watch opens', async () => {
    const t = setup()
    const load = t.manager.load('a').catch(() => {})
    await flush()
    t.recovery.stop()
    await load
    assert.equal(t.recovery.generation(), 0)
    assert.equal(t.recovery.retryAfterMs(), 0)
  })

  it('drops and unloads a model that loads after its worker crashed, and opens a new watch for the next', async () => {
    const t = setup()
    t.hold('a')
    const load = t.manager.load('a').catch((err: unknown) => err)
    await flush()
    t.watches.last().send(ACTIVE)
    await flush()
    t.watches.last().send(CRASHED)
    await flush()
    t.held('a').resolve('sdk-a')
    assert.ok((await load) instanceof WorkerLostError)
    assert.equal(t.registry.getEntry('a')?.state, t.registry.STATES.IDLE)
    assert.deepEqual(t.unloaded, ['sdk-a'])

    t.env.clock += 1000
    await t.loadReady('a')
    assert.equal(t.watches.opened.length, 2)
    assert.equal(t.registry.getEntry('a')?.state, t.registry.STATES.READY)
  })

  for (const first of ['watch', 'load'] as const) {
    it(`handles one crash once when the ${first} reports it first`, async () => {
      const t = setup()
      await t.loadReady('a')
      t.hold('b')
      const loadB = t.manager.load('b').catch(() => {})
      await flush()

      const watch = t.watches.last()
      if (first === 'watch') {
        watch.send(CRASHED)
        await flush()
        t.held('b').reject(crash())
      } else {
        t.held('b').reject(crash())
        await flush()
        watch.send(CRASHED)
      }
      await loadB
      await flush()

      assert.equal(t.recovery.generation(), 1)
      assert.equal(t.recovery.retryAfterMs(), 1000)
      for (const alias of ['a', 'b']) {
        assert.equal(t.registry.getEntry(alias)?.state, t.registry.STATES.IDLE)
        assert.equal(t.recovery.isLost(alias), true)
      }
    })
  }

  it('resets models but queues none for recovery with lazy loading on', async () => {
    const t = setup({ lazy: true })
    await t.loadReady('a')
    t.watches.last().send(CRASHED)
    await flush()
    assert.equal(t.registry.getEntry('a')?.state, t.registry.STATES.IDLE)
    assert.equal(t.recovery.isLost('a'), false)
  })

  it('disarms on a shutdown without counting it, and the next load opens a new watch', async () => {
    const t = setup()
    await t.loadReady('a')
    t.watches.last().send(ACTIVE)
    t.watches.last().send(SHUTDOWN)
    await flush()
    assert.equal(t.recovery.generation(), 0)
    assert.equal(t.registry.getEntry('a')?.state, t.registry.STATES.READY)

    await t.loadReady('b')
    assert.equal(t.watches.opened.length, 2)
  })

  it('doubles the backoff up to 30 s and resets it after 60 s without a loss', () => {
    const t = setup()
    const steps: number[] = []
    for (let i = 0; i < 7; i++) {
      t.recovery.reportLoss(t.recovery.generation())
      steps.push(t.recovery.retryAfterMs())
      t.env.clock += 1000
    }
    assert.deepEqual(steps, [1000, 2000, 4000, 8000, 16000, 30000, 30000])

    t.recovery.reportLoss(0)
    assert.equal(t.recovery.generation(), 7)

    t.env.clock += 60_001
    t.recovery.reportLoss(t.recovery.generation())
    assert.equal(t.recovery.retryAfterMs(), 1000)
  })

  it('refuses a load during the backoff and leaves an errored model as it was', async () => {
    const t = setup()
    t.registry.setError('a', new Error('bad weights'))
    t.recovery.reportLoss(0)
    await assert.rejects(() => t.manager.load('a'), WorkerBackoffError)
    assert.equal(t.registry.getEntry('a')?.state, t.registry.STATES.ERROR)
    assert.equal(t.registry.getEntry('a')?.error, 'bad weights')
    assert.equal(t.watches.opened.length, 0)
  })

  it('times a load out while the watch opens, and the late first state still serves another load', async () => {
    const t = setup({ timeoutMs: 20 })
    await assert.rejects(() => t.manager.load('a'), ModelLoadTimeoutError)
    assert.equal(t.registry.getEntry('a')?.state, t.registry.STATES.IDLE)

    const loadB = t.manager.load('b')
    await flush()
    t.watches.last().send(ACTIVE)
    await loadB
    await flush()
    assert.equal(t.watches.opened.length, 1)
    assert.deepEqual(t.sdkLoads, ['b'])
  })

  it('records a crash before begin() and reloads only after it', async () => {
    const t = setup()
    await t.loadReady('a')
    t.watches.last().send(CRASHED)
    await flush()
    assert.equal(t.recovery.isLost('a'), true)
    assert.deepEqual(t.sdkLoads, ['a'])

    t.recovery.begin()
    await flush()
    t.watches.last().send(ACTIVE)
    await flush()
    assert.deepEqual(t.sdkLoads, ['a', 'a'])
    assert.equal(t.registry.getEntry('a')?.state, t.registry.STATES.READY)
    assert.equal(t.recovery.isLost('a'), false)
  })

  it('reloads A again when the worker crashes while recovery reloads B', async () => {
    const t = setup()
    await t.loadReady('a', 'b')
    t.watches.last().send(CRASHED)
    await flush()

    t.hold('b')
    t.recovery.begin()
    await flush()
    t.watches.last().send(ACTIVE)
    await flush()
    assert.equal(t.registry.getEntry('a')?.state, t.registry.STATES.READY)

    t.watches.last().send(CRASHED)
    await flush()
    t.held('b').reject(crash())
    await flush()
    t.watches.last().send(ACTIVE)
    await flush()

    for (const alias of ['a', 'b']) {
      assert.equal(t.registry.getEntry(alias)?.state, t.registry.STATES.READY)
      assert.equal(t.recovery.isLost(alias), false)
    }
  })

  describe('orderly shutdown during a background preload', () => {
    const shutdown = Object.assign(new Error('worker shut down'), {
      code: SDK_CLIENT_ERROR_CODES.WORKER_SHUTDOWN
    })

    async function holdReload() {
      const t = setup()
      await t.loadReady('b')
      t.hold('b')
      t.recovery.begin()
      t.watches.last().send(CRASHED)
      await flush()
      t.watches.last().send(ACTIVE)
      await flush()
      return t
    }

    for (const first of ['watch', 'load'] as const) {
      it(`reloads without extra backoff and detects the next crash (${first} reports first)`, async () => {
        const t = await holdReload()
        const oldWatch = t.watches.last()
        const before = t.env.clock
        if (first === 'watch') {
          oldWatch.send(SHUTDOWN)
          await flush()
        }
        t.held('b').reject(shutdown)
        await flush()
        if (first === 'load') oldWatch.send(SHUTDOWN)
        t.watches.last().send(ACTIVE)
        await flush()

        assert.equal(t.registry.getEntry('b')?.state, t.registry.STATES.READY)
        assert.equal(t.env.clock, before)

        t.watches.last().send(CRASHED)
        await flush()
        assert.equal(t.recovery.isLost('b'), true)
        t.watches.last().send(ACTIVE)
        await flush()
        assert.equal(t.registry.getEntry('b')?.state, t.registry.STATES.READY)
      })
    }

    it('does not start another worker when the server itself closes', async () => {
      const t = await holdReload()
      const before = t.watches.opened.length
      t.recovery.stop()
      t.held('b').reject(shutdown)
      await flush()
      assert.equal(t.watches.opened.length, before)
      assert.deepEqual(t.sdkLoads, ['b', 'b'])
    })
  })

  for (const action of ['forget', 'stop'] as const) {
    it(`loads nothing after a ${action} during the backoff wait`, async () => {
      const wake = deferred<void>()
      const t = setup({ sleep: () => wake.promise })
      await t.loadReady('a')
      t.watches.last().send(CRASHED)
      await flush()
      t.recovery.begin()
      await flush()

      if (action === 'forget') t.recovery.forget('a')
      else t.recovery.stop()
      t.env.clock += 1000
      wake.resolve()
      await flush()
      assert.deepEqual(t.sdkLoads, ['a'])
    })
  }

  it('keeps a model unloaded when the worker crashes while DELETE waits for its load', async () => {
    const t = setup()
    t.hold('a')
    const load = t.manager.load('a').catch(() => {})
    await flush()
    t.watches.last().send(ACTIVE)
    await flush()

    const deleted = unloadModel('a', t.registry, logger, t.manager, t.recovery)
    await flush()
    t.watches.last().send(CRASHED)
    await flush()
    t.held('a').reject(crash())
    await Promise.all([load, deleted])
    assert.equal(t.recovery.isLost('a'), false)

    t.recovery.begin()
    await flush()
    assert.deepEqual(t.sdkLoads, ['a'])
  })

  it('ends the pass while the runtime is suspended and reloads after resume', async () => {
    const t = setup()
    await t.loadReady('a')
    t.watches.last().send(CRASHED)
    await flush()

    t.env.active = false
    t.recovery.begin()
    await flush()
    assert.deepEqual(t.sdkLoads, ['a'])

    t.env.active = true
    t.recovery.requestRecovery()
    await flush()
    t.watches.last().send(ACTIVE)
    await flush()
    assert.deepEqual(t.sdkLoads, ['a', 'a'])
    assert.equal(t.registry.getEntry('a')?.state, t.registry.STATES.READY)
  })

  it('stops recovering a model whose reload times out', async () => {
    const t = setup({ timeoutMs: 20 })
    await t.loadReady('a')
    t.watches.last().send(CRASHED)
    await flush()
    t.recovery.begin()
    await new Promise((resolve) => setTimeout(resolve, 50))
    await flush()
    assert.equal(t.recovery.isLost('a'), false)
    assert.equal(t.registry.getEntry('a')?.state, t.registry.STATES.IDLE)
  })
})
