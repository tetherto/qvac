import {
  decodeObjectPoseResponse,
  encodeObjectPoseRequest,
  estimateObjectPoseClientParamsSchema,
  estimateObjectPoseResponseSchema,
  type EstimateObjectPoseClientParams,
  type ObjectPose,
  type RPCOptions
} from '@qvac/inference/surface'
import { generateClientRequestId } from '@/client/api/client-request-id'
import { parseClientInput } from '@/client/parse-input'
import { send } from '@/client/rpc/rpc-client'
import { decoratePromise } from '@/utils/decorate-promise'
import { InvalidResponseError } from '@/utils/errors-client'

/**
 * Estimates the 3D pose and size of one object with a loaded
 * `ggml-object-pose` (CleanPose) model.
 *
 * Pass the object's 224x224 crop as `image`, packed 8-bit RGB, and the engine
 * normalizes it. Pass `rgb` instead when you already hold the ImageNet-normalized
 * planar tensor. Each of the 1024 `points` is a camera-space XYZ in metres, and
 * `pixels` holds its row-major index into the crop. `category` is the
 * checkpoint's zero-based class: 0 to 5 for REAL275, 0 to 9 for HouseCat6D.
 *
 * @param params - The loaded model ID, the crop, the depth points with their
 *   crop indices, the category, and optional fixed feature-bank rows.
 * @param options - Optional RPC options (timeout, profiling, force new connection).
 * @returns Rotation, translation, size, keypoints and normalized object
 *   coordinates as `Float32Array`s, with native statistics. The promise carries
 *   `requestId` synchronously for `cancel({ requestId })`; cancelling a running
 *   request discards its result.
 * @throws {RequestValidationFailedError} If the request is invalid.
 * @throws {ModelNotFoundError} If `modelId` is not loaded.
 * @throws {ModelOperationNotSupportedError} If the loaded model is not an object pose model.
 * @throws {RequestRejectedByPolicyError} If this model's object pose queue is full.
 * @throws {InvalidResponseError} If the worker returns a malformed result.
 *
 * @example
 * ```typescript
 * const modelId = await loadModel({
 *   modelSrc: "/models/cleanpose-real275-f16.gguf",
 *   modelType: "ggml-object-pose",
 * });
 * const { rotation, translation, size } = await estimateObjectPose({
 *   modelId,
 *   image: crop, // 224 * 224 * 3 bytes
 *   points,
 *   pixels,
 *   category: 0,
 * });
 * await unloadModel({ modelId });
 * ```
 */
export function estimateObjectPose(
  params: EstimateObjectPoseClientParams,
  options?: RPCOptions
): Promise<ObjectPose> & { requestId: string } {
  return createEstimateObjectPoseCall(params, options)
}

export function createEstimateObjectPoseCall(
  params: EstimateObjectPoseClientParams,
  options?: RPCOptions,
  sendRequest: typeof send = send
): Promise<ObjectPose> & { requestId: string } {
  const requestId = generateClientRequestId()
  return decoratePromise(runEstimateObjectPose(params, requestId, options, sendRequest), {
    requestId
  })
}

async function runEstimateObjectPose(
  params: EstimateObjectPoseClientParams,
  requestId: string,
  options: RPCOptions | undefined,
  sendRequest: typeof send
): Promise<ObjectPose> {
  const parsed = parseClientInput(estimateObjectPoseClientParamsSchema, params)
  const response = await sendRequest(encodeObjectPoseRequest(parsed, requestId), options)
  const result = estimateObjectPoseResponseSchema.safeParse(response)
  if (!result.success) throw new InvalidResponseError('estimateObjectPose', result.error)
  return decodeObjectPoseResponse(result.data)
}
