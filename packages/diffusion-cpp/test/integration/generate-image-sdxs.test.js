'use strict'

const path = require('bare-path')
const os = require('bare-os')
const proc = require('bare-process')
const binding = require('../../binding')
const ImgStableDiffusion = require('../../index')
const { ensureModel, isPng, safeTest } = require('./utils')
const { recordPerformance } = require('./_perf-helper')

const MODEL_NAME = 'sdxs-512-tinySDdistilled_Q8_0.gguf'
const IMAGE_SIZE = 512
const PNG_WIDTH_OFFSET = 16
const PNG_HEIGHT_OFFSET = 20
const PNG_HEADER_BYTES = 24
const BASE_TIMEOUT_MS = 600000
const SLOW_TIMEOUT_FACTOR = 2
const INFO_VERBOSITY = 2
const DEBUG_VERBOSITY = 3
const ADRENO_GPU_LOG = 'Backend selection: Adreno -> GPU'
const DENOISER_RUNTIME_LOG = /Diffusion model runtime backend: (\S+)/
const OPENCL_DEVICE = /^(?:GPU)?OpenCL$/i
const UNKNOWN_DEVICE = 'unknown'
const BACKEND_LOG_MARKERS = ['Backend selection:', '-> compute ']

const RUN_PARAMS = {
  prompt: 'a red fox in a snowy forest',
  width: IMAGE_SIZE,
  height: IMAGE_SIZE,
  steps: 1,
  cfg_scale: 1,
  seed: 42
}

const isMobile = os.platform() === 'ios' || os.platform() === 'android'
const isDarwinX64 = os.platform() === 'darwin' && os.arch() === 'x64'
const isLinuxArm64 = os.platform() === 'linux' && os.arch() === 'arm64'
const noGpu = proc.env && proc.env.NO_GPU === 'true'
const useCpu = isDarwinX64 || isLinuxArm64 || noGpu
const timeout = isMobile || useCpu ? BASE_TIMEOUT_MS * SLOW_TIMEOUT_FACTOR : BASE_TIMEOUT_MS

function pngSize(image) {
  if (image.length < PNG_HEADER_BYTES) return null
  const view = new DataView(image.buffer, image.byteOffset, image.byteLength)
  return {
    width: view.getUint32(PNG_WIDTH_OFFSET),
    height: view.getUint32(PNG_HEIGHT_OFFSET)
  }
}

function captureNativeLogs() {
  const lines = []
  binding.setLogger((priority, message) => {
    const line = String(message)
    lines.push(line)
    if (priority <= INFO_VERBOSITY || DENOISER_RUNTIME_LOG.test(line)) {
      console.log(`[C++ ${priority}] ${line}`)
    }
  })
  return lines
}

function modelConfig() {
  const config = { verbosity: DEBUG_VERBOSITY }
  if (useCpu) config.device = 'cpu'
  return config
}

function modelOptions(modelPath) {
  return {
    files: { model: modelPath },
    config: modelConfig(),
    logger: console,
    opts: { stats: true }
  }
}

function hasLine(lines, text) {
  return lines.some((line) => line.includes(text))
}

function isBackendLine(line) {
  return BACKEND_LOG_MARKERS.some((marker) => line.includes(marker))
}

function commentBackendLines(t, lines) {
  for (const line of lines) {
    if (isBackendLine(line)) t.comment(line)
  }
}

function denoiserDevice(lines) {
  for (const line of lines) {
    const match = DENOISER_RUNTIME_LOG.exec(line)
    if (match) return match[1]
  }
  return UNKNOWN_DEVICE
}

function collectOutput(data, images) {
  if (data instanceof Uint8Array) images.push(data)
}

async function runFirstRequest(model) {
  const images = []
  const started = Date.now()
  const response = await model.run(RUN_PARAMS)
  await response.onUpdate((data) => collectOutput(data, images)).await()
  return { images, wallMs: Date.now() - started, stats: response.stats }
}

function assertImage(t, images) {
  t.is(images.length, 1, 'one image is returned')
  const image = images[0]
  t.ok(isPng(image), 'the image is a PNG')
  t.alike(pngSize(image), { width: IMAGE_SIZE, height: IMAGE_SIZE }, 'the image is 512x512')
}

function assertAdrenoUsesOpenCl(t, lines, device) {
  if (!hasLine(lines, ADRENO_GPU_LOG)) {
    t.comment('no Adreno GPU selected')
    return
  }
  t.ok(OPENCL_DEVICE.test(device), `Adreno denoiser runs on OpenCL (found ${device})`)
}

function reportLatency(t, result, device) {
  const backend = OPENCL_DEVICE.test(device) ? 'opencl' : device.toLowerCase()
  const ranOnCpu = device === UNKNOWN_DEVICE ? useCpu : backend === 'cpu'
  const provider = ranOnCpu ? 'cpu' : 'gpu'
  t.comment(`first request wall time: ${result.wallMs} ms`)
  t.comment(
    recordPerformance(
      `[SDXS-512 Q8_0 one step 512x512] [${provider.toUpperCase()}]`,
      result.stats,
      {
        scenario: 'txt2img-one-step',
        model: 'sdxs-512-tinySDdistilled_Q8_0',
        execution_provider: provider,
        backend
      }
    )
  )
}

safeTest('SDXS-512 one-step README example generates a 512x512 image', { timeout }, async (t) => {
  const logs = captureNativeLogs()
  const [modelName, modelDir] = await ensureModel({ modelName: MODEL_NAME })
  const model = new ImgStableDiffusion(modelOptions(path.join(modelDir, modelName)))
  try {
    await model.load()
    const result = await runFirstRequest(model)
    const device = denoiserDevice(logs)
    commentBackendLines(t, logs)
    assertAdrenoUsesOpenCl(t, logs, device)
    assertImage(t, result.images)
    reportLatency(t, result, device)
  } finally {
    await model.unload().catch(() => {})
  }
})
