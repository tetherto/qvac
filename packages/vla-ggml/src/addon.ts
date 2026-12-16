// Pure-JS preprocessing helpers. No dependency on the native
// `.bare` addon, so CI's `ts-checks` job (which runs `test:unit --if-present`
// without a native build) can exercise these without ADDON_NOT_FOUND failures.

export const DEFAULT_IMAGE_SIZE = 512;

export interface PreprocessImageOptions {
  size?: number;
  layout?: "hwc" | "chw";
  /**
   * Pixel-range hint that skips the [0,255] vs [0,1] auto-detection
   * heuristic. Pass `1` if pixels are already in [0,1] (no rescale),
   * pass `1/255` if pixels are in [0,255] (rescale to [0,1]). Anything
   * else (including the literal `'auto'`) falls back to the heuristic.
   * Typed as `number | 'auto'` because TS literal types can't represent
   * `1/255` directly.
   */
  scale?: number | "auto";
}

/**
 * Resize + letterbox-pad an HWC or CHW image to `size × size`, then normalize
 * from [0, 1] (or [0, 255]) to [-1, 1]. Output is a contiguous CHW Float32Array
 * of length 3 * size * size — the format smolvla.cpp's SigLIP encoder expects.
 *
 * Matches the reference implementation in smolvla_ggml.py#preprocess_image:
 * ratio = max(w/size, h/size), resize with bilinear, left/top pad with 0,
 * scale to [-1, 1]. The pad region is filled with -1 (= 0 shifted into [-1, 1]).
 *
 * Bilinear resize, letterbox-pad and the [0,1]→[-1,1] shift run as a single
 * pass over the output buffer; no `src` / `resized` intermediates are allocated
 * (each call needs only the final 3*size*size Float32Array). Per-output-pixel
 * coordinates are computed once and shared across the three channels.
 *
 * @param pixels - source pixels
 * @param width - source width
 * @param height - source height
 * @param opts
 *   `scale` skips the [0,255] vs [0,1] heuristic when the caller knows the
 *   range (`1` = pixels already in [0,1], `1/255` = pixels in [0,255]).
 */
export function preprocessImage(
  pixels: Float32Array | Uint8Array | number[],
  width: number,
  height: number,
  opts: PreprocessImageOptions = {},
): Float32Array {
  const size = opts.size ?? DEFAULT_IMAGE_SIZE;
  const layout = opts.layout ?? "hwc";

  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new TypeError(
      "preprocessImage: width/height must be positive integers",
    );
  }
  const expected = width * height * 3;
  if (pixels.length !== expected) {
    throw new RangeError(
      `preprocessImage: expected ${expected} pixel values, got ${pixels.length}`,
    );
  }

  const normalize =
    opts.scale === 1 || opts.scale === 1 / 255
      ? opts.scale
      : detectScale(pixels);

  // Letterbox target size (aspect-ratio preserving).
  const ratio = Math.max(width / size, height / size);
  const newW = Math.max(1, Math.floor(width / ratio));
  const newH = Math.max(1, Math.floor(height / ratio));
  const padLeft = size - newW;
  const padTop = size - newH;
  const xScale = width / newW;
  const yScale = height / newH;

  // Output starts at -1 so the pad region is already in [-1, 1] and we only
  // need to overwrite the (newH × newW) inner region with the resized content.
  const out = new Float32Array(3 * size * size);
  out.fill(-1);

  const planeStride = size * size;
  const widthHeight = width * height;

  for (let yy = 0; yy < newH; yy++) {
    const yIn = (yy + 0.5) * yScale - 0.5;
    const y0 = Math.max(0, Math.floor(yIn));
    const y1 = Math.min(height - 1, y0 + 1);
    const dy = Math.min(1, Math.max(0, yIn - y0));
    const dyInv = 1 - dy;
    const outY = yy + padTop;

    for (let xx = 0; xx < newW; xx++) {
      const xIn = (xx + 0.5) * xScale - 0.5;
      const x0 = Math.max(0, Math.floor(xIn));
      const x1 = Math.min(width - 1, x0 + 1);
      const dx = Math.min(1, Math.max(0, xIn - x0));
      const dxInv = 1 - dx;
      const outX = xx + padLeft;

      const w00 = dxInv * dyInv;
      const w10 = dx * dyInv;
      const w01 = dxInv * dy;
      const w11 = dx * dy;

      const outIdx = outY * size + outX;

      if (layout === "hwc") {
        const i00 = (y0 * width + x0) * 3;
        const i10 = (y0 * width + x1) * 3;
        const i01 = (y1 * width + x0) * 3;
        const i11 = (y1 * width + x1) * 3;
        for (let c = 0; c < 3; c++) {
          const v =
            pixels[i00 + c] * w00 +
            pixels[i10 + c] * w10 +
            pixels[i01 + c] * w01 +
            pixels[i11 + c] * w11;
          // Apply scale and shift into [-1, 1] in one fused multiply-add.
          out[c * planeStride + outIdx] = v * normalize * 2 - 1;
        }
      } else {
        for (let c = 0; c < 3; c++) {
          const plane = c * widthHeight;
          const v =
            pixels[plane + y0 * width + x0] * w00 +
            pixels[plane + y0 * width + x1] * w10 +
            pixels[plane + y1 * width + x0] * w01 +
            pixels[plane + y1 * width + x1] * w11;
          out[c * planeStride + outIdx] = v * normalize * 2 - 1;
        }
      }
    }
  }

  return out;
}

