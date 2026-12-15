import type { SetHuggingFaceTokenRequest, SetHuggingFaceTokenResponse } from '@/schemas/index'
import { setHuggingFaceToken } from '@/runtime/hub-token'

export function handleSetHuggingFaceToken(
  request: SetHuggingFaceTokenRequest
): SetHuggingFaceTokenResponse {
  setHuggingFaceToken(request.token ?? undefined)
  return { type: 'setHuggingFaceToken', tokenSet: request.token !== null }
}
