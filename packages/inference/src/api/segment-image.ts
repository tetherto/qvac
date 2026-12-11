import Buffer from 'bare-buffer'
import { parseClientInput } from '@/api/parse-input'
import { send } from '@/dispatch'
import { InvalidResponseError } from '@/errors/index'
import { generateRequestId } from '@/runtime/request-id'
import {
  decodeSegmentImageResult,
  segmentImageClientParamsSchema,
  segmentImageResponseSchema,
  type InstanceSegmentationResult,
  type RPCOptions,
  type SegmentImageClientParams
} from '@/schemas/index'
import { decoratePromise } from '@/utils/decorate-promise'
import { typedArrayToBase64 } from '@/utils/encoding'

/** Segments objects in a JPEG, PNG, or packed RGB image. */
export function segmentImage(
  params: SegmentImageClientParams,
  options?: RPCOptions
): Promise<InstanceSegmentationResult> & { requestId: string } {
  const requestId = generateRequestId()
  return decoratePromise(runSegmentImage(params, requestId, options), { requestId })
}

async function runSegmentImage(
  params: SegmentImageClientParams,
  requestId: string,
  options?: RPCOptions
) {
  const { image, ...fields } = parseClientInput(segmentImageClientParamsSchema, params)
  const response = await send(
    { type: 'segmentImage', requestId, ...fields, image: typedArrayToBase64(image, Buffer) },
    options
  )
  const result = segmentImageResponseSchema.safeParse(response)
  if (!result.success) throw new InvalidResponseError('segmentImage', result.error)
  return decodeSegmentImageResult(result.data, Buffer)
}
