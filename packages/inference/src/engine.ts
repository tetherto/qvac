// The engine surface for a host that owns its own transport: it deserializes a
// request, calls `send`/`stream`/`duplex`, and serializes the reply. Config and
// runtime context are injected via `setConfig`/`setRuntimeContext`;
// `initialize`/`cleanupForTerminate`/`close` bracket the process lifecycle.
//
// A host that speaks the wire contract over bare-rpc can hand each request to
// `serveRequest` instead, which frames the answer, and can accept session
// connections from other processes with `enableSessionEndpoint`.
//
// Bare consumers use the public API in `index.ts` instead.

import type { Request } from '@/schemas/index'
import { registry } from '@/registry'
import { handlerSupportsProgress } from '@/selection'

export {
  send,
  stream,
  duplex,
  close,
  type DuplexSession,
  type DuplexWritable,
  type DuplexReadable
} from '@/dispatch'
export { setConfig, setRuntimeContext } from '@/runtime/state'
export { initialize, cleanupForTerminate, type InitializeOptions } from '@/runtime/lifecycle'
export { serveRequest, type Caller, type ServeOptions } from '@/endpoint/serve'
export {
  enableSessionEndpoint,
  HELLO_TIMEOUT_MS,
  MAX_ENDPOINT_CONNECTIONS
} from '@/endpoint/listen'
export { SESSION_TOKEN_REDEEM_WINDOW_MS } from '@/runtime/session-tokens'
export { getRuntimeId } from '@/runtime/runtime-id'

// The wire transport a request needs: reply, stream, progress, or duplex.
// Returns undefined for an unknown type. A host reads it to pick the matching
// response before calling `send`/`stream`/`duplex`. It is request-aware: a reply
// operation that supports progress reports `progress` when the caller asked for
// progress (`withProgress`). Both `stream` and `progress` run through `stream()`;
// the separate `progress` value tells a host to throttle progress updates, which
// a native data stream such as completion tokens must never do.
export function dispatchTransport(request: Request) {
  const entry = registry[request.type]
  if (!entry) return undefined
  if (entry.type !== 'reply') return entry.type
  return handlerSupportsProgress(entry, request) ? 'progress' : 'reply'
}
