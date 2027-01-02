import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { syncBuiltinESMExports } from 'node:module'
import net, { type AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import test from 'node:test'

import {
  ServeConnectionLostError,
  ServeResponseTimeoutError,
  ServeUnverifiedError
} from '../src/managed/errors.js'
import {
  addConsumer,
  isProcessAlive,
  liveConsumers,
  readAllRecords
} from '../src/managed/registry.js'
import { fetchVerified, prepareRequest } from '../src/managed/verified-fetch.js'
import { createQvac } from '../src/provider.js'
import type { ManagedQvacProvider, QvacManagedOptions } from '../src/types.js'
import {
  fakeServeSkip as skip,
  makeFakeServe,
  reapAllManaged,
  setBehavior,
  setChatLog,
  withFakeHome
} from './helpers/fake-serve.js'

const API_KEY = 'verified-fetch-test-key'
const MODEL = 'QWEN3_600M_INST_Q4'

interface Listener {
  readonly server: Server
  readonly baseURL: string
  readonly port: number
  // Every request other than the identity challenge.
  readonly received: { url: string; authorization: string | undefined; body: string }[]
  connections: number
  close(): Promise<void>
}

type Handler = (req: IncomingMessage, res: ServerResponse, body: string) => void

async function listen(params: {
  key?: string
  port?: number
  onIdentity?: Handler
  onRequest?: Handler
}): Promise<Listener> {
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      const url = new URL(req.url ?? '/', 'http://x')
      if (url.pathname === '/qvac/identity') {
        if (params.onIdentity !== undefined) {
          params.onIdentity(req, res, body)
          return
        }
        const proof =
          params.key === undefined
            ? 'forged'
            : createHmac('sha256', params.key)
                .update(
                  `qvac-serve-identity-v1\n${listener.port}\n${url.searchParams.get('nonce') ?? ''}`
                )
                .digest('base64url')
        res.end(JSON.stringify({ proof }))
        return
      }
      listener.received.push({
        url: req.url ?? '',
        authorization: req.headers.authorization,
        body
      })
      if (params.onRequest !== undefined) params.onRequest(req, res, body)
      else res.end('ok')
    })
  })
  server.on('connection', () => {
    listener.connections += 1
  })
  server.listen(params.port ?? 0, '127.0.0.1')
  await once(server, 'listening')
  const port = (server.address() as AddressInfo).port
  const listener: Listener = {
    server,
    baseURL: `http://127.0.0.1:${port}/v1`,
    port,
    received: [],
    connections: 0,
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
  return listener
}

async function send(
  listener: Pick<Listener, 'baseURL'>,
  init?: RequestInit,
  timeouts?: Parameters<typeof fetchVerified>[3]
): Promise<Response> {
  const request = await prepareRequest('http://ignored.invalid/v1/chat/completions?q=1', init)
  return fetchVerified(
    { baseURL: listener.baseURL, apiKey: API_KEY },
    request,
    init?.signal ?? undefined,
    timeouts
  )
}

test('the request follows the proof on the same connection', async () => {
  const serve = await listen({ key: API_KEY })
  try {
    const res = await send(serve, {
      method: 'POST',
      body: 'prompt',
      headers: { authorization: 'Bearer caller', 'x-caller': 'kept' }
    })
    assert.equal(res.status, 200)
    assert.equal(await res.text(), 'ok')
    assert.equal(serve.connections, 1)
    assert.deepEqual(serve.received, [
      { url: '/v1/chat/completions?q=1', authorization: `Bearer ${API_KEY}`, body: 'prompt' }
    ])
  } finally {
    await serve.close()
  }
})

test('multipart bodies and empty responses survive the transport', async () => {
  let contentType: string | undefined
  const serve = await listen({
    key: API_KEY,
    onRequest: (req, res) => {
      contentType = req.headers['content-type']
      res.writeHead(204)
      res.end()
    }
  })
  try {
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array([1, 2, 3])]), 'a.bin')
    const res = await send(serve, { method: 'POST', body: form })
    assert.equal(res.status, 204)
    assert.equal(res.body, null)
    assert.match(contentType ?? '', /^multipart\/form-data; boundary=/)
    assert.match(serve.received[0]?.body ?? '', /filename="a\.bin"/)
  } finally {
    await serve.close()
  }
})

