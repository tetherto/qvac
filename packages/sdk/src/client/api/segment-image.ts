import {
  decodeSegmentImageResult,
  segmentImageClientParamsSchema,
  segmentImageResponseSchema,
  type InstanceSegmentationResult,
  type RPCOptions,
  type SegmentImageClientParams
} from '@qvac/inference/surface'
import { generateClientRequestId } from '@/client/api/client-request-id'
import { parseClientInput } from '@/client/parse-input'
import { send } from '@/client/rpc/rpc-client'
import { decoratePromise } from '@/utils/decorate-promise'
import { encodeBase64 } from '@/utils/encoding'
import { InvalidResponseError } from '@/utils/errors-client'

/**
 * Segments objects in a JPEG, PNG, or packed RGB image with a loaded
 * `ggml-instance-segmentation` model. For packed RGB, pass width, height,
 * and `channels: 3`. Returned boxes and masks use original image coordinates.
 *
 * @param params - The loaded model ID, image bytes, and inference options.
 * @param options - Optional RPC options.
 * @returns Detections with one full-image packed pixel mask each. The promise
 * carries `requestId` for `cancel({ requestId })`.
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
  const { image, ...fields } = parseClientInput(segmentImageClientParamsSchema, params)
  const response = await sendRequest(
    { type: 'segmentImage', requestId, ...fields, image: encodeBase64(image) },
    options
  )
  const result = segmentImageResponseSchema.safeParse(response)
  if (!result.success) throw new InvalidResponseError('segmentImage', result.error)
  return decodeSegmentImageResult(result.data)
}
