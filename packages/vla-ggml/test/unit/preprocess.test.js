'use strict'

const test = require('brittle')
const fs = require('bare-fs')
const process = require('bare-process')
const {
  preprocessImage,
  padState,
  preprocessMolmoAct2Image,
  MOLMOACT2_IMAGE_SIZE,
  MOLMOACT2_PATCH_SIZE
} = require('../../addon.js')
// Written by scripts/generate_molmoact2_preprocess_reference.py from the
// checkpoint's own image processor.
const molmoReference = require('./fixtures/molmoact2-preprocess-reference.json')

test('preprocessImage: output length is 3 * size * size', (t) => {
  const src = new Uint8Array(4 * 4 * 3)
  const out = preprocessImage(src, 4, 4, { size: 8 })
  t.is(out.length, 3 * 8 * 8)
  t.ok(out instanceof Float32Array)
})

test('preprocessImage: normalizes uint8 pixels into [-1, 1]', (t) => {
  // 2×4 source letterboxed into 4×4 — padLeft=2 so out[0] falls in the pad.
  const src = new Uint8Array(2 * 4 * 3).fill(255)
  const out = preprocessImage(src, 2, 4, { size: 4 })
  let max = -Infinity
  for (const v of out) if (v > max) max = v
  t.ok(max > 0.99, 'max should be near +1')
  // Padded region must be -1 (0 normalised * 2 - 1).
  t.is(out[0], -1)
})

test('preprocessImage: aspect-ratio letterbox leaves padded region', (t) => {
  // 8×4 source -> target 8. Ratio = 1, new_w = 8, new_h = 4 -> pad_top = 4.
  const src = new Uint8Array(8 * 4 * 3).fill(128)
  const out = preprocessImage(src, 8, 4, { size: 8 })
  // Top-left should be padded (-1), bottom-half should have content.
  t.is(out[0], -1)
  const bottomRowIdx = (8 - 1) * 8 // plane 0, last row start
  t.ok(out[bottomRowIdx] > -1, 'bottom rows should contain resized pixels')
})

test('preprocessImage: rejects mismatched length', (t) => {
  let err = null
  try {
    preprocessImage(new Uint8Array(10), 4, 4)
  } catch (e) {
    err = e
  }
  t.ok(err && /expected 48/.test(err.message))
})

test('padState: zero-pads to target dim', (t) => {
  const out = padState([0.5, -0.25, 1.0], 8)
  t.ok(out instanceof Float32Array)
  t.is(out.length, 8)
  t.alike(Array.from(out.subarray(0, 3)), [0.5, -0.25, 1.0])
  for (let i = 3; i < 8; i++) t.is(out[i], 0)
})

test('padState: rejects longer-than-target input', (t) => {
  let err = null
  try {
    padState([1, 2, 3, 4, 5], 4)
  } catch (e) {
    err = e
  }
  t.ok(err && /exceeds targetDim/.test(err.message))
})

// ── preprocessMolmoAct2Image ────────────────────────────────────────────────

const RGB_CHANNELS = 3
const UINT8_MAX = 255
const MOLMO_GRID = MOLMOACT2_IMAGE_SIZE / MOLMOACT2_PATCH_SIZE
const MOLMO_PATCH_ELEMS = MOLMOACT2_PATCH_SIZE * MOLMOACT2_PATCH_SIZE * RGB_CHANNELS
const MOLMO_OUT_LEN = MOLMO_GRID * MOLMO_GRID * MOLMO_PATCH_ELEMS

// Same images as synthetic_image() in the generator script.
function syntheticImage(kind, width, height, seed) {
  const out = new Uint8Array(width * height * RGB_CHANNELS)
  if (kind === 'noise') {
    const { multiplier, shift } = molmoReference.noise
    for (let i = 0; i < out.length; i++) {
      out[i] = Math.imul(i + seed, multiplier | 0) >>> shift
    }
    return out
  }
  const { stepX, stepY, stepC } = molmoReference.ramp
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < RGB_CHANNELS; c++) {
        out[(y * width + x) * RGB_CHANNELS + c] = x * stepX + y * stepY + c * stepC
      }
    }
  }
  return out
}

// [-1, 1] back to the uint8 level it came from.
function toLevel(v) {
  return Math.round(((v + 1) / 2) * UINT8_MAX)
}

function fnv1a32(levels) {
  const { offsetBasis, prime } = molmoReference.fnv1a32
  let h = offsetBasis
  for (let i = 0; i < levels.length; i++) {
    h = Math.imul(h ^ levels[i], prime) >>> 0
  }
  return h
}

for (const ref of molmoReference.cases) {
  test(`preprocessMolmoAct2Image: ${ref.name} matches the HF processor`, (t) => {
    const src = syntheticImage(ref.kind, ref.width, ref.height, ref.seed)
    const out = preprocessMolmoAct2Image(src, ref.width, ref.height)
    t.ok(out instanceof Float32Array)
    t.is(out.length, ref.levels)
    const levels = new Uint8Array(out.length)
    let sum = 0
    for (let i = 0; i < out.length; i++) {
      levels[i] = toLevel(out[i])
      sum += levels[i]
    }
    // The sum says how far off a mismatch is; the hash is the gate.
    t.is(sum, ref.levelSum, 'sum of uint8 levels')
    t.is(fnv1a32(levels), ref.fnv1a32, 'every uint8 level equals the processor output')
  })
}

