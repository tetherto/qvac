'use strict'

const test = require('brittle')
const process = require('bare-process')
const { ExclusiveResponseQueue } = require('../../lib/exclusiveQueue.js')

global.process = process

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

test('exclusive queue: a response holds the next one until it settles', async (t) => {
  const queue = new ExclusiveResponseQueue()
  const first = deferred()
  const starts = []
  const a = await queue.enqueue(() => {
    starts.push('a')
    return { await: () => first.promise }
  })
  t.ok(a, 'the first request starts at once')
  const pending = queue.enqueue(() => {
    starts.push('b')
    return { await: () => Promise.resolve([]) }
  })
  await tick()
  t.alike(starts, ['a'], 'b waits for a to settle')
  first.reject(new Error('a failed'))
  const b = await pending
  t.alike(starts, ['a', 'b'], 'a rejected response still releases its slot')
  t.ok(b)
})

test('exclusive queue: an async start keeps the slot past its own return', async (t) => {
  const queue = new ExclusiveResponseQueue()
  const settled = deferred()
  const starts = []
  const a = await queue.enqueue(async () => {
    starts.push('a')
    return { await: () => settled.promise }
  })
  const pending = queue.enqueue(async () => {
    starts.push('b')
    return { await: () => Promise.resolve() }
  })
  await tick()
  t.alike(starts, ['a'], 'returning the response does not release the slot')
  settled.resolve()
  await pending
  t.alike(starts, ['a', 'b'])
  t.ok(a)
})

test('exclusive queue: the slot waits for the native side to go idle', async (t) => {
  const idle = deferred()
  let idleChecks = 0
  const queue = new ExclusiveResponseQueue(() => {
    idleChecks++
    return idle.promise
  })
  const starts = []
  await queue.enqueue(() => {
    starts.push('a')
    return { await: () => Promise.reject(new Error('aborted')) }
  })
  const pending = queue.enqueue(() => {
    starts.push('b')
    return { await: () => Promise.resolve() }
  })
  await tick()
  t.is(idleChecks, 1, 'the settled response asked whether native work stopped')
  t.alike(starts, ['a'], 'b waits while the aborted job is still running natively')
  idle.resolve()
  await pending
  t.alike(starts, ['a', 'b'])
})

test('exclusive queue: a start that throws rejects its caller and frees the slot', async (t) => {
  const queue = new ExclusiveResponseQueue()
  await t.exception(
    queue.enqueue(() => {
      throw new Error('no chunks')
    }),
    /no chunks/
  )
  await t.exception(
    queue.enqueue(async () => {
      throw new Error('dispatch failed')
    }),
    /dispatch failed/
  )
  const next = await queue.enqueue(() => ({ await: () => Promise.resolve([]) }))
  t.ok(next, 'the next request is not held up')
})
