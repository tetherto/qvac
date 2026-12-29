import test from 'brittle'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import { AbortController } from 'bare-abort-controller'
import { spawn } from 'bare-subprocess'

import type { AddonFit, FitProbeRequest } from '@/model-fit/run/engine'
import {
  crashedMarkerPath,
  runFit,
  runningMarkerPath,
  suspectMarkerPath
} from '@/model-fit/run/run'

const REQUEST = {
  modelPath: '/models/model.gguf',
  config: { 'ctx-size': '4096', 'gpu-layers': '99' }
}

const PROBE: FitProbeRequest = { addonPackage: '@qvac/llm-llamacpp', request: REQUEST }

const FIT_RESULT: AddonFit = {
  status: 'fits',
  devices: [{ id: 'CPU', name: 'CPU', unified: true, usedBytes: 5 * 1024 ** 3 }],
  stats: {}
}

/** Above every platform's pid limit, so no process holds it. */
const GONE_PID = 2_000_000_000

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-run-fit-'))
}

function exists(file: string): boolean {
  try {
    fs.accessSync(file)
    return true
  } catch {
    return false
  }
}

function until(done: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const check = () => (done() ? resolve() : setImmediate(check))
    check()
  })
}

function probeOf(engine: string, model: string): FitProbeRequest {
  return { addonPackage: engine, request: { ...REQUEST, modelPath: `/models/${model}.gguf` } }
}

function heldFits() {
  const state = { active: 0, most: 0, started: [] as string[] }
  const release = new Map<string, () => void>()
  const callFit = async (probe: FitProbeRequest) => {
    const model = (probe.request as typeof REQUEST).modelPath
    state.active += 1
    state.most = Math.max(state.most, state.active)
    state.started.push(model)
    await new Promise<void>((resolve) => release.set(model, resolve))
    state.active -= 1
    return FIT_RESULT
  }
  const finish = async (model: string) => {
    await until(() => release.has(`/models/${model}.gguf`))
    release.get(`/models/${model}.gguf`)?.()
  }
  return { state, callFit, finish }
}

function countingFit() {
  const state = { calls: 0 }
  const callFit = async () => {
    state.calls += 1
    return FIT_RESULT
  }
  return { state, callFit }
}

test('runFit: returns the engine projection and clears its markers', async (t) => {
  const stateDir = tempDir()
  const calls: FitProbeRequest[] = []
  let markedWhileRunning = false

  const result = await runFit(PROBE, {
    stateDir,
    callFit: async (probe) => {
      calls.push(probe)
      markedWhileRunning = exists(runningMarkerPath(stateDir, PROBE))
      return FIT_RESULT
    }
  })

  t.alike(result, { status: 'completed', fit: FIT_RESULT })
  t.alike(calls, [PROBE])
  t.ok(markedWhileRunning, 'the fit runs under a marker named by this pid')
  t.absent(exists(runningMarkerPath(stateDir, PROBE)))
  t.absent(exists(crashedMarkerPath(stateDir, PROBE)))
})

test('runFit: a fit another live process is running is not a crash', async (t) => {
  const stateDir = tempDir()
  const elsewhere = runningMarkerPath(stateDir, PROBE, os.ppid())
  fs.writeFileSync(elsewhere, '')
  const { state, callFit } = countingFit()

  const result = await runFit(PROBE, { stateDir, callFit })

  t.alike(result, { status: 'completed', fit: FIT_RESULT })
  t.is(state.calls, 1)
  t.ok(exists(elsewhere), 'the live process keeps its marker')
  t.absent(exists(suspectMarkerPath(stateDir, PROBE)))
  t.absent(exists(crashedMarkerPath(stateDir, PROBE)))
})

test('runFit: the first unfinished fit is retried under a suspect marker', async (t) => {
  const stateDir = tempDir()
  const leftover = runningMarkerPath(stateDir, PROBE, GONE_PID)
  fs.writeFileSync(leftover, '')
  let suspectWhileRunning = false

  const result = await runFit(PROBE, {
    stateDir,
    callFit: async () => {
      suspectWhileRunning = exists(suspectMarkerPath(stateDir, PROBE))
      return FIT_RESULT
    }
  })

  t.alike(result, { status: 'completed', fit: FIT_RESULT })
  t.ok(suspectWhileRunning, 'the retry runs as a suspect')
  t.absent(exists(leftover))
  t.absent(exists(suspectMarkerPath(stateDir, PROBE)), 'a finished retry clears the suspicion')
  t.absent(exists(crashedMarkerPath(stateDir, PROBE)))
})

