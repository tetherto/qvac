import type {
  StartRpcServerRequest,
  StopRpcServerRequest,
  DiscoverRpcServersRequest
} from '@/schemas/rpc-server'
import { getRequestRegistry } from '@/runtime/request-context'
import { generateRandomRequestId } from '@/runtime/request-id'
import { rpcServers } from '@/rpc/instance'
import { discoverRpcEndpoints } from '@/rpc/discovery'
import { clearRpcServerProvider } from '@/rpc/provider'
import {
  RpcServerOperationError,
  InferenceCancelledError,
  RequestIdConflictError
} from '@/errors/index'

const requests = new Map<Promise<unknown>, { requestId: string; sessionId: string | undefined }>()
let closing: Promise<void> | undefined

async function run<T>(operation: string, work: () => Promise<T>): Promise<T> {
  if (closing) throw new RpcServerOperationError(operation, 'Engine is closing')
  try {
    return await work()
  } catch (error) {
    if (
      error instanceof InferenceCancelledError ||
      error instanceof RpcServerOperationError ||
      error instanceof RequestIdConflictError
    ) {
      throw error
    }
    throw new RpcServerOperationError(
      operation,
      error instanceof Error ? error.message : String(error),
      error
    )
  }
}

async function withContext<T>(
  kind: 'rpcServer' | 'rpcDiscovery',
  requestId: string,
  sessionId: string | undefined,
  work: (ctx: import('@/runtime/request-context').RequestContext) => Promise<T>
): Promise<T> {
  const task = (async () => {
    await using ctx = await getRequestRegistry().begin({ requestId, sessionId, kind })
    return await work(ctx)
  })()
  requests.set(task, { requestId, sessionId })
  try {
    return await task
  } catch (error) {
    if (error instanceof InferenceCancelledError) {
      throw new InferenceCancelledError(requestId, error.partial, error)
    }
    throw error
  } finally {
    requests.delete(task)
  }
}

/** `serverId` is set when the server is started again after a crash, under the id it had. */
export async function handleStartRpcServer(request: StartRpcServerRequest, serverId?: string) {
  return run('startRpcServer', () =>
    withContext(
      'rpcServer',
      request.requestId ?? generateRandomRequestId(),
      request.sessionId,
      async (ctx) => ({
        type: 'startRpcServer' as const,
        ...(await rpcServers.start(request, ctx, serverId))
      })
    )
  )
}
export async function handleStopRpcServer(request: StopRpcServerRequest) {
  return run('stopRpcServer', async () => {
    await rpcServers.stop(request.serverId)
    return { type: 'stopRpcServer' as const }
  })
}
export async function handleDiscoverRpcServers(request: DiscoverRpcServersRequest) {
  return run('discoverRpcServers', () =>
    withContext(
      'rpcDiscovery',
      request.requestId ?? generateRandomRequestId(),
      request.sessionId,
      async (ctx) => ({
        type: 'discoverRpcServers' as const,
        servers: await discoverRpcEndpoints(request.topic, request.timeoutMs ?? 5000, ctx)
      })
    )
  )
}

export function closeRpcResources(): Promise<void> {
  if (closing) return closing
  closing = (async () => {
    for (const target of requests.values()) getRequestRegistry().cancel(target)
    const stopping = rpcServers.close()
    const results = await Promise.allSettled([stopping, ...requests.keys()])
    const stopResult = results[0]!
    if (stopResult.status === 'rejected') throw stopResult.reason
    clearRpcServerProvider()
  })()
  return closing.finally(() => {
    closing = undefined
  })
}
