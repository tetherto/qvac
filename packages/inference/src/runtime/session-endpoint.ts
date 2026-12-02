/**
 * The listener that accepts session connections. The engine core holds only
 * this slot: the listener itself lives under `endpoint/`, which a host imports
 * when it wants one, so a host that never accepts connections loads no socket
 * code.
 */
export interface SessionEndpoint {
  /** Starts listening if needed and returns the address callers connect to. */
  listen(): Promise<string>
  /** Ends every connection and stops listening. */
  close(): Promise<void>
}

let endpoint: SessionEndpoint | null = null

export function registerSessionEndpoint(registered: SessionEndpoint): void {
  endpoint = registered
}

export function getSessionEndpoint(): SessionEndpoint | null {
  return endpoint
}

/** Engine shutdown. The registration stays, so the next start can listen again. */
export async function closeSessionEndpoint(): Promise<void> {
  await endpoint?.close()
}
