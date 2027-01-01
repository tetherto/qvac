// Runs the installed baseline and candidate alternately in fresh processes, in random order, and writes a record
// per process of each round's kept attempt to <dir>/records.ndjson (or --records). Round 0 warms caches and is
// discarded by the report.
// Usage: node perf/run.mjs [--dir perf-out] [--rounds 12] [--runtimes node,bare[,python]] [--retries 12]
//   [--seed-ms <ms>] [--records records.ndjson]
import { execFile, execFileSync, spawn } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { cpus } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const { values: args } = parseArgs({
  options: {
    dir: { type: 'string', default: 'perf-out' },
    rounds: { type: 'string', default: '12' },
    runtimes: { type: 'string', default: 'node,bare' },
    retries: { type: 'string', default: '12' },
    'seed-ms': { type: 'string' },
    records: { type: 'string', default: 'records.ndjson' }
  }
})
const dir = resolve(args.dir)
const out = join(dir, args.records)
rmSync(out, { force: true })
const setup = JSON.parse(readFileSync(join(dir, 'setup.json'), 'utf8'))
// Bare runs only where setup.mjs installed the Bare runtime the arm's SDK worker runs, and Python where it installed
// the client, in both arms.
const runtimes = args.runtimes
  .split(',')
  .filter((r) => r !== 'bare' || (setup.baseline.bare && setup.candidate.bare))
  .filter(
    (r) =>
      r !== 'python' ||
      ['baseline', 'candidate'].every((arm) => existsSync(join(dir, arm, 'probe.py')))
  )
// The arm's own Bare runtime binary, not npm's launcher, which would add a Node process (and a .cmd shim on Windows).
const bareBin = (arm) => createRequire(join(dir, arm, 'package.json'))('bare-runtime')()
const win = process.platform === 'win32'

const sh = (cmd, argv) => {
  try {
    return execFileSync(cmd, argv, {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 30000
    }).toString()
  } catch {
    return ''
  }
}
// The same, without blocking the event loop: a mark is read while a periodic sample is still running.
const shAsync = (cmd, argv) =>
  new Promise((done) =>
    execFile(cmd, argv, { timeout: 30000, windowsHide: true }, (e, stdout) => done(e ? '' : stdout))
  )
const cpuTotals = () =>
  cpus().reduce(
    ([busy, all], { times }) => {
      const t = times.user + times.nice + times.sys + times.idle + times.irq
      return [busy + t - times.idle, all + t]
    },
    [0, 0]
  )
const seconds = (t) => t.split(/[-:]/).reduce((acc, v) => acc * 60 + Number(v), 0)

// pid, ppid, RSS in KB, CPU time and name per process. Windows prints the CPU time in seconds, adds the start time and
// the peak working set (Win32_Process gives it in KB), and ends with PowerShell's own CPU ms, which is no neighbour's.
async function processes() {
  const table = win
    ? await shAsync('powershell', [
        '-NoProfile',
        '-Command',
        "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2} {3} {4} {5} {6}' -f $_.ProcessId, $_.ParentProcessId, [int64]($_.WorkingSetSize / 1KB), [int64](($_.KernelModeTime + $_.UserModeTime) / 1e7), [int64]$_.CreationDate.Ticks, [int64]$_.PeakWorkingSetSize, $_.Name }; 'sampler {0}' -f [int64](Get-Process -Id $PID).TotalProcessorTime.TotalMilliseconds"
      ])
    : await shAsync('ps', ['-A', '-o', 'pid=,ppid=,rss=,time=,comm='])
  const lines = table.trim().split('\n')
  const samplerCpuMs = Number(/^sampler (\d+)/m.exec(table)?.[1] ?? 0)
  const list = lines
    // A failed or timed-out query prints nothing, and a line short of fields is not a process.
    .filter((l) => !l.startsWith('sampler ') && l.trim().split(/\s+/).length >= (win ? 7 : 5))
    .map((l) => {
      const [pid, ppid, rss, time, ...comm] = l.trim().split(/\s+/)
      const start = win ? +comm.shift() : 0
      const peakKb = win ? +comm.shift() : +rss
      return {
        pid: +pid,
        ppid: +ppid,
        rssKb: +rss,
        peakKb,
        cpuS: seconds(time),
        start,
        comm: comm.join(' ')
      }
    })
  return { list, samplerCpuMs }
}

function tree(all, root) {
  const start = new Map(all.map((p) => [p.pid, p.start]))
  const ids = new Set([root])
  for (let grew = true; grew;) {
    grew = false
    // A child starts after its parent: Windows keeps a dead parent's id, which a newer process can reuse.
    for (const p of all) {
      if (!ids.has(p.pid) && ids.has(p.ppid) && p.start >= start.get(p.ppid)) grew = ids.add(p.pid)
    }
  }
  return all.filter((p) => ids.has(p.pid))
}

