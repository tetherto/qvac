import { close as closeEngine } from '@qvac/inference/engine'
import { createErrorResponse, RequestValidationFailedError } from '@qvac/inference/surface'
import { mountFile, prepareBrowserRuntime } from '@qvac/inference/browser'
import { registerPlugins } from '@qvac/inference/plugins'
import { llmPlugin } from '@qvac/inference/llamacpp-completion/plugin'
import { getServerLogger } from '@/logging'
import { handleRequest } from '@/worker/handle-request'
import { createWorkerRpc } from '@/server/rpc/rpc-utils'
import { createWorkerPortStream, type WorkerPort } from '@/utils/worker-port-stream'
import { mountBrowserFileGroup } from '@/worker/browser-file-mount'
import { browserControlMessageSchema, type BrowserControlResult } from '@/schemas/browser-control'

const port = globalThis as unknown as WorkerPort
const ipc = createWorkerPortStream(port)
const runtimeReady = prepareBrowserRuntime()

function reply(result: BrowserControlResult): void {
  port.postMessage(result, [])
}

port.addEventListener('message', (event) => {
  const data = event.data as { type?: unknown; id?: unknown } | null
  // RPC bytes and anything else that is not a control message are not ours.
  if (
    (data?.type !== 'qvac:mount-files' && data?.type !== 'qvac:close') ||
    typeof data.id !== 'number'
  ) {
    return
  }
  const id = data.id
  const parsed = browserControlMessageSchema.safeParse(event.data)

  void (async () => {
    try {
      await runtimeReady
      if (!parsed.success) {
        throw new RequestValidationFailedError(
          `Invalid browser control message: ${parsed.error.message}`
        )
      }
      const message = parsed.data
      if (message.type === 'qvac:mount-files') {
        mountBrowserFileGroup(message.files, mountFile)
      } else {
        // The page can call close() again, so a model whose state was not saved is kept for it.
        await closeEngine({ keepFailedModels: true })
      }
      reply({ type: 'qvac:control-result', id })
    } catch (error) {
      // Always answer: the client waits for this reply, a close without a timeout.
      try {
        reply({ type: 'qvac:control-result', id, error: createErrorResponse(error) })
      } catch {
        reply({
          type: 'qvac:control-result',
          id,
          error: createErrorResponse(new Error('The worker could not report its error'))
        })
      }
    }
  })()
})

await runtimeReady
registerPlugins([llmPlugin])
createWorkerRpc(ipc, handleRequest)
getServerLogger().info('Browser worker ready')
