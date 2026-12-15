import {
  close,
  diffusion,
  loadModel,
  unloadModel,
  FLUX_2_KLEIN_4B_Q4_0,
  FLUX_2_KLEIN_4B_VAE,
  QWEN3_4B_Q4_K_M,
  TAEF2_VAE
} from '@qvac/sdk'
import fs from 'fs'
import path from 'path'
import { parseArgs } from 'util'

// FLUX.2 [klein] 4B with its denoiser, Qwen3 text encoder and TAEF2 decoder on
// Apple Core ML (macOS and iOS). The GGUF still supplies the model's metadata
// and the Qwen3 GGUF its tokenizer; neither's weights are loaded. Sampling
// stays on the diffusion engine.
//
// Text to image with the registry's 512x512 sidecars and TAEF2 weights:
//   npx tsx examples/diffusion-flux2-coreml.ts "a red fox in a snowy forest"
//
// At 768x768 or 1024x1024 it loads the multifunction denoiser and decoder:
//   npx tsx examples/diffusion-flux2-coreml.ts --size 1024 "a red fox"
//
// Decode with the full FLUX.2 VAE on the diffusion engine instead:
//   npx tsx examples/diffusion-flux2-coreml.ts --decoder none "a red fox"
//
// Edit an image as SDEdit, which the text-to-image export runs (reference
// editing needs a reference export):
//   npx tsx examples/diffusion-flux2-coreml.ts --init input.png --strength 0.6 "a watercolor"
//
// Sidecars are compiled .mlmodelc directories or folders of .mlmodelc chunks,
// local or `registry://` addresses.

const SIDECARS = 'registry://s3/qvac_models_compiled/coreml/flux2-klein-4b/2026-12-03/'

const usage =
  'Usage: npx tsx examples/diffusion-flux2-coreml.ts [--denoiser <folder>] ' +
  '[--text-encoder <folder>|none] [--taef2 <taef2.safetensors>] ' +
  '[--decoder <decoder.mlmodelc>|none] [--init <image>] [--strength 0.6] [--steps 4] ' +
  '[--size 512|768|1024] [--out .] [prompt]'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    denoiser: { type: 'string' },
    'text-encoder': { type: 'string', default: `${SIDECARS}qwen3_te_512` },
    taef2: { type: 'string' },
    decoder: { type: 'string' },
    init: { type: 'string' },
    strength: { type: 'string', default: '0.6' },
    steps: { type: 'string', default: '4' },
    size: { type: 'string', default: '512' },
    out: { type: 'string', default: '.' },
    help: { type: 'boolean', default: false }
  }
})

if (values.help) {
  console.log(usage)
  process.exit(0)
}
if (process.platform !== 'darwin') {
  console.error('✖ Core ML sidecars load on macOS and iOS only')
  process.exit(1)
}

// The 512x512 denoiser and decoder accept 512x512 only, so other sizes default
// to the multifunction ones (klein4b_mf, taef2_decoder_mf.mlmodelc), which also
// take 768x768 and 1024x1024.
const size = Number(values.size)
const sidecarSize = size === 512 ? '512' : 'mf'
const denoiser = values.denoiser ?? `${SIDECARS}klein4b_${sidecarSize}`
const prompt = positionals.join(' ') || 'a red fox in a snowy forest, photorealistic'
const textEncoder = values['text-encoder'] === 'none' ? undefined : values['text-encoder']
const decoder =
  values.decoder === 'none'
    ? undefined
    : (values.decoder ?? `${SIDECARS}taef2_decoder_${sidecarSize}.mlmodelc`)

if (values.taef2 !== undefined && decoder === undefined) {
  console.error(
    '✖ --taef2 sets the Core ML TAEF2 decoder weights; it does nothing with --decoder none'
  )
  process.exit(1)
}

let modelId: string | undefined
try {
  console.log('▸ Loading FLUX.2 [klein] 4B with Core ML sidecars...')
  modelId = await loadModel({
    modelSrc: FLUX_2_KLEIN_4B_Q4_0,
    modelType: 'diffusion',
    modelConfig: {
      prediction: 'flux2_flow',
      llmModelSrc: QWEN3_4B_Q4_K_M,
      vaeModelSrc: FLUX_2_KLEIN_4B_VAE,
      coremlDiffusionModelSrc: denoiser,
      ...(textEncoder !== undefined && { coremlTextEncoderModelSrc: textEncoder }),
      // The TAEF2 decoder sidecar needs the TAEF2 weights beside it.
      ...(decoder !== undefined && {
        taesdModelSrc: values.taef2 ?? TAEF2_VAE,
        coremlTaeDecoderModelSrc: decoder
      })
    },
    onProgress: (p) => {
      const line = `▸ Downloading ${p.percentage.toFixed(0)}%`
      process.stderr.write(process.stderr.isTTY ? `\r${line}` : `${line}\n`)
      if (p.percentage >= 100) process.stderr.write('\n')
    }
  })

  console.log(`▸ Generating: "${prompt}"`)
  const { progressStream, outputs, stats } = diffusion({
    modelId,
    prompt,
    width: size,
    height: size,
    steps: Number(values.steps),
    cfgScale: 1,
    seed: 42,
    ...(values.init !== undefined && {
      initImage: fs.readFileSync(values.init),
      initImageMode: 'initial' as const,
      strength: Number(values.strength)
    })
  })
  for await (const { step, totalSteps } of progressStream) {
    console.log(`▸ step ${step}/${totalSteps}`)
  }

  const [png] = await outputs
  if (!png) throw new Error('The model returned no image.')
  const outputPath = path.join(values.out, 'flux2_coreml.png')
  fs.writeFileSync(outputPath, png)
  console.log(`▸ Saved ${outputPath}`)
  console.log('▸ Stats:', await stats)
} catch (error) {
  console.error('✖', error)
  process.exitCode = 1
} finally {
  try {
    if (modelId) await unloadModel({ modelId, clearStorage: false })
  } catch (error) {
    console.error('✖ Unload failed:', error)
    process.exitCode = 1
  }
  try {
    await close()
  } catch (error) {
    console.error('✖ Cleanup failed:', error)
    process.exitCode = 1
  }
}

if (!process.exitCode) console.log('▸ Done')
