/**
 * Pure-JS helpers for preparing VLA inference inputs on the client side.
 *
 * Mirrors `preprocessImage` / `padState` / `DEFAULT_IMAGE_SIZE` and the
 * MolmoAct2 `preprocessMolmoAct2Image` / `MOLMOACT2_*` constants from
 * `@qvac/vla-ggml/addon.js`. Kept inlined (not re-exported from the addon)
 * so the SDK's client surface never loads the addon's native binding —
 * consumers running under Node / Bun / Expo without VLA prebuilds can still
 * use the SDK to drive a remote VLA worker.
 *
 * This file is a verbatim port of the addon's JS implementation; keep them
 * in sync so the wire-format tensors stay byte-identical regardless of
 * where preprocessing runs (consumer process vs worker vs addon).
 */

/** Default vision tower image size used by SmolVLA-LIBERO. */
export const VLA_DEFAULT_IMAGE_SIZE = 512

type PixelsInput = Float32Array | Uint8Array | number[]
type ImageLayout = 'hwc' | 'chw'

export interface VlaPreprocessImageOptions {
  size?: number
  layout?: ImageLayout
  /**
   * Skip the [0,255] vs [0,1] auto-detection heuristic when the caller knows
   * the range. `1` = pixels already in [0,1] (no rescale). `1/255` = pixels
   * in [0,255] (rescale to [0,1]). Any other value (including the literal
   * `'auto'`) falls back to the heuristic.
   */
  scale?: number | 'auto'
}

function detectScale(pixels: PixelsInput): number {
  if (pixels instanceof Uint8Array) return 1 / 255
  // Float/Number arrays: scan a small window to decide whether it's [0,255] or [0,1].
  const limit = Math.min(pixels.length, 256)
  let maxVal = 0
  for (let i = 0; i < limit; i++) {
    const v = pixels[i] as number
    if (v > maxVal) maxVal = v
  }
  return maxVal > 1.001 ? 1 / 255 : 1
}

/**
 * Resize + letterbox + normalize a camera frame to `(3, size, size)` Float32
 * in `[-1, 1]`. Drop-in equivalent of `@qvac/vla-ggml`'s `preprocessImage`.
 *
 * Letterbox places the resized content at the **bottom-right** with padding
 * at top/left (`padLeft = size - newW`, `padTop = size - newH`), matching
 * the reference smolvla.cpp behavior.
 *
 * @param pixels - RGB pixel values in HWC or CHW layout.
 * @param width - Source image width in pixels.
 * @param height - Source image height in pixels.
 * @param opts - Target size, source layout, and optional input-range scale.
 * @returns A normalized CHW tensor with shape `(3, size, size)`.
 * @throws {TypeError} When width or height is not a positive integer.
 * @throws {RangeError} When the pixel count does not match the dimensions.
 */
