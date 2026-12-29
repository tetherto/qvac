import type { GetLastRuntimeExitRequest, GetLastRuntimeExitResponse } from '@/schemas/runtime-exit'
import { getLastExit } from '@/runtime/run-record'

export function handleGetLastRuntimeExit(
  _request: GetLastRuntimeExitRequest
): GetLastRuntimeExitResponse {
  const exit = getLastExit()
  return { type: 'getLastRuntimeExit', ...(exit && { exit }) }
}