test('response chunks arrive before the response ends', async () => {
  let finish!: () => void
  const serve = await listen({
    key: API_KEY,
    onRequest: (_req, res) => {
      res.write('first')
      finish = () => res.end('last')
    }
  })
  try {
    const res = await send(serve)
    assert.ok(res.body)
    const reader = res.body.getReader()
    assert.equal(Buffer.from((await reader.read()).value ?? []).toString(), 'first')
    finish()
    assert.equal(Buffer.from((await reader.read()).value ?? []).toString(), 'last')
    assert.equal((await reader.read()).done, true)
  } finally {
    await serve.close()
  }
})

test('listeners that cannot prove they hold the key receive nothing', async () => {
  const listeners = {
    forged: await listen({}),
    otherKey: await listen({ key: 'another-key' }),
    error: await listen({
      onIdentity: (_req, res) => {
        res.writeHead(500)
        res.end()
      }
    }),
    oversized: await listen({
      onIdentity: (_req, res) => {
        res.end('x'.repeat(100_000))
      }
    }),
    hangup: await listen({ onIdentity: (req) => req.socket.destroy() })
  }
  try {
    for (const [name, listener] of Object.entries(listeners)) {
      await assert.rejects(
        send(listener, { method: 'POST', body: 'prompt' }),
        ServeUnverifiedError,
        name
      )
      assert.deepEqual(listener.received, [], name)
    }
  } finally {
    await Promise.all(Object.values(listeners).map((listener) => listener.close()))
  }
})

test('a listener that never answers the identity check times out', async () => {
  const silent = await listen({ onIdentity: () => {} })
  try {
    await assert.rejects(
      send(silent, { method: 'POST', body: 'prompt' }, { identityMs: 50 }),
      (err: unknown) => err instanceof ServeUnverifiedError && err.reason === 'timeout'
    )
    assert.deepEqual(silent.received, [])
  } finally {
    await silent.close()
  }
})

test('abort works while verifying, waiting for headers, and streaming', async () => {
  const silent = await listen({ onIdentity: () => {} })
  const pending = await listen({ key: API_KEY, onRequest: () => {} })
  let serverSawClose!: () => void
  const closed = new Promise<void>((resolve) => {
    serverSawClose = resolve
  })
  const streaming = await listen({
    key: API_KEY,
    onRequest: (_req, res) => {
      res.on('close', serverSawClose)
      res.write('first')
    }
  })
  try {
    for (const listener of [silent, pending]) {
      await assert.rejects(send(listener, { signal: AbortSignal.timeout(50) }), {
        name: 'TimeoutError'
      })
    }
    const controller = new AbortController()
    const res = await send(streaming, { signal: controller.signal })
    const text = res.text()
    controller.abort()
    await assert.rejects(text, { name: 'AbortError' })
    await closed
  } finally {
    await Promise.all([silent.close(), pending.close(), streaming.close()])
  }
})

test('an early rejection of a large body reaches the caller', async () => {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    if (url.pathname === '/qvac/identity') {
      const nonce = url.searchParams.get('nonce') ?? ''
      const proof = createHmac('sha256', API_KEY)
        .update(`qvac-serve-identity-v1\n${port}\n${nonce}`)
        .digest('base64url')
      res.end(JSON.stringify({ proof }))
      return
    }
    // Answered without reading the body.
    res.writeHead(503)
    res.end('suspended')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = (server.address() as AddressInfo).port
  const body = Buffer.alloc(4_000_000)
  try {
    for (let i = 0; i < 15; i++) {
      const res = await send({ baseURL: `http://127.0.0.1:${port}/v1` }, { method: 'POST', body })
      assert.equal(res.status, 503)
      assert.equal(await res.text(), 'suspended')
    }
  } finally {
    server.closeAllConnections()
    server.close()
  }
})

