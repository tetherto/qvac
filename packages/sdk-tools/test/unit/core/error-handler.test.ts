import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import Fastify from 'fastify'
import { z } from 'zod'
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider
} from 'fastify-type-provider-zod'
import errorHandlerPlugin from '@/serve/core/plugins/error-handler'

describe('error handler paging codes', () => {
  it('reports limit, offset and order without any extension codes', async () => {
    const app = Fastify()
    app.setValidatorCompiler(validatorCompiler)
    app.setSerializerCompiler(serializerCompiler)
    await app.register(errorHandlerPlugin)
    app.withTypeProvider<ZodTypeProvider>().get(
      '/jobs',
      {
        schema: {
          querystring: z.object({
            limit: z.coerce.number().int().min(1).optional(),
            offset: z.coerce.number().int().min(0).optional(),
            order: z.enum(['asc', 'desc']).optional()
          })
        }
      },
      () => ({ ok: true })
    )
    try {
      for (const [query, code] of [
        ['limit=0', 'invalid_limit'],
        ['offset=-1', 'invalid_offset'],
        ['order=up', 'invalid_order']
      ]) {
        const res = await app.inject({ method: 'GET', url: `/jobs?${query}` })
        assert.equal(res.statusCode, 400, query)
        assert.equal((res.json() as { error: { code: string } }).error.code, code, query)
      }
    } finally {
      await app.close()
    }
  })
})
