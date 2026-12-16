import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { VLA_MOLMOACT2_IMAGE_SIZE, vlaPreprocessMolmoAct2Image, type VlaHparams } from '@qvac/sdk'
import {
  VLA_FIELD_CODES,
  vlaActionsBody,
  vlaEmbodimentBody
} from '@/serve/extensions/default/schemas/vla'
import { buildRunParams } from '@/serve/extensions/default/routes/vla'
import { HttpError } from '@/serve/lib/http-error'
import { extensionErrorCodes } from '@/serve/core/extensions'
import openaiExtension from '@/serve/extensions/openai'
import defaultExtension from '@/serve/extensions/default'

const SIZE = 4
const HPARAMS: VlaHparams = {
  chunkSize: 2,
  actionDim: 3,
  maxActionDim: 4,
  maxStateDim: 6,
  tokenizerMaxLength: 5,
  visionImageSize: SIZE,
  numCameras: 2,
  stateInputMode: 'continuous',
  imageInputMode: 'pixels'
}

function pixels(width = 2, height = 2): { pixels: string; width: number; height: number } {
  return {
    pixels: Buffer.alloc(width * height * 3, 255).toString('base64'),
    width,
    height
  }
}

function tensor(values: number): { tensor: string } {
  return { tensor: Buffer.from(new Float32Array(values).fill(0.5).buffer).toString('base64') }
}

const BODY = { model: 'smolvla', images: [pixels(), pixels()], tokens: [7, 8, 9] }
const PI05: VlaHparams = { ...HPARAMS, stateInputMode: 'discrete' }
const NOISE = new Array(HPARAMS.chunkSize * HPARAMS.maxActionDim).fill(0)

function failedPaths(result: {
  success: boolean
  error?: { issues: Array<{ path: PropertyKey[] }> }
}): string[] {
  assert.equal(result.success, false)
  return result.error!.issues.map((i) => i.path.join('/'))
}

function httpCode(fn: () => unknown): string {
  try {
    fn()
  } catch (err) {
    assert.ok(err instanceof HttpError)
    return err.code
  }
  assert.fail('expected an HttpError')
}

describe('vlaActionsBody', () => {
  it('accepts pixel and tensor frames', () => {
    assert.equal(vlaActionsBody.safeParse(BODY).success, true)
    assert.equal(
      vlaActionsBody.safeParse({ ...BODY, images: [tensor(48), pixels()] }).success,
      true
    )
  })

  it('rejects a frame that is neither form, or is not base64', () => {
    assert.deepEqual(failedPaths(vlaActionsBody.safeParse({ ...BODY, images: [{}] })), ['images/0'])
    assert.deepEqual(
      failedPaths(vlaActionsBody.safeParse({ ...BODY, images: [{ tensor: '!!' }] })),
      ['images/0/tensor']
    )
  })

  it('rejects out-of-range token IDs and a mask that is not 0 or 1', () => {
    assert.deepEqual(
      failedPaths(vlaActionsBody.safeParse({ ...BODY, tokens: [1, 2 ** 31, -(2 ** 31) - 1] })),
      ['tokens/1', 'tokens/2']
    )
    assert.deepEqual(failedPaths(vlaActionsBody.safeParse({ ...BODY, attentionMask: [1, 2, 1] })), [
      'attentionMask/1'
    ])
  })

  it('rejects unknown fields', () => {
    assert.equal(vlaActionsBody.safeParse({ ...BODY, prompt: 'pick' }).success, false)
  })
})

describe('vlaEmbodimentBody', () => {
  it('accepts a tag, a cat_id or an object naming one of them', () => {
    for (const embodiment of [
      'libero_sim',
      3,
      { tag: 'real_droid', numCameras: 2 },
      { catId: 0 }
    ]) {
      assert.equal(vlaEmbodimentBody.safeParse({ embodiment }).success, true)
    }
  })

  it('rejects both or neither of tag and catId, and out-of-range ids', () => {
    for (const embodiment of [{ tag: 'a', catId: 1 }, { numCameras: 2 }, 32, -1, '']) {
      assert.equal(vlaEmbodimentBody.safeParse({ embodiment }).success, false, String(embodiment))
    }
  })
})