/** Side of the square image the MolmoAct2 vision tower takes. */
export const MOLMOACT2_IMAGE_SIZE = 378;
/** Side of one MolmoAct2 vision patch. */
export const MOLMOACT2_PATCH_SIZE = 14;

const RGB_CHANNELS = 3;
const UINT8_MAX = 255;

// One axis of torch's bilinear resize with align_corners=False and no
// antialias (upsample_bilinear2d on float32). The source coordinate and the
// weights go through float32 exactly as there, so a value that lands next to a
// rounding tie resolves the same way.
//
// Where a product feeds a sum below, the product is left unrounded: that is a
// fused multiply-add, which is how the arm64 torch build behind the reference
// dump evaluates these expressions. It makes the output bit-identical to that
// dump. A torch build that does not fuse them can differ by one uint8 level on
// a rounding tie (a handful of values per image).
function bilinearAxis(
  inSize: number,
  outSize: number,
): { lo: Int32Array; hi: Int32Array; wLo: Float32Array; wHi: Float32Array } {
  const lo = new Int32Array(outSize);
  const hi = new Int32Array(outSize);
  const wLo = new Float32Array(outSize);
  const wHi = new Float32Array(outSize);
  const scale = Math.fround(inSize / outSize);
  for (let i = 0; i < outSize; i++) {
    if (inSize === outSize) {
      // torch copies when the sizes match instead of computing a coordinate.
      lo[i] = i;
      hi[i] = i;
      wLo[i] = 1;
      continue;
    }
    // Pixel centres map onto pixel centres, hence the two half-pixel shifts.
    const src = Math.max(0, Math.fround(scale * Math.fround(i + 0.5) - 0.5));
    const idx = Math.min(Math.floor(src), inSize - 1);
    const frac = Math.min(1, Math.max(0, Math.fround(src - idx)));
    lo[i] = idx;
    hi[i] = Math.min(idx + 1, inSize - 1);
    wHi[i] = frac;
    wLo[i] = Math.fround(1 - frac);
  }
  return { lo, hi, wLo, wHi };
}

// torch.round: halfway cases go to the even integer. `v` is never negative.
function roundHalfToEven(v: number): number {
  const up = Math.round(v);
  return up - v === 0.5 && up % 2 !== 0 ? up - 1 : up;
}

/**
 * Turn one camera frame into the patch buffer MolmoAct2 takes in
 * `VlaRunInput.images`, as the checkpoint's Hugging Face image processor does
 * for uint8 input: stretch to 378x378 (no letterbox, aspect ratio not kept)
 * with bilinear sampling and no antialias, round back to uint8, map to
 * `[-1, 1]` with mean and std 0.5, then cut into 14x14 patches.
 *
 * The result has `729 * 588` floats: patches in row-major grid order, and
 * inside a patch rows, then columns, then RGB.
 *
 * @param pixels - RGB bytes, row-major `height x width x 3`
 * @param width - source width
 * @param height - source height
 */
