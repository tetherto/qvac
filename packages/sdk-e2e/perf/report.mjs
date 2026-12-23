// Turns <dir>/records.ndjson into <dir>/verdict.json and <dir>/summary.md: per metric a ratio (above 1 = candidate
// worse), its 95% interval, a state and the layer it points at.
// Exits 1 when a process failed or on a regression that turns the run red, which needs the metric's floor in --floors.
// Usage: node perf/report.mjs [--dir perf-out] [--floors floors.json] [--accepted accepted.json] [--all]
//   [--confirm confirm.ndjson]
// --floors maps "<runtime> <metric>" to its floor; --accepted maps a baseline version to accepted ratios by
// "<runtime> <metric>", measured from instead of 1 until that baseline is replaced; --all also uses rounds flagged
// noisy (for a busy workstation); --confirm names the records of a second A/B in <dir>, and a regression then turns the
// run red only if that A/B finds it too.
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { bytes, bytesDelta, pct, values as shown } from './format.mjs'
import { compare, median, state } from './stats.mjs'

const { values: args } = parseArgs({
  options: {
    dir: { type: 'string', default: 'perf-out' },
    floors: { type: 'string' },
    accepted: { type: 'string' },
    all: { type: 'boolean', default: false },
    confirm: { type: 'string' }
  }
})
const dir = resolve(args.dir)
const read = (p) => JSON.parse(readFileSync(p, 'utf8'))
const floors = args.floors ? read(args.floors) : {}
const setup = read(join(dir, 'setup.json'))
const accepted = (args.accepted ? read(args.accepted) : {})[setup.baseline.version] ?? {}
// A floor above this means the metric is too noisy to turn the run red.
const REPORT_ONLY_FLOOR = 0.15
// The floor of a metric --floors does not list.
const FLOOR = 0.05
const MIN_PAIRS = 5
const used = args.all ? 'rounds' : 'clean rounds'

// No value: a workload not run, an empty sample list (one token has no inter-token gap) or a non-finite number.
const absent = (v) => v == null || (Array.isArray(v) ? !v.length : !Number.isFinite(v))
const p90 = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(0.9 * (xs.length - 1))]
const metrics = [
  { name: 'cold start ms', get: (r) => r.coldMs },
  { name: 'heartbeat p50 ms', get: (r) => r.heartbeatMs },
  { name: 'heartbeat p90 ms', get: (r) => p90(r.heartbeatMs) },
  { name: 'embed p50 ms', get: (r) => r.embedMs },
  { name: 'embed p90 ms', get: (r) => r.embedMs && p90(r.embedMs) },
  { name: 'null engine us/token', get: (r) => r.nullUsPerToken },
  ...['llama', 'qwen'].flatMap((m) => [
    { name: `${m} load ms`, get: (r) => r[m]?.loadMs },
    { name: `${m} TTFT ms`, get: (r) => r[m]?.ttftMs },
    { name: `${m} inter-token p50 ms`, get: (r) => r[m]?.itlMs },
    { name: `${m} inter-token p90 ms`, get: (r) => r[m] && p90(r[m].itlMs) },
    {
      name: `${m} tokens/s`,
      get: (r) => r[m] && (r[m].tokens * 1000) / r[m].totalMs,
      higherIsBetter: true
    },
    { name: `${m} addon TTFT ms`, get: (r) => r[m]?.stats?.timeToFirstToken, addon: m },
    {
      name: `${m} addon tokens/s`,
      get: (r) => r[m]?.stats?.tokensPerSecond,
      higherIsBetter: true,
      addon: m
    }
  ]),
  { name: 'peak RSS MB', get: (r, rec) => rec.peakRssMb }
]

