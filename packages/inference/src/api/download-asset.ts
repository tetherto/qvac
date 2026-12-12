import { send, stream } from '@/dispatch'
import {
  type DownloadAssetOptions as BaseDownloadAssetOptions,
  type RPCOptions,
  downloadAssetOptionsToRequestSchema
} from '@/schemas/index'
import { DownloadAssetFailedError, StreamEndedError, InvalidResponseError } from '@/errors/index'
import { decoratePromise } from '@/utils/decorate-promise'
import { parseClientInput } from '@/api/parse-input'
import { generateRequestId } from '@/runtime/request-id'

export type DownloadAssetOptions = BaseDownloadAssetOptions

/**
 * Downloads an asset (model file) without loading it into memory.
 *
 * This function is specifically designed for download-only operations and
 * doesn't accept runtime configuration options like modelConfig.
 * Use this for download-only operations instead of loadModel for better semantic clarity.
 *
 * @param options - Download configuration including:
 *   - assetSrc: The location from which the asset is downloaded (local path, remote URL, or Hyperdrive URL)
 *   - seed: Optional boolean; keeps serving a Hyperdrive (`pear://`) asset to peers after it downloads. Rejected for every other source, registry models included.
 *   - onProgress: Optional callback for download progress
 * @param rpcOptions - Optional RPC options including per-call profiling configuration
 *
 * @returns Promise that resolves to the asset ID (either the provided assetSrc or a generated ID),
 *   decorated with a synchronous `requestId` field for use with
 *   `cancel({ requestId: op.requestId })` before the promise resolves.
 *
 * @throws {QvacErrorBase} When asset download fails, with details in the error message
 * @throws {QvacErrorBase} When streaming ends unexpectedly (only when using onProgress)
 * @throws {QvacErrorBase} When receiving an invalid response type from the engine
 *
 * @example
 * ```typescript
 * // Download model without loading
 * const assetId = await downloadAsset({
 *   assetSrc: "/path/to/model.gguf"
 * });
 *
 * // Download from a Hyperdrive and keep seeding it to peers
 * const seededId = await downloadAsset({
 *   assetSrc: "pear://key123/model.gguf",
 *   seed: true
 * });
 *
 * // Download with progress tracking
 * const assetId = await downloadAsset({
 *   assetSrc: "pear://key123/model.gguf",
 *   onProgress: (progress) => {
 *     console.log(`Downloaded: ${progress.percentage}%`);
 *   }
 * });
 *
 * // Targeted cancel by requestId — grab the id synchronously, then
 * // cancel before the download resolves.
 * const op = downloadAsset({ assetSrc: "https://example.com/large.gguf" });
 * setTimeout(() => cancel({ requestId: op.requestId }), 1000);
 * await op; // rejects with `InferenceCancelledError`
 * ```
 */
export function downloadAsset(
  options: DownloadAssetOptions,
  rpcOptions?: RPCOptions
): Promise<string> & { requestId: string } {
  const requestId = generateRequestId()
  const inner = runDownloadAsset(options, requestId, rpcOptions)
  return decoratePromise(inner, { requestId })
}

async function runDownloadAsset(
  options: DownloadAssetOptions,
  requestId: string,
  rpcOptions?: RPCOptions
): Promise<string> {
  const request = parseClientInput(downloadAssetOptionsToRequestSchema, {
    ...options,
    requestId
  })

  if (options.onProgress) {
    // Use streaming for progress updates
    for await (const response of stream(request, rpcOptions)) {
      if (response.type === 'modelProgress') {
        options.onProgress(response)
      } else if (response.type === 'downloadAsset') {
        if (!response.success) {
          throw new DownloadAssetFailedError(response.error)
        }

        return response.assetId!
      }
    }
    throw new StreamEndedError()
  } else {
    // Use regular send for simple downloading
    const response = await send(request, rpcOptions)
    if (response.type !== 'downloadAsset') {
      throw new InvalidResponseError('downloadAsset')
    }

    if (!response.success) {
      throw new DownloadAssetFailedError(response.error)
    }

    return response.assetId!
  }
}
