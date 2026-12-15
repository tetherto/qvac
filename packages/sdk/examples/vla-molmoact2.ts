/**
 * MolmoAct2 / MolmoAct2-Think example using the QVAC SDK.
 *
 * Loads a MolmoAct2 GGUF, runs inference with synthetic inputs, and prints the
 * produced action chunk and timings. On a MolmoAct2-Think GGUF it runs twice
 * on the same camera stream to show the adaptive depth cache.
 *
 * MolmoAct2 differs from the other VLAs in the ways the SDK surfaces via
 * `vlaHparams()`:
 *   - `architecture: 'molmoact2'`. One GGUF carries several robots as norm
 *     tags (`franka_droid` by default), picked with `modelConfig.embodiment` or
 *     `vlaSetEmbodiment()` by tag only.
 *   - `imageInputMode: 'patches'`. Build each camera's buffer with
 *     `vlaPreprocessMolmoAct2Image()` from RGB bytes. `numCameras` is a
 *     maximum: pass 1 to `numCameras` images.
 *   - `stateInputMode: 'discrete'` and `tokenizerMaxLength: 0`. The prompt
 *     carries one image block per camera, the task and the binned state, so
 *     `state` is empty and `tokens` has whatever length the prompt has.
 *   - `noise` is required. The flow starts from it.
 *   - A Think GGUF reports `depthReasoning: true`. `vla()` then returns the
 *     decoded `depthBins`, and with a `depthImage` a `depthCache` to pass to
 *     the next call on the same camera stream.
 *
 * Usage:
 *   npx tsx examples/vla-molmoact2.ts <path-to-molmoact2.gguf> [norm-tag]
 */
import {
  close,
  loadModel,
  unloadModel,
  vla,
  vlaHparams,
  vlaPreprocessMolmoAct2Image,
  type VlaDepthCache
} from '@qvac/sdk'

// Special token ids from the converter's GGUF keys (`token.*`). A real
// consumer tokenises the whole prompt with the checkpoint's tokenizer.json,
// which yields these ids and the text between them; the converter README
// documents the template. This example lays the prompt out by hand.
const BOS_TOKEN_ID = 151645
const IMAGE_START_TOKEN_ID = 154624
const IMAGE_END_TOKEN_ID = 154625
const IMAGE_PATCH_TOKEN_ID = 154626
const PATCH_TOKENS_PER_IMAGE = 196
const STATE_START_TOKEN_ID = 151673
const STATE_END_TOKEN_ID = 151674
const STATE_TOKEN_BASE_ID = 151675
const ACTION_OUTPUT_TOKEN_ID = 151931
// A stand-in for the instruction and template text.
const TEXT_TOKEN_ID = 1000
const TEXT_TOKENS = 40
// Middle of the 256 state bins, a quantile-normalised state of 0.
const STATE_BIN = 128
const STATE_DIM = 8

const FRAME_WIDTH = 320
const FRAME_HEIGHT = 180

function buildPrompt(numCameras: number): Int32Array {
  const ids: number[] = [BOS_TOKEN_ID]
  for (let c = 0; c < numCameras; c++) {
    ids.push(TEXT_TOKEN_ID, IMAGE_START_TOKEN_ID)
    for (let k = 0; k < PATCH_TOKENS_PER_IMAGE; k++) ids.push(IMAGE_PATCH_TOKEN_ID)
    ids.push(IMAGE_END_TOKEN_ID)
  }
  for (let k = 0; k < TEXT_TOKENS; k++) ids.push(TEXT_TOKEN_ID)
  ids.push(STATE_START_TOKEN_ID)
  for (let k = 0; k < STATE_DIM; k++) ids.push(STATE_TOKEN_BASE_ID + STATE_BIN)
  ids.push(STATE_END_TOKEN_ID)
  for (let k = 0; k < TEXT_TOKENS; k++) ids.push(TEXT_TOKEN_ID)
  ids.push(ACTION_OUTPUT_TOKEN_ID)
  return Int32Array.from(ids)
}

const modelSrc = process.argv[2]
const normTag = process.argv[3]
if (!modelSrc) {
  console.error('Usage: npx tsx examples/vla-molmoact2.ts <path-to-molmoact2.gguf> [norm-tag]')
  process.exit(1)
}

try {
  console.log('▸ Loading MolmoAct2 model...')
  const modelId = await loadModel({
    modelSrc,
    modelType: 'ggml-vla',
    ...(normTag && { modelConfig: { embodiment: normTag } })
  })
  console.log(`▸ Model loaded: ${modelId}`)

  const { hparams, backendName } = await vlaHparams({ modelId })
  console.log(`▸ Backend: ${backendName ?? '(unknown)'}`)
  console.log('▸ Hparams:', hparams)
  if (hparams.architecture !== 'molmoact2') {
    throw new Error(`expected a molmoact2 GGUF, got ${hparams.architecture}`)
  }
  console.log(`▸ Norm tag: ${hparams.selectedEmbodimentTag}`)

  // A real consumer passes RGB camera frames. Gray frames stand in here.
  const numCameras = hparams.numCameras ?? 1
  const frames = Array.from({ length: numCameras }, () =>
    new Uint8Array(FRAME_WIDTH * FRAME_HEIGHT * 3).fill(128)
  )
  const images = frames.map((pixels) =>
    vlaPreprocessMolmoAct2Image(pixels, FRAME_WIDTH, FRAME_HEIGHT)
  )
  const tokens = buildPrompt(numCameras)
  const noise = new Float32Array(hparams.chunkSize * hparams.maxActionDim)
  for (let i = 0; i < noise.length; i++) noise[i] = Math.random() * 2 - 1

  // Think models compare the first camera with the cached frame, so the run
  // that should return a cache needs that frame as RGB bytes.
  const depthImage = hparams.depthReasoning
    ? { pixels: frames[0]!, width: FRAME_WIDTH, height: FRAME_HEIGHT }
    : undefined

  let depthCache: VlaDepthCache | undefined
  const runs = hparams.depthReasoning ? 2 : 1
  for (let run = 1; run <= runs; run++) {
    console.log(`▸ Running inference (${run}/${runs})...`)
    const result = await vla({
      modelId,
      images,
      imgWidth: hparams.visionImageSize,
      imgHeight: hparams.visionImageSize,
      state: new Float32Array(0),
      tokens,
      mask: new Uint8Array(tokens.length).fill(1),
      noise,
      ...(depthImage && { depthImage }),
      ...(depthCache && { depthCache })
    })

    console.log(`▸ Got ${result.chunkSize} action steps of dim ${result.actionDim}.`)
    console.log(Array.from(result.actions.subarray(0, result.actionDim)))
    if (result.depthBins) {
      console.log(`▸ Depth map: ${result.depthBins.length} codes`)
    }
    const { stats } = result
    if (stats) {
      console.log(
        `▸ Timing: vision=${stats.visionMs?.toFixed(0)}ms ` +
          `depth=${stats.depthMs?.toFixed(0)}ms ` +
          `flow=${stats.odeMs?.toFixed(0)}ms ` +
          `total=${stats.totalTime?.toFixed(0)}ms`
      )
    }
    depthCache = result.depthCache
  }

  await unloadModel({ modelId, clearStorage: false })
  console.log('▸ Model unloaded.')
  process.exit(0)
} catch (error) {
  console.error('✖', error)
  await close()
  process.exit(1)
}