describe('buildRunParams', () => {
  it('preprocesses pixels and pads tokens, mask and state', () => {
    const params = buildRunParams(vlaActionsBody.parse({ ...BODY, state: [1, 2] }), HPARAMS)
    assert.equal(params.images.length, 2)
    assert.equal(params.images[0]!.length, 3 * SIZE * SIZE)
    assert.equal(params.imgWidth, SIZE)
    assert.deepEqual([...params.tokens], [7, 8, 9, 0, 0])
    assert.deepEqual([...params.mask], [1, 1, 1, 0, 0])
    assert.deepEqual([...params.state], [1, 2, 0, 0, 0, 0])
    assert.equal(params.noise, undefined)
  })

  it('passes a tensor through unchanged', () => {
    const body = vlaActionsBody.parse({ ...BODY, images: [tensor(48), tensor(48)] })
    const params = buildRunParams(body, HPARAMS)
    assert.ok(params.images[0]!.every((v) => v === 0.5))
  })

  it('keeps the mask the client sent', () => {
    const params = buildRunParams(
      vlaActionsBody.parse({ ...BODY, attentionMask: [1, 0, 1] }),
      HPARAMS
    )
    assert.deepEqual([...params.mask], [1, 0, 1, 0, 0])
  })

  it('sends an empty state to a discrete-state model', () => {
    const body = vlaActionsBody.parse({ ...BODY, state: [1, 2, 3, 4, 5, 6, 7, 8], noise: NOISE })
    const params = buildRunParams(body, PI05)
    assert.equal(params.state.length, 0)
  })

  it('needs noise for a discrete-state model', () => {
    assert.equal(
      httpCode(() => buildRunParams(vlaActionsBody.parse(BODY), PI05)),
      'invalid_noise'
    )
  })

  it('lets a discrete-state model drop trailing cameras, but not take extra ones', () => {
    const parse = (extra: object) => vlaActionsBody.parse({ ...BODY, noise: NOISE, ...extra })
    assert.equal(buildRunParams(parse({ images: [pixels()] }), PI05).images.length, 1)
    assert.equal(
      httpCode(() => buildRunParams(parse({ images: [pixels(), pixels(), pixels()] }), PI05)),
      'invalid_images'
    )
  })

  it('needs tokens for a model with an instruction', () => {
    const { tokens: _, ...noTokens } = BODY
    for (const body of [noTokens, { ...BODY, tokens: [] }]) {
      assert.equal(
        httpCode(() => buildRunParams(vlaActionsBody.parse(body), HPARAMS)),
        'invalid_tokens'
      )
    }
  })

  it('rejects inputs that do not match the model', () => {
    const parse = (extra: object) => vlaActionsBody.parse({ ...BODY, ...extra })
    assert.equal(
      httpCode(() => buildRunParams(parse({ images: [pixels()] }), HPARAMS)),
      'invalid_images'
    )
    assert.equal(
      httpCode(() =>
        buildRunParams(parse({ images: [pixels(), { ...pixels(), width: 3 }] }), HPARAMS)
      ),
      'invalid_images'
    )
    assert.equal(
      httpCode(() => buildRunParams(parse({ images: [tensor(47), pixels()] }), HPARAMS)),
      'invalid_images'
    )
    assert.equal(
      httpCode(() => buildRunParams(parse({ tokens: [1, 2, 3, 4, 5, 6] }), HPARAMS)),
      'invalid_tokens'
    )
    assert.equal(
      httpCode(() => buildRunParams(parse({ attentionMask: [1] }), HPARAMS)),
      'invalid_attention_mask'
    )
    assert.equal(
      httpCode(() => buildRunParams(parse({ state: [0, 0, 0, 0, 0, 0, 0] }), HPARAMS)),
      'invalid_state'
    )
    assert.equal(
      httpCode(() => buildRunParams(parse({ noise: [0] }), HPARAMS)),
      'invalid_noise'
    )
  })

  it('needs tensors and noise for a patch-input model', () => {
    const groot: VlaHparams = { ...HPARAMS, imageInputMode: 'patches', imagePatchElems: 10 }
    const parse = (extra: object) => vlaActionsBody.parse({ ...BODY, ...extra })
    assert.equal(
      httpCode(() => buildRunParams(parse({}), groot)),
      'invalid_images'
    )
    const tensors = { images: [tensor(10), tensor(10)] }
    assert.equal(
      httpCode(() => buildRunParams(parse(tensors), groot)),
      'invalid_noise'
    )
    const params = buildRunParams(parse({ ...tensors, noise: new Array(8).fill(0) }), groot)
    assert.equal(params.noise!.length, 8)
  })
})

