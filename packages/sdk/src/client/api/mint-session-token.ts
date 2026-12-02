import type { RPCOptions, SessionAccess, SessionTokenOptions } from '@qvac/inference/surface'
import { send } from '@/client/rpc/rpc-client'
import { InvalidResponseError } from '@/utils/errors-client'

/**
 * Issues a token that opens one session on this process's runtime, and returns
 * the descriptor another process passes to `connectSession`. Only the runtime
 * owner can mint: a session that calls it is refused with `OwnerOnlyError`.
 *
 * A token opens one session, once. It stops working 60 seconds after it is
 * minted, and when the runtime closes. Hand the descriptor to the other
 * process over a channel only that process reads, such as its stdin. A command
 * line argument or an environment variable is readable by other processes of
 * the same user.
 *
 * @param options - `grant` lists the permissions of the session, as
 *   `openSession` takes them, and is required. `name` labels the session in
 *   worker logs.
 * @returns The descriptor, and the id the session gets once the caller connects.
 * @throws {SessionGrantInvalidError} When the grant names a permission the
 *   worker does not have.
 * @throws {SessionEndpointUnavailableError} When the worker cannot listen for
 *   session connections.
 *
 * @example
 * ```typescript
 * const access = await mintSessionToken({ name: 'transcriber', grant: ['transcription/transcribe'] })
 * const child = spawn(process.execPath, ['consumer.js'], { stdio: ['pipe', 'inherit', 'inherit'] })
 * child.stdin.end(access.descriptor)
 * ```
 */
export async function mintSessionToken(
  options: SessionTokenOptions,
  rpcOptions?: RPCOptions
): Promise<SessionAccess> {
  const response = await send(
    {
      type: 'mintSessionToken',
      grant: [...options.grant],
      ...(options.name !== undefined && { name: options.name })
    },
    rpcOptions
  )
  if (response.type !== 'mintSessionToken') throw new InvalidResponseError('mintSessionToken')
  const { descriptor, tokenId, sessionId, runtimeId, expiresAt } = response
  return { descriptor, tokenId, sessionId, runtimeId, expiresAt }
}
