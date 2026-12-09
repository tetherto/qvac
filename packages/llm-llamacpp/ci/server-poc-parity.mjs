// Compare two installed package sets. No publishing occurs.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const [baseline, candidate, model, destination, backends = 'cpu,cuda,vulkan', pairsText = '5'] =
  process.argv.slice(2)
if (!baseline || !candidate || !model || !destination) {
  throw new Error(
    'Usage: node ci/server-poc-parity.mjs BASELINE_INDEX CANDIDATE_INDEX MODEL_GGUF OUTPUT_DIR [cpu,cuda,vulkan] [pairs]'
  )
}
const pairs = Number(pairsText)
if (!Number.isInteger(pairs) || pairs < 3) throw new Error('Use at least three measured pairs')
const selectedBackends = backends.split(',')
if (selectedBackends.some((backend) => !['cpu', 'cuda', 'vulkan'].includes(backend)))
  throw new Error('Unknown backend')
for (const file of [baseline, candidate, model]) {
  if (!path.isAbsolute(file) || !fs.existsSync(file))
    throw new Error('Expected existing absolute path: ' + file)
}
const versions = Object.fromEntries(
  [
    ['baseline', baseline],
    ['candidate', candidate]
  ].map(([name, index]) => {
    const llm = JSON.parse(
      fs.readFileSync(path.join(path.dirname(index), 'package.json'), 'utf8')
    ).version
    const fabric = JSON.parse(
      fs.readFileSync(path.join(path.dirname(index), '../fabric/package.json'), 'utf8')
    ).version
    return [name, { llm, fabric }]
  })
)
for (const key of ['llm', 'fabric']) {
  if (versions.baseline[key].split('-')[0] !== versions.candidate[key].split('-')[0])
    throw new Error('Comparison requires matching source versions: ' + key)
}
const output = path.resolve(destination)
if (fs.existsSync(output)) throw new Error('Refusing to overwrite a previous comparison: ' + output)
fs.mkdirSync(output, { recursive: true })
const script = fileURLToPath(new URL('../test/poc/performance.cjs', import.meta.url))
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}
const results = []
for (const backend of selectedBackends) {
  for (let pair = 0; pair < pairs; pair++) {
    for (const variant of pair % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate']) {
      const name = `${backend}-${pair}-${variant}`
      const resultFile = path.join(output, `${name}.json`)
      const env = { ...process.env, OMP_NUM_THREADS: '4' }
      for (const key of [
        'QVAC_FABRIC_BACKENDS_DIR',
        'GGML_BACKEND_PATH',
        'NODE_PATH',
        'NODE_OPTIONS',
        'NODE_TEST_CONTEXT',
        'GGML_DISABLE_CUDA',
        'GGML_DISABLE_VULKAN',
        'NO_GPU'
      ])
        delete env[key]
      if (backend !== 'cuda') env.GGML_DISABLE_CUDA = '1'
      if (backend !== 'vulkan') env.GGML_DISABLE_VULKAN = '1'
      const fd = fs.openSync(path.join(output, `${name}.log`), 'w')
      try {
        execFileSync(
          'bare',
          [script, variant === 'baseline' ? baseline : candidate, model, backend, resultFile],
          { env, stdio: ['ignore', fd, fd], timeout: 300000 }
        )
      } finally {
        fs.closeSync(fd)
      }
      const log = fs.readFileSync(path.join(output, `${name}.log`), 'utf8')
      const device = log.match(/llama_prepare_model_devices: using device ([^\n]+)/)?.[1] || null
      if (
        backend !== 'cpu' &&
        (!device || !/offloaded [1-9][0-9]*\/[0-9]+ layers to GPU/.test(log))
      ) {
        throw new Error('GPU offload was not proved by the runtime log: ' + name)
      }
      results.push({
        device,
        variant,
        pair,
        ...JSON.parse(fs.readFileSync(resultFile, 'utf8'))
      })
      console.log(`PASS ${name}`)
    }
  }
}
const comparisons = selectedBackends.map((backend) => {
  const summarize = (variant) => {
    const samples = results
      .filter((row) => row.backend === backend && row.variant === variant)
      .map((row) => row.measured)
    const wallMs = median(samples.map((row) => row.wallMs))
    return {
      wallMs,
      wallMadMs: median(samples.map((row) => Math.abs(row.wallMs - wallMs))),
      firstTokenMs: median(samples.map((row) => row.firstTokenMs)),
      nativeTtftMs: median(samples.map((row) => row.stats.TTFT)),
      generationTps: median(samples.map((row) => row.stats.TPS)),
      prefillTps: median(samples.map((row) => row.stats.ppTPS)),
      promptTokens: [...new Set(samples.map((row) => row.stats.promptTokens))],
      generatedTokens: [...new Set(samples.map((row) => row.stats.generatedTokens))]
    }
  }
  const before = summarize('baseline'),
    after = summarize('candidate')
  const wallRatio = after.wallMs / before.wallMs,
    generationRatio = after.generationTps / before.generationTps,
    prefillRatio = after.prefillTps / before.prefillTps,
    firstTokenRatio = after.firstTokenMs / before.firstTokenMs
  const equalWork =
    JSON.stringify(before.promptTokens) === JSON.stringify(after.promptTokens) &&
    JSON.stringify(before.generatedTokens) === JSON.stringify(after.generatedTokens)
  return {
    backend,
    baseline: before,
    candidate: after,
    wallRatio,
    generationRatio,
    prefillRatio,
    firstTokenRatio,
    equalWork,
    comparable:
      equalWork &&
      wallRatio <= 1.1 &&
      firstTokenRatio <= 1.1 &&
      generationRatio >= 0.9 &&
      prefillRatio >= 0.9
  }
})
const report = {
  status: comparisons.every((row) => row.comparable) ? 'passed' : 'needs-investigation',
  pairs,
  method:
    'Alternating fresh processes, one warmup and one cold-prefill measurement per process, identical model/options, KV sharing disabled. Comparable means median wall and first-token time <= 110%, and generation and prefill TPS >= 90% of baseline; MAD reports wall-time noise.',
  baseline,
  candidate,
  versions,
  host: { platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model },
  model,
  comparisons,
  results
}
fs.writeFileSync(path.join(output, 'comparison.json'), JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify(comparisons, null, 2))
if (report.status !== 'passed') process.exitCode = 1
