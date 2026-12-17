import type { SetHuggingFaceTokenRequest, SetHuggingFaceTokenResponse } from '@/schemas/index'
import { setHuggingFaceToken } from '@/runtime/hub-token'
import { isRuntimeOpen } from '@/runtime/lifecycle'

export function handleSetHuggingFaceToken(
  request: SetHuggingFaceTokenRequest
): SetHuggingFaceTokenResponse {
  // A call that reaches the handler after close() cleared the token would
  // otherwise carry it into the next start of the runtime.
  if (!isRuntimeOpen()) return { type: 'setHuggingFaceToken', tokenSet: false }
  setHuggingFaceToken(request.token ?? undefined)
  return { type: 'setHuggingFaceToken', tokenSet: typeof request.token === 'string' }
}
