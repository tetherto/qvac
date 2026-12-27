/**
 * UMI Diffusion Policy example using the QVAC SDK.
 *
 * Loads a Diffusion Policy GGUF (CLIP ViT encoder, 1D conditional U-Net and a
 * DDIM loop), runs one inference pass with synthetic inputs, and prints the
 * produced action chunk and timings.
 *
 * Diffusion Policy differs from the language-conditioned VLAs in the ways the
 * SDK surfaces via `vlaHparams()`:
 *   - `architecture: 'diffusion_policy'`. It takes no instruction and reports
 *     `tokenizerMaxLength: 0`, so `tokens` and `mask` are empty.
 *   - `images` holds one frame per obs step, camera-major and oldest first,
 *     `hparams.numCameras` in all. Each is a full `3 · size · size` CHW frame
 *     in `[0, 1]` with no letterbox, so `vlaPreprocessImage` does not fit it.
 *     The model center-crops each frame. Load with
 *     `modelConfig: { centerCrop: false }` to pass frames already cropped.
 *   - `state` is exactly `hparams.maxStateDim` unnormalised floats: the packed
 *     low-dim obs the checkpoint was trained on, with no padding.
 *   - `noise` is required. The DDIM loop starts from it.
 *
 * Usage:
 *   npx tsx examples/vla-diffusion-policy.ts <path-to-diffusion-policy.gguf>
 */
import { close, loadModel, unloadModel, vla, vlaHparams } from '@qvac/sdk'

const modelSrc = process.argv[2]
if (!modelSrc) {
  console.error('Usage: npx tsx examples/vla-diffusion-policy.ts <path-to-diffusion-policy.gguf>')
  process.exit(1)
}

try {
  console.log('▸ Loading Diffusion Policy model...')
  const modelId = await loadModel({
    modelSrc,
    modelType: 'ggml-vla',
    modelConfig: { backend: ['cpu'] }
  })
  console.log(`▸ Model loaded: ${modelId}`)

  const { hparams, backendName } = await vlaHparams({ modelId })
  console.log(`▸ Backend: ${backendName ?? '(unknown)'}`)
  console.log('▸ Hparams:', hparams)
  if (hparams.architecture !== 'diffusion_policy') {
    throw new Error(`expected a diffusion_policy GGUF, got ${hparams.architecture}`)
  }

  const size = hparams.visionImageSize
  // A real consumer passes RGB camera frames scaled to [0, 1], CHW.
  const images = Array.from({ length: hparams.numCameras ?? 1 }, () =>
    new Float32Array(3 * size * size).fill(0.5)
  )
  const state = new Float32Array(hparams.maxStateDim)
  const noise = new Float32Array(hparams.chunkSize * hparams.maxActionDim)
  for (let i = 0; i < noise.length; i++) noise[i] = Math.random() * 2 - 1

  console.log('▸ Running inference...')
  const { actions, actionDim, chunkSize, stats } = await vla({
    modelId,
    images,
    imgWidth: size,
    imgHeight: size,
    state,
    tokens: new Int32Array(0),
    mask: new Uint8Array(0),
    noise
  })

  console.log(`▸ Got ${chunkSize} action steps of dim ${actionDim}.`)
  console.log(Array.from(actions.subarray(0, actionDim)))
  if (stats) {
    console.log(
      `▸ Timing: vision=${stats.visionMs?.toFixed(0)}ms ` +
        `ddim=${stats.odeMs?.toFixed(0)}ms ` +
        `total=${stats.totalTime?.toFixed(0)}ms`
    )
  }

  await unloadModel({ modelId, clearStorage: false })
  console.log('▸ Model unloaded.')
  process.exit(0)
} catch (error) {
  console.error('✖', error)
  await close()
  process.exit(1)
}
