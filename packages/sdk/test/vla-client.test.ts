import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import type { VlaRunRequest } from '@qvac/inference/surface'
import { vlaPreprocessMolmoAct2Image } from '@/client/api/vla-helpers'
// The inference package entry point loads Bare bindings under Node.
import { vlaPreprocessMolmoAct2Image as preprocessReference } from '../../inference/src/api/vla-helpers'

test('MolmoAct2 patch bytes match inference for upscaling, downscaling and native size', () => {
  for (const [width, height] of [
    [37, 23],
    [640, 480],
    [378, 378]
  ] as const) {
    const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => i * 37 + 11)
    const actual = vlaPreprocessMolmoAct2Image(pixels, width, height)
    const expected = preprocessReference(pixels, width, height)
    assert.ok(Buffer.from(actual.buffer).equals(Buffer.from(expected.buffer)), `${width}x${height}`)
  }
})

test('vla snapshots the depth frame and reuses its codes only with adaptive depth', async () => {
  const requests: VlaRunRequest[] = []
  const invokePlugin = async ({ params }: { params: VlaRunRequest }) => {
    requests.push(params)
    return {
      actions: 'AACAPw==',
      actionDim: 1,
      chunkSize: 1,
      depthBins: 'AQAAAAIBAAA=',
      depthCacheReady: requests.length === 1
    }
  }
  mock.module('@/client/api/invoke-plugin', { namedExports: { invokePlugin } })
  const { vla } = await import('@/client/api/vla')
  const depthImage = { pixels: new Uint8Array([1, 2, 3]), width: 1, height: 1 }
  const input = {
    modelId: 'robot',
    images: [new Float32Array([1])],
    imgWidth: 378,
    imgHeight: 378,
    state: new Float32Array(),
    tokens: new Int32Array([1]),
    mask: new Uint8Array([1]),
    noise: new Float32Array([0]),
    depthImage
  }
  const pending = vla(input)
  depthImage.pixels.fill(0)
  const { depthBins, depthCache } = await pending
  assert.deepEqual(depthBins, new Int32Array([1, 258]))
  assert.ok(depthCache)
  depthBins.fill(0)
  const next = await vla({ ...input, depthCache })
  assert.equal(next.depthCache, undefined)
  assert.deepEqual(requests[1]?.depthCache, {
    image: { pixels: 'AQID', width: 1, height: 1 },
    depthBins: 'AQAAAAIBAAA='
  })
  assert.equal(requests[1]?.depthImage?.pixels, 'AAAA')
  await vla({ ...input, depthCache, adaptiveDepth: false })
  assert.equal(requests[2]?.adaptiveDepth, false)
  assert.equal(requests[2]?.depthCache, undefined)
})
