import {
  decodeSegmentImageResult,
  encodeSegmentImageRequest,
  segmentImageClientParamsSchema,
  segmentImageMetadataSchema,
  type InstanceSegmentationResult,
  type RPCOptions,
  type SegmentImageClientParams
} from '@qvac/inference/surface'
import { generateClientRequestId } from '@/client/api/client-request-id'
import { parseClientInput } from '@/client/parse-input'
import { send } from '@/client/rpc/rpc-client'
import { decoratePromise } from '@/utils/decorate-promise'
import { InvalidResponseError } from '@/utils/errors-client'

/**
 * Segments objects in a JPEG, PNG, or packed RGB image with a loaded
 * `ggml-instance-segmentation` model. For packed RGB, pass width, height,
 * and `channels: 3`. Returned boxes and masks use original image coordinates.
 * The SDK returns up to 40 detections by default. Set `maxInstances` to an
 * integer between 1 and 100 to change the limit.
 *
 * @param params - The loaded model ID, image bytes, and inference options.
 * @param options - Optional RPC options.
 * @returns Detections with one full-image packed pixel mask each. The promise
 * carries `requestId` for `cancel({ requestId })`.
 * @throws {RequestValidationFailedError} If the request is invalid.
 * @throws {ModelNotFoundError} If `modelId` is not loaded.
 * @throws {ModelOperationNotSupportedError} If the loaded model cannot segment images.
 * @throws {RequestRejectedByPolicyError} If eight calls are already waiting on this model.
 * @throws {InferenceCancelledError} If you cancel a queued or active call.
 * @throws {InvalidResponseError} If the worker returns a malformed result.
 *
 * @example
 * ```typescript
 * import { readFile } from 'node:fs/promises'
 * import { loadModel, RTMDET_INS_M_COCO_F16, segmentImage, unloadModel } from '@qvac/sdk'
 *
 * const image = await readFile('photo.jpg')
 * const modelId = await loadModel({ modelSrc: RTMDET_INS_M_COCO_F16 })
 * try {
 *   const { instances } = await segmentImage({ modelId, image, scoreThreshold: 0.5 })
 *   for (const { classId, score, box, mask } of instances) {
 *     console.log(classId, score, box, mask.byteLength)
 *   }
 * } finally {
 *   await unloadModel({ modelId })
 * }
 * ```
 */
export function segmentImage(
  params: SegmentImageClientParams,
  options?: RPCOptions
): Promise<InstanceSegmentationResult> & { requestId: string } {
  return createSegmentImageCall(params, options)
}

export function createSegmentImageCall(
  params: SegmentImageClientParams,
  options?: RPCOptions,
  sendRequest: typeof send = send
): Promise<InstanceSegmentationResult> & { requestId: string } {
  const requestId = generateClientRequestId()
  return decoratePromise(runSegmentImage(params, requestId, options, sendRequest), { requestId })
}

async function runSegmentImage(
  params: SegmentImageClientParams,
  requestId: string,
  options: RPCOptions | undefined,
  sendRequest: typeof send
) {
  const parsed = parseClientInput(segmentImageClientParamsSchema, params)
  const response = await sendRequest(encodeSegmentImageRequest(parsed, requestId), options)
  // The RPC client has already checked each mask's base64 characters.
  const result = segmentImageMetadataSchema.safeParse(response)
  if (!result.success) throw new InvalidResponseError('segmentImage', result.error)
  return decodeSegmentImageResult(result.data)
}
