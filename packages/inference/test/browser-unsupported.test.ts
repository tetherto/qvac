import test from 'brittle'
import {
  HyperdriveDownloadFailedError,
  ModelLoadFailedError,
  PluginNotFoundError,
  RequestValidationFailedError,
  RpcServerOperationError,
  SessionEndpointUnavailableError,
  TranslationFailedError
} from '@/errors/index'
import * as rpcServer from '@/browser/rpc-server'
import * as hyperdrive from '@/browser/hyperdrive'
import * as archive from '@/browser/archive'
import * as hubToken from '@/browser/hub-token'
import { translate } from '@/browser/translate'
import { socketSessionEndpoint } from '@/browser/listener'
import { isArchiveUrl as nativeIsArchiveUrl } from '@/utils/archive'
import { handleLoadModel } from '@/handlers/load-model/handler'
import { loadModelRequestSchema } from '@/schemas/load-model'
import { RTMDET_INS_M_COCO_F16 } from '@/models/registry/index'

// The browser build swaps the RPC server and Hyperdrive handlers for ones that
// refuse at the handler, so their native networking never reaches the bundle.

test('the browser build swaps in the RPC server and Hyperdrive handlers, with no network stubs', async (t) => {
  const { readFile } = await import('bare-fs/promises')
  const pkg = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8'))
  t.is(pkg.browser['./dist/handlers/rpc-server.js'], './dist/browser/rpc-server.js')
  t.is(pkg.browser['./dist/handlers/load-model/hyperdrive.js'], './dist/browser/hyperdrive.js')
  t.is(pkg.browser['./dist/utils/archive.js'], './dist/browser/archive.js')
  t.is(pkg.browser['./dist/plugins/ops/translate.js'], './dist/browser/translate.js')
  t.is(pkg.browser['./dist/endpoint/listener.js'], './dist/browser/listener.js')
  for (const name of [
    'bare-net',
    'bare-pipe',
    'bare-http1',
    'corestore',
    'hyperdrive',
    'hyperswarm',
    'bare-zlib',
    'tar-stream'
  ]) {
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

test('browser archive sources are refused with a typed error, and recognized as natively', async (t) => {
  for (const source of [
    'https://example.com/models/model.tar.gz?download=1',
    '/.qvac/mounted/picked/model.tgz',
    'model.tar'
  ]) {
    t.ok(archive.isArchiveUrl(source), `${source} is an archive`)
    t.is(archive.isArchiveUrl(source), nativeIsArchiveUrl(source))
    let error: unknown = null
    try {
      archive.assertArchiveSupported(source)
    } catch (caught) {
      error = caught
    }
    t.ok(error instanceof ModelLoadFailedError, `${source} is refused`)
    t.ok((error as Error).message.includes('Load the GGUF files it contains instead'))
  }
  t.absent(archive.isArchiveUrl('https://example.com/model.gguf'))
  t.is(await archive.isShardedExtractionComplete(), false)
  await t.exception(archive.extractAndValidateShardedArchive('model.tar'), /cannot extract yet/)
})

test('browser translate is refused with a typed error before any work', async (t) => {
  const error = await translate()
    .next()
    .then(
      () => null,
      (caught: unknown) => caught
    )
  t.ok(error instanceof TranslationFailedError)
  t.ok((error as Error).message.includes('not available in the browser yet'))
})

test('a runtime in a browser refuses a Hugging Face token instead of storing one it cannot send', async (t) => {
  const { readFile } = await import('bare-fs/promises')
  const pkg = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8'))
  t.is(pkg.browser['./dist/handlers/hub-token.js'], './dist/browser/hub-token.js')

  let error: unknown = null
  try {
    hubToken.handleSetHuggingFaceToken({ type: 'setHuggingFaceToken', token: 'hf_any' })
  } catch (caught) {
    error = caught
  }
  t.ok(error instanceof RequestValidationFailedError)
  t.ok((error as Error).message.includes('not available in the browser yet'))
  t.absent((error as Error).message.includes('hf_any'), 'the message does not hold the token')
  t.alike(hubToken.handleSetHuggingFaceToken({ type: 'setHuggingFaceToken', token: null }), {
    type: 'setHuggingFaceToken',
    tokenSet: false
  })
})

test('a runtime in a browser accepts no callers from another process', async (t) => {
  const error = await socketSessionEndpoint.listen().then(
    () => null,
    (caught: unknown) => caught
  )
  t.ok(error instanceof SessionEndpointUnavailableError)
  await socketSessionEndpoint.close()
})

test('a runtime without the native segmentation plugin refuses the load before downloading', async (t) => {
  const load = loadModelRequestSchema.parse({
    type: 'loadModel',
    modelSrc: RTMDET_INS_M_COCO_F16.src,
    modelType: 'ggml-instance-segmentation'
  })
  t.alike(await handleLoadModel(load), {
    type: 'loadModel',
    success: false,
    error: new PluginNotFoundError('ggml-instance-segmentation').message
  })
})

test('a runtime without the object pose plugin refuses the load before downloading', async (t) => {
  const load = loadModelRequestSchema.parse({
    type: 'loadModel',
    modelSrc: 'registry://hf/worldground3d-2b-head-f16.gguf',
    modelType: 'ggml-object-pose',
    modelConfig: { mode: 'grounding' }
  })
  t.alike(await handleLoadModel(load), {
    type: 'loadModel',
    success: false,
    error: new PluginNotFoundError('ggml-object-pose').message
  })
})