test('runFit: a second unfinished fit in a row skips the fitter', async (t) => {
  const stateDir = tempDir()
  const leftover = runningMarkerPath(stateDir, PROBE, GONE_PID)
  fs.writeFileSync(leftover, '')
  fs.writeFileSync(suspectMarkerPath(stateDir, PROBE), '')
  const { state, callFit } = countingFit()

  const result = await runFit(PROBE, { stateDir, callFit })

  t.is(state.calls, 0)
  t.is(result.status, 'unknown')
  if (result.status !== 'unknown') return
  t.is(result.reason, 'crashed')
  t.absent(exists(leftover))
  t.absent(exists(suspectMarkerPath(stateDir, PROBE)))
  t.ok(exists(crashedMarkerPath(stateDir, PROBE)))
})

test('runFit: without a retry the first unfinished fit skips the fitter', async (t) => {
  const stateDir = tempDir()
  fs.writeFileSync(runningMarkerPath(stateDir, PROBE, GONE_PID), '')
  const { state, callFit } = countingFit()

  const result = await runFit(PROBE, { stateDir, callFit, retryUnfinished: false })

  t.is(state.calls, 0)
  t.is(result.status === 'unknown' && result.reason, 'crashed')
  t.ok(exists(crashedMarkerPath(stateDir, PROBE)))
})

test('runFit: a crashed marker keeps skipping the fitter', async (t) => {
  const stateDir = tempDir()
  fs.writeFileSync(crashedMarkerPath(stateDir, PROBE), '')
  const { state, callFit } = countingFit()

  const result = await runFit(PROBE, { stateDir, callFit })

  t.is(state.calls, 0)
  t.is(result.status, 'unknown')
  if (result.status !== 'unknown') return
  t.is(result.reason, 'crashed')
  t.ok(exists(crashedMarkerPath(stateDir, PROBE)))
})

test('runFit: skipping native does not restart the crashed marker expiry', async (t) => {
  const stateDir = tempDir()
  const crashed = crashedMarkerPath(stateDir, PROBE)
  fs.writeFileSync(crashed, '')
  const sixDaysAgo = (Date.now() - 6 * 24 * 60 * 60 * 1000) / 1000
  fs.utimesSync(crashed, sixDaysAgo, sixDaysAgo)
  const before = fs.statSync(crashed).mtimeMs
  const { state, callFit } = countingFit()

  const result = await runFit(PROBE, { stateDir, callFit })

  t.is(state.calls, 0)
  t.is(result.status, 'unknown')
  if (result.status !== 'unknown') return
  t.is(result.reason, 'crashed')
  t.is(fs.statSync(crashed).mtimeMs, before, 'the marker still expires on its first schedule')
})

test('runFit: an expired crashed marker returns the request to native', async (t) => {
  const stateDir = tempDir()
  const crashed = crashedMarkerPath(stateDir, PROBE)
  fs.writeFileSync(crashed, '')
  const eightDaysAgo = (Date.now() - 8 * 24 * 60 * 60 * 1000) / 1000
  fs.utimesSync(crashed, eightDaysAgo, eightDaysAgo)
  const { state, callFit } = countingFit()

  const result = await runFit(PROBE, { stateDir, callFit })

  t.is(state.calls, 1)
  t.is(result.status, 'completed')
  t.absent(exists(crashed))
})

test('runFit: a fitter that rejects rejects the run and clears the marker', async (t) => {
  const stateDir = tempDir()

  await t.exception(
    runFit(PROBE, {
      stateDir,
      callFit: async () => {
        throw new Error('the model cannot be read')
      }
    }),
    /the model cannot be read/
  )
  t.absent(exists(runningMarkerPath(stateDir, PROBE)))
  t.absent(exists(crashedMarkerPath(stateDir, PROBE)))
})

