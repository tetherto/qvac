import test from 'brittle'
import http from 'bare-http1'
import { safeFetch } from '@/handlers/load-model/safe-fetch'
import { downloadModelFromHttp } from '@/handlers/load-model/http'
import { acceptsHuggingFaceToken } from '@/utils/url-security'
import { getHuggingFaceToken, setHuggingFaceToken } from '@/runtime/hub-token'
import { handleSetHuggingFaceToken } from '@/handlers/hub-token'
import { send, close } from '@/dispatch'
import { downloadAsset } from '@/api/download-asset'
import { clearPlugins, registerPlugin } from '@/plugins'
import { z } from 'zod'
import type { QvacPlugin } from '@/schemas/plugin'
import { ERROR_CODES } from '@/schemas'
import {
  HuggingFaceTokenRejectedError,
  HuggingFaceTokenRequiredError,
  OwnerOnlyError
} from '@/errors/index'
import { summarizeRequest } from '@/logging/index'
import { useTestCacheDir } from './fixtures/test-cache'
import { promises as fsPromises } from 'bare-fs'
import { generateShortHash, getModelsCacheDir } from '@/utils/index'
import { completeMarkerPath } from '@/utils/cache/paths'

const GOOD = 'hf_good'
// Without the hf_ prefix of a real token, so secret scanning does not take it for one.
const UNKNOWN_TOKEN = 'qvac-test-token-the-hub-does-not-know'

interface Server {
  base: string
  /** The `authorization` header of each request, in order; `null` when absent. */
  seen: (string | null)[]
  close(): Promise<void>
}