test('a serve that goes silent times out unless the caller passes a signal', async () => {
  const pending = await listen({ key: API_KEY, onRequest: () => {} })
  const stalled = await listen({
    key: API_KEY,
    onRequest: (_req, res) => {
      res.write('first')
    }
  })
  try {
    await assert.rejects(
      send(pending, {}, { silenceMs: 50 }),
      (err: Error) => err.cause instanceof ServeResponseTimeoutError
    )
    const res = await send(stalled, {}, { silenceMs: 50 })
    await assert.rejects(res.text(), ServeResponseTimeoutError)
    await assert.rejects(send(pending, { signal: AbortSignal.timeout(200) }, { silenceMs: 50 }), {
      name: 'TimeoutError'
    })
  } finally {
    await Promise.all([pending.close(), stalled.close()])
  }
})

test('the silence limit ignores a slow reader but still catches a later stall', async () => {
  const whole = Buffer.alloc(65_536)
  const complete = await listen({
    key: API_KEY,
    onRequest: (_req, res) => {
      res.end(whole)
    }
  })
  const stalls = await listen({
    key: API_KEY,
    onRequest: (_req, res) => {
      res.write(Buffer.alloc(4_000_000))
    }
  })
  try {
    const finished = await send(complete, {}, { silenceMs: 50 })
    const stalled = await send(stalls, {}, { silenceMs: 50 })
    await new Promise((resolve) => setTimeout(resolve, 250))
    assert.equal((await finished.arrayBuffer()).byteLength, whole.length)
    await assert.rejects(stalled.arrayBuffer(), ServeResponseTimeoutError)
  } finally {
    await Promise.all([complete.close(), stalls.close()])
  }
})

test('a request that cannot be built closes its connection', async () => {
  let closed!: () => void
  const connectionClosed = new Promise<void>((resolve) => {
    closed = resolve
  })
  const serve = await listen({ key: API_KEY })
  serve.server.on('connection', (socket) => socket.on('close', closed))
  try {
    await assert.rejects(send(serve, { headers: { 'x-bad': 'a\x01b' } }), { name: 'TypeError' })
    await connectionClosed
    assert.deepEqual(serve.received, [])
  } finally {
    await serve.close()
  }
})

test('abort errors a body whose connection the serve already closed', async () => {
  const serve = await listen({
    key: API_KEY,
    onRequest: (_req, res) => {
      res.end('x'.repeat(200_000))
    }
  })
  try {
    const controller = new AbortController()
    const res = await send(serve, { signal: controller.signal })
    await new Promise((resolve) => setTimeout(resolve, 100))
    controller.abort()
    await assert.rejects(res.text(), { name: 'AbortError' })
  } finally {
    await serve.close()
  }
})

async function withManaged(
  options: Partial<QvacManagedOptions>,
  fn: (provider: ManagedQvacProvider, chatLog: () => Promise<string[]>) => Promise<void>
): Promise<void> {
  await withFakeHome(async () => {
    const fake = await makeFakeServe()
    const logPath = join(dirname(fake.binPath), 'chat.log')
    setBehavior('healthy')
    setChatLog(logPath)
    try {
      const provider = await createQvac({
        mode: 'managed',
        models: [MODEL],
        serveBinPath: fake.binPath,
        serveStartTimeout: 15_000,
        ...options
      })
      await fn(provider, async () =>
        (await readFile(logPath, 'utf8').catch(() => '')).split('\n').filter(Boolean)
      )
      await provider.close()
    } finally {
      setBehavior(undefined)
      setChatLog(undefined)
      await reapAllManaged()
      await fake.cleanup()
    }
  })
}

