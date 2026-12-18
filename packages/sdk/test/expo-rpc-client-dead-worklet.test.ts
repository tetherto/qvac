import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadExpoClient, tick } from './fixtures/expo-worklets'

const { client, started } = await loadExpoClient()

// Each test leaves the next one its state: the first two stop cleanly, the
// last leaves addon state behind for the rest of this process.

test('a worklet that reports its exit and closes lets the next call start a new one', async () => {
  await client.getRPC()
  const life = client.getWorkerLifeSignal()!
  started[0]!.exitCleanly(1)
  await tick()

  assert.equal((life.reason as { recoverable?: boolean }).recoverable, true)
  await client.getRPC()
  assert.equal(started.length, 2)
})

test('a worklet stopped by close() after reporting its exit lets the next call start a new one', async () => {
  await client.close()
  await client.getRPC()
  assert.equal(started.length, 3)
})

test('a lost channel ends open calls once the worklet has stopped, with whether another can start', async () => {
  const life = client.getWorkerLifeSignal()!
  client.notifyChannelClosed()
  assert.equal(life.aborted, false, 'open calls ended before the worklet reported how it stopped')
  await client.getRPC()

  assert.equal((life.reason as { recoverable?: boolean }).recoverable, true)
  assert.equal(started.length, 4)
})

test('a worklet that dies without reporting its exit is a crash no call can recover from, and refuses the next start', async () => {
  const life = client.getWorkerLifeSignal()!
  started.at(-1)!.die()
  await tick()
  const count = started.length

  const crash = life.reason as { name?: string; recoverable?: boolean }
  assert.equal(crash.name, 'WORKER_CRASHED')
  assert.equal(crash.recoverable, false, 'open calls are told that calling again cannot succeed')
  await assert.rejects(
    client.getRPC(),
    (error: { name?: string; message?: string; recoverable?: boolean }) =>
      error.name === 'WORKER_STARTUP_FAILED' &&
      /restart the app/.test(error.message ?? '') &&
      error.recoverable === false
  )
  assert.equal(started.length, count, 'a worklet started on the dead worklet’s addon state')
})
