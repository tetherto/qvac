import {
  ground3DResponseFor,
  encodeGround3DRequest,
  ground3DClientParamsSchema,
  type Ground3DResult,
  type RPCOptions,
  type Ground3DClientParams
} from '@qvac/inference/surface'
import { generateClientRequestId } from '@/client/api/client-request-id'
import { parseClientInput } from '@/client/parse-input'
import { send } from '@/client/rpc/rpc-client'
import { decoratePromise } from '@/utils/decorate-promise'
import { InvalidResponseError } from '@/utils/errors-client'

/**
 * Finds 2D and 3D boxes for a category, referring phrase or visual prompts.
 * Keep the model loaded to reuse the last image's encoding. Use the promise's
 * requestId to cancel the call.
 *
 * @param params - Loaded model ID, JPEG, PNG or packed RGB bytes, query and optional camera matrix.
 * @param options - Optional RPC settings.
 * @returns The image size, camera intrinsics, detections in camera coordinates and optional native stats.
 * Visual detections can omit the 3D box if the model cannot estimate its position.
 * @throws {RequestValidationFailedError} If the image or query parameters are invalid.
 * @throws {ModelNotFoundError} If the model is no longer loaded.
 * @throws {ModelOperationNotSupportedError} If the model cannot run 3D grounding.
 * @throws {RequestRejectedByPolicyError} If eight queries are already waiting.
 * @throws {InferenceCancelledError} If you cancel a queued or active query.
 * @throws {InvalidResponseError} If the worker returns an invalid detection or camera matrix.
 *
 * @example
 * ```typescript
 * const { detections } = await ground3D({
 *   modelId,
 *   image,
 *   query: { kind: 'referring', text: 'the chair by the window' }
 * })
 * console.log(detections[0]?.center)
 * ```
 */
export function ground3D(
  params: Ground3DClientParams,
  options?: RPCOptions
): Promise<Ground3DResult> & { requestId: string } {
  return createGround3DCall(params, options)
}

export function createGround3DCall(
  params: Ground3DClientParams,
  options?: RPCOptions,
  sendRequest: typeof send = send
): Promise<Ground3DResult> & { requestId: string } {
  const requestId = generateClientRequestId()
  return decoratePromise(runGround3D(params, requestId, options, sendRequest), { requestId })
}

async function runGround3D(
  params: Ground3DClientParams,
  requestId: string,
  options: RPCOptions | undefined,
  sendRequest: typeof send
) {
  const parsed = parseClientInput(ground3DClientParamsSchema, params)
  const response = await sendRequest(encodeGround3DRequest(parsed, requestId), options)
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
