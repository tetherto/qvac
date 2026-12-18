// Browser replacement for handlers/hub-token.ts. fetch() follows redirects
// itself and hides each hop, so the runtime can neither wait for Hugging Face
// to refuse a request before sending the token nor keep the token from the
// host a download is redirected to. A token is refused here instead of being
// stored and never used.
import type { SetHuggingFaceTokenRequest, SetHuggingFaceTokenResponse } from '@/schemas/index'
import { RequestValidationFailedError } from '@/errors/index'

export function handleSetHuggingFaceToken(
  request: SetHuggingFaceTokenRequest
): SetHuggingFaceTokenResponse {
  if (typeof request.token === 'string') {
    throw new RequestValidationFailedError(
      'a Hugging Face access token is not available in the browser yet; gated and private repositories cannot be downloaded there'
    )
  }
  return { type: 'setHuggingFaceToken', tokenSet: false }
}
