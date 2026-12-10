// One measured process. Node goes through @qvac/sdk (worker + RPC); Bare calls @qvac/inference in process.
// Prints {"mark":n} after each load/unload cycle for the memory sampler, then one {"result":...} line.
const bare = typeof Bare !== 'undefined'
const perf = bare ? (await import('bare-performance')).default : performance
const now = () => perf.now()
const t0 = now()
const sdk = bare ? await import('@qvac/inference') : await import('@qvac/sdk')
// run.mjs --seed-ms: a delay per streamed token, a known regression.
const seedMs = Number((bare ? Bare.argv : process.argv)[2]) || 0
if (bare) {
  const plugin = async (p) => (await import(p)).default ?? Object.values(await import(p))[0]
  sdk.registerPlugins([
    await plugin('@qvac/inference/llamacpp-completion/plugin'),
    await plugin('@qvac/inference/llamacpp-embedding/plugin'),
    await plugin('qvac-perf-null-plugin/plugin')
  ])
}
await sdk.heartbeat()
const out = bare ? {} : { coldMs: now() - t0 }
const timed = async (n, fn) => {
  const ms = []
  for (let i = 0; i < n; i++) {
    const a = now()
    await fn()
    ms.push(now() - a)
  }
  return ms
}

// Streams one completion and returns its timings; the first token's gap is TTFT, the rest are inter-token.
async function complete(modelId, predict) {
  const run = sdk.completion({
    modelId,
    history: [{ role: 'user', content: 'Write a short story about a lighthouse keeper.' }],
    stream: true,
    generationParams: { temperature: 0, seed: 1, predict }
  })
  const a = now()
  const gaps = []
  let last = a
  let stats
  for await (const e of run.events) {
    if (e.type === 'contentDelta') {
      for (const until = now() + seedMs; now() < until;);
      const t = now()
      gaps.push(t - last)
      last = t
    } else if (e.type === 'completionStats') stats = e.stats
  }
  // A completion that fails mid-stream can still end its events; its final result rejects.
  await run.final
  // The engine's own count where it reports one: the RPC may coalesce tokens into fewer deltas.
  const tokens = stats?.generatedTokens ?? gaps.length
  return { totalMs: now() - a, ttftMs: gaps[0], itlMs: gaps.slice(1), tokens, stats }
}

out.heartbeatMs = await timed(300, () => sdk.heartbeat())

// A model the version's registry lacks is skipped.
if (sdk.GTE_LARGE_FP16) {
  const embedId = await sdk.loadModel({
    modelSrc: sdk.GTE_LARGE_FP16,
    modelType: 'llamacpp-embedding'
  })
  out.embedMs = await timed(50, () => sdk.embed({ modelId: embedId, text: 'The quick brown fox.' }))
  await sdk.unloadModel({ modelId: embedId })
}

const nullId = await sdk.loadModel({ modelSrc: '', modelType: 'perf-null' })
const NULL_TOKENS = 2000
const nullRun = await complete(nullId, NULL_TOKENS)
// Per token asked for, which the null engine yields exactly: the RPC may coalesce tokens into fewer deltas.
out.nullUsPerToken = (nullRun.totalMs * 1000) / NULL_TOKENS
await sdk.unloadModel({ modelId: nullId })

// A model the version's registry lacks is skipped.
for (const [name, src] of [
  ['llama', sdk.LLAMA_3_2_1B_INST_Q4_0],
  ['qwen', sdk.QWEN3_4B_Q4_K_M]
].filter(([, src]) => src)) {
  const a = now()
  const modelId = await sdk.loadModel({
    modelSrc: src,
    modelType: 'llamacpp-completion',
    modelConfig: { ctxSize: 2048 }
  })
  const loadMs = now() - a
  const config = (await sdk.getModelInfo({ name: src.name })).loadedInstances?.[0]?.config
  out[name] = { loadMs, config, ...(await complete(modelId, 128)) }
  await sdk.unloadModel({ modelId })
}

// The memory cycles load Llama, so a version without it has no marks.
for (let i = 0; sdk.LLAMA_3_2_1B_INST_Q4_0 && i < 4; i++) {
  const modelId = await sdk.loadModel({
    modelSrc: sdk.LLAMA_3_2_1B_INST_Q4_0,
    modelType: 'llamacpp-completion',
    modelConfig: { ctxSize: 2048 }
  })
  await complete(modelId, 32)
  await sdk.unloadModel({ modelId })
  console.log(JSON.stringify({ mark: i }))
  // Lets the sampler read RSS at this mark; on Windows a sample may be in flight, and the mark's own takes ~1 s.
  await new Promise((resolve) =>
    setTimeout(resolve, (bare ? Bare : process).platform === 'win32' ? 2500 : 500)
  )
}

console.log(JSON.stringify({ result: out }))
await sdk.close?.()
if (bare) Bare.exit(0)
else process.exit(0)
