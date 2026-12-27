'use strict'

const path = require('bare-path')
const process = require('bare-process')
const fs = require('bare-fs')

const DEFAULT_MODELS_DIR = path.join(__dirname, '../models/sd-turbo-coreml')
const DEFAULT_OUTPUT = path.join(__dirname, '../output/sd-turbo-coreml.png')
const DEFAULT_PROMPT = 'a red fox in a snowy forest, golden hour, detailed fur'
const DEFAULT_UNET = 'p8'
const DEFAULT_STEPS = 4
const MAX_STEPS = 4
const DEFAULT_SEED = 42
const IMAGE_SIZE = 512
const THREADS = 8
const UNET_BUNDLES = {
  p8: 'sdturbo_unet_p8.mlmodelc',
  fp16: 'sdturbo_unet_fp16.mlmodelc'
}
const EXPORT_COMMAND =
  'python engines/diffusion/script/coreml/export_artifacts.py --models sdturbo --out <dir> (in qvac-fabric)'

function printHelp() {
  console.log('Usage: bare examples/generate-image-sd-turbo-coreml.js')
  console.log('SD-Turbo at 512x512 with the Core ML UNet and tiny decoder (macOS and iOS).')
  console.log(`Export the files first: ${EXPORT_COMMAND}`)
  console.log(
    'Optional: SDTURBO_MODELS_DIR, SDTURBO_UNET (p8 or fp16), SDTURBO_STEPS (1-4), SDTURBO_PROMPT, SDTURBO_SEED, SDTURBO_OUTPUT.'
  )
  console.log('Run the fp16 UNet with SD_COREML_COMPUTE_UNITS=cpu_gpu.')
}

function readUnet(env) {
  const unet = env.SDTURBO_UNET || DEFAULT_UNET
  if (!Object.hasOwn(UNET_BUNDLES, unet)) {
    throw new Error(`SDTURBO_UNET must be one of: ${Object.keys(UNET_BUNDLES).join(', ')}`)
  }
  return unet
}

function readSteps(env) {
  const steps = Number(env.SDTURBO_STEPS || DEFAULT_STEPS)
  if (!Number.isInteger(steps) || steps < 1 || steps > MAX_STEPS) {
    throw new Error(`SDTURBO_STEPS must be an integer from 1 to ${MAX_STEPS}`)
  }
  return steps
}

function readSeed(env) {
  const seed = Number(env.SDTURBO_SEED || DEFAULT_SEED)
  if (!Number.isSafeInteger(seed) || seed < 0) {
    throw new Error('SDTURBO_SEED must be a nonnegative safe integer')
  }
  return seed
}

function modelFiles(dir, unet) {
  return {
    model: path.join(dir, 'sdturbo-Q8_0.gguf'),
    taesd: path.join(dir, 'taesd.safetensors'),
    coremlUnet: path.join(dir, UNET_BUNDLES[unet]),
    coremlTaeDecoder: path.join(dir, 'taesd_decoder.mlmodelc')
  }
}

function requireFiles(files) {
  const missing = Object.values(files).filter((file) => !fs.existsSync(file))
  if (missing.length > 0) {
    throw new Error(`Missing model files: ${missing.join(', ')}. Export them with: ${EXPORT_COMMAND}`)
  }
}

function generationRequest(env, steps, seed) {
  return {
    prompt: env.SDTURBO_PROMPT || DEFAULT_PROMPT,
    width: IMAGE_SIZE,
    height: IMAGE_SIZE,
    steps,
    cfg_scale: 1,
    sampling_method: 'euler',
    scheduler: 'simple',
    seed
  }
}

async function collectImages(response) {
  const images = []
  await response
    .onUpdate((data) => {
      if (data instanceof Uint8Array) images.push(data)
    })
    .await()
  return images
}

function writeImage(output, images) {
  if (images.length !== 1) throw new Error(`Expected one PNG, got ${images.length}`)
  fs.mkdirSync(path.dirname(output), { recursive: true })
  fs.writeFileSync(output, images[0])
}

async function generate(model, request, output) {
  const loadStart = Date.now()
  await model.load()
  console.log(JSON.stringify({ event: 'loaded', elapsedMs: Date.now() - loadStart }))
  const start = Date.now()
  writeImage(output, await collectImages(await model.run(request)))
  return Date.now() - start
}

async function main() {
  const env = process.env
  if (process.argv.slice(2).includes('--help')) {
    printHelp()
    return
  }
  const unet = readUnet(env)
  const steps = readSteps(env)
  const seed = readSeed(env)
  const files = modelFiles(path.resolve(env.SDTURBO_MODELS_DIR || DEFAULT_MODELS_DIR), unet)
  requireFiles(files)
  const output = path.resolve(env.SDTURBO_OUTPUT || DEFAULT_OUTPUT)
  const ImgStableDiffusion = require('../index')
  const model = new ImgStableDiffusion({
    files,
    config: { prediction: 'eps', threads: THREADS },
    opts: { stats: true },
    logger: console
  })
  try {
    const elapsedMs = await generate(model, generationRequest(env, steps, seed), output)
    console.log(JSON.stringify({ event: 'generated', output, unet, steps, seed, elapsedMs }))
  } finally {
    await model.unload()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
