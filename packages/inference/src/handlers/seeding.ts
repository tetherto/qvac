import type {
  GetSeedingStatusRequest,
  GetSeedingStatusResponse,
  SeedModelRequest,
  SeedModelResponse,
  StopSeedingRequest,
  StopSeedingResponse
} from '@/schemas/index'
import { getSeedingStatus, seedModel, stopSeeding } from '@/seeding/manager'
import { getRequestRegistry } from '@/runtime/index'
import { generateRandomRequestId } from '@/runtime/request-id'
import { resolveSessionId } from '@/runtime/session-id'
import { DownloadCancelledError, InferenceCancelledError } from '@/errors/index'

// The seeding handlers throw their typed errors: a caller tells "another process
// owns seeding" from "not supported here" by the error, not by its text.

export async function handleSeedModel(request: SeedModelRequest): Promise<SeedModelResponse> {
  const requestId = request.requestId ?? generateRandomRequestId()
  const sessionId = resolveSessionId(request)
  await using ctx = await getRequestRegistry().begin({ requestId, sessionId, kind: 'seedModel' })
  try {
    const seed = await seedModel(
      {
        modelSrc: request.modelSrc,
        sha256Checksum: request.sha256Checksum,
        address: request.address
      },
      {
        signal: ctx.signal,
        requestBinding: { signal: ctx.signal, scope: ctx.scope, requestId, sessionId }
      }
    )
    return {
      type: 'seedModel',
      success: true,
      source: seed.source,
      addressType: seed.address.type,
      ...(seed.address.name !== undefined && { addressName: seed.address.name }),
      ...(seed.address.key !== undefined && { addressKey: seed.address.key }),
      state: seed.state
    }
  } catch (error) {
    if (ctx.signal.aborted && error instanceof DownloadCancelledError) {
      throw new InferenceCancelledError(requestId, {}, error)
    }
    throw error
  }
}

export async function handleStopSeeding(request: StopSeedingRequest): Promise<StopSeedingResponse> {
  const stopped = await stopSeeding(
    'all' in request
      ? { all: true }
      : 'address' in request
        ? { address: request.address }
        : { modelSrc: request.modelSrc }
  )
  return { type: 'stopSeeding', success: true, stopped }
}

export function handleGetSeedingStatus(
  _request: GetSeedingStatusRequest
): GetSeedingStatusResponse {
  return { type: 'getSeedingStatus', success: true, ...getSeedingStatus() }
}