// Other CI jobs on this machine: Runner.Worker processes that are not our own job's ancestors.
function otherRunners(all) {
  const byPid = new Map(all.map((p) => [p.pid, p]))
  const ours = new Set()
  // Stops at a pid already seen: Windows keeps stale parent ids, so the chain can loop.
  for (let p = byPid.get(process.pid); p && !ours.has(p.pid); p = byPid.get(p.ppid)) ours.add(p.pid)
  return all.filter((p) => p.comm.includes('Runner.Worker') && !ours.has(p.pid)).length
}

// Machine-level signals read before a process starts: GPU utilisation and thermal or power throttling.
function machineBusy() {
  if (process.platform !== 'darwin') {
    // One line per GPU; no nvidia-smi, or no NVIDIA GPU, prints nothing.
    const query = (field) =>
      sh('nvidia-smi', [`--query-gpu=${field}`, '--format=csv,noheader,nounits'])
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
    // Newer drivers name the field clocks_event_reasons; one the driver lacks fails only its own query.
    const event = query('clocks_event_reasons.hw_slowdown')
    const slowdown = event.length ? event : query('clocks_throttle_reasons.hw_slowdown')
    const busy = query('utilization.gpu').map(Number).filter(Number.isFinite)
    // The busiest GPU; null when none reports, which is not the same as an idle one.
    return {
      gpuPercent: busy.length ? Math.max(...busy) : null,
      throttled: slowdown.includes('Active')
    }
  }
  const gpu = Number(
    /"Device Utilization %"=(\d+)/.exec(
      sh('ioreg', ['-r', '-d', '1', '-c', 'IOAccelerator'])
    )?.[1] ?? 0
  )
  const limit = Number(/CPU_Speed_Limit\s*=\s*(\d+)/.exec(sh('pmset', ['-g', 'therm']))?.[1] ?? 100)
  return { gpuPercent: gpu, throttled: limit < 100 }
}

// The probe with its SDK worker: a worker stuck in native code would keep the probe's pipes open.
function killTree(child) {
  try {
    if (process.platform === 'win32')
      execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' })
    else process.kill(-child.pid, 'SIGKILL')
  } catch {
    // already gone
  }
}
// A cancelled job or Ctrl-C stops the probe too: it runs in its own process group.
let current
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    if (current) killTree(current)
    process.exit(130)
  })

// A process is noisy above NEIGHBOUR_MAX of the machine busy outside its tree, and a pair when its two processes differ
// by more than NEIGHBOUR_SPREAD: steady load both arms see (a workstation's background, the kernel and security
// scanning an addon's first loads) slows both alike and cancels out in the pair, and a burst in one arm does not.
const NEIGHBOUR_MAX = 0.3
const NEIGHBOUR_SPREAD = 0.1

