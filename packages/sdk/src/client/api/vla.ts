import {
  type VlaClientRunParams,
  type VlaClientRunResult,
  type VlaEmbodimentSelection,
  type VlaHparams,
  type VlaHparamsRequest,
  type VlaHparamsResponse,
  type VlaRunRequest,
  type VlaRunResponse,
  type VlaSetEmbodimentRequest,
  type VlaSetEmbodimentResponse,
  vlaHparamsResponseSchema,
  vlaRunResponseSchema,
  vlaSetEmbodimentResponseSchema,
  type RPCOptions
} from '@qvac/inference/surface'
import { decodeBase64, encodeBase64 } from '@/utils/encoding'
import { decoratePromise } from '@/utils/decorate-promise'
import { generateClientRequestId } from '@/client/api/client-request-id'
import { invokePlugin } from './invoke-plugin'

const VLA_RUN_HANDLER = 'vlaRun'
const VLA_HPARAMS_HANDLER = 'vlaHparams'
const VLA_SET_EMBODIMENT_HANDLER = 'vlaSetEmbodiment'

function bytesOf(arr: Float32Array | Int32Array | Uint8Array): Uint8Array {
  return new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength)
}

function f32FromBase64(b64: string): Float32Array {
  const bytes = decodeBase64(b64)
  // base64 round-trip produces a fresh Uint8Array whose buffer starts at 0
  // and isn't shared, so the underlying ArrayBuffer is safe to reinterpret.
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4)
}

/**
 * Run VLA inference on a loaded model (SmolVLA, π₀.₅, GR00T, or Diffusion Policy) and return the
 * produced action chunk plus per-stage timings.
 *
 * @param params - Inference inputs.
 * @param params.modelId - Identifier of the loaded VLA model (returned by
 *   `loadModel({ modelType: "vla", ... })`).
 * @param params.images - The preprocessed camera frames, one per camera. For
 *   pixel-input models (SmolVLA, π₀.₅) each is a `Float32Array` of length
 *   `3 * imgWidth * imgHeight` in CHW layout, range `[-1, 1]`, produced by the
 *   addon's `preprocessImage()` (re-exported as `vlaPreprocessImage`). For
 *   patch-input models (GR00T, `hparams.imageInputMode === 'patches'`) each is
 *   the pre-patchified buffer of length `hparams.imagePatchElems` instead. Pass
 *   exactly `hparams.numCameras` frames (2 for SmolVLA and GR00T, 3 for π₀.₅).
 *   Diffusion Policy (`hparams.architecture === 'diffusion_policy'`) takes one
 *   frame per obs step, camera-major and oldest first. Each is a full
 *   `3 * visionImageSize * visionImageSize` CHW frame in `[0, 1]` with no
 *   letterbox, so `vlaPreprocessImage` does not fit it. The model center-crops
 *   it unless loaded with `modelConfig: { centerCrop: false }`.
 * @param params.imgWidth - Width of each preprocessed image; must equal
 *   `hparams.visionImageSize`.
 * @param params.imgHeight - Height of each preprocessed image; must equal
 *   `hparams.visionImageSize`.
 * @param params.state - Robot end-effector / gripper state. For
 *   continuous-state models (SmolVLA, GR00T) pad to `hparams.maxStateDim` with
 *   `vlaPadState`. For discrete-state models (π₀.₅,
 *   `hparams.stateInputMode === 'discrete'`) the state is tokenised into the
 *   prompt and this buffer is ignored — pass an empty `Float32Array(0)`.
 *   Diffusion Policy takes exactly `hparams.maxStateDim` unnormalised floats
 *   with no padding.
 * @param params.tokens - Tokenized instruction (`Int32Array` of length
 *   `hparams.tokenizerMaxLength`). Tokenize on the consumer side with the
 *   model's tokenizer (SmolVLM2 for SmolVLA, PaliGemma/Gemma for π₀.₅,
 *   Qwen3-VL for GR00T). Diffusion Policy takes no instruction, so pass an
 *   empty `Int32Array(0)`.
 * @param params.mask - Token attention mask (`Uint8Array` matching `tokens`).
 * @param params.noise - Seeded noise prior
 *   (`Float32Array` of length `hparams.chunkSize * hparams.maxActionDim`).
 *   Optional for SmolVLA (addon samples its own prior when omitted).
 *   Required for π₀.₅, GR00T and Diffusion Policy.
 * @param options - Optional RPC options (timeout, profiling, force new connection).
 * @returns A `VlaClientRunResult` with the produced `actions` Float32Array
 *   (length `chunkSize * actionDim`), the corresponding `chunkSize` /
 *   `actionDim` returned by the addon, and optional per-stage `stats`. The
 *   promise carries `requestId` synchronously for `cancel({ requestId })`.
 *
 * @example
 * ```typescript
 * import { loadModel, vla, vlaPreprocessImage, vlaPadState, vlaHparams } from "@qvac/sdk";
 *
 * const modelId = await loadModel({ modelSrc: "/path/to/smolvla.gguf", modelType: "vla" });
 * const { hparams } = await vlaHparams({ modelId });
 * const size = hparams.visionImageSize;
 * const front = vlaPreprocessImage(frontPixels, frontW, frontH, { size });
 * const wrist = vlaPreprocessImage(wristPixels, wristW, wristH, { size });
 * const state = vlaPadState(robotState, hparams.maxStateDim);
 * const tokens = new Int32Array(hparams.tokenizerMaxLength);
 * const mask = new Uint8Array(hparams.tokenizerMaxLength);
 * // ...tokenize the instruction into tokens/mask...
 * const { actions } = await vla({
 *   modelId, images: [front, wrist], imgWidth: size, imgHeight: size,
 *   state, tokens, mask,
 * });
 * ```
 */
