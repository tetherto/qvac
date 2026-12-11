import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import Fastify from 'fastify'
import { z } from 'zod'
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider
} from 'fastify-type-provider-zod'
import { SDK_CLIENT_ERROR_CODES } from '@qvac/sdk'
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

describe('error handler worker loss', () => {
  it('answers 503 worker_restarting with Retry-After for a crashed worker', async () => {
    const app = Fastify()
    app.decorate('qvac', { recovery: { retryAfterMs: () => 2500 } } as never)
    await app.register(errorHandlerPlugin)
    app.get('/crash', () => {
      throw Object.assign(new Error('worker crashed'), {
        code: SDK_CLIENT_ERROR_CODES.WORKER_CRASHED
      })
    })
    try {
      const res = await app.inject({ method: 'GET', url: '/crash' })
      assert.equal(res.statusCode, 503)
      assert.equal(res.headers['retry-after'], '3')
      assert.equal((res.json() as { error: { code: string } }).error.code, 'worker_restarting')
    } finally {
      await app.close()
    }
  })
})