describe('buildRunParams for Diffusion Policy', () => {
  const DP: VlaHparams = {
    ...HPARAMS,
    architecture: 'diffusion_policy',
    tokenizerMaxLength: 0,
    maxStateDim: 3
  }
  const STATE = [0.1, 0.2, 0.3]
  const DP_BODY = { model: 'dp', images: [tensor(48), tensor(48)], state: STATE, noise: NOISE }
  const parse = (extra: object) => vlaActionsBody.parse({ ...DP_BODY, ...extra })

  it('sends empty tokens and mask and the state unpadded', () => {
    const params = buildRunParams(parse({}), DP)
    assert.equal(params.tokens.length, 0)
    assert.equal(params.mask.length, 0)
    assert.deepEqual([...params.state], [...Float32Array.from(STATE)])
    assert.equal(params.noise!.length, NOISE.length)
    assert.ok(params.images[0]!.every((v) => v === 0.5))
  })

  it('accepts empty tokens and mask, and refuses an instruction', () => {
    assert.equal(buildRunParams(parse({ tokens: [], attentionMask: [] }), DP).tokens.length, 0)
    assert.equal(
      httpCode(() => buildRunParams(parse({ tokens: [1] }), DP)),
      'invalid_tokens'
    )
    assert.equal(
      httpCode(() => buildRunParams(parse({ attentionMask: [1] }), DP)),
      'invalid_attention_mask'
    )
  })

  it('needs exactly maxStateDim state values and a noise prior', () => {
    for (const state of [[], [0.1, 0.2], [0.1, 0.2, 0.3, 0.4]]) {
      assert.equal(
        httpCode(() => buildRunParams(parse({ state }), DP)),
        'invalid_state'
      )
    }
    const { noise: _, ...noNoise } = DP_BODY
    assert.equal(
      httpCode(() => buildRunParams(vlaActionsBody.parse(noNoise), DP)),
      'invalid_noise'
    )
  })

  it('scales vision-size pixels to [0, 1] CHW without a letterbox', () => {
    const hwc = Buffer.alloc(SIZE * SIZE * 3)
    for (let i = 0; i < SIZE * SIZE; i++) hwc.set([255, 51, 0], i * 3)
    const frame = { pixels: hwc.toString('base64'), width: SIZE, height: SIZE }
    const plane = SIZE * SIZE
    const [image] = buildRunParams(parse({ images: [frame, frame] }), DP).images
    assert.ok(image!.subarray(0, plane).every((v) => v === 1))
    assert.ok(image!.subarray(plane, 2 * plane).every((v) => Math.abs(v - 0.2) < 1e-6))
    assert.ok(image!.subarray(2 * plane).every((v) => v === 0))

    const chw = Buffer.alloc(3 * plane)
    chw.fill(255, 0, plane)
    const [planar] = buildRunParams(
      parse({
        images: [
          { pixels: chw.toString('base64'), width: SIZE, height: SIZE, layout: 'chw' },
          frame
        ]
      }),
      DP
    ).images
    assert.ok(planar!.subarray(0, plane).every((v) => v === 1))
    assert.ok(planar!.subarray(plane).every((v) => v === 0))
  })

  it('refuses pixels at another size', () => {
    assert.equal(
      httpCode(() => buildRunParams(parse({ images: [pixels(), pixels()] }), DP)),
      'invalid_images'
    )
  })
})