test('runFit: fits of one request run one after another, each under the marker', async (t) => {
  const stateDir = tempDir()
  const running = runningMarkerPath(stateDir, PROBE)
  const release: Array<() => void> = []
  let markerHeld = 0

  const callFit = async () => {
    if (exists(running)) markerHeld += 1
    await new Promise<void>((resolve) => release.push(resolve))
    return FIT_RESULT
  }

  const first = runFit(PROBE, { stateDir, callFit })
  const second = runFit({ ...PROBE }, { stateDir, callFit })
  await until(() => release.length > 0)
  await new Promise<void>((resolve) => setImmediate(() => resolve()))
  t.is(release.length, 1, 'the second fit waits for the first')

  release[0]?.()
  const firstResult = await first

  await until(() => release.length > 1)
  release[1]?.()
  const secondResult = await second

  t.alike(firstResult, { status: 'completed', fit: FIT_RESULT })
  t.alike(secondResult, { status: 'completed', fit: FIT_RESULT })
  t.is(markerHeld, 2, 'both fits ran under the marker')
  t.absent(exists(running), 'the last fit removes the marker')
  t.absent(exists(crashedMarkerPath(stateDir, PROBE)), 'an in-flight fit is not a crash')
})

test('runFit: an aborted caller never reaches the fitter', async (t) => {
  const stateDir = tempDir()
  const controller = new AbortController()
  controller.abort(undefined)
  const { state, callFit } = countingFit()

  const result = await runFit(PROBE, { stateDir, signal: controller.signal, callFit })

  t.is(state.calls, 0)
  t.is(result.status, 'unknown')
  if (result.status !== 'unknown') return
  t.is(result.reason, 'cancelled')
})

test('runFit: a cancel while the markers are read never reaches the fitter, 20x', async (t) => {
  for (let run = 0; run < 20; run++) {
    const stateDir = tempDir()
    const controller = new AbortController()
    const { state, callFit } = countingFit()

    const pending = runFit(PROBE, { stateDir, signal: controller.signal, callFit })
    controller.abort(undefined)
    const result = await pending

    t.is(state.calls, 0, `run ${run}: the fitter did not start`)
    t.is(result.status === 'unknown' && result.reason, 'cancelled', `run ${run}: cancelled`)
    t.absent(exists(runningMarkerPath(stateDir, PROBE)), `run ${run}: no running marker is left`)
  }
})

test('runFit: a cancel during the fit answers at once and the fitter keeps its marker', async (t) => {
  const stateDir = tempDir()
  const controller = new AbortController()
  let release: () => void = () => {}
  const started = new Promise<void>((resolveStarted) => {
    void runFit(PROBE, {
      stateDir,
      signal: controller.signal,
      callFit: async () => {
        resolveStarted()
        await new Promise<void>((resolve) => {
          release = resolve
        })
        return FIT_RESULT
      }
    }).then((result) => {
      t.is(result.status, 'unknown')
      if (result.status === 'unknown') t.is(result.reason, 'cancelled')
      t.ok(exists(runningMarkerPath(stateDir, PROBE)), 'the fitter is still running')
      release()
    })
  })

  await started
  controller.abort(undefined)
  while (exists(runningMarkerPath(stateDir, PROBE))) {
    await new Promise<void>((resolve) => setImmediate(() => resolve()))
  }
  t.pass('the marker goes once the fitter returns')
})

test('runFit: a fitter that does not return times out and is not called again', async (t) => {
  const stateDir = tempDir()
  const probe: FitProbeRequest = {
    ...PROBE,
    request: { ...REQUEST, modelPath: '/models/hung.gguf' }
  }
  let release: () => void = () => {}
  let calls = 0
  const callFit = async () => {
    calls += 1
    await new Promise<void>((resolve) => {
      release = resolve
    })
    return FIT_RESULT
  }

  const first = await runFit(probe, { stateDir, timeoutMs: 10, callFit })
  t.is(first.status, 'unknown')
  if (first.status === 'unknown') t.is(first.reason, 'timeout')
  t.ok(exists(runningMarkerPath(stateDir, probe)), 'the marker stays while the fitter runs')

  const again = await runFit(probe, { stateDir, timeoutMs: 10, callFit })
  t.is(again.status, 'unknown')
  if (again.status === 'unknown') t.is(again.reason, 'timeout')
  t.is(calls, 1, 'the hung fitter is not called again')

  release()
  while (exists(runningMarkerPath(stateDir, probe))) {
    await new Promise<void>((resolve) => setImmediate(() => resolve()))
  }

  const after = await runFit(probe, { stateDir, callFit: async () => FIT_RESULT })
  t.alike(after, { status: 'completed', fit: FIT_RESULT }, 'fits resume once it returns')
})

