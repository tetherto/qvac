// `modelFit.policy` decides what happens to a load that does not fit: `log`
// (the default) reports it and loads anyway, `refuse` rejects it, `off` skips
// the check.

import { loadModel, loggingStream, SDK_LOG_ID, GPT_OSS_20B_INST_Q4_K_M } from '@qvac/sdk'

// Answers go to the SDK server log stream, not stdout.
void (async () => {
  for await (const log of loggingStream({ id: SDK_LOG_ID })) {
    if (log.message.includes('[advisory-fit:')) console.log(`▸ ${log.message}`)
  }
})().catch(() => {})

try {
  // gpt-oss-20B fits here at the default KV cache type and does not at f32.
  await loadModel({
    modelSrc: GPT_OSS_20B_INST_Q4_K_M,
    modelConfig: {
      ctxSize: 131072,
      cacheTypeK: 'f32',
      cacheTypeV: 'f32'
    },
    modelFit: { policy: 'refuse' }
  })

  console.log('▸ Loaded — the fit check passed this one here')
  process.exit(0)
} catch (error) {
  console.error('✖', error instanceof Error ? error.message : error)
  process.exit(1)
}
