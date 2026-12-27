'use strict'

// Exiting while a Core ML compile or load runs (macOS). createInstance() arms
// tts-cpp's Core ML exit guard on the JS thread, so a process that exits while
// the engine compiles or loads a Core ML model waits for that job instead of
// crashing inside Apple's frameworks.
//
// Each run is a child process (coreml-exit-child.js) that loads Parler with a
// fresh QVAC_COREML_CACHE_DIR, so the engine generates and compiles its DAC
// Core ML model in the background, and unloads and exits after a delay swept
// across that job. The child runs a copy of the bare runtime signed under a
// fresh identifier: Core ML keeps compiled models per program identity, so
// every run compiles cold. Every child must exit 0, in time, with no crash
// report, and at least one exit must have waited for the running job: an
// unarmed process exits at once. The last runs (two, or one in a sweep of two)
// await TTSGgml.coremlShutdownForExit() before exiting, and it must report that
// no Core ML job is left. Only the other runs exit on the guard, so only they
// count as exits that waited.
//
// TTS_COREML_EXIT_RUNS (default 12) and TTS_COREML_EXIT_MAX_DELAY_MS (default
// 10000) size the sweep. A sweep needs both kinds of run, so a count below 2 is
// raised to 2.

const fs = require('bare-fs')
const os = require('bare-os')
const path = require('bare-path')
const process = require('bare-process')
const { spawn, spawnSync } = require('bare-subprocess')
const test = require('brittle')

const { ensureParlerModel } = require('../utils/downloadModel')

const isDarwin = os.platform() === 'darwin'
const REQUESTED_RUNS = positiveInt(process.env.TTS_COREML_EXIT_RUNS, 12)
const MIN_RUNS = 2
const RUNS = Math.max(REQUESTED_RUNS, MIN_RUNS)
const MAX_DELAY_MS = positiveInt(process.env.TTS_COREML_EXIT_MAX_DELAY_MS, 10000)
// At least one run always exits on the guard.
const SHUTDOWN_RUNS = Math.min(2, RUNS - 1)
const EXIT_RUNS = RUNS - SHUTDOWN_RUNS
const CHILD_TIMEOUT_MS = 180000
// An exit that took longer than this after the child said `exiting` waited
// for a Core ML job.
const WAITED_MS = 100
const CHILD = path.join(__dirname, 'coreml-exit-child.js')
const PROGRAM = 'qvac-tts-coreml-exit'
const REPORTS_DIR = path.join(os.homedir(), 'Library', 'Logs', 'DiagnosticReports')
const CACHES_DIR = path.join(os.homedir(), 'Library', 'Caches')

function positiveInt(value, fallback) {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? n : fallback
}

// A copy of the running bare executable, ad-hoc signed as `identifier`.
function freshProgram(dir, identifier) {
  const program = path.join(dir, PROGRAM)
  fs.copyFileSync(os.execPath(), program)
  fs.chmodSync(program, 0o755)
  const signed = spawnSync('/usr/bin/codesign', ['-f', '-s', '-', '-i', identifier, program])
  if (signed.status !== 0) {
    throw new Error(`codesign ${program} failed: ${String(signed.stderr)}`)
  }
  return program
}

function crashReportsSince(startMs) {
  let names = []
  try {
    names = fs.readdirSync(REPORTS_DIR)
  } catch {
    return []
  }
  return names.filter(
    (name) =>
      name.startsWith(PROGRAM) && fs.statSync(path.join(REPORTS_DIR, name)).mtimeMs >= startMs
  )
}

function runChild(program, env, args) {
  return new Promise((resolve) => {
    const child = spawn(program, [CHILD, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let exitingAt = 0
    let exitedAt = 0
    let hung = false
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk)
      if (!exitingAt && stdout.split('\n').includes('exiting')) exitingAt = Date.now()
    })
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk)
    })
    const timer = setTimeout(() => {
      hung = true
      child.kill('SIGKILL')
    }, CHILD_TIMEOUT_MS)
    child.on('exit', () => {
      exitedAt = Date.now()
      clearTimeout(timer)
    })
    child.on('close', (code, signal) => {
      resolve({
        code,
        signal,
        hung,
        stdout,
        stderr,
        exitWaitMs: exitingAt ? exitedAt - exitingAt : null
      })
    })
  })
}

test(
  'Core ML exit: a process that exits during a Parler DAC compile or load exits cleanly',
  { timeout: RUNS * (CHILD_TIMEOUT_MS + 30000), skip: !isDarwin },
  async (t) => {
    const download = await ensureParlerModel({ targetDir: path.resolve('models') })
    if (!download.success) {
      t.fail('Parler GGUF not available: stage it or allow the registry fetch')
      return
    }

    if (RUNS !== REQUESTED_RUNS) {
      t.comment(
        `TTS_COREML_EXIT_RUNS=${REQUESTED_RUNS} raised to ${RUNS}: one exit and one shutdown run`
      )
    }
    const startMs = Date.now()
    let waited = 0
    for (let i = 0; i < RUNS; i++) {
      const delayMs = Math.round((i * MAX_DELAY_MS) / (RUNS - 1))
      const mode = i >= RUNS - SHUTDOWN_RUNS ? 'shutdown' : 'exit'
      // A run copies the 50 MB runtime: remove each run's files as it ends.
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-coreml-exit-'))
      const cacheDir = path.join(dir, 'coreml-cache')
      fs.mkdirSync(cacheDir)
      const identifier = `io.tether.qvac.tts-coreml-exit.${Date.now()}.${i}`
      try {
        const program = freshProgram(dir, identifier)
        const env = { ...process.env, QVAC_COREML_CACHE_DIR: cacheDir }
        const r = await runChild(program, env, [download.path, String(delayMs), mode])
        const label = `run ${i + 1}/${RUNS} (${mode} after ${delayMs} ms)`
        // A shutdown run drains before it says `exiting`, so its exit is quick.
        if (mode === 'exit' && r.exitWaitMs !== null && r.exitWaitMs >= WAITED_MS) waited++
        t.comment(`${label}: code=${r.code} signal=${r.signal} exit took ${r.exitWaitMs} ms`)
        t.absent(r.hung, `${label}: exits within ${CHILD_TIMEOUT_MS} ms`)
        t.is(r.signal, null, `${label}: no signal`)
        t.is(r.code, 0, `${label}: exit code 0`)
        const lines = r.stdout.split('\n')
        t.ok(lines.includes('loaded'), `${label}: the model loaded`)
        t.ok(lines.includes('unloaded'), `${label}: the model unloaded`)
        if (mode === 'shutdown') {
          t.ok(lines.includes('drained true'), `${label}: no Core ML job left`)
        }
        if (r.code !== 0 || r.signal !== null) t.comment(r.stderr.slice(-4000))
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
        fs.rmSync(path.join(CACHES_DIR, identifier), { recursive: true, force: true })
      }
    }
    t.comment(
      `${waited}/${EXIT_RUNS} exits on the guard waited for a Core ML job (>= ${WAITED_MS} ms)`
    )
    // The first runs exit while the DAC job runs, so the guard holds an exit.
    t.ok(waited > 0, 'an exit waited for the running Core ML job')

    // The crash reporter writes a report a few seconds after the crash.
    await new Promise((resolve) => setTimeout(resolve, 10000))
    t.alike(crashReportsSince(startMs), [], 'no crash report')
  }
)
