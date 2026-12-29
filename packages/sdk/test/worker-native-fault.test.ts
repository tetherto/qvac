import test from 'brittle'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { waitForBareChildren } from './fixtures/bare-children'

// The record of the ended run is kept per home folder. A worker of another test
// that starts in the same one could take its place before the replacement does.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-fault-'))
process.env['HOME'] = home
process.env['USERPROFILE'] = home
process.env['SNAP_USER_COMMON'] = home

// A fault in native code ends the worker process with a signal. The test sends
// the worker that signal while a stream and a session are open.
// Windows cannot send SIGSEGV to another process.
test(
  'a worker ended by SIGSEGV fails the open stream and is replaced, with its sessions',
  { skip: process.platform === 'win32' },
  async function (t) {
    t.timeout(60_000)
    delete process.env['QVAC_WORKER_PATH']

    const { getReadiness } = await import('@/client/api/readiness')
    const { getLastRuntimeExit } = await import('@/client/api/get-last-runtime-exit')
    const { loggingStream } = await import('@/client/api/logging-stream')
    const { openSession } = await import('@/client/session')
    const { close } = await import('@/client/rpc/rpc-client')
    const { resetSessionRegistry } = await import('@/client/session-registry')
    t.teardown(async () => {
      resetSessionRegistry()
      try {
        await close()
      } catch {}
    })

    const before = await getReadiness()
    const session = openSession({ name: 'native-fault' })
    await session.opened
    const open = loggingStream({ id: 'quiet-id' }).next()
    const streamError = open.then(
      () => undefined,
      (error: unknown) => error as { name?: string; exitSignal?: string; recoverable?: boolean }
    )
    // The stream is open on the worker once a later request has been answered.
    await session.heartbeat()

    for (const pid of await waitForBareChildren(process.pid)) {
      try {
        process.kill(pid, 'SIGSEGV')
      } catch {}
    }

    const failure = await streamError
    t.is(failure?.name, 'WORKER_CRASHED', 'the open stream throws the crash')
    t.is(failure?.exitSignal, 'SIGSEGV', 'and names the signal that ended the worker')
    t.is(failure?.recoverable, true, 'a new call can run')

    const after = await session.getReadiness()
    t.is(after.runtime.state, 'active', 'the session works on the new worker')
    t.not(after.runtime.runtimeId, before.runtime.runtimeId, 'which is a new runtime')
    t.is(
      (await getLastRuntimeExit())?.reason,
      'crashed',
      'the new worker reports the fault, which the host saw as a signal'
    )
  }
)
