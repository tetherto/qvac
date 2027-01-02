import { type UnloadModelRequest, type UnloadModelParams, type RPCOptions } from '@/schemas/index'
import { send, close } from '@/dispatch'
import { stopLoggingStreamForModel } from '@/api/logging-stream-registry'
import { InvalidResponseError, ModelUnloadFailedError } from '@/errors/index'
import { getAppLogger } from '@/logging/index'

const logger = getAppLogger()

/**
 * Unloads a previously loaded model from the engine.
 *
 * When the last model is unloaded (no more models remain), this function can
 * automatically tear the engine down so the process can exit without manual
 * cleanup. On Bare the engine is left running by default so a long-lived
 * process survives a routine unload; pass `autoClose: true` to opt in to
 * closing.
 *
 * @param params - The parameters for unloading the model
 * @param params.modelId - The unique identifier of the model to unload
 * @param params.clearStorage - Whether to delete the model's files. A session
 *   with a grant needs the permission `runtime/deleteModelFiles`.
 * @param params.autoClose - Override the runtime-default auto-close behavior.
 *   Only the owner's call closes, and only while no session is open.
 * @param rpcOptions - `sessionId` releases that session's lease instead of the owner's.
 * @throws {QvacErrorBase} When the response type is invalid or when the unload operation fails
 */
export async function unloadModel(params: UnloadModelParams, rpcOptions?: RPCOptions) {
  const request: UnloadModelRequest = {
    type: 'unloadModel',
    modelId: params.modelId,
    clearStorage: params.clearStorage ?? false
  }

  const response = await send(request, rpcOptions)
  if (response.type !== 'unloadModel') {
    throw new InvalidResponseError('unloadModel')
  }

  if (!response.success) {
    throw new ModelUnloadFailedError(params.modelId)
  }

  // The log stream is one per model for the whole process, so it stays while
  // another holder keeps the model loaded.
  if (response.unloaded !== false) {
    stopLoggingStreamForModel(params.modelId)
  }

  const isOwnerCall = rpcOptions?.sessionId === undefined
  const shouldAutoClose = isOwnerCall && (params.autoClose ?? false)
  if (shouldAutoClose && response.hasActiveModels === false && response.hasOpenSessions !== true) {
    logger.info('🧹 No models active, automatically tearing down the engine...')
    await close()
  }
}
