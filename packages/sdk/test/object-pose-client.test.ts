import { Buffer } from 'node:buffer'
import test from 'brittle'
import { createEstimateObjectPoseCall } from '@/client/api/estimate-object-pose'
import { InvalidResponseError, RequestValidationFailedError } from '@/utils/errors-client'
import type { EstimateObjectPoseRequest } from '@qvac/inference/surface'

const params = {
  modelId: 'm',
  rgb: new Float32Array(3 * 224 * 224 + 2).subarray(1, -1).fill(-1.25),
  points: new Float32Array(3 * 1024),
  pixels: new Int32Array(1024).fill(50175),
  category: 0
}

const encode = (values: Float32Array) =>
  Buffer.from(values.buffer, values.byteOffset, values.byteLength).toString('base64')

const reply = {
  type: 'estimateObjectPose',
  rotation: encode(Float32Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1)),
  translation: encode(Float32Array.of(-0.25, 0, 1)),
  size: encode(Float32Array.of(0.25, 0.5, 1)),
  keypoints: encode(new Float32Array(288)),
  nocs: encode(new Float32Array(288))
}

test('object pose client sends exact typed-array views and returns owned output arrays', async (t) => {
  let request: EstimateObjectPoseRequest | undefined
  const send = async (input: EstimateObjectPoseRequest) => {
    request = input
    return reply
  }
  const call = createEstimateObjectPoseCall(params, undefined, send as never)
  t.ok(call.requestId)
  const pose = await call
  t.is(request?.requestId, call.requestId)
  const rgb = Buffer.from(request!.rgb!, 'base64')
  t.is(rgb.length, params.rgb.byteLength)
  t.is(rgb.readFloatLE(0), -1.25)
  t.is(Buffer.from(request!.pixels, 'base64').readInt32LE(0), 50175)
  t.absent(request?.bankIndices)
  t.absent(request?.image)
  t.alike(pose.translation, Float32Array.of(-0.25, 0, 1))
  t.is(pose.translation.buffer.byteLength, pose.translation.byteLength)
  t.is(pose.keypoints.length, 288)
})

test('object pose client sends a packed crop as bytes and returns native stats', async (t) => {
  let request: EstimateObjectPoseRequest | undefined
  const send = async (input: EstimateObjectPoseRequest) => {
    request = input
    return { ...reply, stats: { totalTime: 12.5, backendId: 3, cpuFallbackNodes: 0 } }
  }
  const { rgb: _rgb, ...depth } = params
  const image = new Uint8Array(224 * 224 * 3 + 1).subarray(1).fill(7)
  const pose = await createEstimateObjectPoseCall({ ...depth, image }, undefined, send as never)
  const bytes = Buffer.from(request!.image!, 'base64')
  t.is(bytes.length, image.byteLength)
  t.is(bytes[0], 7)
  t.absent(request?.rgb)
  t.alike(pose.stats, { totalTime: 12.5, backendId: 3, cpuFallbackNodes: 0 })
})

test('object pose client takes exactly one crop', async (t) => {
  let sends = 0
  const send = async () => {
    sends++
    return reply
  }
  const { rgb, ...depth } = params
  const image = new Uint8Array(224 * 224 * 3)
  for (const input of [depth, { ...depth, rgb, image }]) {
    await t.exception(
      createEstimateObjectPoseCall(input as never, undefined, send as never),
      RequestValidationFailedError
    )
  }
  await t.exception(
    createEstimateObjectPoseCall({ ...depth, image: image.subarray(3) }, undefined, send as never),
    RequestValidationFailedError
  )
  t.is(sends, 0)
})

test('object pose client rejects invalid input and malformed output', async (t) => {
  let sends = 0
  const send = async () => {
    sends++
    return { ...reply, rotation: reply.rotation.slice(4) }
  }
  await t.exception(
    createEstimateObjectPoseCall(
      { ...params, rgb: params.rgb.subarray(1) },
      undefined,
      send as never
    ),
    RequestValidationFailedError
  )
  t.is(sends, 0)
  await t.exception(
    createEstimateObjectPoseCall(params, undefined, send as never),
    InvalidResponseError
  )
  t.is(sends, 1)
})
