// Compares the mobile candidate with the release measured on the same device model and OS: per metric the ratio of
// medians (above 1 = candidate worse) and its 95% interval over rounds. Report only: it never fails the run, and gives no
// regression or improvement state until a mobile A/A calibrates a floor, since the two sessions often run on different
// units of the model. A device model or OS change marks the stored release measurement for re-measuring.
// Usage: node perf/mobile/report.mjs [--dir perf-out/mobile]; reads <arm>-<platform>.json, writes verdict.json and
// summary.md.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { bytes, bytesDelta, pct, values } from '../format.mjs'
import { compareSamples, median } from '../stats.mjs'

const { values: args } = parseArgs({
  options: { dir: { type: 'string', default: 'perf-out/mobile' } }
})
const dir = resolve(args.dir)
const MIN_ROUNDS = 5

const p90 = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(0.9 * (xs.length - 1))]
const metrics = [
  { name: 'heartbeat p50 ms', get: (r) => r.heartbeatMs },
  { name: 'heartbeat p90 ms', get: (r) => p90(r.heartbeatMs) },
  { name: 'embed p50 ms', get: (r) => r.embedMs },
  { name: 'embed p90 ms', get: (r) => r.embedMs && p90(r.embedMs) },
  { name: 'llama load ms', get: (r) => r.llama?.loadMs },
  { name: 'llama TTFT ms', get: (r) => r.llama?.ttftMs },
  { name: 'llama inter-token p50 ms', get: (r) => r.llama?.itlMs },
  { name: 'llama inter-token p90 ms', get: (r) => r.llama && p90(r.llama.itlMs) },
  {
    name: 'llama tokens/s',
    get: (r) => r.llama && (r.llama.tokens * 1000) / r.llama.totalMs,
    higherIsBetter: true
  },
  { name: 'llama addon TTFT ms', get: (r) => r.llama?.stats?.timeToFirstToken },
  {
    name: 'llama addon tokens/s',
    get: (r) => r.llama?.stats?.tokensPerSecond,
    higherIsBetter: true
  },
  { name: 'peak memory MB', get: (r) => r.peakMemoryMb }
]

const read = (arm, platform) => {
  const file = join(dir, `${arm}-${platform}.json`)
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined
}
const verdict = {}
const lines = []
for (const platform of ['android', 'ios']) {
  const [a, b] = [read('baseline', platform), read('candidate', platform)]
  if (!a && !b) continue
  lines.push(`## SDK perf, ${platform}: ${b?.version ?? '?'} vs ${a?.version ?? '?'}`, '')
  const v = (verdict[platform] = { baseline: a?.version, candidate: b?.version })
  // Round 0 is a warm-up.
  const rounds = (m) => m?.rounds.filter((r) => r.round > 0) ?? []
  if (!a || !b) v.notCompared = `no ${a ? 'candidate' : 'baseline'} measurement`
  else if (a.device?.model !== b.device?.model || a.device?.os !== b.device?.os) {
    v.notCompared = `baseline ran on ${a.device?.model} (${a.device?.os}), candidate on ${b.device?.model} (${b.device?.os})`
    // The next scheduled run measures the release again on the pool's current device.
    v.remeasure = true
  } else if (Math.min(rounds(a).length, rounds(b).length) < MIN_ROUNDS)
    v.notCompared = `only ${Math.min(rounds(a).length, rounds(b).length)} rounds, need ${MIN_ROUNDS}`
  if (v.notCompared) {
    lines.push(`Not compared: ${v.notCompared}.`, '')
    continue
  }
  v.device = `${b.device.model} (${b.device.os})`
  // Android's PSS and its USS fallback measure different memory.
  if (a.memoryMetric !== b.memoryMetric)
    v.memoryNotCompared = `baseline measured ${a.memoryMetric ?? 'none'}, candidate ${b.memoryMetric ?? 'none'}`
  v.metrics = []
  for (const m of metrics) {
    if (m.name === 'peak memory MB' && v.memoryNotCompared) continue
    const [xa, xb] = [rounds(a).map(m.get), rounds(b).map(m.get)]
    // A workload one session did not run, or a completion of one token, has no value.
    if ([...xa, ...xb].some((x) => x == null || (Array.isArray(x) && !x.length))) continue
    v.metrics.push({ name: m.name, ...compareSamples(xa, xb, m.higherIsBetter) })
  }
  v.workChanged =
    median(rounds(a).map((r) => r.llama.tokens)) !== median(rounds(b).map((r) => r.llama.tokens))
  v.changedDefaults =
    JSON.stringify(a.rounds[0]?.llama?.config) !== JSON.stringify(b.rounds[0]?.llama?.config)
  lines.push(
    `${v.device}, ${rounds(a).length} and ${rounds(b).length} rounds. Report only: no state until a mobile ` +
      'A/A calibrates a floor. Change: above 0 the candidate is worse, tokens/s included.',
    '',
    '| Metric | Baseline → candidate | Change | 95% interval |',
    '| --- | --- | --- | --- |',
    ...v.metrics.map(
      (x) => `| ${x.name} | ${values(x)} | ${pct(x.ratio)} | ${pct(x.lo)} … ${pct(x.hi)} |`
    ),
    '',
    `Cold start (one per app session): ${a.coldMs?.toFixed(0)} → ${b.coldMs?.toFixed(0)} ms. ` +
      `App size: ${bytes(a.appBytes)} → ${bytes(b.appBytes)}, ${bytesDelta(a.appBytes, b.appBytes)}.`
  )
  if (v.memoryNotCompared) lines.push(`Peak memory not compared: ${v.memoryNotCompared}.`)
  if (v.workChanged) lines.push('Work changed (token counts differ): llama.')
  if (v.changedDefaults) lines.push('Changed default model config: llama.')
  lines.push('')
}
mkdirSync(dir, { recursive: true })
writeFileSync(join(dir, 'verdict.json'), JSON.stringify(verdict, null, 2))
writeFileSync(join(dir, 'summary.md'), lines.join('\n') + '\n')
console.log(lines.join('\n'))
