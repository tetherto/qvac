import type { Duplex } from 'bare-stream'
import {
  close as closeEngine,
  createWorkerRpc,
  followHostSuspension,
  handleRequest,
  recordRunCrashed
} from '@qvac/inference/engine'
import { registerPlugins } from '@qvac/inference/plugins'
import { registerRpcServerProvider } from '@qvac/inference/rpc-server-provider'
import type { QvacPlugin, RpcServerProvider } from '@qvac/inference/surface'
import { getServerLogger } from '@/logging'

const logger = getServerLogger()

export interface WorkerOptions {
  plugins: readonly QvacPlugin[]
  rpcServerProvider?: RpcServerProvider | undefined
}

export type StopWorker = () => Promise<void>

/**
 * bare-stow-runtime stops the worker in order after `event`, which would
 * otherwise be recorded as a normal end. It does so only while it is the one
 * listener, so this one runs before it and is gone by then.
 */
function recordUncaught(event: 'uncaughtException' | 'unhandledRejection'): void {
  Bare.prependOnceListener(event, () => {
    if (Bare.listenerCount(event) <= 1) recordRunCrashed()
  })
}

export function startWorker(ipc: Duplex, ready: () => void, options: WorkerOptions): StopWorker {
  registerPlugins(options.plugins)
  if (options.rpcServerProvider) registerRpcServerProvider(options.rpcServerProvider)

  createWorkerRpc(ipc, handleRequest)
  // iOS and Android suspend a worklet's thread with the app. A worker in a
  // process of its own never receives these events.
  const stopFollowingHost = followHostSuspension(Bare)
  recordUncaught('uncaughtException')
  recordUncaught('unhandledRejection')
  logger.info(`Worker ready with ${options.plugins.length} plugins`)
  ready()

  return async () => {
    await stopFollowingHost()
    await closeEngine()
  }
}
