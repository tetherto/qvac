import Buffer from 'bare-buffer'
import { parseClientInput } from '@/api/parse-input'
import { send } from '@/dispatch'
import { InvalidResponseError } from '@/errors/index'
import { generateRequestId } from '@/runtime/request-id'
import type { RPCOptions } from '@/schemas/index'
import {
  decodeObjectPoseResponse,
  encodeObjectPoseRequest,
  estimateObjectPoseClientParamsSchema,
  estimateObjectPoseResponseSchema,
  type EstimateObjectPoseClientParams,
  type ObjectPose
} from '@/schemas/object-pose'
import { decoratePromise } from '@/utils/decorate-promise'

/** Estimates the 3D pose and size of an object from its prepared RGB-D input. */
export function estimateObjectPose(
  params: EstimateObjectPoseClientParams,
  options?: RPCOptions
): Promise<ObjectPose> & { requestId: string } {
  const requestId = generateRequestId()
  return decoratePromise(runEstimateObjectPose(params, requestId, options), { requestId })
}

async function runEstimateObjectPose(
  params: EstimateObjectPoseClientParams,
  requestId: string,
  options?: RPCOptions
): Promise<ObjectPose> {
  const parsed = parseClientInput(estimateObjectPoseClientParamsSchema, params)
  const response = await send(encodeObjectPoseRequest(parsed, requestId, Buffer), options)
  const result = estimateObjectPoseResponseSchema.safeParse(response)
  if (!result.success) throw new InvalidResponseError('estimateObjectPose', result.error)
  return decodeObjectPoseResponse(result.data, Buffer)
}
