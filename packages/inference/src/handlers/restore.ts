import { send } from '@/dispatch'
import { handleStartRpcServer } from '@/handlers/rpc-server'
import { handleSuspend } from '@/handlers/suspend'
import { getEngineLogger } from '@/logging/index'
import { setHuggingFaceToken } from '@/runtime/hub-token'
import { isRuntimeOpen } from '@/runtime/lifecycle'
import { generateRandomRequestId } from '@/runtime/request-id'
import { carryModelCrashes } from '@/runtime/run-record'
import { isSessionOpen } from '@/runtime/session-registry'
import { addWaitingModels, loadWaitingModel } from '@/runtime/unrestored-models'
import type { Request } from '@/schemas/index'
import type { RestoreRequest, RestoreResponse } from '@/schemas/restore'
import { startRpcServerRequestSchema } from '@/schemas/rpc-server'

const logger = getEngineLogger()

/** Crashes in a row a model was loading or busy in, after which it is not loaded again. */
const MAX_MODEL_CRASHES = 2

/**
 * Brings back what a lost engine held. The first response follows the
 * settings, RPC servers and sessions; one more follows each model, loaded one
 * at a time.
 */
export async function* handleRestore(request: RestoreRequest): AsyncGenerator<RestoreResponse> {
  addWaitingModels(request.models)
  const crashes = carryModelCrashes(request.models.map(({ modelId }) => modelId))

  if (request.huggingFaceToken !== undefined) setHuggingFaceToken(request.huggingFaceToken)
  for (const { serverId, request: start } of request.servers) {
    try {
      await handleStartRpcServer(
        startRpcServerRequestSchema.parse({ ...start, requestId: generateRandomRequestId() }),
        serverId
      )
    } catch (error) {
      logger.warn(`RPC server ${serverId} could not be started again`, { error })
    }
  }
  for (const session of request.sessions) {
    try {
      await send(session as Request)
    } catch (error) {
      logger.warn('A session could not be opened again', { error })
    }
  }
  yield { type: 'restore' }

  // Suspects last, so a model that crashes the engine again delays no other.
  const suspect = (modelId: string) => (crashes.get(modelId) ?? 0) > 0
  const models = [
    ...request.models.filter(({ modelId }) => !suspect(modelId)),
    ...request.models.filter(({ modelId }) => suspect(modelId))
  ]
  for (const { modelId, reload } of models) {
    try {
      const loaded = await loadWaitingModel(modelId, async (loads) => {
        const count = crashes.get(modelId) ?? 0
        if (count >= MAX_MODEL_CRASHES) {
          throw new Error(`The engine crashed ${count} times in a row while it used the model`)
        }
        for (const load of loads) await loadAgain(modelId, load)
        if (reload) await loadAgain(modelId, reload)
      })
      if (!loaded) continue
      yield { type: 'restore', modelId }
    } catch (error) {
      logger.error(`Model ${modelId} was not loaded again`, { error })
      yield {
        type: 'restore',
        modelId,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }
  if (request.suspended && isRuntimeOpen()) await handleSuspend()
}

async function loadAgain(modelId: string, load: Record<string, unknown>): Promise<void> {
  const { sessionId } = load
  if (typeof sessionId === 'string' && !isSessionOpen(sessionId)) return
  const response = await send({
    ...load,
    requestId: generateRandomRequestId(),
    withProgress: false
  } as unknown as Request)
  if (response.type !== 'loadModel') throw new Error(`Unexpected response ${response.type}`)
  if (!response.success) throw new Error(response.error ?? 'The load failed')
  if (response.modelId !== undefined && response.modelId !== modelId) {
    throw new Error(`The load returned model ${response.modelId}`)
  }
}
