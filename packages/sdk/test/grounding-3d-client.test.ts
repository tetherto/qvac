import test from 'brittle'
import { createGround3DCall } from '@/client/api/ground-3d'
import { summarizeRequest } from '@/logging/utils'
import { InvalidResponseError, RequestValidationFailedError } from '@/utils/errors-client'

const params = {
  modelId: 'ground',
  image: Uint8Array.of(9, 1, 2, 3).subarray(1),
  query: {
    kind: 'visual' as const,
    prompts: [
      { type: 'point' as const, x: 250, y: 250 },
      { type: 'point' as const, x: 750, y: 750 }
    ]
  },
  rawRgb: { width: 1, height: 1, channels: 3 as const },
  intrinsics: [900, 0, 0, 0, 900, 0, 0, 0, 1]
}
const reply = {
  type: 'ground3D',
  width: 1,
  height: 1,
  intrinsics: params.intrinsics,
  intrinsicsSource: 'input',
  detections: [
    { score: 0, box2d: [0, 0, 0.5, 0.5], promptIndex: 0 },
    { score: 1, box2d: [0.5, 0.5, 1, 1], promptIndex: 1 }
  ],
  stats: { totalTime: 7.5, backendId: 1, imageReused: true }
}

test('ground3D tracks a single RPC, preserves camera and prompt order, and redacts image bytes', async (t) => {
  const sent: unknown[] = []
  const call = createGround3DCall(params, { timeout: 1000 }, (async (input, options) => {
    sent.push({ input, options })
    return reply
  }) as Parameters<typeof createGround3DCall>[2])
  t.ok(call.requestId)
  const input = { ...params, type: 'ground3D' as const, requestId: call.requestId, image: 'AQID' }
  const result = await call
  t.alike(sent, [{ input, options: { timeout: 1000 } }])
  t.is(summarizeRequest(input)['image'], '[4 base64 chars]')
  t.alike(result.detections, reply.detections)
  t.alike(result.intrinsics, params.intrinsics)
  t.alike(result.stats, reply.stats)
  t.absent('type' in result)
})

test('ground3D validates before sending and rejects inconsistent replies', async (t) => {
  const send = async () => t.fail('invalid input reached the transport')
  await t.exception(
    createGround3DCall(
      { ...params, query: { kind: 'referring', text: ' ' } },
      undefined,
      send as never
    ),
    RequestValidationFailedError as unknown as new () => Error
  )
  const [first, second] = reply.detections
  for (const detections of [[second, first], [first, first], [{ ...first, promptIndex: 2 }]]) {
    const respond = async () => ({ ...reply, detections })
    await t.exception(
      createGround3DCall(params, undefined, respond as never),
      InvalidResponseError as unknown as new () => Error
    )
  }
})
