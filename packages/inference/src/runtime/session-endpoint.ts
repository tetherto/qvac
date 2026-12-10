import { SessionEndpointUnavailableError } from '@/errors/index'

/**
 * The listener that accepts callers in other processes. The package's entry
 * modules register it, so request dispatch and the runtime lifecycle reach it
 * through this module and never import the endpoint, which itself dispatches
 * requests.
 */
export interface SessionEndpoint {
  /** Starts listening, if it does not already, and resolves with the address. */
  listen(): Promise<string>
  /** Ends every caller connection and stops listening. */
  close(): Promise<void>
}

let endpoint: SessionEndpoint | undefined

export function registerSessionEndpoint(value: SessionEndpoint): void {
  endpoint = value
}

/**
 * @throws {SessionEndpointUnavailableError} When no endpoint is registered, or
 *   when it cannot listen.
 */
export function listenForSessions(): Promise<string> {
  if (!endpoint) {
    return Promise.reject(new SessionEndpointUnavailableError('this host has no session endpoint'))
  }
  return endpoint.listen()
}

export async function closeSessionEndpoint(): Promise<void> {
  await endpoint?.close()
}
