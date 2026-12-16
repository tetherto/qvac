'use strict'
// QVAC-21257: exercise the `mmproj-use-gpu` config key that makes the
// multimodal projector (mmproj / vision encoder) backend runtime-configurable.
//
// Historically the projector was hard-pinned to CPU on Android via a
// compile-time #ifdef. The key lets callers force either backend without
// recompiling; when unset the backend is auto-selected per device class
// (QVAC-21867): desktop/iOS -> GPU; Android Adreno 800+ / other non-Mali GPUs
// -> GPU; Android Mali and Adreno <800 -> CPU. These tests
// assert the key is honoured on a GPU backend and that requesting it on a
// CPU backend warns and cleanly falls back (the projector stays on CPU,
// vision still works).
//
// This file ends in `.test.js`, so the mobile generator picks it up as
// `runImageMmprojGpuTest` and it runs on the Android + iOS Device Farm pools
// (the OpenCL/Metal gate) in addition to the desktop integration suite.

const test = require('brittle')
const fs = require('bare-fs')
// prestage-uses: multimodal-default — setupMultimodalInference() default in _image-common.js
// prestage-ignore: SmolVLM2-500M-Video-Instruct-Q8_0.gguf — opt-in via QVAC_VLM_MODEL=smolvlm2 only
// prestage-ignore: mmproj-SmolVLM2-500M-Video-Instruct-Q8_0.gguf — opt-in via QVAC_VLM_MODEL=smolvlm2 only
const {
  DEVICE_CONFIGS,
  TEST_CONSTANTS,
  checkKeywordsInText,
  describeImage,
  setupMultimodalInference
} = require('./_image-common.js')
const { getMediaPath } = require('./utils')
const { attachSpecLogger } = require('./spec-logger')

const IMAGE_FILE = 'elephant.jpg'
const KEYWORDS = ['elephant', 'elephants']
const gpuAvailable = DEVICE_CONFIGS.some((c) => c.id === 'gpu')

// The addon logs the placement it hands to mtmd on every GPU load (LoadFitNormalization.cpp).
const PROJECTOR_RE = /multimodal projector backend: (?:(GPU|NPU) (\S*)|CPU) \(([^)]*)\)/
const AUTO_GPU_REASONS = [
  'auto-default',
  'auto-default, Adreno 800+',
  'auto-default, a GPU beside the XDNA NPU'
]
const NO_GPU_WARNING = 'mmproj-use-gpu ignored: no GPU backend available'

// Build a VLM inference with an explicit `mmproj-use-gpu` override via the
// shared multimodal setup helper (threading the new key through extraConfig).
async function loadVlm(t, device, mmprojUseGpu) {
  const spec = attachSpecLogger({ forwardToConsole: false })
  t.teardown(() => spec.release())
  const { inference } = await setupMultimodalInference(t, device, undefined, {
    'mmproj-use-gpu': mmprojUseGpu
  })
  return { inference, logs: spec.logs }
}

function projectorDecision(t, logs) {
  const line = logs.find((l) => PROJECTOR_RE.test(l))
  t.ok(line, 'the projector placement should be logged on a GPU load')
  if (!line) return null
  const [, kind = 'CPU', device, reason] = line.match(PROJECTOR_RE)
  t.comment(`projector: ${kind}${device ? ' ' + device : ''} (${reason})`)
  return { onCpu: kind === 'CPU', reason }
}

async function assertDescribesImage(t, inference, label) {
  const imageFilePath = getMediaPath(IMAGE_FILE)
  t.ok(fs.existsSync(imageFilePath), `${label} ${IMAGE_FILE} should exist`)

  const { generatedText } = await describeImage(inference, imageFilePath)
  t.comment(`${label} generated text: ${generatedText}`)
  t.ok(generatedText.length > 0, `${label} should generate text output`)

  const { hasMatch, foundKeywords } = checkKeywordsInText(generatedText, KEYWORDS)
  t.ok(
    hasMatch,
    `${label} output should describe the elephant. ` +
      `Found keywords: ${foundKeywords.join(', ') || 'none'}. ` +
      `Full output: "${generatedText}"`
  )
}

test(
  'device:gpu + mmproj-use-gpu:true runs the projector on GPU',
  { timeout: TEST_CONSTANTS.timeout, skip: !gpuAvailable },
  async (t) => {
    const { inference, logs } = await loadVlm(t, 'gpu', 'true')
    // Native logs reach JS asynchronously; check them after the run.
    await assertDescribesImage(t, inference, '[GPU][mmproj=gpu]')
    const decision = projectorDecision(t, logs)
    t.is(decision?.onCpu, false, 'projector should be offloaded from the CPU')
    t.is(decision?.reason, 'mmproj-use-gpu override', 'placement should come from the override')
  }
)

test(
  'device:gpu + mmproj-use-gpu:false keeps the projector on CPU',
  { timeout: TEST_CONSTANTS.timeout, skip: !gpuAvailable },
  async (t) => {
    const { inference, logs } = await loadVlm(t, 'gpu', 'false')
    // Native logs reach JS asynchronously; check them after the run.
    await assertDescribesImage(t, inference, '[GPU][mmproj=cpu]')
    const decision = projectorDecision(t, logs)
    t.is(decision?.onCpu, true, 'projector should be placed on the CPU')
    t.is(decision?.reason, 'mmproj-use-gpu override', 'placement should come from the override')
  }
)

// Requesting the projector on the GPU while the model itself runs on the CPU
// backend has no GPU to offload to. The addon must fall back cleanly (warn +
// keep the projector on CPU) rather than erroring — the projector still runs
// and vision still works.
test(
  'device:cpu + mmproj-use-gpu:true loads without error and runs the projector on CPU',
  { timeout: TEST_CONSTANTS.timeout },
  async (t) => {
    const { inference, logs } = await loadVlm(t, 'cpu', 'true')
    // Native logs reach JS asynchronously; check them after the run.
    await assertDescribesImage(t, inference, '[CPU][mmproj=cpu]')
    t.ok(
      logs.some((l) => l.includes(NO_GPU_WARNING)),
      'addon should warn that mmproj-use-gpu was ignored and the projector stays on CPU'
    )
    t.absent(
      logs.some((l) => PROJECTOR_RE.test(l) && l.includes('backend: GPU')),
      'projector should not be placed on a GPU'
    )
  }
)

// QVAC-21867: with the key unset the projector backend is auto-selected per
// device class: desktop/iOS -> GPU; Android Adreno 800+ -> GPU, other Android
// GPUs -> CPU. Every lane that runs this has a real GPU, so a missing decision
// log means the GPU backend was not selected and is a failure.
test(
  'device:gpu + mmproj-use-gpu unset auto-defaults the projector by device class',
  { timeout: TEST_CONSTANTS.timeout, skip: !gpuAvailable },
  async (t) => {
    const spec = attachSpecLogger({ forwardToConsole: false })
    t.teardown(() => spec.release())

    const { inference } = await setupMultimodalInference(t, 'gpu')
    // Native logs reach JS asynchronously; check them after the run.
    await assertDescribesImage(t, inference, '[GPU][mmproj=auto]')
    const decision = projectorDecision(t, spec.logs)
    if (decision) {
      t.ok(
        decision.reason.startsWith('auto-default'),
        `projector backend should be auto-defaulted with no override (${decision.reason})`
      )
      const expectCpu = !AUTO_GPU_REASONS.includes(decision.reason)
      t.is(decision.onCpu, expectCpu, `projector placement should match ${decision.reason}`)
    }
  }
)
