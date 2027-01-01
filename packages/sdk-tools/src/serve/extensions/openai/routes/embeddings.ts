import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { embed } from '@qvac/sdk'
import { requireModel } from '@/serve/core/plugins/require-model'
import { logUnsupported } from '@/serve/core/plugins/log-unsupported'
import {
  embeddingsBody,
  EMBEDDINGS_UNSUPPORTED_PARAMS
} from '@/serve/extensions/openai/schemas/embeddings'

const descriptions = {
  embed: `
Compute embeddings for a single string or an array of strings.

**Output**: \`data[]\` always wraps each input's vector under
\`{ object: 'embedding', index, embedding }\`, matching OpenAI. \`embedding\` is
a \`number[]\`, or a base64 string of little-endian float32 values with
\`encoding_format: 'base64'\`.

**Ignored params** (warned, not rejected): \`dimensions\` (no
truncation/padding), \`user\`.

**Token accounting**: \`usage.prompt_tokens\` and \`total_tokens\` are
reported as 0 — the SDK \`embed()\` operation doesn't surface a token count.
`.trim()
}

// lunte-disable-next-line require-await
const plugin: FastifyPluginAsyncZod = async (app) => {
  app.post(
    '/v1/embeddings',
    {
      schema: {
        body: embeddingsBody,
        tags: ['Embeddings'],
        summary: 'Generate embeddings',
        description: descriptions.embed
      },
      config: { unsupportedParams: [...EMBEDDINGS_UNSUPPORTED_PARAMS] },
      preHandler: [requireModel('embedding'), logUnsupported]
    },
    async (req) => {
      const { input, encoding_format: encodingFormat } = req.body
      const inputs = Array.isArray(input) ? input : [input]
      const { sdkModelId, alias } = req.qvacModel!

      app.qvac.logger.info(`  embed model=${alias} inputs=${inputs.length}`)

      // Route through the right `embed()` overload so result shape narrows.
      const op =
        inputs.length === 1
          ? embed({ modelId: sdkModelId, text: inputs[0]! })
          : embed({ modelId: sdkModelId, text: inputs })
      req.bindCancel(op.requestId)
      const { embedding } = await op

      const isBatch = Array.isArray(embedding[0])
      const vectors = isBatch ? (embedding as number[][]) : [embedding as number[]]
      // OpenAI's Node client asks for base64 by default and decodes the reply as float32.
      const data = vectors.map((vec, index) => ({
        object: 'embedding' as const,
        index,
        embedding:
          encodingFormat === 'base64'
            ? Buffer.from(Float32Array.from(vec).buffer).toString('base64')
            : vec
      }))

      app.qvac.logger.info(`  embed done vectors=${vectors.length} dim=${vectors[0]?.length ?? 0}`)

      return {
        object: 'list' as const,
        data,
        model: alias,
        usage: { prompt_tokens: 0, total_tokens: 0 }
      }
    }
  )
}

export default plugin
