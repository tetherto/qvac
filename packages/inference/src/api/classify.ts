import {
  classifyResponseSchema,
  type ClassifyRequest,
  type ClassifyClientParams,
  type ClassificationResult,
  type RPCOptions
} from '@/schemas/index'
import { stream as streamRpc } from '@/dispatch'
import { encodeBase64 } from '@/utils/encoding'

/**
 * Classifies an image using a loaded classification model.
 *
 * The `MOBILENETV3_3CLASS_V3_FP16` model produces 3 labels: `"food"`, `"report"`, `"other"`.
 * Custom models may emit different labels sourced from the GGUF metadata.
 *
 * @param params.modelId - The identifier of the loaded classification model
 * @param params.image - JPEG or PNG buffer; raw RGB bytes also accepted with `width`, `height`, `channels`
 * @param params.topK - Limit results to top-K classes (default: all)
 * @param options - Optional RPC options (timeout, profiling, force new connection).
 * @returns Sorted classification results, highest confidence first
 *
 * @example
 * ```typescript
 * const modelId = await loadModel({
 *   modelSrc: MOBILENETV3_3CLASS_V3_FP16,
 *   modelType: "ggml-classification",
 * });
 * const jpeg = fs.readFileSync("photo.jpg");
 * const results = await classify({ modelId, image: jpeg });
 * // [ { label: "food", confidence: 0.93 }, { label: "other", confidence: 0.05 }, ... ]
 * await unloadModel({ modelId });
 * ```
 */
export async function classify(
  params: ClassifyClientParams,
  options?: RPCOptions
): Promise<ClassificationResult[]> {
  const request: ClassifyRequest = {
    type: 'classify',
    modelId: params.modelId,
    image: encodeBase64(params.image),
    ...(params.topK !== undefined && { topK: params.topK }),
    ...(params.width !== undefined && { width: params.width }),
    ...(params.height !== undefined && { height: params.height }),
    ...(params.channels !== undefined && { channels: params.channels })
  }

  for await (const response of streamRpc(request, options)) {
    if (
      response &&
      typeof response === 'object' &&
      'type' in response &&
      response.type === 'classify'
    ) {
      const parsed = classifyResponseSchema.parse(response)
      if (parsed.done) {
        return parsed.results
      }
    }
  }

  return []
}