const BARE = Bare.argv[0] ?? 'bare'
const EXIT_CHILD = path.resolve(os.cwd(), 'test/dist/test/fixtures/fit-exit-child.js')

function fitThenEnd(
  stateDir: string,
  probe: FitProbeRequest,
  ending: 'exit' | 'exit-hung' | 'kill'
) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(BARE, [EXIT_CHILD, stateDir, ending, JSON.stringify(probe)], {
      stdio: ['ignore', 'ignore', 'inherit']
    })
    child.on('exit', (code: number | null, signal: string | null) => {
      const expected = ending === 'kill' ? signal === 'SIGKILL' : code === 0
      if (expected) resolve()
      else reject(new Error(`the ${ending} child ended with code ${code}, signal ${signal}`))
    })
  })
}

function runningMarkers(stateDir: string): string[] {
  return (fs.readdirSync(stateDir) as string[]).filter((name) => name.endsWith('.running'))
}

test('runFit: a process that exits mid-fit leaves no running marker, so its fit is not a crash', async (t) => {
  const stateDir = tempDir()
  const probe: FitProbeRequest = {
    ...PROBE,
    request: { ...REQUEST, modelPath: '/models/exit.gguf' }
  }

  await fitThenEnd(stateDir, probe, 'exit')
  await fitThenEnd(stateDir, probe, 'exit')
  t.alike(runningMarkers(stateDir), [], 'each exit removed its own marker')

  const { state, callFit } = countingFit()
  const result = await runFit(probe, { stateDir, callFit })
  t.alike(result, { status: 'completed', fit: FIT_RESULT })
  t.is(state.calls, 1)
  t.absent(exists(suspectMarkerPath(stateDir, probe)))
  t.absent(exists(crashedMarkerPath(stateDir, probe)))
})

test('runFit: a process that exits with a hung fit keeps its marker, so the hang still counts', async (t) => {
  const stateDir = tempDir()
  const probe: FitProbeRequest = {
    ...PROBE,
    request: { ...REQUEST, modelPath: '/models/hung-exit.gguf' }
  }

  await fitThenEnd(stateDir, probe, 'exit-hung')
  t.is(runningMarkers(stateDir).length, 1, 'the exit kept the hung fit marker')
  await fitThenEnd(stateDir, probe, 'exit-hung')
  t.ok(exists(suspectMarkerPath(stateDir, probe)), 'the second hang in a row is suspect')

  const { state, callFit } = countingFit()
  const skipped = await runFit(probe, { stateDir, callFit })
  t.is(skipped.status === 'unknown' && skipped.reason, 'crashed')
  t.is(state.calls, 0)
})

test('runFit: a process killed mid-fit keeps its marker, so its fit still counts as unfinished', async (t) => {
  const stateDir = tempDir()
  const probe: FitProbeRequest = {
    ...PROBE,
    request: { ...REQUEST, modelPath: '/models/kill.gguf' }
  }

  await fitThenEnd(stateDir, probe, 'kill')
  t.is(runningMarkers(stateDir).length, 1, 'the killed process left its marker')
  await fitThenEnd(stateDir, probe, 'kill')
  t.ok(exists(suspectMarkerPath(stateDir, probe)), 'the second kill in a row is suspect')

  const { state, callFit } = countingFit()
  const skipped = await runFit(probe, { stateDir, callFit })
  t.is(skipped.status === 'unknown' && skipped.reason, 'crashed')
  t.is(state.calls, 0)
})