describe('buildRunParams for MolmoAct2', () => {
  const PATCH_ELEMS = 729 * 588
  const MOLMO: VlaHparams = {
    ...HPARAMS,
    architecture: 'molmoact2',
    tokenizerMaxLength: 0,
    visionImageSize: VLA_MOLMOACT2_IMAGE_SIZE,
    stateInputMode: 'discrete',
    imageInputMode: 'patches',
    imagePatchElems: PATCH_ELEMS
  }
  const THINK: VlaHparams = { ...MOLMO, depthReasoning: true, depthCodes: 4 }
  const MOLMO_BODY = { model: 'molmo', images: [pixels()], tokens: [7, 8, 9], noise: NOISE }
  const parse = (extra: object) => vlaActionsBody.parse({ ...MOLMO_BODY, ...extra })

  it('patchifies pixels like vlaPreprocessMolmoAct2Image, from either layout', () => {
    const hwc = Buffer.from([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120])
    const chw = Buffer.from([10, 40, 70, 100, 20, 50, 80, 110, 30, 60, 90, 120])
    const expected = vlaPreprocessMolmoAct2Image(new Uint8Array(hwc), 2, 2)
    const frame = (bytes: Buffer, layout?: 'chw') => ({
      pixels: bytes.toString('base64'),
      width: 2,
      height: 2,
      ...(layout && { layout })
    })
    const params = buildRunParams(parse({ images: [frame(hwc), frame(chw, 'chw')] }), MOLMO)
    assert.equal(params.images[0]!.length, PATCH_ELEMS)
    assert.deepEqual(params.images[0], expected)
    assert.deepEqual(params.images[1], expected)
  })

  it('takes 1 to numCameras frames, the prompt unpadded and no state', () => {
    const params = buildRunParams(parse({ state: [1, 2], attentionMask: [1, 0, 1] }), MOLMO)
    assert.equal(params.images.length, 1)
    assert.deepEqual([...params.tokens], [7, 8, 9])
    assert.deepEqual([...params.mask], [1, 0, 1])
    assert.equal(params.state.length, 0)
    assert.equal(
      httpCode(() => buildRunParams(parse({ images: [pixels(), pixels(), pixels()] }), MOLMO)),
      'invalid_images'
    )
  })

  it('needs a prompt and a noise prior', () => {
    assert.equal(
      httpCode(() => buildRunParams(parse({ tokens: [] }), MOLMO)),
      'invalid_tokens'
    )
    const { noise: _, ...noNoise } = MOLMO_BODY
    assert.equal(
      httpCode(() => buildRunParams(vlaActionsBody.parse(noNoise), MOLMO)),
      'invalid_noise'
    )
  })

  it('refuses depth inputs for a model without depth reasoning', () => {
    for (const extra of [
      { adaptiveDepth: false },
      { depthImage: pixels() },
      { depthCache: { image: pixels(), depthBins: [1, 2, 3, 4] } }
    ]) {
      assert.equal(
        httpCode(() => buildRunParams(parse(extra), MOLMO)),
        'invalid_depth'
      )
      const dp: VlaHparams = { ...HPARAMS, architecture: 'diffusion_policy', maxStateDim: 0 }
      const dpBody = { model: 'dp', images: [tensor(48), tensor(48)], noise: NOISE, ...extra }
      assert.equal(
        httpCode(() => buildRunParams(vlaActionsBody.parse(dpBody), dp)),
        'invalid_depth'
      )
    }
  })

  it('passes the depth frame and cache to a depth reasoning model', () => {
    const params = buildRunParams(
      parse({
        adaptiveDepth: true,
        depthImage: pixels(),
        depthCache: { image: pixels(3, 1), depthBins: [1, 2, 3, 4] }
      }),
      THINK
    )
    assert.equal(params.adaptiveDepth, true)
    assert.deepEqual(
      { ...params.depthImage, pixels: [...params.depthImage!.pixels] },
      { pixels: new Array(12).fill(255), width: 2, height: 2 }
    )
    assert.equal(params.depthCache!.image.width, 3)
    assert.deepEqual(params.depthCache!.depthBins, Int32Array.from([1, 2, 3, 4]))
  })

  it('uses the first camera in HWC order for depth, even without a cache', () => {
    const hwc = Buffer.from([1, 2, 3, 4, 5, 6])
    const chw = Buffer.from([1, 4, 2, 5, 3, 6])
    const frame = { pixels: hwc.toString('base64'), width: 2, height: 1 }
    const images = [{ ...frame, layout: 'chw', pixels: chw.toString('base64') }, pixels()]
    const params = buildRunParams(parse({ images }), THINK)
    assert.equal(params.depthImage?.width, 2)
    assert.equal(params.depthImage?.height, 1)
    assert.deepEqual([...params.depthImage!.pixels], [...hwc])
    const explicit = buildRunParams(parse({ images, depthImage: frame }), THINK)
    assert.deepEqual(explicit.depthImage, params.depthImage)
  })

  it('refuses mismatched dimensions or RGB bytes even when the byte count matches', () => {
    for (const depthImage of [
      pixels(1, 4),
      { ...pixels(), pixels: Buffer.alloc(12).toString('base64') }
    ]) {
      assert.equal(
        httpCode(() => buildRunParams(parse({ depthImage }), THINK)),
        'invalid_depth'
      )
    }
  })

  it('drops the cache when adaptive depth is off and requires depthImage for a cached tensor', () => {
    const cache = { image: pixels(), depthBins: [1, 2, 3, 4] }
    const off = buildRunParams(parse({ adaptiveDepth: false, depthCache: cache }), THINK)
    assert.equal(off.depthCache, undefined)
    assert.equal(off.adaptiveDepth, false)
    const images = [tensor(PATCH_ELEMS), pixels()]
    assert.equal(buildRunParams(parse({ images }), THINK).depthImage, undefined)
    assert.equal(
      httpCode(() => buildRunParams(parse({ images, depthCache: cache }), THINK)),
      'invalid_depth'
    )
    const params = buildRunParams(parse({ images, depthImage: pixels(), depthCache: cache }), THINK)
    assert.equal(params.depthImage?.width, 2)
    assert.deepEqual(params.depthCache?.depthBins, Int32Array.from(cache.depthBins))
  })

  it('refuses a depth frame of the wrong size or a cache of the wrong length', () => {
    for (const extra of [
      { depthImage: { ...pixels(), width: 3 } },
      {
        depthImage: pixels(),
        depthCache: { image: { ...pixels(), height: 3 }, depthBins: [1, 2, 3, 4] }
      },
      { depthImage: pixels(), depthCache: { image: pixels(), depthBins: [1, 2, 3] } }
    ]) {
      assert.equal(
        httpCode(() => buildRunParams(parse(extra), THINK)),
        'invalid_depth'
      )
    }
  })
})

describe('VLA error codes', () => {
  it('do not clash with another extension', () => {
    assert.doesNotThrow(() => extensionErrorCodes([openaiExtension, defaultExtension]))
    assert.equal(VLA_FIELD_CODES['tokens'], 'invalid_tokens')
    assert.equal(VLA_FIELD_CODES['depthCache'], 'invalid_depth')
  })
})
