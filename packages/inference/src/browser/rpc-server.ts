import { RpcServerOperationError } from '@/errors/index'

export async function handleStartRpcServer() {
  throw new RpcServerOperationError(
    'startRpcServer',
    'RPC servers are not available in the browser yet'
  )
}

export async function handleStopRpcServer() {
  throw new RpcServerOperationError(
    'stopRpcServer',
    'RPC servers are not available in the browser yet'
  )
}

export async function handleDiscoverRpcServers() {
  throw new RpcServerOperationError(
    'discoverRpcServers',
    'RPC server discovery is not available in the browser yet'
  )
}

export async function closeRpcResources() {}