async function startServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<Server> {
  const seen: (string | null)[] = []
  const server = http.createServer((req, res) => {
    const header = req.headers['authorization']
    seen.push(typeof header === 'string' ? header : null)
    handler(req, res)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const { port } = server.address()!
  return {
    base: `http://127.0.0.1:${port}`,
    seen,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

/** A hub that serves `/public` to anyone and redirects `/gated` to `cdn` for the good token. */
async function startHub(t: { teardown(fn: () => unknown): void }) {
  const cdn = await startServer((_req, res) => {
    res.writeHead(200, {})
    res.end('FILE')
  })
  const hub = await startServer((req, res) => {
    if (req.url === '/public') {
      res.writeHead(200, {})
      res.end('PUBLIC')
      return
    }
    if (req.headers['authorization'] === `Bearer ${GOOD}`) {
      res.writeHead(302, { location: `${cdn.base}/file` })
      res.end()
      return
    }
    res.writeHead(401, {})
    res.end()
  })
  t.teardown(async () => {
    await hub.close()
    await cdn.close()
  })
  const isHub = (url: URL) => url.host === new URL(hub.base).host
  return { hub, cdn, isHub }
}

test('the token goes to huggingface.co over HTTPS and to no other host', (t) => {
  const accepts = (url: string) => acceptsHuggingFaceToken(new URL(url))
  t.ok(accepts('https://huggingface.co/org/repo/resolve/main/model.gguf'))
  t.absent(accepts('http://huggingface.co/org/repo/resolve/main/model.gguf'), 'not over HTTP')
  t.absent(accepts('https://hf.co/org/repo'), 'not the short-link host')
  t.absent(accepts('https://cdn-lfs.huggingface.co/file'), 'not a download host')
  t.absent(accepts('https://huggingface.co.example.com/file'), 'not a host that only starts alike')
})

test('a public file is fetched without the token', async (t) => {
  const { hub, isHub } = await startHub(t)
  const res = await safeFetch(`${hub.base}/public`, { acceptsToken: isHub, readToken: () => GOOD })
  res.body.resume()

  t.is(res.status, 200)
  t.alike(hub.seen, [null], 'one request, with no credential')
})

test('a refused request is sent again with the token, and the download host never receives it', async (t) => {
  const { hub, cdn, isHub } = await startHub(t)
  const res = await safeFetch(`${hub.base}/gated`, { acceptsToken: isHub, readToken: () => GOOD })
  res.body.resume()

  t.is(res.status, 200)
  t.is(res.tokenRefusal, undefined)
  t.alike(hub.seen, [null, `Bearer ${GOOD}`], 'the token is sent only after the refusal')
  t.alike(cdn.seen, [null], 'the host the hub redirected to gets no credential')
})

test('a refusal with no token set is reported as required', async (t) => {
  const { hub, isHub } = await startHub(t)
  const res = await safeFetch(`${hub.base}/gated`, {
    acceptsToken: isHub,
    readToken: () => undefined
  })
  res.body.resume()

  t.is(res.status, 401)
  t.is(res.tokenRefusal, 'required')
  t.alike(hub.seen, [null])
})

test('a refusal of the token is reported as rejected and the token is sent once', async (t) => {
  const { hub, isHub } = await startHub(t)
  const res = await safeFetch(`${hub.base}/gated`, {
    acceptsToken: isHub,
    readToken: () => 'hf_wrong'
  })
  res.body.resume()

  t.is(res.status, 401)
  t.is(res.tokenRefusal, 'rejected')
  t.alike(hub.seen, [null, 'Bearer hf_wrong'])
})

test('a host that is not Hugging Face never receives the token', async (t) => {
  const { hub } = await startHub(t)
  const res = await safeFetch(`${hub.base}/gated`, { readToken: () => GOOD })
  res.body.resume()

  t.is(res.status, 401)
  t.is(res.tokenRefusal, undefined)
  t.alike(hub.seen, [null])
})

// The runtime answers requests only once a plugin is registered.
function placeholderPlugin(): QvacPlugin {
  return {
    modelType: 'hub-token-test',
    displayName: 'Hub token test',
    addonPackage: '@qvac/hub-token-test',
    loadConfigSchema: z.looseObject({}),
    skipPrimaryModelPathValidation: true,
    createModel: () => ({ model: { load: async () => {}, unload: async () => {} } }),
    handlers: {}
  } as unknown as QvacPlugin
}

async function setupRuntime(t: { teardown(fn: () => Promise<void>): void }) {
  await close()
  clearPlugins()
  registerPlugin(placeholderPlugin())
  t.teardown(async () => {
    await close()
    clearPlugins()
  })
}

test('the owner sets, replaces and clears the token, and close forgets it', async (t) => {
  await setupRuntime(t)

  const set = await send({ type: 'setHuggingFaceToken', token: 'hf_first' })
  t.alike(set, { type: 'setHuggingFaceToken', tokenSet: true })
  t.is(getHuggingFaceToken(), 'hf_first')

  await send({ type: 'setHuggingFaceToken', token: 'hf_second' })
  t.is(getHuggingFaceToken(), 'hf_second', 'a later call replaces it while the runtime runs')

  const cleared = await send({ type: 'setHuggingFaceToken', token: null })
  t.alike(cleared, { type: 'setHuggingFaceToken', tokenSet: false })
  t.is(getHuggingFaceToken(), undefined)

  await send({ type: 'setHuggingFaceToken', token: 'hf_absent' })
  const absent = await send({ type: 'setHuggingFaceToken' })
  t.alike(
    absent,
    { type: 'setHuggingFaceToken', tokenSet: false },
    'a request with no token clears it'
  )
  t.is(getHuggingFaceToken(), undefined)

  await send({ type: 'setHuggingFaceToken', token: 'hf_third' })
  await close()
  t.is(getHuggingFaceToken(), undefined, 'the next runtime starts without a token')
})

test('a set that reaches its handler after close() cleared the token is not kept for the next runtime', async (t) => {
  await setupRuntime(t)
  await send({ type: 'setHuggingFaceToken', token: 'hf_before' })
  await close()

  const late = handleSetHuggingFaceToken({ type: 'setHuggingFaceToken', token: 'hf_late' })

  t.alike(late, { type: 'setHuggingFaceToken', tokenSet: false })
  t.is(getHuggingFaceToken(), undefined)
})

test('a session cannot set or clear the token', async (t) => {
  await setupRuntime(t)
  await send({ type: 'setHuggingFaceToken', token: 'hf_owner' })
  await send({ type: 'openSession', sessionId: 'hub-token-session' })

  for (const token of ['hf_other', null]) {
    const error = await send({
      type: 'setHuggingFaceToken',
      token,
      sessionId: 'hub-token-session'
    }).then(
      () => undefined,
      (thrown: unknown) => thrown
    )
    t.ok(error instanceof OwnerOnlyError, `refused: ${String(token)}`)
  }
  t.is(getHuggingFaceToken(), 'hf_owner', 'the owner token is unchanged')
})

test('a token that cannot be an HTTP header value is refused', async (t) => {
  await setupRuntime(t)
  for (const token of ['', 'hf_a b', 'hf_a\r\nX-Injected: 1']) {
    const error = await send({ type: 'setHuggingFaceToken', token }).then(
      () => undefined,
      (thrown: unknown) => thrown
    )
    t.ok(error !== undefined, `refused: ${JSON.stringify(token)}`)
  }
  t.is(getHuggingFaceToken(), undefined)
})

test('the request summary written to logs holds no token', (t) => {
  const summary = summarizeRequest({ type: 'setHuggingFaceToken', token: 'hf_secret' })
  t.alike(summary, { type: 'setHuggingFaceToken', token: '[redacted]' })
  t.alike(summarizeRequest({ type: 'setHuggingFaceToken', token: null }), {
    type: 'setHuggingFaceToken',
    token: null
  })
})

// Real network: a gated repository on the Hub.
const GATED_URL = 'https://huggingface.co/google/gemma-2-2b-it-GGUF/resolve/main/2b_it_v2.gguf'

async function downloadFailure(): Promise<unknown> {
  return downloadModelFromHttp(GATED_URL).then(
    () => undefined,
    (error: unknown) => error
  )
}

test('a gated file fails with HuggingFaceTokenRequiredError while no token is set', async (t) => {
  useTestCacheDir()
  setHuggingFaceToken(undefined)

  const error = await downloadFailure()
  t.ok(error instanceof HuggingFaceTokenRequiredError)
  t.is((error as { code?: number }).code, ERROR_CODES.HF_TOKEN_REQUIRED)
})

test('downloadAsset rejects with the typed token errors, and a session downloads with the owner token', async (t) => {
  useTestCacheDir()
  await setupRuntime(t)

  const required = await downloadAsset({ assetSrc: GATED_URL }).then(
    () => undefined,
    (error: unknown) => error
  )
  t.ok(required instanceof HuggingFaceTokenRequiredError, 'no token: required')
  t.is((required as HuggingFaceTokenRequiredError).httpStatus, 401)

  await send({ type: 'setHuggingFaceToken', token: UNKNOWN_TOKEN })
  await send({ type: 'openSession', sessionId: 'hub-token-download' })
  const rejected = await send({
    type: 'downloadAsset',
    assetSrc: GATED_URL,
    withProgress: false,
    seed: false,
    requestId: 'hub-token-download-request',
    sessionId: 'hub-token-download'
  }).then(
    () => undefined,
    (error: unknown) => error
  )
  t.ok(
    rejected instanceof HuggingFaceTokenRejectedError,
    'the session download carried the token the owner set'
  )
})

test('a gated file fails with HuggingFaceTokenRejectedError when the Hub refuses the token, and no message carries the token', async (t) => {
  useTestCacheDir()
  const token = UNKNOWN_TOKEN
  setHuggingFaceToken(token)
  t.teardown(() => setHuggingFaceToken(undefined))

  const error = await downloadFailure()
  t.ok(error instanceof HuggingFaceTokenRejectedError)
  t.is((error as { code?: number }).code, ERROR_CODES.HF_TOKEN_REJECTED)
  t.absent(String((error as Error).message).includes(token), 'the message does not hold the token')
  t.absent(JSON.stringify(error).includes(token), 'nor does any field of the error')
})

test('a gated file downloaded earlier loads from the cache while no token is set', async (t) => {
  useTestCacheDir()
  setHuggingFaceToken(undefined)
  const cacheDir = getModelsCacheDir()
  const modelPath = `${cacheDir}/${generateShortHash(GATED_URL)}_2b_it_v2.gguf`
  const content = 'stands for a download that was verified with a token'
  await fsPromises.mkdir(cacheDir, { recursive: true })
  await fsPromises.writeFile(modelPath, content)
  await fsPromises.writeFile(completeMarkerPath(modelPath), String(content.length))
  t.teardown(async () => {
    await fsPromises.rm(modelPath, { force: true })
    await fsPromises.rm(completeMarkerPath(modelPath), { force: true })
  })

  t.is(await downloadModelFromHttp(GATED_URL), modelPath)
})
