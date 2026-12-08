import test from 'brittle'
import { safeFetch } from '@/browser/safe-fetch'

// fetch() in a browser decodes a compressed body whatever Accept-Encoding asked
// for, while Content-Length still gives the encoded size.

const decoded = new Uint8Array(16384).fill(7)

function stubFetch(t: { teardown(fn: () => void): void }, headers: Record<string, string>) {
  const scope = globalThis as unknown as Record<string, unknown>
  const original = { fetch: scope.fetch, AbortController: scope.AbortController }
  scope.AbortController ??= class {
    signal = { aborted: false }
    abort() {
      this.signal.aborted = true
    }
  }
  scope.fetch = async (url: string) => {
    let sent = false
    return {
      status: 200,
      statusText: 'OK',
      url,
      redirected: false,
      headers: {
        forEach: (fn: (v: string, k: string) => void) =>
          Object.entries(headers).forEach(([k, v]) => fn(v, k))
      },
      body: {
        getReader: () => ({
          read: async () =>
            sent ? { done: true } : ((sent = true), { done: false, value: decoded }),
          cancel: async () => {}
        })
      }
    }
  }
  t.teardown(() => {
    scope.fetch = original.fetch
    scope.AbortController = original.AbortController
  })
}

async function bytesOf(body: AsyncIterable<unknown>) {
  let total = 0
  for await (const chunk of body) total += (chunk as Buffer).length
  return total
}

test('browser safeFetch: a decoded body is not measured against the encoded length, 20x', async (t) => {
  stubFetch(t, { 'content-encoding': 'gzip', 'content-length': '51', etag: '"x"' })
  for (let round = 0; round < 20; round++) {
    const response = await safeFetch('https://example.com/model.gguf')
    t.is(response.headers['content-length'], undefined, `round ${round}: no encoded length`)
    t.is(response.headers['content-encoding'], undefined, `round ${round}: the body is decoded`)
    t.is(response.headers.etag, '"x"', `round ${round}: other headers are kept`)
    t.is(await bytesOf(response.body), decoded.length)
  }
})

test('browser safeFetch: an identity response keeps its length', async (t) => {
  stubFetch(t, { 'content-encoding': 'identity', 'content-length': '16384' })
  const response = await safeFetch('https://example.com/model.gguf')
  t.is(response.headers['content-length'], '16384')
  t.is(await bytesOf(response.body), decoded.length)
})

test('browser safeFetch: a response without an encoding keeps its length', async (t) => {
  stubFetch(t, { 'content-length': '16384' })
  const response = await safeFetch('https://example.com/model.gguf')
  t.is(response.headers['content-length'], '16384')
})

test('browser safeFetch: a cross-origin body whose encoding CORS hides is not length-checked', async (t) => {
  stubFetch(t, { 'content-length': '51' })
  const response = await safeFetch('https://example.com/model.gguf')
  t.is(response.headers['content-length'], '51', 'the visible length is all the page gets')
  t.is(
    response.endsOnlyWhenComplete,
    true,
    'fetch errors on a cut transfer, so a clean end is complete'
  )
  t.is(await bytesOf(response.body), decoded.length)
})

test('browser safeFetch: destroying a stalled body aborts the fetch and closes, 20x', async (t) => {
  const scope = globalThis as unknown as Record<string, unknown>
  const original = { fetch: scope.fetch, AbortController: scope.AbortController }
  scope.AbortController ??= class {
    signal = { aborted: false }
    abort() {
      this.signal.aborted = true
    }
  }
  let signal: { aborted: boolean } | undefined
  let cancelled = 0
  scope.fetch = async (url: string, init: { signal: { aborted: boolean } }) => {
    signal = init.signal
    return {
      status: 200,
      statusText: 'OK',
      url,
      redirected: false,
      headers: { forEach: () => {} },
      body: {
        getReader: () => ({
          read: () => new Promise(() => {}),
          cancel: async () => {
            cancelled++
          }
        })
      }
    }
  }
  t.teardown(() => {
    scope.fetch = original.fetch
    scope.AbortController = original.AbortController
  })
  for (let round = 0; round < 20; round++) {
    const response = await safeFetch('https://example.com/model.gguf')
    response.body.resume()
    await new Promise<void>((resolve) => setTimeout(resolve, 5))
    const closed = new Promise<boolean>((resolve) => {
      response.body.once('close', () => resolve(true))
      setTimeout(() => resolve(false), 500)
    })
    response.body.destroy()
    t.ok(signal?.aborted, `round ${round}: the fetch is aborted`)
    t.ok(await closed, `round ${round}: the body closes`)
    t.is(cancelled, round + 1, `round ${round}: the reader is cancelled`)
  }
})

test('browser safeFetch: downloads bypass the HTTP cache', async (t) => {
  const scope = globalThis as unknown as Record<string, unknown>
  const original = { fetch: scope.fetch, AbortController: scope.AbortController }
  scope.AbortController ??= class {
    signal = { aborted: false }
    abort() {
      this.signal.aborted = true
    }
  }
  let cache: unknown
  scope.fetch = async (url: string, init: { cache?: unknown }) => {
    cache = init.cache
    return {
      status: 200,
      statusText: 'OK',
      url,
      redirected: false,
      headers: { forEach: () => {} },
      body: { getReader: () => ({ read: async () => ({ done: true }), cancel: async () => {} }) }
    }
  }
  t.teardown(() => {
    scope.fetch = original.fetch
    scope.AbortController = original.AbortController
  })
  await safeFetch('https://example.com/model.gguf')
  t.is(cache, 'no-store')
})
