import test from 'brittle'
import AbortController from 'bare-abort-controller'
import {
  acquireDownloadLock,
  holdsDownloadLockHere,
  tryAcquireDownloadLocks,
  waitForDownloadLocksHere
} from '@/browser/download-lock'
import { acquireCacheLock, releaseCacheLock } from '@/browser/cache-lock'
import { DownloadCancelledError } from '@/errors/index'
import { pid, processLockName } from '@/browser/os'
import { processLiveness } from '@/browser/liveness'

type Callback = (lock: { name: string } | null) => Promise<void> | undefined
type Signal = InstanceType<typeof AbortController>['signal']
type Pending = {
  name: string
  callback: Callback
  resolve: () => void
  reject: (error: Error) => void
  signal: Signal | undefined
}

class FakeLockManager {
  readonly held = new Set<string>()
  private readonly pending: Pending[] = []

  async query() {
    return {
      held: [...this.held].map((name) => ({ name })),
      pending: this.pending.map(({ name }) => ({ name }))
    }
  }

  request(
    name: string,
    options: { ifAvailable?: boolean; signal?: Signal },
    callback: Callback
  ): Promise<void> {
    if (options.ifAvailable && this.held.has(name)) {
      return Promise.resolve(callback(null)).then(() => {})
    }
    return new Promise<void>((resolve, reject) => {
      const pending: Pending = { name, callback, resolve, reject, signal: options.signal }
      if (options.signal?.aborted) {
        reject(new Error('AbortError'))
        return
      }
      const abort = () => {
        const index = this.pending.indexOf(pending)
        if (index >= 0) this.pending.splice(index, 1)
        reject(new Error('AbortError'))
      }
      options.signal?.addEventListener('abort', abort, { once: true })
      this.pending.push(pending)
      this.grant()
    })
  }

  private grant(): void {
    const index = this.pending.findIndex((pending) => !this.held.has(pending.name))
    if (index < 0) return
    const pending = this.pending.splice(index, 1)[0]!
    if (pending.signal?.aborted) {
      pending.reject(new Error('AbortError'))
      this.grant()
      return
    }
    this.held.add(pending.name)
    Promise.resolve(pending.callback({ name: pending.name })).then(
      () => {
        this.held.delete(pending.name)
        pending.resolve()
        this.grant()
      },
      (error: Error) => {
        this.held.delete(pending.name)
        pending.reject(error)
        this.grant()
      }
    )
  }
}

const locks = new FakeLockManager()
const testGlobal = globalThis as { navigator?: { locks?: object; storage?: object } }
const testNavigator = (testGlobal.navigator ??= {})
testNavigator.locks = locks
// Bare has no Web Crypto, which the browser pid is drawn from. Lend it only for
// the call, so other suites in this process keep their own request ids.
function withWebCrypto<T>(fn: () => T): T {
  const scope = globalThis as { crypto?: unknown }
  const saved = scope.crypto
  scope.crypto = { randomUUID: () => '00000001-0000-4000-8000-000000000000' }
  try {
    return fn()
  } finally {
    if (saved === undefined) delete scope.crypto
    else scope.crypto = saved
  }
}

test('browser download locks serialize, cancel, and release in one process', async (t) => {
  for (let iteration = 0; iteration < 20; iteration++) {
    const key = `model-${iteration}`
    const first = await acquireDownloadLock(key, new AbortController().signal)
    t.ok(holdsDownloadLockHere([key]))
    t.is(await tryAcquireDownloadLocks([key]), null)

    const controller = new AbortController()
    const waiting = acquireDownloadLock(key, controller.signal)
    controller.abort(new Error('cancelled'))
    let error: unknown
    try {
      await waiting
    } catch (caught) {
      error = caught
    }
    t.ok(error instanceof DownloadCancelledError)
    t.absent(await waitForDownloadLocksHere([key], 0))

    await first[Symbol.asyncDispose]()
    t.ok(await waitForDownloadLocksHere([key], 20))
    const reacquired = await tryAcquireDownloadLocks([key])
    t.ok(reacquired)
    await reacquired![Symbol.asyncDispose]()
    t.absent(holdsDownloadLockHere([key]))
  }
})

test('a cache-lock release before grant cannot retain the stale grant', async (t) => {
  let firstCallback: Callback | undefined
  let secondCallback: Callback | undefined
  let calls = 0
  const delayedLocks = {
    request(_name: string, _options: { ifAvailable?: boolean }, callback: Callback) {
      calls++
      if (calls === 1) firstCallback = callback
      else secondCallback = callback
      return Promise.resolve()
    }
  }
  testNavigator.locks = delayedLocks
  t.teardown(() => {
    testNavigator.locks = locks
  })

  acquireCacheLock()
  releaseCacheLock()
  acquireCacheLock()

  t.is(firstCallback!({ name: 'qvac-cache' }), undefined, 'the stale grant is discarded')
  const held = secondCallback!({ name: 'qvac-cache' })
  t.ok(held instanceof Promise, 'the current grant stays held')
  releaseCacheLock()
  await held
})

test('a rejected cache-lock request returns to idle and can be retried', async (t) => {
  let calls = 0
  t.teardown(() => {
    testNavigator.locks = locks
  })
  testNavigator.locks = {
    request(_name: string, _options: { ifAvailable?: boolean }, callback: Callback) {
      calls++
      return calls === 1
        ? Promise.reject(new Error('SecurityError'))
        : Promise.resolve(callback(null)).then(() => {})
    }
  }

  acquireCacheLock()
  await Promise.resolve()
  await Promise.resolve()
  acquireCacheLock()
  await Promise.resolve()
  t.is(calls, 2, 'a failed request does not leave the cache lock stuck as requested')
  releaseCacheLock()
})

test('browser liveness: a worker is alive while it holds its pid lock, 20x', async (t) => {
  const own = withWebCrypto(pid)
  t.is(pid(), own, 'the pid stays the same for the worker')
  t.ok(Number.isSafeInteger(own) && own > 0, 'the pid is a positive integer')
  t.ok(locks.held.has(processLockName(own)), 'the worker holds its pid lock')

  for (let run = 0; run < 20; run++) {
    const others = [own + 1 + run * 2, own + 2 + run * 2]
    const releases: (() => void)[] = []
    for (const other of others) {
      void locks.request(
        processLockName(other),
        {},
        () => new Promise<void>((resolve) => releases.push(resolve))
      )
    }
    const whileRunning = await withWebCrypto(() => processLiveness('/model-fit'))
    t.ok(others.every(whileRunning), `run ${run}: other running workers are alive`)
    t.absent(whileRunning(own), `run ${run}: this worker's own marker is not a running fit`)
    t.absent(whileRunning(own + 1000), `run ${run}: a worker without a lock is gone`)

    releases[0]!()
    await new Promise<void>((resolve) => setImmediate(resolve))
    const afterExit = await withWebCrypto(() => processLiveness('/model-fit'))
    t.absent(afterExit(others[0]!), `run ${run}: a worker that ended is gone`)
    t.ok(afterExit(others[1]!), `run ${run}: the other worker is still alive`)
    releases[1]!()
  }
})