test('runFit: fits of one engine run one at a time, in the order they were asked', async (t) => {
  const stateDir = tempDir()
  const { state, callFit, finish } = heldFits()
  const engine = '@qvac/one-at-a-time'

  const fits = ['a', 'b', 'c'].map((model) => runFit(probeOf(engine, model), { stateDir, callFit }))
  for (const model of ['a', 'b', 'c']) await finish(model)
  const results = await Promise.all(fits)

  t.is(state.most, 1, 'never more than one fit of the engine at once')
  t.alike(state.started, ['/models/a.gguf', '/models/b.gguf', '/models/c.gguf'])
  t.ok(results.every((result) => result.status === 'completed'))
})

test('runFit: fits of different engines run side by side', async (t) => {
  const stateDir = tempDir()
  const { state, callFit, finish } = heldFits()

  const first = runFit(probeOf('@qvac/side-a', 'a'), { stateDir, callFit })
  const second = runFit(probeOf('@qvac/side-b', 'b'), { stateDir, callFit })
  await until(() => state.active === 2)
  await finish('a')
  await finish('b')

  t.is((await first).status, 'completed')
  t.is((await second).status, 'completed')
})

test('runFit: a fit that times out lets the next fit of its engine start', async (t) => {
  const stateDir = tempDir()
  const { state, callFit, finish } = heldFits()
  const engine = '@qvac/after-timeout'

  const hungFit = await runFit(probeOf(engine, 'hung'), { stateDir, timeoutMs: 10, callFit })
  t.is(hungFit.status === 'unknown' && hungFit.reason, 'timeout')

  const next = runFit(probeOf(engine, 'next'), { stateDir, callFit })
  await finish('next')
  t.is((await next).status, 'completed', 'the next fit ran while the hung one had not returned')

  await finish('hung')
  await until(() => state.active === 0)
})

test('runFit: a fit whose caller stops waiting before its turn never reaches the fitter', async (t) => {
  const stateDir = tempDir()
  const { state, callFit, finish } = heldFits()
  const engine = '@qvac/gave-up'
  const controller = new AbortController()

  const first = runFit(probeOf(engine, 'first'), { stateDir, callFit })
  const queued = runFit(probeOf(engine, 'queued'), {
    stateDir,
    signal: controller.signal,
    callFit
  })
  const behind = runFit(probeOf(engine, 'behind'), { stateDir, callFit })
  await until(() => state.active === 1)
  controller.abort(undefined)
  const queuedResult = await queued
  t.is(queuedResult.status === 'unknown' && queuedResult.reason, 'cancelled')
  await new Promise<void>((resolve) => setImmediate(() => resolve()))
  t.alike(state.started, ['/models/first.gguf'], 'the fit behind waits for the running one')

  await finish('first')
  await finish('behind')
  t.is((await first).status, 'completed')
  t.is((await behind).status, 'completed')

  t.is(state.most, 1, 'never more than one fit of the engine at once')
  t.alike(
    state.started,
    ['/models/first.gguf', '/models/behind.gguf'],
    'the cancelled fit never started'
  )
  t.absent(
    exists(runningMarkerPath(stateDir, probeOf(engine, 'queued'))),
    'the cancelled fit left no marker'
  )
})

test('runFit: a fit writes its running marker when its turn starts', async (t) => {
  const stateDir = tempDir()
  const { state, callFit, finish } = heldFits()
  const engine = '@qvac/marker-on-turn'
  const marker = (model: string) => runningMarkerPath(stateDir, probeOf(engine, model))

  const fits = ['a', 'b', 'c'].map((model) => runFit(probeOf(engine, model), { stateDir, callFit }))
  await until(() => state.active === 1)

  t.ok(exists(marker('a')), 'the running fit has its marker')
  t.absent(exists(marker('b')), 'a waiting fit has none')
  t.absent(exists(marker('c')), 'a waiting fit has none')

  for (const model of ['a', 'b', 'c']) await finish(model)
  await Promise.all(fits)
})

