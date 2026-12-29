// The perf app's executor. Each perf-round-<n> test runs one round of the desktop probe's workloads through @qvac/sdk
// (perf/probe.mjs, without the null engine and Qwen) and returns its timings as the test's assertedValue. The
// framework's sampler measures the app's memory during each test.
import { Platform } from 'react-native'
import * as Device from 'expo-device'
import { createExecutor } from '@qvac/test-suite/mobile'
import * as sdk from '@qvac/sdk'

const now = () => performance.now()
const device = { model: Device.modelName, os: `${Platform.OS} ${Device.osVersion}` }
let coldMs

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
      const t = now()
      gaps.push(t - last)
      last = t
    } else if (e.type === 'completionStats') stats = e.stats
  }
  // A completion that fails mid-stream can still end its events; its final result rejects and fails the round.
  await run.final
  // The engine's own count where it reports one: one delta can carry several tokens.
  const tokens = stats?.generatedTokens ?? gaps.length
  return { totalMs: now() - a, ttftMs: gaps[0], itlMs: gaps.slice(1), tokens, stats }
}

async function round() {
  const out = { heartbeatMs: await timed(300, () => sdk.heartbeat()) }
  const embedId = await sdk.loadModel({
    modelSrc: sdk.GTE_LARGE_FP16,
    modelType: 'llamacpp-embedding'
  })
  out.embedMs = await timed(50, () => sdk.embed({ modelId: embedId, text: 'The quick brown fox.' }))
  await sdk.unloadModel({ modelId: embedId })
  const src = sdk.LLAMA_3_2_1B_INST_Q4_0
  const a = now()
  const modelId = await sdk.loadModel({
    modelSrc: src,
    modelType: 'llamacpp-completion',
    modelConfig: { ctxSize: 2048 }
  })
  const loadMs = now() - a
  const config = (await sdk.getModelInfo({ name: src.name })).loadedInstances?.[0]?.config
  out.llama = { loadMs, config, ...(await complete(modelId, 128)) }
  await sdk.unloadModel({ modelId })
  return out
}

// Before the first test: time the cold start (the first request starts the worker) and download the models, so no
// round times a download. Registry settings as in the e2e app.
export async function bootstrap() {
  const { File, Paths } = await import('expo-file-system')
  const config = new File(Paths.document, 'qvac.config.json')
  if (!config.exists) config.create()
  await config.write(
    JSON.stringify({ registryDownloadMaxRetries: 10, registryStreamTimeoutMs: 600000 })
  )
  const a = now()
  await sdk.heartbeat()
  coldMs = now() - a
  for (const assetSrc of [sdk.GTE_LARGE_FP16, sdk.LLAMA_3_2_1B_INST_Q4_0]) {
    await sdk.downloadAsset({ assetSrc })
  }
}

export const executor = createExecutor({
  handlers: [
    {
      pattern: /^perf-round-/,
      async execute(testId, context, params) {
        const result = await round()
        return {
          passed: true,
          output: `round ${params.round}`,
          assertedValue: { round: params.round, device, coldMs, result }
        }
      }
    }
  ]
})
