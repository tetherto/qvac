import test from 'brittle'
import { HyperdriveDownloadFailedError, RpcServerOperationError } from '@/errors/index'
import * as rpcServer from '@/browser/rpc-server'
import * as hyperdrive from '@/browser/hyperdrive'

// The browser build swaps the RPC server and Hyperdrive handlers for ones that
// refuse at the handler, so their native networking never reaches the bundle.

test('the browser build swaps in the RPC server and Hyperdrive handlers, with no network stubs', async (t) => {
  const { readFile } = await import('bare-fs/promises')
  const pkg = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8'))
  t.is(pkg.browser['./dist/handlers/rpc-server.js'], './dist/browser/rpc-server.js')
  t.is(pkg.browser['./dist/handlers/load-model/hyperdrive.js'], './dist/browser/hyperdrive.js')
  for (const name of ['bare-net', 'bare-http1', 'corestore', 'hyperdrive', 'hyperswarm']) {
    t.absent(pkg.browser[name], `${name} is not stubbed`)
  }
})

test('browser RPC server and Hyperdrive operations reject with their typed errors, 20x', async (t) => {
  for (let run = 0; run < 20; run++) {
    const calls: Array<[string, () => Promise<unknown>]> = [
      ['startRpcServer', rpcServer.handleStartRpcServer],
      ['stopRpcServer', rpcServer.handleStopRpcServer],
      ['discoverRpcServers', rpcServer.handleDiscoverRpcServers]
    ]
    for (const [operation, call] of calls) {
      const error = await call().then(
        () => null,
        (caught: unknown) => caught
      )
      t.ok(error instanceof RpcServerOperationError, `run ${run}: ${operation} is refused`)
      t.is((error as RpcServerOperationError).operation, operation)
    }
    const download = await hyperdrive.downloadModelFromHyperdrive().then(
      () => null,
      (caught: unknown) => caught
    )
    t.ok(
      download instanceof HyperdriveDownloadFailedError,
      `run ${run}: a Hyperdrive download is refused`
    )
    await rpcServer.closeRpcResources()
    await hyperdrive.closeSeedingHyperdrives()
  }
})
