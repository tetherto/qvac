'use strict'

const fs = require('bare-fs')
const path = require('bare-path')
const { setLogger, releaseLogger } = require(
  path.join(path.dirname(Bare.argv[2]), 'addonLogging.js')
)
const Llm = require(Bare.argv[2])
const backend = Bare.argv[4]
const config = {
  device: backend === 'cpu' ? 'cpu' : 'gpu',
  gpu_layers: '999',
  ctx_size: '4096',
  parallel: '1',
  threads: '4',
  threads_batch: '4',
  n_predict: '128',
  temp: '0',
  seed: '7',
  reasoning_budget: '0',
  cache_share_across_keys: 'false',
  verbosity: '2'
}
const history = [
  { role: 'system', content: 'Follow the requested output format.' },
  {
    role: 'user',
    content: `Read this background: ${'The harbour lamp is green. '.repeat(128)}\nRepeat green with a space after each word.`
  }
]
const generationParams = {
  predict: 128,
  temp: 0,
  seed: 7,
  reasoning_budget: 0,
  grammar: 'root ::= "green " root'
}
const model = new Llm({ files: { model: [Bare.argv[3]] }, config, opts: { stats: true } })
async function request() {
  const start = Date.now()
  const response = await model.run(history, { generationParams })
  let output = '',
    firstTokenMs = null,
    chunks = 0
  response.onUpdate((chunk) => {
    if (chunk && firstTokenMs === null) firstTokenMs = Date.now() - start
    output += chunk
    chunks++
  })
  await response.await()
  const wallMs = Date.now() - start
  const stats = response.stats
  if (!/^(green )+g?r?e?e?n? ?$/.test(output) || stats.generatedTokens !== 128) {
    throw new Error('Controlled generation workload changed: ' + JSON.stringify({ output, stats }))
  }
  if (stats.promptTokens <= 0 || stats.TPS <= 0 || stats.ppTPS <= 0) {
    throw new Error('Missing cold-prefill work or timing: ' + JSON.stringify(stats))
  }
  if (stats.backendDevice !== (backend === 'cpu' ? 'cpu' : 'gpu')) {
    throw new Error('Unexpected backend: ' + JSON.stringify(stats))
  }
  return { output, chunks, wallMs, firstTokenMs, stats }
}
async function main() {
  setLogger((_priority, message) => console.log(message))
  await model.load()
  try {
    await request() // Warm kernels and allocations; cross-request KV reuse is disabled.
    const measured = await request()
    fs.writeFileSync(
      Bare.argv[5],
      JSON.stringify({ backend, config, generationParams, measured }, null, 2)
    )
  } finally {
    await model.unload()
    releaseLogger()
  }
}
main().catch((error) => {
  console.error(error)
  Bare.exit(1)
})
