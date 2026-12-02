import { type UnloadModelRequest, type UnloadModelParams, type RPCOptions } from '@/schemas/index'
import { send, close } from '@/dispatch'
import { stopLoggingStreamForModel } from '@/api/logging-stream-registry'
import { InvalidResponseError, ModelUnloadFailedError } from '@/errors/index'
import { getAppLogger } from '@/logging/index'
import { hasClientSessions, sessionOf } from '@/session/record'

const logger = getAppLogger()

/**
 * Unloads a previously loaded model from the engine.
 *
 * When the owner unloads the last model and no caller session is open, this
 * function can automatically tear the engine down so the process can exit
 * without manual cleanup. On Bare the engine is left running by default so a
 * long-lived process survives a routine unload; pass `autoClose: true` to opt
 * in to closing. A call made through a session handle releases only that
 * session's lease and never closes the engine.
 *
 * @param params - The parameters for unloading the model
 * @param params.modelId - The unique identifier of the model to unload
 * @param params.clearStorage - Whether to clear the storage for the model
 * @param params.autoClose - Override the runtime-default auto-close behavior
 * @param options - Optional RPC options (timeout, profiling, force new connection).
 * @throws {QvacErrorBase} When the response type is invalid or when the unload operation fails
 */
export async function unloadModel(params: UnloadModelParams, options?: RPCOptions) {
  const request: UnloadModelRequest = {
    type: 'unloadModel',
    modelId: params.modelId,
    clearStorage: params.clearStorage ?? false
  }

  const response = await send(request, options)
  if (response.type !== 'unloadModel') {
    throw new InvalidResponseError('unloadModel')
  }

  if (!response.success) {
    throw new ModelUnloadFailedError(params.modelId)
  }

  // A session that shares the model with another caller keeps its lease when
  // the engine reports the release did not happen.
  if (response.released !== false) {
    stopLoggingStreamForModel(params.modelId, options)
    sessionOf(options)?.heldModels.delete(params.modelId)
  }

  // A session never closes the engine, and the owner's unload does not close
  // it under a session that is still open.
  const isOwnerCall = options?.sessionId === undefined
  const shouldAutoClose = isOwnerCall && (params.autoClose ?? false)
  if (
    shouldAutoClose &&
    response.hasActiveModels === false &&
    response.hasOpenSessions !== true &&
    !hasClientSessions()
  ) {
    logger.info('🧹 No models active, automatically tearing down the engine...')
    await close()
  }
}