async function measure(arm, runtime) {
  const root = join(dir, arm)
  // The first GPU reading after the previous process still shows its load; the next one is current.
  machineBusy()
  await new Promise((resolve) => setTimeout(resolve, 250))
  const before = machineBusy()
  const [busy0, all0] = cpuTotals()
  const [cmd, script] = {
    node: () => [process.execPath, 'probe.mjs'],
    bare: () => [bareBin(arm), 'probe.mjs'],
    python: () => [join(root, 'venv', win ? 'Scripts/python.exe' : 'bin/python'), 'probe.py']
  }[runtime]()
  const seed = arm === 'candidate' && args['seed-ms'] ? [args['seed-ms']] : []
  const child = spawn(cmd, [script, ...seed], {
    cwd: root,
    env: {
      ...process.env,
      // Each arm runs its own worker, never a developer's override.
      QVAC_WORKER_PATH: undefined,
      // The Python client runs the worker Node runs, the arm's three-plugin bundle, on the arm's @qvac/sdk, and sends
      // it its own config, not qvac.config.json.
      QVAC_SDK_DIR: join(root, 'node_modules', '@qvac', 'sdk'),
      ...(runtime === 'python' && { QVAC_WORKER_PATH: join(root, 'qvac', 'worker.entry.mjs') }),
      QVAC_CACHE_DIR: JSON.parse(readFileSync(join(root, 'qvac.config.json'), 'utf8'))
        .cacheDirectory,
      HOME: join(root, 'home'),
      USERPROFILE: join(root, 'home'),
      QVAC_CONFIG_PATH: join(root, 'qvac.config.json')
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    // Its own process group on POSIX, so a kill reaches the SDK worker too.
    detached: process.platform !== 'win32'
  })
  current = child
  let stderr = ''
  // A hung process (a stalled load, a worker that never answers) is killed with its workers and kept as failed; if its
  // pipes still stay open, it is recorded 30 s later anyway.
  let forced
  const killer = setTimeout(() => {
    killTree(child)
    forced = setTimeout(() => child.emit('close', null), 30000)
  }, 15 * 60000)
  // A process that fails to start (a missing runtime) is recorded as failed, not thrown.
  child.on('error', (e) => {
    stderr += String(e)
    child.emit('close', -1)
  })
  child.stderr.on('data', (chunk) => (stderr = (stderr + chunk).slice(-2000)))
  let peakKb = 0
  let treeCpuS = 0
  let runners = 0
  let samplerCpuMs = 0
  const marksMb = []
  const sample = async () => {
    const { list: all, samplerCpuMs: cpuMs } = await processes()
    samplerCpuMs += cpuMs
    // A query that read nothing is no sample; a mark keeps its slot as null.
    if (!all.length) return null
    const ours = tree(all, child.pid)
    const rssKb = ours.reduce((s, p) => s + p.rssKb, 0)
    // Windows also has each process's own peak, which a sample a second apart would miss; summed, it can read a little
    // above the tree's real peak.
    peakKb = Math.max(
      peakKb,
      rssKb,
      ours.reduce((s, p) => s + p.peakKb, 0)
    )
    treeCpuS = Math.max(
      treeCpuS,
      ours.reduce((s, p) => s + p.cpuS, 0)
    )
    runners = Math.max(runners, otherRunners(all))
    return rssKb / 1024
  }
  // Samples in flight, awaited before the record is written.
  const pending = new Set()
  const track = (p) => {
    const q = p.finally(() => pending.delete(q))
    pending.add(q)
    return q
  }
  // Each Windows sample starts PowerShell, so it samples less often; the next sample waits for the last one. A mark
  // starts its own sample at once, alongside a periodic one still running.
  let timer
  let stopped = false
  const tick = async () => {
    await track(sample())
    if (!stopped) timer = setTimeout(tick, win ? 1000 : 200)
  }
  timer = setTimeout(tick, 0)
  let result
  let buffered = ''
  child.stdout.on('data', (chunk) => {
    buffered += chunk
    for (let i; (i = buffered.indexOf('\n')) >= 0; buffered = buffered.slice(i + 1)) {
      const line = buffered.slice(0, i)
      // Only the probe's own lines: a library may print other text that starts with a brace.
      if (!/^\{"(mark|result)"/.test(line)) continue
      const msg = JSON.parse(line)
      if ('mark' in msg) {
        const slot = marksMb.push(null) - 1
        track(sample()).then((mb) => (marksMb[slot] = mb))
      }
      if (msg.result) result = msg.result
    }
  })
  return new Promise((done) =>
    // 'close', not 'exit': stdout may still hold the result line when the process exits.
    child.once('close', async (code) => {
      stopped = true
      clearTimeout(timer)
      clearTimeout(killer)
      clearTimeout(forced)
      await Promise.all(pending)
      const [busy1, all1] = cpuTotals()
      // Machine CPU busy outside our process tree while it ran, as a fraction of all cores, less the CPU PowerShell
      // reports for its own sampling on Windows. ps on POSIX and the WMI service PowerShell queries stay in, which only
      // errs towards noisy.
      const neighbourCpu = Math.max(
        0,
        (busy1 - busy0 - treeCpuS * 1000 - samplerCpuMs) / (all1 - all0)
      )
      const noise = { ...before, neighbourCpu, otherRunners: runners }
      const clean =
        code === 0 &&
        !!result &&
        neighbourCpu < NEIGHBOUR_MAX &&
        runners === 0 &&
        !noise.throttled &&
        !(noise.gpuPercent > 20)
      done({
        arm,
        runtime,
        code,
        clean,
        noise,
        peakRssMb: peakKb / 1024,
        marksMb,
        result,
        ...(code !== 0 && { stderr })
      })
    })
  )
}

const rounds = Number(args.rounds)
// One retry budget per run, none for round 0: a busy machine gives noisy rounds, not a job timeout.
let retries = Number(args.retries)
for (let round = 0; round <= rounds; round++) {
  for (const runtime of runtimes) {
    for (let attempt = 0; ; attempt++) {
      const arms = Math.random() < 0.5 ? ['baseline', 'candidate'] : ['candidate', 'baseline']
      const records = []
      for (const arm of arms) records.push(await measure(arm, runtime))
      const [a, b] = records.map((r) => r.noise.neighbourCpu)
      const clean = records.every((r) => r.clean) && Math.abs(a - b) < NEIGHBOUR_SPREAD
      // A failed process is kept, not retried: report.mjs fails the run on it.
      const failed = records.some((r) => r.code !== 0)
      if (clean || failed || round === 0 || retries-- <= 0) {
        for (const r of records)
          appendFileSync(out, JSON.stringify({ round, attempt, ...r, clean }) + '\n')
        console.log(
          `round ${round} ${runtime}: ${clean ? 'clean' : 'noisy'} after ${attempt + 1} attempt(s)`
        )
        break
      }
    }
  }
}