export function vlaPreprocessImage(
  pixels: PixelsInput,
  width: number,
  height: number,
  opts: VlaPreprocessImageOptions = {}
): Float32Array {
  const size = opts.size ?? VLA_DEFAULT_IMAGE_SIZE
  const layout: ImageLayout = opts.layout ?? 'hwc'

  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new TypeError('vlaPreprocessImage: width/height must be positive integers')
  }
  const expected = width * height * 3
  if (pixels.length !== expected) {
    throw new RangeError(
      `vlaPreprocessImage: expected ${expected} pixel values, got ${pixels.length}`
    )
  }

  const normalize = opts.scale === 1 || opts.scale === 1 / 255 ? opts.scale : detectScale(pixels)

  // Letterbox target size (aspect-ratio preserving).
  const ratio = Math.max(width / size, height / size)
  const newW = Math.max(1, Math.floor(width / ratio))
  const newH = Math.max(1, Math.floor(height / ratio))
  const padLeft = size - newW
  const padTop = size - newH
  const xScale = width / newW
  const yScale = height / newH

  // Output starts at -1 so the pad region is already in [-1, 1] and we only
  // need to overwrite the (newH × newW) inner region with the resized content.
  const out = new Float32Array(3 * size * size)
  out.fill(-1)

  const planeStride = size * size
  const widthHeight = width * height

  for (let yy = 0; yy < newH; yy++) {
    const yIn = (yy + 0.5) * yScale - 0.5
    const y0 = Math.max(0, Math.floor(yIn))
    const y1 = Math.min(height - 1, y0 + 1)
    const dy = Math.min(1, Math.max(0, yIn - y0))
    const dyInv = 1 - dy
    const outY = yy + padTop

    for (let xx = 0; xx < newW; xx++) {
      const xIn = (xx + 0.5) * xScale - 0.5
      const x0 = Math.max(0, Math.floor(xIn))
      const x1 = Math.min(width - 1, x0 + 1)
      const dx = Math.min(1, Math.max(0, xIn - x0))
      const dxInv = 1 - dx
      const outX = xx + padLeft

      const w00 = dxInv * dyInv
      const w10 = dx * dyInv
      const w01 = dxInv * dy
      const w11 = dx * dy

      const outIdx = outY * size + outX

      if (layout === 'hwc') {
        const i00 = (y0 * width + x0) * 3
        const i10 = (y0 * width + x1) * 3
        const i01 = (y1 * width + x0) * 3
        const i11 = (y1 * width + x1) * 3
        for (let c = 0; c < 3; c++) {
          const v =
            (pixels[i00 + c] as number) * w00 +
            (pixels[i10 + c] as number) * w10 +
            (pixels[i01 + c] as number) * w01 +
            (pixels[i11 + c] as number) * w11
          // Apply scale and shift into [-1, 1] in one fused multiply-add.
          out[c * planeStride + outIdx] = v * normalize * 2 - 1
        }
      } else {
        for (let c = 0; c < 3; c++) {
          const plane = c * widthHeight
          const v =
            (pixels[plane + y0 * width + x0] as number) * w00 +
            (pixels[plane + y0 * width + x1] as number) * w10 +
            (pixels[plane + y1 * width + x0] as number) * w01 +
            (pixels[plane + y1 * width + x1] as number) * w11
          out[c * planeStride + outIdx] = v * normalize * 2 - 1
        }
      }
    }
  }

  return out
}

/**
 * Zero-pad a state vector to `targetDim`. Extra entries are zero-initialised;
 * input longer than `targetDim` raises. Mirrors how smolvla.cpp expects the
 * state tensor (`max_state_dim` = 32 by default).
 *
 * @param state - Robot state values to copy into the padded tensor.
 * @param targetDim - Required output dimension (default: 32).
 * @returns A `Float32Array` of exactly `targetDim` values.
 * @throws {TypeError} When `targetDim` is not a positive integer.
 * @throws {RangeError} When `state` is longer than `targetDim`.
 */
export function vlaPadState(state: ArrayLike<number>, targetDim: number = 32): Float32Array {
  if (!Number.isInteger(targetDim) || targetDim <= 0) {
    throw new TypeError('vlaPadState: targetDim must be a positive integer')
  }
  if (state.length > targetDim) {
    throw new RangeError(`vlaPadState: input length ${state.length} exceeds targetDim ${targetDim}`)
  }
  const out = new Float32Array(targetDim)
  for (let i = 0; i < state.length; i++) out[i] = state[i] as number
  return out
}

/** Side of the square image the MolmoAct2 vision tower takes. */
export const VLA_MOLMOACT2_IMAGE_SIZE = 378

/** Side of one MolmoAct2 vision patch. */
export const VLA_MOLMOACT2_PATCH_SIZE = 14

const RGB_CHANNELS = 3
const UINT8_MAX = 255

interface BilinearAxis {
  lo: Int32Array
  hi: Int32Array
  wLo: Float32Array
  wHi: Float32Array
}

// One axis of torch's bilinear resize with align_corners=False and no
// antialias, in float32 as torch computes it. A product that feeds a sum is
// left unrounded (a fused multiply-add), which keeps the output bit-identical
// to the checkpoint's reference dump.
function bilinearAxis(inSize: number, outSize: number): BilinearAxis {
  const lo = new Int32Array(outSize)
  const hi = new Int32Array(outSize)
  const wLo = new Float32Array(outSize)
  const wHi = new Float32Array(outSize)
  const scale = Math.fround(inSize / outSize)
  for (let i = 0; i < outSize; i++) {
    if (inSize === outSize) {
      // torch copies when the sizes match instead of computing a coordinate.
      lo[i] = i
      hi[i] = i
      wLo[i] = 1
      continue
    }
    const src = Math.max(0, Math.fround(scale * Math.fround(i + 0.5) - 0.5))
    const idx = Math.min(Math.floor(src), inSize - 1)
    const frac = Math.min(1, Math.max(0, Math.fround(src - idx)))
    lo[i] = idx
    hi[i] = Math.min(idx + 1, inSize - 1)
    wHi[i] = frac
    wLo[i] = Math.fround(1 - frac)
  }
  return { lo, hi, wLo, wHi }
}

