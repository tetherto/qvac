import { assessModelFit, close, diffusion, loadModel, unloadModel } from '@qvac/sdk'
import fs from 'fs'
import path from 'path'

// Fibo 2.0 Edit Turbo reference editing with one to four ordered references.
// The profile pairs the Q4_0 Turbo checkpoint with the Qwen3-VL 4B encoder, its
// matching vision projector, and the FLUX.2 VAE. Defaults download the revisions
// pinned by the diffusion addon's downloader; the SDK verifies each against its
// Hugging Face SHA-256. Set FIBO_MODELS_DIR to a directory the addon downloader
// (scripts/download-model-fibo2-edit-turbo.sh) filled to load local files instead.
// Fibo weights are CC-BY-NC-4.0: https://huggingface.co/briaai/Fibo-2.0-edit-turbo

const HF = 'https://huggingface.co'
const qwenRepo = `${HF}/Qwen/Qwen3-VL-4B-Instruct-GGUF/resolve/1cd86afb9a95c410a6038ab3b40d8b578c892266`
const profile = {
  model: [
    `${HF}/AbrahamPJ/fibo2-edit-turbo-q4_0-gguf/resolve/c9b682aa0b004624db6407ecd9dda419caacc1bf`,
    'fibo2_edit_turbo-q4_0.gguf'
  ],
  llm: [qwenRepo, 'Qwen3VL-4B-Instruct-Q4_K_M.gguf'],
  projection: [qwenRepo, 'mmproj-Qwen3VL-4B-Instruct-F16.gguf'],
  vae: [
    `${HF}/Comfy-Org/Fibo-2.0/resolve/4742d4bec410034142c8e65559e5f00c6f29eccb`,
    'vae/flux2-vae.safetensors'
  ]
} as const

const referencePaths = process.argv.slice(2)
const prompt =
  process.env['FIBO_PROMPT'] ||
  'Change the jacket to dark burgundy. Preserve the face, hair, pose, background and lighting.'
const outputDir = process.env['FIBO_OUTPUT_DIR'] || '.'
const modelsDir = process.env['FIBO_MODELS_DIR']

const usage =
  'Usage: node --import tsx examples/diffusion-fibo2-edit-turbo.ts <reference> [reference2 ... reference4]'

if (process.argv.includes('--help')) {
  console.log(usage)
  console.log('▸ Edits one to four ordered references with four Euler steps at CFG 1.')
  console.log('▸ FIBO_PROMPT describes the edit; FIBO_OUTPUT_DIR sets where the PNG goes.')
  console.log('▸ FIBO_MODELS_DIR loads the addon downloader layout instead of pinned URLs.')
  process.exit(0)
}

if (referencePaths.length < 1 || referencePaths.length > 4) {
  console.error('✖ Fibo 2.0 Edit Turbo takes one to four reference images')
  console.error(usage)
  process.exit(1)
}

function source([repo, file]: readonly [string, string]) {
  return modelsDir ? path.resolve(modelsDir, file) : `${repo}/${file}`
}

const modelSrc = source(profile.model)
const modelConfig = {
  llmModelSrc: source(profile.llm),
  projectionModelSrc: source(profile.projection),
  vaeModelSrc: source(profile.vae),
  diffusion_fa: true
}

let modelId: string | undefined

try {
  const references = referencePaths.map((file) => new Uint8Array(fs.readFileSync(file)))

  // URL sources have no registry description and are not sized, even once cached,
  // so the verdict is `unknown` unless FIBO_MODELS_DIR points at local files.
  const fit = await assessModelFit({
    models: [{ modelSrc, modelType: 'sdcpp-generation', modelConfig }]
  })
  console.log(`▸ Model fit: ${fit.verdict}`)

  console.log('▸ Loading Fibo 2.0 Edit Turbo...')
  modelId = await loadModel({
    modelSrc,
    modelType: 'sdcpp-generation',
    modelConfig,
    onProgress: (progress) => {
      const mb = (bytes: number) => (bytes / 1e6).toFixed(1)
      const line = `▸ Downloading ${progress.percentage.toFixed(0)}% (${mb(progress.downloaded)}/${mb(progress.total)} MB)`
      process.stderr.write(process.stderr.isTTY ? `\r${line}` : `${line}\n`)
      if (progress.percentage >= 100) process.stderr.write('\n')
    }
  })
  console.log(`▸ Editing ${references.length} reference(s): "${prompt}"`)

  // The validated Turbo settings: four Euler steps at CFG 1. Without a scheduler the
  // engine picks Fibo's default, the FLUX schedule; `scheduler: 'flux'` names it.
  // One reference goes in initImage; two to four keep their order in initImages.
  const { progressStream, outputs, stats } = diffusion({
    modelId,
    prompt,
    ...(references.length === 1 ? { initImage: references[0]! } : { initImages: references }),
    width: 512,
    height: 512,
    steps: 4,
    cfgScale: 1,
    samplingMethod: 'euler',
    seed: 42
  })

  for await (const { step, totalSteps } of progressStream) {
    console.log(`▸ step ${step}/${totalSteps}`)
  }

  const [image] = await outputs
  if (!image) throw new Error('Fibo returned no image.')
  const outputPath = path.join(outputDir, 'fibo2-edit-turbo.png')
  fs.writeFileSync(outputPath, image)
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