export function vla(
  params: VlaClientRunParams,
  options?: RPCOptions
): Promise<VlaClientRunResult> & { requestId: string } {
  const requestId = generateClientRequestId()
  return decoratePromise(runVla(params, requestId, options), { requestId })
}

async function runVla(
  params: VlaClientRunParams,
  requestId: string,
  options?: RPCOptions
): Promise<VlaClientRunResult> {
  const wireRequest: VlaRunRequest = {
    type: 'vlaRun',
    modelId: params.modelId,
    images: params.images.map((img) => encodeBase64(bytesOf(img))),
    imgWidth: params.imgWidth,
    imgHeight: params.imgHeight,
    state: encodeBase64(bytesOf(params.state)),
    tokens: encodeBase64(bytesOf(params.tokens)),
    mask: encodeBase64(bytesOf(params.mask)),
    ...(params.noise !== undefined && {
      noise: encodeBase64(bytesOf(params.noise))
    })
  }

  const result = await invokePlugin<VlaRunResponse, VlaRunRequest>(
    {
      modelId: params.modelId,
      handler: VLA_RUN_HANDLER,
      params: wireRequest,
      requestId
    },
    options
  )

  const parsed = vlaRunResponseSchema.parse(result)
  return {
    actions: f32FromBase64(parsed.actions),
    actionDim: parsed.actionDim,
    chunkSize: parsed.chunkSize,
    ...(parsed.stats && { stats: parsed.stats })
  }
}

/**
 * Fetch the loaded VLA model's hyperparameters and the active ggml backend
 * name. Useful to size token / state / noise buffers before calling `vla()`.
 *
 * @param params - Identifier of the loaded VLA model.
 * @returns The model's hparams and the human-readable backend name
 *   (`"CPU"` / `"Vulkan"` / `"Metal"` / `"OpenCL"` / `null` if the addon
 *   has not surfaced one).
 */
export async function vlaHparams(
  params: {
    modelId: string
  },
  options?: RPCOptions
): Promise<{ hparams: VlaHparams; backendName: string | null }> {
  const wireRequest: VlaHparamsRequest = {
    type: 'vlaHparams',
    modelId: params.modelId
  }
  const result = await invokePlugin<VlaHparamsResponse, VlaHparamsRequest>(
    {
      modelId: params.modelId,
      handler: VLA_HPARAMS_HANDLER,
      params: wireRequest
    },
    options
  )
  return vlaHparamsResponseSchema.parse(result)
}

/**
 * Switch a loaded multi-embodiment GR00T model to another embodiment shipped
 * in the same GGUF — no reload, only that embodiment's weight rows are re-read.
 *
 * The returned hparams follow the newly active embodiment: re-read
 * `numCameras` (and re-size buffers if needed) before the next `vla()` call.
 * `selectedEmbodimentTag` / `selectedEmbodimentCatId` report what was
 * resolved. Selecting by `catId` reports that id's canonical tag, which may
 * differ from the alias used to select — the id is the stable identity.
 *
 * Rejects (leaving the current embodiment active) for a non-GR00T or
 * single-embodiment model, an unknown tag or `cat_id`, one not stored in the
 * GGUF, an embodiment with no known camera count and no `numCameras`
 * override, or while an inference response is still pending — await the
 * in-flight `vla()` call first.
 *
 * @param params.modelId - Identifier of the loaded VLA model.
 * @param params.embodiment - The embodiment to activate: a tag string, a
 *   numeric `cat_id` (0..31), or `{ tag | catId, numCameras }` where
 *   `numCameras` overrides the camera count stored in the GGUF.
 * @returns The refreshed model hparams after the switch.
 *
 * @example
 * ```typescript
 * import { loadModel, vlaSetEmbodiment, vlaHparams } from "@qvac/sdk";
 *
 * const modelId = await loadModel({
 *   modelSrc: "/path/to/groot-multi.gguf",
 *   modelType: "vla",
 *   modelConfig: { embodiment: "libero_sim" }, // initial selection at load
 * });
 * const { hparams } = await vlaSetEmbodiment({ modelId, embodiment: "real_droid" });
 * console.log(hparams.selectedEmbodimentTag, hparams.numCameras);
 * ```
 */
export async function vlaSetEmbodiment(
  params: {
    modelId: string
    embodiment: VlaEmbodimentSelection
  },
  options?: RPCOptions
): Promise<{ hparams: VlaHparams }> {
  const wireRequest: VlaSetEmbodimentRequest = {
    type: 'vlaSetEmbodiment',
    modelId: params.modelId,
    embodiment: params.embodiment
  }
  const result = await invokePlugin<VlaSetEmbodimentResponse, VlaSetEmbodimentRequest>(
    {
      modelId: params.modelId,
      handler: VLA_SET_EMBODIMENT_HANDLER,
      params: wireRequest
    },
    options
  )
  return vlaSetEmbodimentResponseSchema.parse(result)
}
