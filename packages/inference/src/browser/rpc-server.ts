import { RpcServerOperationError } from '@/errors/index'

export async function handleStartRpcServer() {
  throw new RpcServerOperationError('startRpcServer', 'RPC servers are unavailable in the browser')
}

export async function handleStopRpcServer() {
  throw new RpcServerOperationError('stopRpcServer', 'RPC servers are unavailable in the browser')
}

export async function handleDiscoverRpcServers() {
  throw new RpcServerOperationError(
    'discoverRpcServers',
    'RPC server discovery is unavailable in the browser'
  )
}

export async function closeRpcResources() {}
