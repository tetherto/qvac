import type { RPCOptions } from '@qvac/inference/surface'
import { send } from '@/client/rpc/rpc-client'
import { InvalidResponseError } from '@/utils/errors-client'

/**
 * Sets, replaces or clears the Hugging Face access token the runtime uses to
 * download files of gated and private repositories. Only the runtime owner may
 * call it: a session handle has no such method, and the worker refuses the
 * request from a session with `OwnerOnlyError`. A session that may load or
 * download models downloads with the token but cannot read or change it.
 *
 * The runtime keeps the token in memory until it closes; set it again after a
 * new runtime starts. The runtime sends it only to `https://huggingface.co`,
 * and only after that host refused the request without it, so public files are
 * fetched with no credential. The host the Hub redirects a download to never
 * receives it.
 *
 * @param token - The access token, or `null` to clear it.
 * @param options - Optional RPC options.
 * @throws {HuggingFaceTokenRequiredError} From a later `loadModel` or
 *   `downloadAsset`, when the Hub refuses a file and no token is set.
 * @throws {HuggingFaceTokenRejectedError} From a later `loadModel` or
 *   `downloadAsset`, when the Hub refuses a file although the token was sent.
 *
 * @example
 * ```typescript
 * await setHuggingFaceToken(tokenTheUserEntered)
 * const modelId = await loadModel({
 *   modelSrc: 'https://huggingface.co/org/gated-repo/resolve/main/model.gguf',
 *   modelType: 'llamacpp-completion'
 * })
 * await setHuggingFaceToken(null)
 * ```
 */
export async function setHuggingFaceToken(
  token: string | null,
  options?: RPCOptions
): Promise<void> {
  const response = await send({ type: 'setHuggingFaceToken', token }, options)
  if (response.type !== 'setHuggingFaceToken') {
    throw new InvalidResponseError('setHuggingFaceToken')
  }
}
