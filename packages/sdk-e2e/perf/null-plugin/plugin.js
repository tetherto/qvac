// A completion engine with no native code, so a run measures only the SDK's own cost per streamed token.
import {
  definePlugin,
  defineHandler,
  llmConfigSchema,
  completionStreamRequestSchema,
  completionStreamResponseSchema
} from '@qvac/inference'

export default definePlugin({
  modelType: 'perf-null',
  displayName: 'Perf null engine',
  addonPackage: 'qvac-perf-null-plugin',
  skipPrimaryModelPathValidation: true,
  loadConfigSchema: llmConfigSchema,
  createModel() {
    return { model: { async load() {}, unload() {} } }
  },
  handlers: {
    completionStream: defineHandler({
      requestSchema: completionStreamRequestSchema,
      responseSchema: completionStreamResponseSchema,
      streaming: true,
      async *handler(request) {
        const tokens = request.generationParams?.predict ?? 256
        let seq = 0
        for (let i = 0; i < tokens; i++) {
          yield {
            type: 'completionStream',
            events: [{ type: 'contentDelta', seq: seq++, text: 'x ' }]
          }
        }
        yield {
          type: 'completionStream',
          done: true,
          events: [{ type: 'completionDone', seq, stopReason: 'length' }]
        }
      }
    })
  }
})
