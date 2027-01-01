// The engine surface for a host that owns its own transport: it deserializes a
// request, calls `send`/`stream`/`duplex`, and serializes the reply. Config and
// runtime context are injected via `setConfig`/`setRuntimeContext`;
// `initialize`/`cleanupForTerminate`/`close` bracket the process lifecycle.
// `createWorkerRpc(stream, handleRequest)` serves the owner's bare-rpc stream,
// as the SDK worker does on its IPC channel.
//
// Bare consumers use the public API in `index.ts` instead.

import { socketSessionEndpoint } from '@/endpoint/listener'
import { registerSessionEndpoint } from '@/runtime/session-endpoint'

// The listener serves requests through request dispatch, so dispatch cannot
// import it; an entry module registers it once every module has loaded.
registerSessionEndpoint(socketSessionEndpoint)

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
export {
  initialize,
  cleanupForTerminate,
  type CloseOptions,
  type InitializeOptions
} from '@/runtime/lifecycle'
export { recordRunCrashed } from '@/runtime/run-record'
export { followHostSuspension, type HostSuspensionEvents } from '@/runtime/host-suspension'
export { dispatchTransport } from '@/dispatch-transport'
export { createWorkerRpc } from '@/endpoint/rpc-utils'
export { handleRequest } from '@/endpoint/serve-request'
