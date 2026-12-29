import { send } from '@/dispatch'
import { InvalidResponseError } from '@/errors/index'

/**
 * Sets, replaces or clears the Hugging Face access token the runtime uses to
 * download files of gated and private repositories. Only the runtime owner may
 * call it; a session that may load or download models downloads with the
 * token but cannot read or change it.
 *
 * The runtime keeps the token in memory until `close()`. It sends it only to
 * `https://huggingface.co`, and only after that host refused the request
 * without it, so public files are fetched with no credential. The host the Hub
 * redirects a download to never receives it.
 *
 * @param token - The access token, or `null` to clear it.
 * @throws {OwnerOnlyError} When a session calls it.
 *
 * @example
 * await setHuggingFaceToken(tokenTheUserEntered)
 * await loadModel({ modelSrc: 'https://huggingface.co/org/gated-repo/resolve/main/model.gguf', ... })
 * await setHuggingFaceToken(null)
 */
export async function setHuggingFaceToken(token: string | null): Promise<void> {
  const response = await send({ type: 'setHuggingFaceToken', token })
  if (response.type !== 'setHuggingFaceToken') {
    throw new InvalidResponseError('setHuggingFaceToken')
  }
}
