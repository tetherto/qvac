import test from 'brittle'
import { createSegmentImageCall } from '@/client/api/segment-image'
import { summarizeRequest } from '@/logging/utils'
import { InvalidResponseError, RequestValidationFailedError } from '@/utils/errors-client'

const params = {
  modelId: 'rtmdet',
  image: Uint8Array.of(1, 2, 3),
  width: 1,
  height: 1,
  channels: 3 as const,
  maxInstances: 1
}
const reply = {
  type: 'segmentImage',
  width: 1,
  height: 1,
  instances: [{ classId: 16, score: 0.8, box: [0, 0, 1, 1], mask: 'AQ==' }],
  stats: { totalTime: 10 }
}

test('SDK segmentation forwards one tracked request and returns typed boxes and masks', async (t) => {
  let sent: unknown
  const call = createSegmentImageCall(params, { timeout: 1000 }, (async (input, options) => {
    sent = { input, options }
    return reply
  }) as Parameters<typeof createSegmentImageCall>[2])
  t.ok(call.requestId)
  const { image: _image, ...fields } = params
  const request = {
    ...fields,
    type: 'segmentImage' as const,
    requestId: call.requestId,
    image: 'AQID'
  }
  const result = await call
  t.alike(sent, { input: request, options: { timeout: 1000 } })
  t.is(summarizeRequest(request)['image'], '[4 base64 chars]')
  t.alike(result.instances[0]?.box, Float32Array.of(0, 0, 1, 1))
  t.alike(result.instances[0]?.mask, Uint8Array.of(1))
  t.alike(result.stats, reply.stats)
})

test('SDK segmentation encodes only the RGB view without building a binary string on Node', async (t) => {
  const width = 1920
  const height = 1080
  const bytes = new Uint8Array(width * height * 3 + 2).fill(255)
  const image = bytes.subarray(1, -1)
  image[0] = 0
  const btoa = globalThis.btoa
  try {
    globalThis.btoa = () => {
      throw new Error('Node can encode the image buffer directly')
    }
    await createSegmentImageCall({ ...params, image, width, height }, undefined, (async (input) => {
      t.ok(input.type === 'segmentImage' && input.image === Buffer.from(image).toString('base64'))
      return { type: 'segmentImage', width, height, instances: [] }
    }) as Parameters<typeof createSegmentImageCall>[2])
  } finally {
    globalThis.btoa = btoa
  }
})

test('SDK segmentation rejects malformed inputs before RPC and rejects malformed boxes', async (t) => {
  let sends = 0
  const send = async () => {
    sends++
    return { ...reply, instances: [{ ...reply.instances[0], box: [0, 0, 2, 1] }] }
  }
  await t.exception(
    createSegmentImageCall({ ...params, image: Uint8Array.of(1) }, undefined, send as never),
    RequestValidationFailedError as unknown as new () => Error
  )
  t.is(sends, 0)
  await t.exception(
    createSegmentImageCall(params, undefined, send as never),
    InvalidResponseError as unknown as new () => Error
  )
  t.is(sends, 1)
})
