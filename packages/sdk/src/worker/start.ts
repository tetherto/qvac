import type { Duplex } from 'bare-stream'
import type RPC from 'bare-rpc'
import { close as closeEngine } from '@qvac/inference/engine'
import { enableSessionEndpoint, serveRequest } from '@qvac/inference/endpoint'
import { registerPlugins } from '@qvac/inference/plugins'
import { registerRpcServerProvider } from '@qvac/inference/rpc-server-provider'
import type { QvacPlugin, RpcServerProvider } from '@qvac/inference/surface'
import { handleInitConfig, isInitConfigMessage } from '@/worker/handler-utils'
import { createWorkerRpc } from '@/server/rpc/rpc-utils'
import { getServerLogger } from '@/logging'

const logger = getServerLogger()

export interface WorkerOptions {
  plugins: readonly QvacPlugin[]
  rpcServerProvider?: RpcServerProvider | undefined
}

export type StopWorker = () => Promise<void>

// The owner's client configures the worker with a control message that is not
// an engine request. Only the owner's stream may send it.
function takeInitConfig(req: RPC.IncomingRequest, message: unknown): boolean {
  if (!isInitConfigMessage(message)) return false
  handleInitConfig(req, message)
  return true
}

export function startWorker(ipc: Duplex, ready: () => void, options: WorkerOptions): StopWorker {
  registerPlugins(options.plugins)
  if (options.rpcServerProvider) registerRpcServerProvider(options.rpcServerProvider)
  // Nothing listens until the owner mints a session token.
  enableSessionEndpoint()

  createWorkerRpc(ipc, (req) => serveRequest(req, { intercept: takeInitConfig }))
  logger.info(`Worker ready with ${options.plugins.length} plugins`)
  ready()

  return closeEngine
}