test('runFit: a fit skipped before its turn keeps the suspect marker', async (t) => {
  const stateDir = tempDir()
  const { callFit, finish } = heldFits()
  const engine = '@qvac/skipped-suspect'
  const probe = probeOf(engine, 'suspect')
  const suspect = suspectMarkerPath(stateDir, probe)
  fs.writeFileSync(runningMarkerPath(stateDir, probe, GONE_PID), '')
  const controller = new AbortController()

  const first = runFit(probeOf(engine, 'first'), { stateDir, callFit })
  const skipped = runFit(probe, { stateDir, signal: controller.signal, callFit })
  await until(() => exists(suspect))
  controller.abort(undefined)
  const skippedResult = await skipped
  t.is(skippedResult.status === 'unknown' && skippedResult.reason, 'cancelled')

  await finish('first')
  await first
  await new Promise<void>((resolve) => setImmediate(() => resolve()))
  t.ok(exists(suspect), 'a fit that never reached its fitter keeps the suspicion')

  const { state, callFit: countedFit } = countingFit()
  const retried = await runFit(probe, { stateDir, callFit: countedFit })
  t.alike(retried, { status: 'completed', fit: FIT_RESULT })
  t.is(state.calls, 1)
  t.absent(exists(suspect), 'a fitter that returns clears it')
})

test('runFit: a finished fit drops its marker while a duplicate still waits', async (t) => {
  const stateDir = tempDir()
  const { state, callFit, finish } = heldFits()
  const engine = '@qvac/duplicate-marker'
  const probe = probeOf(engine, 'x')

  const fits = [
    runFit(probe, { stateDir, callFit }),
    runFit(probeOf(engine, 'y'), { stateDir, callFit }),
    runFit({ ...probe }, { stateDir, callFit })
  ]
  await finish('x')
  await until(() => state.started.length === 2)
  t.absent(exists(runningMarkerPath(stateDir, probe)), 'no marker while y runs')

  await finish('y')
  await until(() => state.started.length === 3)
  await finish('x')
  await Promise.all(fits)
})

test('runFit: a retry that returns clears suspect though a duplicate is cancelled', async (t) => {
  const stateDir = tempDir()
  const { state, callFit, finish } = heldFits()
  const engine = '@qvac/retry-suspect'
  const probe = probeOf(engine, 'retry')
  const suspect = suspectMarkerPath(stateDir, probe)
  fs.writeFileSync(runningMarkerPath(stateDir, probe, GONE_PID), '')
  const controller = new AbortController()

  const retry = runFit(probe, { stateDir, callFit })
  const duplicate = runFit({ ...probe }, { stateDir, signal: controller.signal, callFit })
  await until(() => state.active === 1)
  controller.abort(undefined)
  const duplicateResult = await duplicate
  t.is(duplicateResult.status === 'unknown' && duplicateResult.reason, 'cancelled')

  await finish('retry')
  t.is((await retry).status, 'completed')
  await new Promise<void>((resolve) => setImmediate(() => resolve()))
  t.absent(exists(suspect))
})

test('runFit: a duplicate waiting when its fit times out does not call the fitter', async (t) => {
  const stateDir = tempDir()
  const { state, callFit, finish } = heldFits()
  const probe = probeOf('@qvac/hung-duplicate', 'hung')

  const first = runFit(probe, { stateDir, timeoutMs: 10, callFit })
  const duplicate = runFit({ ...probe }, { stateDir, callFit })
  const firstResult = await first
  t.is(firstResult.status === 'unknown' && firstResult.reason, 'timeout')
  const duplicateResult = await duplicate
  t.is(duplicateResult.status === 'unknown' && duplicateResult.reason, 'timeout')
  t.is(state.started.length, 1)

  await finish('hung')
  await until(() => state.active === 0)
})

test('runFit: a fit that times out while waiting does not mark its request hung', async (t) => {
  const stateDir = tempDir()
  const { callFit, finish } = heldFits()
  const engine = '@qvac/queued-timeout'
  const probe = probeOf(engine, 'queued')

  const first = runFit(probeOf(engine, 'first'), { stateDir, callFit })
  const queued = await runFit(probe, { stateDir, timeoutMs: 10, callFit })
  t.is(queued.status === 'unknown' && queued.reason, 'timeout')

  const again = runFit({ ...probe }, { stateDir, callFit })
  await finish('first')
  await finish('queued')
  t.is((await again).status, 'completed')
  await first
})
