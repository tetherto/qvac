import Buffer from 'bare-buffer'
import { parseClientInput } from '@/api/parse-input'
import { send } from '@/dispatch'
import { InvalidResponseError } from '@/errors/index'
import { generateRequestId } from '@/runtime/request-id'
import {
  ground3DResponseFor,
  encodeGround3DRequest,
  ground3DClientParamsSchema,
  type Ground3DResult,
  type RPCOptions,
  type Ground3DClientParams
} from '@/schemas/index'
import { decoratePromise } from '@/utils/decorate-promise'

/**
 * Finds 2D and 3D boxes for a category, referring phrase or visual prompts.
 * Keep the model loaded to reuse the last image's encoding. Use the promise's
 * requestId to cancel the call.
 */
export function ground3D(
  params: Ground3DClientParams,
  options?: RPCOptions
): Promise<Ground3DResult> & { requestId: string } {
  const requestId = generateRequestId()
  return decoratePromise(runGround3D(params, requestId, options), { requestId })
}

async function runGround3D(params: Ground3DClientParams, requestId: string, options?: RPCOptions) {
  const parsed = parseClientInput(ground3DClientParamsSchema, params)
  const response = await send(encodeGround3DRequest(parsed, requestId, Buffer), options)
  const result = ground3DResponseFor(parsed).safeParse(response)
  if (!result.success) throw new InvalidResponseError('ground3D', result.error)
  const { width, height, intrinsics, intrinsicsSource, detections, stats } = result.data
  return {
    width,
    height,
    intrinsics,
    intrinsicsSource,
    detections,
    ...(stats !== undefined && { stats })
  }
}
