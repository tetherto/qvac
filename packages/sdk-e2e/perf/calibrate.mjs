// Floors per pool from the A/A history, one line per A/A run: {"os", "run", "date", "lo": {"<runtime> <metric>": lower
// CI}}.
// Usage: node perf/calibrate.mjs --history history.ndjson [--run <run id>] [--add <os>=<A/A verdict.json> ...]
// --add appends those runs to the history first, once per --run and pool. Prints {"<os>": {"<runtime> <metric>": floor}}
// for each pool and metric with enough runs; a pool or metric missing from it is uncalibrated, so its regressions stay
// report only. Why a pool is missing goes to stderr as a workflow warning.
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

const START = 0.05
const STEP = 0.01
// At most this share of A/A runs, and at least one, may show a false regression on any metric.
const FALSE_ALARMS = 0.05
// About two weeks of nightly A/A.
const MIN_RUNS = 14
// Only the last eight weeks of A/A count, so floors also fall when a pool gets quieter.
const WINDOW_MS = 56 * 24 * 60 * 60 * 1000

const { values: args } = parseArgs({
  options: {
    history: { type: 'string' },
    run: { type: 'string' },
    add: { type: 'string', multiple: true, default: [] }
  }
})
const warn = (message) => console.error(`::warning::${message}`)
const read = () =>
  existsSync(args.history)
    ? readFileSync(args.history, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : []

for (const entry of args.add) {
  const [os, file] = entry.split('=')
  // A re-run of the same workflow run adds nothing twice.
  if (args.run && read().some((h) => h.os === os && h.run === args.run)) {
    warn(`${os}: run ${args.run} is already in the A/A history`)
    continue
  }
  if (!existsSync(file)) {
    warn(`${os}: no A/A verdict tonight, so the night adds nothing to calibration`)
    continue
  }
  const lo = {}
  for (const [runtime, r] of Object.entries(JSON.parse(readFileSync(file, 'utf8')).runtimes))
    for (const m of r.metrics ?? []) if (m.lo != null) lo[`${runtime} ${m.name}`] = m.lo
  // A night with no clean pairs measured nothing; counting it as a quiet run would lower the floors.
  if (!Object.keys(lo).length) {
    warn(`${os}: the A/A had too few clean pairs, so the night adds nothing to calibration`)
    continue
  }
  appendFileSync(
    args.history,
    JSON.stringify({ os, ...(args.run && { run: args.run }), date: new Date().toISOString(), lo }) +
      '\n'
  )
}

// One line per run and pool, the first, for histories written before re-runs were deduplicated.
const seenRuns = new Set()
const history = read().filter((h) => {
  if (!h.run) return true
  const id = `${h.os} ${h.run}`
  return !seenRuns.has(id) && seenRuns.add(id)
})
// The smallest floor, in whole points from 5%, that a lower bound does not exceed.
const floorFor = (lo) =>
  Math.max(START, Math.round(Math.ceil((lo - 1) / STEP - 1e-9) * STEP * 100) / 100)
const floorsOf = (runs) => {
  const f = {}
  for (const run of runs)
    for (const [key, lo] of Object.entries(run.lo)) f[key] = Math.max(f[key] ?? START, floorFor(lo))
  return f
}
const since = Date.now() - WINDOW_MS
const floors = {}
for (const os of new Set(history.map((h) => h.os))) {
  let runs = history.filter((h) => h.os === os && Date.parse(h.date) >= since)
  if (runs.length < MIN_RUNS) {
    warn(
      `${os}: ${runs.length} of ${MIN_RUNS} A/A runs in the last eight weeks, so its regressions stay report only`
    )
    continue
  }
  // A metric seen in fewer runs, such as Python on nights PyPI lacked the release, has no floor yet.
  const seen = (key) => runs.filter((run) => key in run.lo).length
  const keys = Object.keys(floorsOf(runs)).filter((key) => seen(key) >= MIN_RUNS)
  const total = (f) => keys.reduce((sum, key) => sum + (f[key] ?? START), 0)
  // The floors that no run exceeds, after leaving out the allowed false alarms. Each step leaves out the runs that set
  // one metric's floor, all of them together so tied readings count, choosing the step that lowers the floors most
  // per run left out.
  for (let left = Math.max(1, Math.floor(FALSE_ALARMS * runs.length)); left > 0;) {
    const f = floorsOf(runs)
    const all = total(f)
    let best
    for (const key of keys) {
      if (f[key] <= START) continue
      const top = runs.filter((run) => key in run.lo && floorFor(run.lo[key]) >= f[key])
      if (top.length > left) continue
      const gain = all - total(floorsOf(runs.filter((run) => !top.includes(run))))
      if (gain >= STEP / 2 && (!best || gain / top.length > best.rate))
        best = { top, rate: gain / top.length }
    }
    if (!best) break
    runs = runs.filter((run) => !best.top.includes(run))
    left -= best.top.length
  }
  const f = floorsOf(runs)
  floors[os] = Object.fromEntries(keys.map((key) => [key, f[key] ?? START]))
}
console.log(JSON.stringify(floors))
