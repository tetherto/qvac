// Browser replacement for endpoint/listener.ts. A page cannot listen on a
// socket, so no other process can connect to a runtime in a browser.
import { SessionEndpointUnavailableError } from '@/errors/index'
import type { SessionEndpoint } from '@/runtime/session-endpoint'

export const socketSessionEndpoint: SessionEndpoint = {
  async listen() {
    throw new SessionEndpointUnavailableError('a runtime in a browser accepts no callers')
  },
  async close() {}
}
