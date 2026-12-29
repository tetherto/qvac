import type { Duplex } from 'bare-stream'
import {
  close as closeEngine,
  createWorkerRpc,
  followHostSuspension,
  handleRequest
} from '@qvac/inference/engine'
import { registerPlugins } from '@qvac/inference/plugins'
import { registerRpcServerProvider } from '@qvac/inference/rpc-server-provider'
import type { QvacPlugin, RpcServerProvider } from '@qvac/inference/surface'
import { getServerLogger } from '@/logging'
import { WORKER_RPC_OPTIONS } from '@/utils/worker-rpc-options'

const logger = getServerLogger()

export interface WorkerOptions {
  plugins: readonly QvacPlugin[]
  rpcServerProvider?: RpcServerProvider | undefined
}

export type StopWorker = () => Promise<void>

export function startWorker(ipc: Duplex, ready: () => void, options: WorkerOptions): StopWorker {
  registerPlugins(options.plugins)
  if (options.rpcServerProvider) registerRpcServerProvider(options.rpcServerProvider)

  createWorkerRpc(ipc, handleRequest, WORKER_RPC_OPTIONS)
  // iOS and Android suspend a worklet's thread with the app. A worker in a
  // process of its own never receives these events.
  const stopFollowingHost = followHostSuspension(Bare)
  logger.info(`Worker ready with ${options.plugins.length} plugins`)
  ready()

  return async () => {
    await stopFollowingHost()
    await closeEngine()
  }
}