test('preprocessMolmoAct2Image: output is 729 patches of 588, rows then columns then RGB', (t) => {
  // Same-size input is copied, so each output value can be traced to its pixel.
  const size = MOLMOACT2_IMAGE_SIZE
  const src = syntheticImage('noise', size, size, 0)
  const out = preprocessMolmoAct2Image(src, size, size)
  t.is(out.length, MOLMO_OUT_LEN)
  // A pixel away from every edge, in neither the first patch row nor column.
  const y = 3 * MOLMOACT2_PATCH_SIZE + 5
  const x = 20 * MOLMOACT2_PATCH_SIZE + 9
  for (let c = 0; c < RGB_CHANNELS; c++) {
    const patchIdx =
      Math.floor(y / MOLMOACT2_PATCH_SIZE) * MOLMO_GRID + Math.floor(x / MOLMOACT2_PATCH_SIZE)
    const inPatch =
      ((y % MOLMOACT2_PATCH_SIZE) * MOLMOACT2_PATCH_SIZE + (x % MOLMOACT2_PATCH_SIZE)) *
        RGB_CHANNELS +
      c
    t.is(
      toLevel(out[patchIdx * MOLMO_PATCH_ELEMS + inPatch]),
      src[(y * size + x) * RGB_CHANNELS + c]
    )
  }
  const black = preprocessMolmoAct2Image(new Uint8Array(size * size * RGB_CHANNELS), size, size)
  const white = preprocessMolmoAct2Image(
    new Uint8Array(size * size * RGB_CHANNELS).fill(UINT8_MAX),
    size,
    size
  )
  t.is(black[0], -1)
  t.is(white[0], 1)
})

test('preprocessMolmoAct2Image: rejects bad input', (t) => {
  const w = 4
  const h = 2
  const ok = new Uint8Array(w * h * RGB_CHANNELS)
  t.exception.all(() => preprocessMolmoAct2Image(new Float32Array(ok.length), w, h), TypeError)
  t.exception.all(() => preprocessMolmoAct2Image(ok, 0, h), TypeError)
  t.exception.all(() => preprocessMolmoAct2Image(ok, w, h + 0.5), TypeError)
  t.exception.all(() => preprocessMolmoAct2Image(ok.subarray(1), w, h), RangeError)
  t.ok(preprocessMolmoAct2Image(new Uint8ClampedArray(ok.length), w, h).length === MOLMO_OUT_LEN)
})

// The reference dump itself: fixture.images_u8 through the helper against
// proc.pixel_values. It needs the two dump files (348 KB and 238 MB), so it
// runs only where the same env vars as the C++ parity tests are set.
const MOLMO_FIXTURE = process.env.MOLMOACT2_TEST_FIXTURE
const MOLMO_ACTIVATIONS = process.env.MOLMOACT2_TEST_ACTIVATIONS
// Gate against the dump: no value more than one uint8 level off, and at least
// this share identical. Torch builds differ on rounding ties (see addon.ts).
const DUMP_MAX_LEVEL_DIFF = 1
const DUMP_MIN_EXACT_SHARE = 0.999

// One tensor out of a safetensors file, without reading the rest of it.
function readSafetensor(path, name) {
  const HEADER_LEN_BYTES = 8
  const fd = fs.openSync(path, 'r')
  try {
    const lenBuf = Buffer.alloc(HEADER_LEN_BYTES)
    fs.readSync(fd, lenBuf, 0, HEADER_LEN_BYTES, 0)
    const headerLen = Number(lenBuf.readBigUInt64LE(0))
    const headerBuf = Buffer.alloc(headerLen)
    fs.readSync(fd, headerBuf, 0, headerLen, HEADER_LEN_BYTES)
    const rec = JSON.parse(headerBuf.toString('utf8'))[name]
    if (!rec) throw new Error(`safetensors: missing tensor '${name}' in ${path}`)
    const byteLen = rec.data_offsets[1] - rec.data_offsets[0]
    const data = Buffer.alloc(byteLen)
    fs.readSync(fd, data, 0, byteLen, HEADER_LEN_BYTES + headerLen + rec.data_offsets[0])
    return { shape: rec.shape, dtype: rec.dtype, data }
  } finally {
    fs.closeSync(fd)
  }
}

test(
  'preprocessMolmoAct2Image: reference dump images match proc.pixel_values',
  { skip: !MOLMO_FIXTURE || !MOLMO_ACTIVATIONS },
  (t) => {
    const images = readSafetensor(MOLMO_FIXTURE, 'fixture.images_u8')
    const ref = readSafetensor(MOLMO_ACTIVATIONS, 'proc.pixel_values')
    t.is(images.dtype, 'U8')
    t.is(ref.dtype, 'F32')
    const [numCameras, height, width] = images.shape
    t.alike(ref.shape, [numCameras, MOLMO_GRID * MOLMO_GRID, MOLMO_PATCH_ELEMS])
    const refValues = new Float32Array(
      ref.data.buffer,
      ref.data.byteOffset,
      ref.data.byteLength / Float32Array.BYTES_PER_ELEMENT
    )
    const perImage = width * height * RGB_CHANNELS
    for (let cam = 0; cam < numCameras; cam++) {
      const src = new Uint8Array(
        images.data.buffer,
        images.data.byteOffset + cam * perImage,
        perImage
      )
      const out = preprocessMolmoAct2Image(src, width, height)
      let exact = 0
      let maxDiff = 0
      for (let i = 0; i < out.length; i++) {
        const diff = Math.abs(toLevel(out[i]) - toLevel(refValues[cam * MOLMO_OUT_LEN + i]))
        if (diff === 0) exact++
        if (diff > maxDiff) maxDiff = diff
      }
      const share = exact / out.length
      t.comment(`camera ${cam}: max level diff ${maxDiff}, exact ${(share * 100).toFixed(4)}%`)
      t.ok(maxDiff <= DUMP_MAX_LEVEL_DIFF, `camera ${cam}: max diff ${maxDiff} uint8 levels`)
      t.ok(share >= DUMP_MIN_EXACT_SHARE, `camera ${cam}: ${share} of values exact`)
    }
  }
)
