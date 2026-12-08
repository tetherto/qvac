import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import type { FastifyInstance } from 'fastify'
import { buildServer } from '@/serve/index'

const PATH = '/qvac/v1/test/socket'
const KEY = 'test-key'

async function server(apiKey?: string): Promise<FastifyInstance> {
  const app = await buildServer({
    projectRoot: tmpdir(),
    port: 0,
    host: '127.0.0.1',
    quiet: true,
    extensions: [],
    corsOrigins: ['http://trusted.test'],
    apiKey
  })
  app.get(PATH, { websocket: true }, (socket) => {
    socket.send('hello')
    socket.close(1000)
  })
  await app.ready()
  return app
}

function upgrade(
  app: FastifyInstance,
  headers: Record<string, string>
): Promise<{ opened: true } | { status: number }> {
  return app
    .injectWS(PATH, { headers: { host: '127.0.0.1:8080', ...headers } })
    .then((ws) => {
      ws.terminate()
      return { opened: true as const }
    })
    .catch((err: Error) => {
      const status = /Unexpected server response: (\d+)/.exec(err.message)
      if (status === null) throw err
      return { status: Number(status[1]) }
    })
}

describe('WebSocket upgrade checks', () => {
  let app: FastifyInstance
  before(async () => {
    app = await server(KEY)
  })
  after(async () => {
    await app.close()
  })

  const auth = { authorization: `Bearer ${KEY}` }

  it('upgrades a request with the bearer key and an allowed Host', async () => {
    assert.deepEqual(await upgrade(app, auth), { opened: true })
  })

  it('refuses a missing or wrong bearer key with 401', async () => {
    assert.deepEqual(await upgrade(app, {}), { status: 401 })
    assert.deepEqual(await upgrade(app, { authorization: 'Bearer nope' }), { status: 401 })
  })

  it('refuses a Host outside the allowlist with 403', async () => {
    assert.deepEqual(await upgrade(app, { ...auth, host: 'rebind.attacker.test' }), {
      status: 403
    })
  })

  it('refuses a browser Origin outside the CORS origins, and takes a trusted one', async () => {
    assert.deepEqual(await upgrade(app, { ...auth, origin: 'http://evil.test' }), {
      status: 403
    })
    assert.deepEqual(await upgrade(app, { ...auth, origin: 'http://trusted.test' }), {
      opened: true
    })
  })

  it('refuses an upgrade while the runtime is suspended with 503', async () => {
    app.qvac.runtime.state = 'suspended'
    try {
      assert.deepEqual(await upgrade(app, auth), { status: 503 })
    } finally {
      app.qvac.runtime.state = 'active'
    }
  })
})

describe('WebSocket upgrade without an API key', () => {
  let app: FastifyInstance
  before(async () => {
    app = await server()
  })
  after(async () => {
    await app.close()
  })

  it('still refuses a cross-site page that CORS would not cover', async () => {
    assert.deepEqual(await upgrade(app, { origin: 'http://evil.test' }), { status: 403 })
    assert.deepEqual(await upgrade(app, {}), { opened: true })
  })
})
