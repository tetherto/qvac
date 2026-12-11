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
 * Estimates the 3D pose and size of an object with a loaded CleanPose model.
 * Supply an ImageNet-normalized RGB crop, corresponding XYZ points and crop
 * pixel indices, and the checkpoint's zero-based object category.
 * The promise exposes a synchronous request ID for `cancel({ requestId })`.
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