// torch.round: halfway cases go to the even integer. `v` is never negative.
function roundHalfToEven(v: number): number {
  const up = Math.round(v)
  return up - v === 0.5 && up % 2 !== 0 ? up - 1 : up
}

/**
 * Turn one RGB camera frame into the patch buffer MolmoAct2 takes as an
 * `images` entry. Drop-in equivalent of `@qvac/vla-ggml`'s
 * `preprocessMolmoAct2Image`, which follows the checkpoint's Hugging Face
 * image processor: stretch to 378x378 (bilinear, no antialias, no letterbox,
 * aspect ratio not kept), round back to uint8, map to `[-1, 1]` and cut into
 * 14x14 patches.
 *
 * The result has `729 * 588` floats, which is `hparams.imagePatchElems` for a
 * MolmoAct2 model: patches in row-major grid order, and inside a patch rows,
 * then columns, then RGB.
 *
 * @param pixels - RGB bytes, row-major `height x width x 3`.
 * @param width - Source image width in pixels.
 * @param height - Source image height in pixels.
 * @returns The patch buffer for one camera.
 * @throws {TypeError} When `pixels` is not a `Uint8Array` or
 *   `Uint8ClampedArray`, or width or height is not a positive integer.
 * @throws {RangeError} When the pixel count does not match the dimensions.
 */
export function vlaPreprocessMolmoAct2Image(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): Float32Array {
  if (!(pixels instanceof Uint8Array || pixels instanceof Uint8ClampedArray)) {
    throw new TypeError(
      'vlaPreprocessMolmoAct2Image: pixels must be a Uint8Array or Uint8ClampedArray of RGB bytes'
    )
  }
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new TypeError('vlaPreprocessMolmoAct2Image: width/height must be positive integers')
  }
  const expected = width * height * RGB_CHANNELS
  if (pixels.length !== expected) {
    throw new RangeError(
      `vlaPreprocessMolmoAct2Image: expected ${expected} pixel values, got ${pixels.length}`
    )
  }

  const size = VLA_MOLMOACT2_IMAGE_SIZE
  const patch = VLA_MOLMOACT2_PATCH_SIZE
  const grid = size / patch
  const patchElems = patch * patch * RGB_CHANNELS
  const rows = bilinearAxis(height, size)
  const cols = bilinearAxis(width, size)

  // The processor computes level / 255 * 2 - 1 in float32.
  const levelToUnit = new Float32Array(UINT8_MAX + 1)
  for (let level = 0; level <= UINT8_MAX; level++) {
    levelToUnit[level] = Math.fround(level / UINT8_MAX) * 2 - 1
  }

  const out = new Float32Array(grid * grid * patchElems)
  for (let y = 0; y < size; y++) {
    const top = (rows.lo[y] as number) * width
    const bottom = (rows.hi[y] as number) * width
    const wTop = rows.wLo[y] as number
    const wBottom = rows.wHi[y] as number
    const patchRow = Math.floor(y / patch) * grid
    const inPatchRow = (y % patch) * patch
    for (let x = 0; x < size; x++) {
      const left = cols.lo[x] as number
      const right = cols.hi[x] as number
      const wLeft = cols.wLo[x] as number
      const wRight = cols.wHi[x] as number
      const i00 = (top + left) * RGB_CHANNELS
      const i01 = (top + right) * RGB_CHANNELS
      const i10 = (bottom + left) * RGB_CHANNELS
      const i11 = (bottom + right) * RGB_CHANNELS
      const outIdx =
        (patchRow + Math.floor(x / patch)) * patchElems + (inPatchRow + (x % patch)) * RGB_CHANNELS
      for (let c = 0; c < RGB_CHANNELS; c++) {
        const upper = Math.fround(
          wLeft * (pixels[i00 + c] as number) + Math.fround(wRight * (pixels[i01 + c] as number))
        )
        const lower = Math.fround(
          wLeft * (pixels[i10 + c] as number) + Math.fround(wRight * (pixels[i11 + c] as number))
        )
        const value = Math.fround(wTop * upper + Math.fround(wBottom * lower))
        // Float32 weights can sum a hair above 1, so clip as the processor does.
        out[outIdx + c] = levelToUnit[Math.min(UINT8_MAX, roundHalfToEven(value))] as number
      }
    }
  }
  return out
}
