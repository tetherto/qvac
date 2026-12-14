import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import type { FastifyInstance } from 'fastify'
import { buildServer } from '@/serve/index'

const UPLOAD = '/qvac/v1/test/upload'
const ADMIN_READ = '/qvac/v1/test/admin'
const CHECKED_READ = '/qvac/v1/test/loads-model'
const BOUNDARY = 'qvac-test-boundary'
const MULTIPART_BODY = [
  `--${BOUNDARY}`,
  'Content-Disposition: form-data; name="file"; filename="a.txt"',
  'Content-Type: text/plain',
  '',
  'hello',
  `--${BOUNDARY}--`,
  ''
].join('\r\n')

let uploadCalls = 0

async function server(docs = false, allowAnyHost = false): Promise<FastifyInstance> {
  const app = await buildServer({
    projectRoot: tmpdir(),
    port: 8080,
    host: '127.0.0.1',
    quiet: true,
    docs,
    allowAnyHost,
    extensions: [],
    corsOrigins: ['https://trusted.example']
  })
  app.post(UPLOAD, async (req) => {
    uploadCalls++
    const file = await req.file()
    return { name: file?.filename ?? null }
  })
  app.delete(UPLOAD, () => ({ deleted: true }))
  app.get(UPLOAD, () => ({ ok: true }))
  app.get(ADMIN_READ, { config: { admin: true } }, () => ({ ok: true }))
  app.get(CHECKED_READ, { config: { checkOrigin: true } }, () => ({ ok: true }))
  await app.ready()
  return app
}

function upload(app: FastifyInstance, origin?: string) {
  return app.inject({
    method: 'POST',
    url: UPLOAD,
    headers: {
      host: '127.0.0.1:8080',
      'content-type': `multipart/form-data; boundary=${BOUNDARY}`,
      ...(origin === undefined ? {} : { origin })
    },
    payload: MULTIPART_BODY
  })
}

function errorCode(res: { json: () => unknown }): string | undefined {
  return (res.json() as { error?: { code?: string } }).error?.code
}

describe('origin guard', () => {
  let app: FastifyInstance
  before(async () => {
    app = await server()
    app.qvac.serveConfig.enableAdmin = true
  })
  after(async () => {
    await app.close()
  })

  it('refuses a multipart upload from a foreign origin before the handler runs', async () => {
    const callsBefore = uploadCalls
    const res = await upload(app, 'https://evil.example')
    assert.equal(res.statusCode, 403)
    assert.equal(errorCode(res), 'origin_not_allowed')
    assert.equal(uploadCalls, callsBefore)
  })

  it('refuses an opaque null origin', async () => {
    const res = await upload(app, 'null')
    assert.equal(res.statusCode, 403)
    assert.equal(errorCode(res), 'origin_not_allowed')
  })

  it('refuses a DELETE from a foreign origin', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: UPLOAD,
      headers: { host: '127.0.0.1:8080', origin: 'https://evil.example' }
    })
    assert.equal(res.statusCode, 403)
    assert.equal(errorCode(res), 'origin_not_allowed')
  })

  it('accepts an upload with no Origin and from an allowlisted origin', async () => {
    for (const origin of [undefined, 'https://trusted.example']) {
      const res = await upload(app, origin)
      assert.equal(res.statusCode, 200, String(origin))
      assert.deepEqual(res.json(), { name: 'a.txt' })
    }
  })

  it('leaves a non-admin GET open to any origin', async () => {
    const res = await app.inject({
      method: 'GET',
      url: UPLOAD,
      headers: { host: '127.0.0.1:8080', origin: 'https://evil.example' }
    })
    assert.equal(res.statusCode, 200)
  })

  it('refuses an admin or checkOrigin GET from a foreign origin', async () => {
    for (const url of [ADMIN_READ, CHECKED_READ]) {
      const res = await app.inject({
        method: 'GET',
        url,
        headers: { host: '127.0.0.1:8080', origin: 'https://evil.example' }
      })
      assert.equal(res.statusCode, 403, url)
      assert.equal(errorCode(res), 'origin_not_allowed', url)
    }
  })

  it('refuses a checkOrigin GET without Origin that a browser marks cross-site or same-site', async () => {
    for (const site of ['cross-site', 'same-site']) {
      const res = await app.inject({
        method: 'GET',
        url: CHECKED_READ,
        headers: { host: '127.0.0.1:8080', 'sec-fetch-site': site }
      })
      assert.equal(res.statusCode, 403, site)
      assert.equal(errorCode(res), 'origin_not_allowed', site)
    }
  })

  it('serves a checkOrigin GET without Origin that a browser marks typed or same-origin', async () => {
    for (const site of ['none', 'same-origin']) {
      const res = await app.inject({
        method: 'GET',
        url: CHECKED_READ,
        headers: { host: '127.0.0.1:8080', 'sec-fetch-site': site }
      })
      assert.equal(res.statusCode, 200, site)
    }
  })

  it('accepts an upload from a page the server itself serves, on an origin outside the allowlist', async () => {
    const res = await app.inject({
      method: 'POST',
      url: UPLOAD,
      headers: {
        host: '127.0.0.1:8080',
        'content-type': `multipart/form-data; boundary=${BOUNDARY}`,
        origin: 'http://10.0.0.5:8080',
        'sec-fetch-site': 'same-origin'
      },
      payload: MULTIPART_BODY
    })
    assert.equal(res.statusCode, 200)
  })

  it('refuses a cross-site DELETE that arrives without Origin', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: UPLOAD,
      headers: { host: '127.0.0.1:8080', 'sec-fetch-site': 'cross-site' }
    })
    assert.equal(res.statusCode, 403)
  })

  it('serves a checkOrigin GET with no Origin or from an allowlisted origin', async () => {
    for (const origin of [undefined, 'https://trusted.example']) {
      const res = await app.inject({
        method: 'GET',
        url: CHECKED_READ,
        headers: { host: '127.0.0.1:8080', ...(origin === undefined ? {} : { origin }) }
      })
      assert.equal(res.statusCode, 200, String(origin))
    }
  })
})

describe('origin guard with --docs', () => {
  let app: FastifyInstance
  before(async () => {
    app = await server(true)
  })
  after(async () => {
    await app.close()
  })

  it('accepts an upload from the Swagger UI loopback origin', async () => {
    const res = await upload(app, 'http://localhost:8080')
    assert.equal(res.statusCode, 200)
  })
})

describe('origin guard with --allow-any-host', () => {
  let app: FastifyInstance
  before(async () => {
    app = await server(false, true)
  })
  after(async () => {
    await app.close()
  })

  it('refuses a same-origin rebinding page on an upload and an admin route', async () => {
    const headers = {
      host: 'attacker.example:8080',
      origin: 'http://attacker.example:8080',
      'sec-fetch-site': 'same-origin'
    }
    const post = await app.inject({
      method: 'POST',
      url: UPLOAD,
      headers: { ...headers, 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
      payload: MULTIPART_BODY
    })
    assert.equal(post.statusCode, 403)
    const admin = await app.inject({ method: 'GET', url: ADMIN_READ, headers })
    assert.equal(admin.statusCode, 403)
  })
})
