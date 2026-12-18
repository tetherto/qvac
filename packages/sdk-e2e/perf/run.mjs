// Runs the installed baseline and candidate alternately in fresh processes, in random order, and writes a record
// per process of each round's kept attempt to <dir>/records.ndjson. Round 0 warms caches and is discarded by the
// report.
// Usage: node perf/run.mjs [--dir perf-out] [--rounds 12] [--runtimes node,bare] [--retries 12] [--seed-ms <ms>]
import { execFileSync, spawn } from 'node:child_process'
import { appendFileSync, readFileSync, rmSync } from 'node:fs'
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
    'seed-ms': { type: 'string' }
  }
})
const dir = resolve(args.dir)
const out = join(dir, 'records.ndjson')
rmSync(out, { force: true })
const setup = JSON.parse(readFileSync(join(dir, 'setup.json'), 'utf8'))
// Bare runs only where setup.mjs installed the Bare runtime the arm's SDK worker runs, in both arms.
const runtimes = args.runtimes
  .split(',')
  .filter((r) => r !== 'bare' || (setup.baseline.bare && setup.candidate.bare))
// The arm's own Bare runtime binary, not npm's launcher, which would add a Node process.
const bareBin = (arm) => createRequire(join(dir, arm, 'package.json'))('bare-runtime')()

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
const cpuTotals = () =>
  cpus().reduce(
    ([busy, all], { times }) => {
      const t = times.user + times.nice + times.sys + times.idle + times.irq
      return [busy + t - times.idle, all + t]
    },
    [0, 0]
  )
const seconds = (t) => t.split(/[-:]/).reduce((acc, v) => acc * 60 + Number(v), 0)

function processes() {
  return (
    sh('ps', ['-A', '-o', 'pid=,ppid=,rss=,time=,comm='])
      .trim()
      .split('\n')
      // A failed or timed-out query prints nothing, and a line short of fields is not a process.
      .filter((l) => l.trim().split(/\s+/).length >= 5)
      .map((l) => {
        const [pid, ppid, rss, time, ...comm] = l.trim().split(/\s+/)
        return { pid: +pid, ppid: +ppid, rssKb: +rss, cpuS: seconds(time), comm: comm.join(' ') }
      })
  )
}

function tree(all, root) {
  const ids = new Set([root])
  for (let grew = true; grew;) {
    grew = false
    for (const p of all) if (!ids.has(p.pid) && ids.has(p.ppid)) grew = ids.add(p.pid)
  }
  return all.filter((p) => ids.has(p.pid))
}

// Other CI jobs on this machine: Runner.Worker processes that are not our own job's ancestors.
function otherRunners(all) {
  const byPid = new Map(all.map((p) => [p.pid, p]))
  const ours = new Set()
  for (let p = byPid.get(process.pid); p && !ours.has(p.pid); p = byPid.get(p.ppid)) ours.add(p.pid)
  return all.filter((p) => p.comm.includes('Runner.Worker') && !ours.has(p.pid)).length
}

// Machine-level signals read before a process starts: GPU utilisation and thermal or power throttling.
function machineBusy() {
  if (process.platform !== 'darwin') return {}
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
  const seed = arm === 'candidate' && args['seed-ms'] ? [args['seed-ms']] : []
  const cmd = runtime === 'bare' ? bareBin(arm) : process.execPath
  const child = spawn(cmd, ['probe.mjs', ...seed], {
    cwd: root,
    env: {
      ...process.env,
      // Each arm runs its own worker, never a developer's override.
      QVAC_WORKER_PATH: undefined,
      HOME: join(root, 'home'),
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
  const marksMb = []
  const sample = () => {
    const all = processes()
    // A query that read nothing is no sample; a mark keeps its slot as null.
    if (!all.length) return null
    const ours = tree(all, child.pid)
    const rssKb = ours.reduce((s, p) => s + p.rssKb, 0)
    peakKb = Math.max(peakKb, rssKb)
    treeCpuS = Math.max(
      treeCpuS,
      ours.reduce((s, p) => s + p.cpuS, 0)
    )
    runners = Math.max(runners, otherRunners(all))
    return rssKb / 1024
  }
  const timer = setInterval(sample, 200)
  let result
  let buffered = ''
  child.stdout.on('data', (chunk) => {
    buffered += chunk
    for (let i; (i = buffered.indexOf('\n')) >= 0; buffered = buffered.slice(i + 1)) {
      const line = buffered.slice(0, i)
      // Only the probe's own lines: a library may print other text that starts with a brace.
      if (!/^\{"(mark|result)"/.test(line)) continue
      const msg = JSON.parse(line)
      if ('mark' in msg) marksMb.push(sample())
      if (msg.result) result = msg.result
    }
  })
  return new Promise((done) =>
    // 'close', not 'exit': stdout may still hold the result line when the process exits.
    child.once('close', (code) => {
      clearInterval(timer)
      clearTimeout(killer)
      clearTimeout(forced)
      const [busy1, all1] = cpuTotals()
      // Machine CPU busy outside our process tree while it ran, as a fraction of all cores.
      const neighbourCpu = Math.max(0, (busy1 - busy0 - treeCpuS * 1000) / (all1 - all0))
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
