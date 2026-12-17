import test from 'brittle'
import EventEmitter from 'bare-events'
import { close } from '@/dispatch'
import { getReadiness } from '@/api/readiness'
import { followHostSuspension } from '@/runtime/host-suspension'
import {
  getLifecycleState,
  registerCorestore,
  resumeRuntime,
  suspendRuntime,
  unregisterCorestore
} from '@/runtime/runtime-lifecycle'

async function settled(state: string): Promise<void> {
  for (let i = 0; i < 200 && getLifecycleState() !== state; i++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 5))
  }
}

function follow(t: { teardown: (fn: () => unknown) => void }) {
  const host = new EventEmitter()
  const stop = followHostSuspension(host)
  t.teardown(async () => {
    await stop()
    await resumeRuntime()
    await close()
  })
  return { host, stop }
}

test('the runtime suspends with its host and resumes with it, and readiness reports both', async (t) => {
  const { host } = follow(t)
  t.is((await getReadiness()).runtime.state, 'active')

  host.emit('suspend')
  await settled('suspended')
  t.is((await getReadiness()).runtime.state, 'suspended')

  host.emit('resume')
  await settled('active')
  t.is((await getReadiness()).runtime.state, 'active')
})

test('a runtime its owner suspended stays suspended when the host resumes', async (t) => {
  const { host } = follow(t)
  await suspendRuntime()

  host.emit('suspend')
  host.emit('resume')
  await new Promise<void>((resolve) => setTimeout(resolve, 50))

  t.is(getLifecycleState(), 'suspended')
})

test('a host that suspends again while the runtime resumes leaves it suspended', async (t) => {
  const { host } = follow(t)
  host.emit('suspend')
  await settled('suspended')

  host.emit('resume')
  host.emit('suspend')
  await new Promise<void>((resolve) => setTimeout(resolve, 50))
  await settled('suspended')

  t.is(getLifecycleState(), 'suspended')
})

test('a host that suspends, resumes and suspends again before the first suspension ends leaves it suspended', async (t) => {
  const { host } = follow(t)
  const store = {
    suspend: () => new Promise<void>((resolve) => setTimeout(resolve, 30)),
    resume: async () => {}
  }
  registerCorestore(store as never, { label: 'slow-store', createdAt: Date.now() })
  t.teardown(() => unregisterCorestore(store as never))

  host.emit('suspend')
  host.emit('resume')
  host.emit('suspend')
  await new Promise<void>((resolve) => setTimeout(resolve, 150))
  await settled('suspended')

  t.is(getLifecycleState(), 'suspended')
})

test('after a host resume that failed, the next host resume resumes the runtime', async (t) => {
  const { host } = follow(t)
  let failResume = true
  const store = {
    suspend: async () => {},
    resume: async () => {
      if (failResume) throw new Error('resume failed')
    }
  }
  registerCorestore(store as never, { label: 'failing-store', createdAt: Date.now() })
  t.teardown(() => unregisterCorestore(store as never))

  host.emit('suspend')
  await settled('suspended')
  host.emit('resume')
  await new Promise<void>((resolve) => setTimeout(resolve, 50))
  t.is(getLifecycleState(), 'suspended', 'the failed resume leaves it suspended')

  failResume = false
  host.emit('suspend')
  host.emit('resume')
  await settled('active')

  t.is(getLifecycleState(), 'active')
})

test('host events are ignored once following stopped', async (t) => {
  const { host, stop } = follow(t)
  stop()

  host.emit('suspend')
  await new Promise<void>((resolve) => setTimeout(resolve, 50))

  t.is(getLifecycleState(), 'active')
})

test('a host suspend queued behind a running resume is dropped once following stopped', async (t) => {
  const { host, stop } = follow(t)
  const store = {
    suspend: async () => {},
    resume: () => new Promise<void>((resolve) => setTimeout(resolve, 30))
  }
  registerCorestore(store as never, { label: 'slow-resume-store', createdAt: Date.now() })
  t.teardown(() => unregisterCorestore(store as never))

  host.emit('suspend')
  await settled('suspended')
  host.emit('resume')
  await settled('resuming')
  host.emit('suspend')
  await stop()

  t.is(
    getLifecycleState(),
    'active',
    'stopping waits for the running resume and drops the queued suspend'
  )
})
