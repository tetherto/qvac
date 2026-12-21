import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadExpoClient } from './fixtures/expo-worklets'

const { client, started } = await loadExpoClient()

test('close() of a worklet killed before its cleanup tells open calls that no call can recover', async () => {
  await client.getRPC()
  const life = client.getWorkerLifeSignal()!
  started[0]!.onTerminate = 'kill'
  await client.close()

  const reason = life.reason as { name?: string; recoverable?: boolean }
  assert.equal(reason.name, 'WORKER_SHUTDOWN')
  assert.equal(reason.recoverable, false)
  await assert.rejects(
    client.getRPC(),
    (error: { recoverable?: boolean }) => error.recoverable === false
  )
  assert.equal(started.length, 1)
})