export function preprocessMolmoAct2Image(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
): Float32Array {
  if (!(pixels instanceof Uint8Array || pixels instanceof Uint8ClampedArray)) {
    throw new TypeError(
      "preprocessMolmoAct2Image: pixels must be a Uint8Array or Uint8ClampedArray of RGB bytes",
    );
  }
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new TypeError(
      "preprocessMolmoAct2Image: width/height must be positive integers",
    );
  }
  const expected = width * height * RGB_CHANNELS;
  if (pixels.length !== expected) {
    throw new RangeError(
      `preprocessMolmoAct2Image: expected ${expected} pixel values, got ${pixels.length}`,
    );
  }

  const size = MOLMOACT2_IMAGE_SIZE;
  const patch = MOLMOACT2_PATCH_SIZE;
  const grid = size / patch;
  const patchElems = patch * patch * RGB_CHANNELS;
  const rows = bilinearAxis(height, size);
  const cols = bilinearAxis(width, size);

  // The processor computes level / 255 * 2 - 1 in float32.
  const levelToUnit = new Float32Array(UINT8_MAX + 1);
  for (let level = 0; level <= UINT8_MAX; level++) {
    levelToUnit[level] = Math.fround(level / UINT8_MAX) * 2 - 1;
  }

  const out = new Float32Array(grid * grid * patchElems);
  for (let y = 0; y < size; y++) {
    const top = rows.lo[y] * width;
    const bottom = rows.hi[y] * width;
    const wTop = rows.wLo[y];
    const wBottom = rows.wHi[y];
    const patchRow = Math.floor(y / patch) * grid;
    const inPatchRow = (y % patch) * patch;
    for (let x = 0; x < size; x++) {
      const left = cols.lo[x];
      const right = cols.hi[x];
      const wLeft = cols.wLo[x];
      const wRight = cols.wHi[x];
      const i00 = (top + left) * RGB_CHANNELS;
      const i01 = (top + right) * RGB_CHANNELS;
      const i10 = (bottom + left) * RGB_CHANNELS;
      const i11 = (bottom + right) * RGB_CHANNELS;
      const outIdx =
        (patchRow + Math.floor(x / patch)) * patchElems +
        (inPatchRow + (x % patch)) * RGB_CHANNELS;
      for (let c = 0; c < RGB_CHANNELS; c++) {
        const upper = Math.fround(
          wLeft * pixels[i00 + c] + Math.fround(wRight * pixels[i01 + c]),
        );
        const lower = Math.fround(
          wLeft * pixels[i10 + c] + Math.fround(wRight * pixels[i11 + c]),
        );
        const value = Math.fround(
          wTop * upper + Math.fround(wBottom * lower),
        );
        // Float32 weights can sum a hair above 1, so clip as the processor does.
        out[outIdx + c] =
          levelToUnit[Math.min(UINT8_MAX, roundHalfToEven(value))];
      }
    }
  }
  return out;
}

/**
 * Zero-pad a state vector to `targetDim`. Extra entries are zero-initialised;
 * input longer than `targetDim` raises. Mirrors how smolvla.cpp expects the
 * state tensor (`max_state_dim` = 32 by default).
 */
export function padState(
  state: ArrayLike<number>,
  targetDim = 32,
): Float32Array {
  if (!Number.isInteger(targetDim) || targetDim <= 0) {
    throw new TypeError("padState: targetDim must be a positive integer");
  }
  if (state.length > targetDim) {
    throw new RangeError(
      `padState: input length ${state.length} exceeds targetDim ${targetDim}`,
    );
  }
  const out = new Float32Array(targetDim);
  for (let i = 0; i < state.length; i++) out[i] = state[i];
  return out;
}

function detectScale(pixels: Float32Array | Uint8Array | number[]): number {
  if (pixels instanceof Uint8Array) return 1 / 255;
  // Float/Number arrays: scan a small window to decide whether it's [0,255] or [0,1].
  const limit = Math.min(pixels.length, 256);
  let maxVal = 0;
  for (let i = 0; i < limit; i++) {
    const v = pixels[i];
    if (v > maxVal) maxVal = v;
  }
  return maxVal > 1.001 ? 1 / 255 : 1;
}