const readRecords = (file) =>
  readFileSync(join(dir, file), 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
function measure(records) {
  const runtimes = {}
  for (const runtime of [...new Set(records.map((r) => r.runtime))]) {
    const rounds = records.filter(
      (r) => r.runtime === runtime && r.round > 0 && (r.clean || args.all)
    )
    const pairs = [...new Set(rounds.map((r) => r.round))]
      .map((round) =>
        ['baseline', 'candidate'].map((arm) =>
          rounds.find((r) => r.round === round && r.arm === arm)
        )
      )
      .filter(([a, b]) => a?.result && b?.result)
    if (pairs.length < MIN_PAIRS) {
      runtimes[runtime] = {
        pairs: pairs.length,
        inconclusive: `only ${pairs.length} ${used}, need ${MIN_PAIRS}`
      }
      continue
    }
    // Different token counts make a completion different work: its tokens/s is skipped, and the per-token metrics still
    // compare.
    const workChanged = ['llama', 'qwen'].filter((m) =>
      pairs.some(
        ([a, b]) => a.result[m] && b.result[m] && a.result[m].tokens !== b.result[m].tokens
      )
    )
    const rows = []
    for (const m of metrics) {
      const values = pairs.map(([a, b]) => [m.get(a.result, a), m.get(b.result, b)])
      // A workload only one version runs is skipped; one neither runs (cold start in Bare) is left out.
      if (values.some(([a, b]) => absent(a) !== absent(b)))
        rows.push({ name: m.name, state: 'skipped' })
      if (values.some(([a, b]) => absent(a) || absent(b))) continue
      if (m.name.endsWith(' tokens/s') && !m.addon && workChanged.includes(m.name.split(' ')[0])) {
        rows.push({ name: m.name, state: 'skipped' })
        continue
      }
      const key = `${runtime} ${m.name}`
      const floor = floors[key] ?? FLOOR
      const ci = compare(values, m.higherIsBetter)
      // A zero baseline gives no finite ratio.
      if (![ci.lo, ci.hi].every(Number.isFinite)) {
        rows.push({ name: m.name, state: 'skipped' })
        continue
      }
      const from = accepted[key] ?? 1
      const s = state({ lo: ci.lo / from, hi: ci.hi / from }, floor)
      rows.push({
        name: m.name,
        addon: m.addon,
        ...ci,
        floor,
        ...(from !== 1 && { accepted: from }),
        state: s,
        red: s === 'regression' && key in floors && floor <= REPORT_ONLY_FLOOR
      })
    }
    // A mark the sampler missed is null; a slope needs the first and the last.
    const slope = (rec) =>
      rec.marksMb.length > 1 && rec.marksMb[0] != null && rec.marksMb.at(-1) != null
        ? (rec.marksMb.at(-1) - rec.marksMb[0]) / (rec.marksMb.length - 1)
        : null
    const slopes = (arm) => pairs.map((pair) => slope(pair[arm])).filter((x) => x != null)
    const memorySlopeMbPerCycle = {
      baseline: slopes(0).length ? median(slopes(0)) : null,
      candidate: slopes(1).length ? median(slopes(1)) : null
    }
    runtimes[runtime] = { pairs: pairs.length, metrics: rows, workChanged, memorySlopeMbPerCycle }
  }
  return runtimes
}
const records = readRecords('records.ndjson')
const runtimes = measure(records)
// A regression stays red only when the second A/B, in fresh processes, finds it again.
const confirm = args.confirm ? readRecords(args.confirm) : null
if (confirm) {
  const again = measure(confirm)
  for (const [runtime, r] of Object.entries(runtimes))
    for (const row of r.metrics ?? [])
      if (row.red) {
        row.confirmed =
          again[runtime]?.metrics?.find((x) => x.name === row.name)?.state === 'regression'
        row.red = row.confirmed
        // Too few clean pairs the second time is not the same as measuring the metric and not finding it again.
        if (again[runtime]?.inconclusive) r.confirmInconclusive = again[runtime].inconclusive
      }
}

// Layers, named only from states that settle them: Python regressing where Node holds (no change or
// improvement) is the Python client; Node regressing where Bare holds is the SDK's own cost; Bare regressing where
// the addon's own stats hold is the inference engine; addon stats regressing is the addon. An inconclusive comparison
// leaves the layer unclear.
const stateOf = (runtime, name) => runtimes[runtime]?.metrics?.find((x) => x.name === name)?.state
const holds = (s) => s === 'no change' || s === 'improvement'
const layer = (s, cause, shared, other) =>
  !s || s === 'skipped'
    ? `no ${other} data`
    : s === 'regression'
      ? shared
      : holds(s)
        ? cause
        : `unclear (${other} inconclusive)`
for (const [runtime, r] of Object.entries(runtimes)) {
  for (const row of r.metrics ?? []) {
    if (row.state !== 'regression') continue
    const model = row.name.split(' ')[0]
    const addon = ['addon TTFT ms', 'addon tokens/s'].map((name) =>
      stateOf(runtime, `${model} ${name}`)
    )
    if (row.addon) row.layer = 'addon'
    else if (runtime === 'python')
      row.layer = layer(stateOf('node', row.name), 'Python client', 'shared with Node', 'Node')
    else if (runtime === 'node')
      row.layer = layer(stateOf('bare', row.name), 'SDK overhead', 'shared with Bare', 'Bare')
    // Only the LLMs have addon stats; heartbeat, embeddings and the null engine end in the engine.
    else if (!['llama', 'qwen'].includes(model)) row.layer = 'inference engine'
    else if (addon.includes('regression')) row.layer = 'addon'
    else row.layer = addon.every(holds) ? 'inference engine' : 'unclear (addon stats inconclusive)'
  }
}

const lock = (arm) =>
  Object.fromEntries(
    Object.entries(read(join(dir, arm, 'package-lock.json')).packages).map(([k, v]) => [
      k.replace(/^.*node_modules\//, ''),
      v.version
    ])
  )
const [lockA, lockB] = [lock('baseline'), lock('candidate')]
const changedPackages = Object.keys({ ...lockA, ...lockB })
  .filter((k) => k && lockA[k] !== lockB[k])
  .map((k) => `${k} ${lockA[k] ?? '-'} -> ${lockB[k] ?? '-'}`)
const configs = (arm) => records.find((r) => r.arm === arm && r.result)?.result
// A model only one arm runs is skipped, not changed.
const changedDefaults = ['llama', 'qwen'].filter(
  (m) =>
    configs('baseline')?.[m] &&
    configs('candidate')?.[m] &&
    JSON.stringify(configs('baseline')[m].config) !== JSON.stringify(configs('candidate')[m].config)
)
const size = Object.fromEntries(
  Object.keys(setup.baseline.size)
    .filter((k) => k in setup.candidate.size)
    .map((k) => [
      k,
      {
        baseline: setup.baseline.size[k],
        candidate: setup.candidate.size[k],
        delta: setup.candidate.size[k] - setup.baseline.size[k]
      }
    ])
)
// A failed process leaves its round unmeasured, so the run cannot claim no regression.
const failed = [...records, ...(confirm ?? [])].filter((r) => r.code !== 0).length
const failedIn = [
  ...(records.some((r) => r.code !== 0) ? ['records.ndjson'] : []),
  ...(confirm?.some((r) => r.code !== 0) ? [args.confirm] : [])
]
const red = Object.keys(runtimes).filter((k) => runtimes[k].metrics?.some((x) => x.red))
const unconfirmed = Object.values(runtimes).some((r) =>
  r.metrics?.some((x) => x.confirmed === false)
)
const verdict = {
  baseline: setup.baseline.version,
  candidate: setup.candidate.version,
  regression: red.length > 0,
  failed,
  inconclusive: Object.keys(runtimes)
    .filter((k) => runtimes[k].inconclusive)
    .concat(
      Object.keys(runtimes)
        .filter((k) => runtimes[k].confirmInconclusive)
        .map((k) => `${k} (second A/B)`)
    ),
  // The runtimes a second A/B measures again (--confirm) before a regression turns the run red; none once a process
  // failed, since that alone fails the run.
  flagged: confirm || failed ? [] : red,
  runtimes,
  changedDefaults,
  changedPackages,
  size
}
writeFileSync(join(dir, 'verdict.json'), JSON.stringify(verdict, null, 2))

const reportOnly = Object.values(runtimes).some((r) =>
  r.metrics?.some((x) => x.state === 'regression' && !x.red)
)
const outcome = verdict.regression
  ? 'regression'
  : verdict.failed
    ? `${verdict.failed} failed processes (stderr in ${failedIn.join(' and ')})`
    : unconfirmed
      ? verdict.inconclusive.some((k) => k.endsWith('(second A/B)'))
        ? `regression not confirmed: the second A/B was inconclusive for ${Object.keys(runtimes)
            .filter((k) => runtimes[k].confirmInconclusive)
            .join(', ')}`
        : 'regression not confirmed by a second A/B'
      : reportOnly
        ? 'regression (report only)'
        : verdict.inconclusive.length
          ? `inconclusive for ${verdict.inconclusive.join(', ')}`
          : 'no regression'
const lines = [`## SDK perf: ${verdict.candidate} vs ${verdict.baseline}: ${outcome}`, '']
const note = (x) =>
  x.confirmed === false
    ? ' (not confirmed)'
    : x.confirmed
      ? ' (confirmed)'
      : x.state === 'regression' && !x.red
        ? ' (report only)'
        : ''
for (const [runtime, r] of Object.entries(runtimes)) {
  lines.push(`### ${runtime} (${r.pairs} ${used})`, '')
  if (r.confirmInconclusive)
    lines.push(`The second A/B was inconclusive: ${r.confirmInconclusive}.`, '')
  if (r.inconclusive) {
    lines.push(`Inconclusive: ${r.inconclusive}.`, '')
    continue
  }
  lines.push(
    '| Metric | Baseline → candidate | Change | 95% interval | Floor | State | Layer |',
    '| --- | --- | --- | --- | --- | --- | --- |'
  )
  for (const x of r.metrics) {
    if (x.state === 'skipped') {
      lines.push(`| ${x.name} | | | | | skipped | |`)
      continue
    }
    lines.push(
      `| ${x.name} | ${shown(x)} | ${pct(x.ratio)} | ${pct(x.lo)} … ${pct(x.hi)} | ${(x.floor * 100).toFixed(0)}% | ${x.state}${note(x)}${x.accepted ? ` (from accepted ${pct(x.accepted)})` : ''} | ${x.layer ?? ''} |`
    )
  }
  const s = r.memorySlopeMbPerCycle
  lines.push(
    '',
    `Memory per load/unload cycle: ${s.baseline?.toFixed(1) ?? '-'} → ${s.candidate?.toFixed(1) ?? '-'} MB.`
  )
  if (r.workChanged.length)
    lines.push(`Work changed (token counts differ): ${r.workChanged.join(', ')}.`)
  lines.push('')
}
if (Object.values(runtimes).some((r) => r.metrics))
  lines.push(
    "Change: above 0 the candidate is worse, tokens/s included. It is the median of each round's own change, so " +
      'it can differ from the two medians beside it. 95% interval: the changes these rounds are consistent with. ' +
      '_regression_ or _improvement_: all of it is past the floor; _no change_: all of it is within the floor; ' +
      '_inconclusive_: it crosses the floor, so these rounds cannot tell.',
    ''
  )
const pythonSkipped = ['baseline', 'candidate']
  .map((arm) => setup[arm].pythonSkipped)
  .filter(Boolean)
if (pythonSkipped.length)
  lines.push(`Python skipped: ${[...new Set(pythonSkipped)].join('; ')}.`, '')
lines.push('### Size', '', '| Item | Baseline | Candidate | Delta |', '| --- | --- | --- | --- |')
for (const [k, v] of Object.entries(size))
  lines.push(
    `| ${k} | ${bytes(v.baseline)} | ${bytes(v.candidate)} | ${bytesDelta(v.baseline, v.candidate)} |`
  )
if (changedDefaults.length)
  lines.push('', `Changed default model config: ${changedDefaults.join(', ')}.`)
if (changedPackages.length)
  lines.push(
    '',
    `<details><summary>${changedPackages.length} changed packages</summary>`,
    '',
    ...changedPackages.map((p) => `- ${p}`),
    '',
    '</details>'
  )
writeFileSync(join(dir, 'summary.md'), lines.join('\n') + '\n')
console.log(lines.join('\n'))
process.exitCode = verdict.regression || verdict.failed ? 1 : 0
