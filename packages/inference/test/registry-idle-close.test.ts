import test from 'brittle'
import { AbortController } from 'bare-abort-controller'
import { QVACRegistryClient } from '@qvac/registry-client'
import { sleep, stubRegistryOpen, useTempHome, waitUntil } from './fixtures/app-home'
import {
  acquireRegistryClient,
  closeRegistryClient,
  hasActiveRegistryClient,
  setRegistryIdleCloseForTest
} from '@/runtime/registry-client'
import { resetLifecycleState, resumeRuntime, suspendRuntime } from '@/runtime/runtime-lifecycle'

const IDLE_MS = 200

function useShortIdleClose(t: { teardown(fn: () => void): void }): void {
  setRegistryIdleCloseForTest(IDLE_MS)
  t.teardown(() => setRegistryIdleCloseForTest())
}

function countCloses(t: { teardown(fn: () => void): void }): { count: number } {
  const closes = { count: 0 }
  const proto = QVACRegistryClient.prototype as unknown as Record<string, unknown>
  const original = proto['close'] as (this: unknown) => Promise<void>
  proto['close'] = async function (this: unknown) {
    closes.count++
    await original.call(this)
  }
  t.teardown(() => {
    proto['close'] = original
  })
  return closes
}

function slowClose(
  t: { teardown(fn: () => void): void },
  ms: number
): { started: boolean; finished: boolean } {
  const state = { started: false, finished: false }
  const proto = QVACRegistryClient.prototype as unknown as Record<string, unknown>
  const original = proto['close'] as (this: unknown) => Promise<void>
  proto['close'] = async function (this: unknown) {
    state.started = true
    await sleep(ms)
    await original.call(this)
    state.finished = true
  }
  t.teardown(() => {
    proto['close'] = original
  })
  return state
}

test('registry store: closes once the last lease has been idle, and opens again on demand', async (t) => {
  useTempHome(t)
  stubRegistryOpen(t)
  useShortIdleClose(t)
  const closes = countCloses(t)

  const first = await acquireRegistryClient()
  await first[Symbol.asyncDispose]()
  t.ok(hasActiveRegistryClient(), 'still open inside the grace period')
  await waitUntil(() => !hasActiveRegistryClient(), 2_000)
  t.is(closes.count, 1)

  const second = await acquireRegistryClient()
  t.not(second.client, first.client, 'a later call opens a new client')
  t.ok(hasActiveRegistryClient())
})

test('registry store: stays open while any lease is held', async (t) => {
  useTempHome(t)
  stubRegistryOpen(t)
  useShortIdleClose(t)

  const download = await acquireRegistryClient()
  const query = await acquireRegistryClient()
  t.is(query.client, download.client, 'leases share the open client')
  await query[Symbol.asyncDispose]()
  await query[Symbol.asyncDispose]()
  await sleep(IDLE_MS * 3)
  t.ok(hasActiveRegistryClient(), 'one released lease, released twice, does not close it')

  await download[Symbol.asyncDispose]()
  await waitUntil(() => !hasActiveRegistryClient(), 2_000)
  t.pass('it closes after the last one')
})

test('registry store: a lease taken inside the grace period keeps the store', async (t) => {
  useTempHome(t)
  stubRegistryOpen(t)
  useShortIdleClose(t)
  const closes = countCloses(t)

  const first = await acquireRegistryClient()
  await first[Symbol.asyncDispose]()
  await sleep(IDLE_MS / 4)
  const second = await acquireRegistryClient()
  await sleep(IDLE_MS * 3)
  t.is(second.client, first.client)
  t.is(closes.count, 0, 'the pending close was called off')
})

test('registry store: a lease from a closed store does not release its successor', async (t) => {
  useTempHome(t)
  stubRegistryOpen(t)
  useShortIdleClose(t)

  const stale = await acquireRegistryClient()
  await closeRegistryClient()
  const current = await acquireRegistryClient()
  await stale[Symbol.asyncDispose]()
  await sleep(IDLE_MS * 3)
  t.ok(hasActiveRegistryClient(), 'the held lease still keeps the new store open')
  await current[Symbol.asyncDispose]()
})

test('registry store: opened for callers that all cancelled, it still closes', async (t) => {
  useTempHome(t)
  useShortIdleClose(t)
  let finishOpen!: () => void
  const opened = new Promise<void>((resolve) => {
    finishOpen = resolve
  })
  const proto = QVACRegistryClient.prototype as unknown as Record<string, unknown>
  const original = proto['_open']
  proto['_open'] = async function (this: { corestore: { ready(): Promise<void> } }) {
    await this.corestore.ready()
    await opened
  }
  t.teardown(() => {
    proto['_open'] = original
  })

  const controller = new AbortController()
  const cancelled = acquireRegistryClient({ signal: controller.signal })
  controller.abort(undefined)
  await t.exception(cancelled)
  finishOpen()
  await waitUntil(() => hasActiveRegistryClient(), 2_000)
  await waitUntil(() => !hasActiveRegistryClient(), 2_000)
  t.pass('no lease was ever taken, and the store did not stay open')
})

test('registry store: left alone while suspended, it closes after the resume', async (t) => {
  useTempHome(t)
  stubRegistryOpen(t)
  useShortIdleClose(t)
  t.teardown(() => resetLifecycleState())
  const closes = countCloses(t)

  const lease = await acquireRegistryClient()
  await suspendRuntime()
  await lease[Symbol.asyncDispose]()
  await sleep(IDLE_MS * 3)
  t.is(closes.count, 0, 'not closed under the suspended runtime')

  await resumeRuntime()
  await waitUntil(() => !hasActiveRegistryClient(), 2_000)
  t.is(closes.count, 1)
})

test('registry store: a call during the idle close waits for it and opens a new store', async (t) => {
  useTempHome(t)
  stubRegistryOpen(t)
  useShortIdleClose(t)
  const close = slowClose(t, 150)

  const first = await acquireRegistryClient()
  await first[Symbol.asyncDispose]()
  await waitUntil(() => close.started, 2_000)
  const second = await acquireRegistryClient()
  t.not(second.client, first.client)
  t.ok(hasActiveRegistryClient())
})

test('registry store: a call cancelled during the idle close stops waiting for it', async (t) => {
  useTempHome(t)
  stubRegistryOpen(t)
  useShortIdleClose(t)
  const close = slowClose(t, 500)

  const first = await acquireRegistryClient()
  await first[Symbol.asyncDispose]()
  await waitUntil(() => close.started, 2_000)
  const controller = new AbortController()
  const cancelled = acquireRegistryClient({ signal: controller.signal })
  controller.abort(undefined)
  await t.exception(cancelled)
  t.absent(close.finished, 'rejects while the store is still closing')
})

test('registry store: a close that fails still frees the store for the next open', async (t) => {
  useTempHome(t)
  stubRegistryOpen(t)
  useShortIdleClose(t)
  const proto = QVACRegistryClient.prototype as unknown as Record<string, unknown>
  const original = proto['close']
  let failed = false
  proto['close'] = async function () {
    failed = true
    throw new Error('close failed')
  }
  t.teardown(() => {
    proto['close'] = original
  })

  const first = await acquireRegistryClient()
  await first[Symbol.asyncDispose]()
  await waitUntil(() => failed && !hasActiveRegistryClient(), 2_000)
  proto['close'] = original
  const second = await acquireRegistryClient()
  t.not(second.client, first.client, 'the run folder opens again')
})
