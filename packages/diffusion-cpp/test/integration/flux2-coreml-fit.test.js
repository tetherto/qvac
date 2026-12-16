'use strict'

const fs = require('bare-fs')
const os = require('bare-os')
const path = require('bare-path')
const test = require('brittle')
const binding = require('../../binding')
const ImgStableDiffusion = require('../../index')
const { assessFit } = ImgStableDiffusion
const { ensureModelPath, isPng } = require('./utils')
const { waitForLogEvidence } = require('./abot-guards')
const manifest = require('./flux2-fit.json')

async function stage(dir) {
  const entries = Object.entries(manifest.models)
  if (entries.length !== 44) throw new Error('Incomplete FLUX.2 manifest')
  for (const [modelName, entry] of entries) {
    const source = await ensureModelPath({ modelName, modelDir: dir, manifest })
    if (entry.file) {
      const target = path.join(dir, entry.file)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.renameSync(source, target)
    }
  }
  return {
    model: path.join(dir, 'flux-2-klein-4b-Q4_0.gguf'),
    llm: path.join(dir, 'Qwen3-4B-Q4_K_M.gguf'),
    vae: path.join(dir, 'flux2-vae.safetensors'),
    taesd: path.join(dir, 'taef2.safetensors'),
    coremlDiffusion: path.join(dir, 'klein4b_512'),
    coremlTextEncoder: path.join(dir, 'qwen3_te_512'),
    coremlTaeDecoder: path.join(dir, 'taef2_decoder_512.mlmodelc')
  }
}

async function memory(messages, phase) {
  const marker = 'QVAC-29706 ' + phase + ' '
  await waitForLogEvidence(messages, [marker])
  const line = messages.find((m) => m.includes(marker))
  const match = line && line.match(/footprint=(\d+) processPeak=(\d+) available=(\d+)/)
  if (!match) throw new Error('Missing native iOS memory measurement for ' + phase)
  return { footprint: Number(match[1]), peak: Number(match[2]), available: Number(match[3]) }
}

test(
  'FLUX.2 Core ML pre-load fit and iOS footprint',
  {
    skip: os.platform() !== 'ios' || !manifest.models['taef2.safetensors'].urls,
    timeout: 1770000
  },
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flux2-fit-'))
    let model
    const messages = []
    binding.setLogger((_priority, line) => {
      if (/core ?ml|QVAC-29706/i.test(line)) {
        messages.push(line)
        console.log(line)
      }
    })
    try {
      const files = await stage(dir)
      const config = {
        device: 'gpu',
        prediction: 'flux2_flow',
        threads: 6,
        mmap: true,
        diffusion_fa: true,
        backend: 'vae=cpu',
        params_backend: '*=cpu',
        verbosity: 3
      }
      const workload = { width: 512, height: 512, prompt: 'a ginger cat on a bench in a garden' }
      const fit = await assessFit({ files, config, workload })
      const estimate = fit.devices.reduce((n, row) => n + row.usedBytes, 0)
      console.log('QVAC-29706 verdict', JSON.stringify({ fit, estimate }))
      if (!['fits', 'does-not-fit'].includes(fit.status) || estimate < 4000000000) {
        throw new Error('Missing Core ML reservation')
      }
      const snapshot = await memory(messages, 'fit')
      t.ok(
        fit.devices.every((row) => row.unified),
        'Unified iPhone memory'
      )
      if (fit.status === 'does-not-fit') {
        console.log(
          'QVAC-29706 generation skipped, insufficient memory. Peak comparison unavailable.'
        )
        t.pass('Rejected before load')
        return
      }
      if (snapshot.available < estimate)
        throw new Error('Insufficient headroom despite positive verdict')
      model = new ImgStableDiffusion({ files, config, logger: console, opts: { stats: true } })
      await model.load()
      const images = []
      const response = await model.run({
        ...workload,
        steps: 4,
        cfg_scale: 1,
        sampling_method: 'euler',
        seed: 42
      })
      await response
        .onUpdate((data) => {
          if (data instanceof Uint8Array) images.push(data)
        })
        .await()
      t.ok(images.length === 1 && isPng(images[0]), 'One valid PNG')
      const markers = ['coreml te:', 'coreml flux: loaded', 'coreml tae: prediction took']
      await waitForLogEvidence(messages, markers)
      for (const marker of markers)
        t.ok(
          messages.some((m) => m.includes(marker)),
          marker
        )
      t.ok(
        messages.some((m) => /coreml te: .* ready/.test(m)),
        'Core ML text encoder loaded'
      )
      const before = await memory(messages, 'before-load')
      const loaded = await memory(messages, 'after-load')
      const end = await memory(messages, 'after-generation')
      if (end.peak <= before.peak) throw new Error('Pre-load high-water mark masks inference peak')
      const delta = end.peak - before.footprint
      console.log(
        'QVAC-29706 result',
        JSON.stringify({ estimate, before, loaded, end, delta, margin: estimate - delta })
      )
      t.ok(estimate >= delta, 'Pre-load estimate covers observed incremental peak')
    } finally {
      try {
        if (model) await model.unload()
      } finally {
        binding.releaseLogger()
        fs.rmSync(dir, { recursive: true, force: true })
      }
    }
  }
)
