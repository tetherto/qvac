import { getModel } from '@/runtime/model-registry'
import {
  type PluginHandlerContext,
  type VlaRunRequest,
  type VlaRunResponse,
  type VlaStats
} from '@/schemas/index'
import { decodeBase64, encodeBase64 } from '@/utils/encoding'
import { PluginRequestValidationFailedError } from '@/errors/index'

interface VlaRunNative {
  await(): Promise<{
    actions: Float32Array
    stats?: Record<string, number>
  }>
  cancel(): Promise<void>
}

interface RgbImage {
  pixels: Uint8Array
  width: number
  height: number
}

interface VlaModelLike {
  run(input: {
    images: Float32Array[]
    imgWidth: number
    imgHeight: number
    state: Float32Array
    tokens: Int32Array
    mask: Uint8Array
    noise?: Float32Array
    adaptiveDepth?: boolean
    depthImage?: RgbImage
    depthCache?: { image: RgbImage; depthBins: Int32Array }
  }): Promise<VlaRunNative>
  hparams: {
    actionDim: number
    chunkSize: number
    architecture?: string
    depthReasoning?: boolean
  } | null
  lastDepthBins(): Int32Array | null
  lastDepthCache(): { image: RgbImage; depthBins: Int32Array } | null
}

function f32FromBase64(b64: string): Float32Array {
  const bytes = decodeBase64(b64)
  // ArrayBuffer view must be aligned; copy if needed.
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
    return new Float32Array(bytes.buffer)
  }
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return new Float32Array(copy.buffer)
}

function i32FromBase64(b64: string): Int32Array {
  const bytes = decodeBase64(b64)
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
    return new Int32Array(bytes.buffer)
  }
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return new Int32Array(copy.buffer)
}

function u8FromBase64(b64: string): Uint8Array {
  return decodeBase64(b64)
}

function rgbFromWire(image: { pixels: string; width: number; height: number }): RgbImage {
  return { pixels: u8FromBase64(image.pixels), width: image.width, height: image.height }
}

function toBase64(arr: Float32Array | Int32Array): string {
  return encodeBase64(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength))
}

function pickStats(raw: unknown): VlaStats | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const out: VlaStats = {}
  if (typeof r['vision_ms'] === 'number') out.visionMs = r['vision_ms']
  if (typeof r['prefill_compute_ms'] === 'number') out.prefillComputeMs = r['prefill_compute_ms']
  if (typeof r['prefill_total_ms'] === 'number') out.prefillTotalMs = r['prefill_total_ms']
  if (typeof r['ode_ms'] === 'number') out.odeMs = r['ode_ms']
  if (typeof r['depth_ms'] === 'number') out.depthMs = r['depth_ms']
  if (typeof r['total_ms'] === 'number') out.totalTime = r['total_ms']
  if (typeof r['backendDevice'] === 'number') out.backendDevice = r['backendDevice']
  return Object.keys(out).length > 0 ? out : undefined
}

// MolmoAct2-Think's depth map. Read right after the run settles: the addon
// refuses a second run while one is in flight, and the next run replaces the
// map. The cache's frame is the request's own depthImage, so only the fact
// that a cache exists goes back and the client pairs it with that frame.
function depthOutputs(
  model: VlaModelLike,
  depthReasoning: boolean
): Pick<VlaRunResponse, 'depthBins' | 'depthCacheReady'> {
  if (!depthReasoning) return {}
  const bins = model.lastDepthBins()
  if (!bins) return {}
  return {
    depthBins: toBase64(bins),
    depthCacheReady: model.lastDepthCache() !== null
  }
}

export async function vlaRun(
  request: VlaRunRequest,
  _inputStream?: AsyncIterable<unknown>,
  context?: PluginHandlerContext
): Promise<VlaRunResponse> {
  const model = getModel(request.modelId) as unknown as VlaModelLike

  const images = request.images.map(f32FromBase64)
  const state = f32FromBase64(request.state)
  const tokens = i32FromBase64(request.tokens)
  // Diffusion Policy is the only model without an instruction. SmolVLA's native
  // code accepts an empty prompt and returns actions, so refuse it here for all
  // the others.
  if (tokens.length === 0 && model.hparams?.architecture !== 'diffusion_policy') {
    throw new PluginRequestValidationFailedError(
      'vlaRun',
      'tokens must not be empty: the model takes a tokenized instruction'
    )
  }
  const mask = u8FromBase64(request.mask)
  const noise = request.noise ? f32FromBase64(request.noise) : undefined

  const response = await model.run({
    images,
    imgWidth: request.imgWidth,
    imgHeight: request.imgHeight,
    state,
    tokens,
    mask,
    ...(noise && { noise }),
    ...(request.adaptiveDepth !== undefined && { adaptiveDepth: request.adaptiveDepth }),
    ...(request.depthImage && { depthImage: rgbFromWire(request.depthImage) }),
    ...(request.depthCache && {
      depthCache: {
        image: rgbFromWire(request.depthCache.image),
        depthBins: i32FromBase64(request.depthCache.depthBins)
      }
    })
  })

  // The addon exposes a model-wide hard cancel; the engine registers the
  // invoke, so the abort arrives on the context signal.
  const signal = context?.signal
  const onAbort = () => {
    response.cancel().catch(() => {})
  }
  if (signal?.aborted) onAbort()
  else signal?.addEventListener('abort', onAbort, { once: true })

  let result: Awaited<ReturnType<VlaRunNative['await']>>
  try {
    result = await response.await()
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
  const hp = model.hparams
  if (!hp) {
    throw new Error('VLA model hparams unavailable after run')
  }

  const stats = pickStats(result.stats)
  return {
    actions: toBase64(result.actions),
    actionDim: hp.actionDim,
    chunkSize: hp.chunkSize,
    ...(stats && { stats }),
    ...depthOutputs(model, hp.depthReasoning === true)
  }
}