async function killServe(pid: number): Promise<void> {
  process.kill(pid, 'SIGKILL')
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline && isProcessAlive(pid)) {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

for (const transport of ['default', 'custom'] as const) {
  test(
    `a squatter on a crashed serve's port gets nothing (${transport} fetch)`,
    { skip },
    async () => {
      const options =
        transport === 'custom' ? { fetch: ((i, o) => fetch(i, o)) as typeof fetch } : {}
      await withManaged(options, async (provider) => {
        const { generateText } = await import('ai')
        const before = { port: provider.port, pid: provider.pid, apiKey: provider.apiKey }
        assert.equal(
          (await generateText({ model: provider(MODEL), prompt: 'one' })).text,
          'from-serve'
        )

        await killServe(before.pid)
        const squatter = await listen({ port: before.port })
        try {
          const { text } = await generateText({ model: provider(MODEL), prompt: 'secret' })
          assert.equal(text, 'from-serve')
          assert.ok(squatter.connections > 0, 'the squatted port must have been dialed')
          assert.deepEqual(squatter.received, [])
          assert.notEqual(provider.port, before.port)
          assert.notEqual(provider.apiKey, before.apiKey)
          const [record] = await readAllRecords()
          assert.ok(record)
          assert.deepEqual(await liveConsumers(record.fleetKey), [process.pid])
        } finally {
          await squatter.close()
        }
      })
    }
  )
}

test('concurrent requests after a crash share one replacement serve', { skip }, async () => {
  await withManaged({}, async (provider, chatLog) => {
    await killServe(provider.pid)
    const replies = await Promise.all(
      Array.from({ length: 5 }, () =>
        provider.fetch('http://ignored.invalid/v1/chat/completions', { method: 'POST', body: '{}' })
      )
    )
    assert.deepEqual(
      replies.map((res) => res.status),
      [200, 200, 200, 200, 200]
    )
    assert.deepEqual(new Set(await chatLog()), new Set([String(provider.pid)]))
  })
})

test('a passing connection error does not replace a running serve', { skip }, async () => {
  await withManaged({ reuse: false }, async (provider) => {
    const { pid } = provider
    const realConnect = net.connect
    let failures = 0
    net.connect = (() => {
      net.connect = realConnect
      syncBuiltinESMExports()
      failures += 1
      const socket = new net.Socket()
      const err = Object.assign(new Error('connect EMFILE'), { code: 'EMFILE' })
      process.nextTick(() => socket.destroy(err))
      return socket
    }) as typeof net.connect
    syncBuiltinESMExports()
    const res = await provider.fetch(`${provider.baseURL}/models`)
    assert.equal(res.status, 200)
    assert.equal(failures, 1)
    assert.equal(provider.pid, pid)
    assert.equal((await readAllRecords())[0]?.servePid, pid)
  })
})

test('a request the serve crashed on is not replayed', { skip }, async () => {
  await withManaged({}, async (provider, chatLog) => {
    await assert.rejects(
      provider.fetch(`${provider.baseURL}/chat/completions`, { method: 'POST', body: 'crash-now' }),
      (err: Error) =>
        err instanceof TypeError &&
        err.message === 'fetch failed' &&
        err.cause instanceof ServeConnectionLostError
    )
    assert.equal((await chatLog()).length, 1)
    const next = await provider.fetch(`${provider.baseURL}/models`)
    assert.equal(next.status, 200)
  })
})

test('a failed respawn keeps the other consumers registered', { skip }, async () => {
  await withManaged({}, async (provider) => {
    const [record] = await readAllRecords()
    assert.ok(record)
    await addConsumer(record.fleetKey, `${process.pid}.other`)
    setBehavior('exit-immediately')
    await killServe(provider.pid)
    await assert.rejects(provider.fetch(`${provider.baseURL}/models`), {
      name: 'ServeSpawnFailedError'
    })
    assert.ok((await liveConsumers(record.fleetKey)).includes(process.pid))
  })
})

test('abort works while a streamed request body is still being read', { skip }, async () => {
  await withManaged({}, async (provider) => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 50)
    await assert.rejects(
      provider.fetch(`${provider.baseURL}/chat/completions`, {
        method: 'POST',
        body: new ReadableStream(),
        duplex: 'half',
        signal: controller.signal
      } as RequestInit),
      { name: 'AbortError' }
    )
  })
})

test('provider.fetch is not carried by spreads of the provider', { skip }, async () => {
  await withManaged({}, (provider) => {
    assert.equal(Object.keys(provider).includes('fetch'), false)
    assert.throws(() => Object.defineProperty(provider, 'fetch', { value: fetch }))
    return Promise.resolve()
  })
})
