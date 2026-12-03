import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { handle, routesOf } from '../scripts/serve'

/**
 * The local server answers as Sevalla does: files first, Pretty URLs, then
 * the first matching rule, proxying a `200` to a full URL.
 */
let root: string
let upstream: Server | undefined

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), 'serve-'))
  mkdirSync(path.join(root, 'ecosystem'), { recursive: true })
  writeFileSync(path.join(root, 'ecosystem', 'index.html'), '<p>ecosystem</p>')
  writeFileSync(path.join(root, '404.html'), 'missing')
})

afterAll(() => upstream?.close())

const request = (url: string, headers: Record<string, string> = {}) => new Request(`http://localhost${url}`, { headers })

describe('the local server', () => {
  it('serves a file first, and adds the slash to a bare path with no dot', async () => {
    const routes = routesOf('/* /404.html 404')
    expect((await handle(request('/ecosystem/'), root, routes)).status).toBe(200)
    const bare = await handle(request('/ecosystem'), root, routes)
    expect([bare.status, bare.headers.get('location')]).toEqual([301, '/ecosystem/'])
  })

  it('redirects through aliases and answers a missing path with the 404 page', async () => {
    const routes = routesOf('/sdk/*  /sdk/v0.25/:splat  302\n/*  /404.html  404')
    const alias = await handle(request('/sdk/quickstart/'), root, routes)
    expect([alias.status, alias.headers.get('location')]).toEqual([302, '/sdk/v0.25/quickstart'])
    expect((await handle(request('/nowhere/'), root, routes)).status).toBe(404)
  })

  it('applies a header rule only to a request sending the header', async () => {
    const routes = routesOf('/:a/  /:a.md  303!  Header:Accept=text/markdown\n/* /404.html 404')
    const markdown = await handle(request('/ecosystem/', { accept: 'text/markdown' }), root, routes)
    expect([markdown.status, markdown.headers.get('location')]).toEqual([303, '/ecosystem.md'])
    expect((await handle(request('/ecosystem/'), root, routes)).status).toBe(200)
  })

  it('proxies a 200 to a full URL, keeping the type and the query', async () => {
    upstream = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/x-component' }).end(`object ${req.url}`)
    })
    await new Promise<void>((resolve) => upstream!.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`
    const routes = routesOf(`/sdk/v0.25/*  ${origin}/sdk/v0.25/abc/sdk/v0.25/:splat  200`)
    const response = await handle(request('/sdk/v0.25/guide/index.txt?_rsc=1'), root, routes)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/x-component')
    expect(await response.text()).toBe('object /sdk/v0.25/abc/sdk/v0.25/guide/index.txt?_rsc=1')
  })
})
