import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SDK_CLIENT_ERROR_CODES } from '@qvac/sdk'
import { createRagBackend, vectorStoreDirFor } from '@/serve/extensions/openai/adapters/rag-backend'
import { openaiState } from '@/serve/extensions/openai/state'
import { useServer } from '../helpers/server.js'
import { assertStatusAndError } from '../helpers/http.js'

// No models are configured: these cover validation and the stores that hold
// no files yet, which never reach the embedding model.
describe('serve: vector store files without an embedding model', () => {
  const server = useServer()

  function post(url: string, payload: unknown) {
    return server().inject({ method: 'POST', url, payload: payload as object })
  }
  function get(url: string) {
    return server().inject({ method: 'GET', url })
  }
  async function createStore(body: unknown = {}): Promise<string> {
    const res = await post('/v1/vector_stores', body)
    assert.equal(res.statusCode, 200, res.payload)
    return (res.json() as { id: string }).id
  }

  it('create accepts auto and static chunking strategies', async () => {
    await createStore({ chunking_strategy: { type: 'auto' } })
    await createStore({
      chunking_strategy: {
        type: 'static',
        static: { max_chunk_size_tokens: 400, chunk_overlap_tokens: 100 }
      }
    })
  })

  it('create rejects an invalid chunking strategy with invalid_chunking_strategy', async () => {
    for (const chunking_strategy of [
      { type: 'semantic' },
      { type: 'static', static: { max_chunk_size_tokens: 50, chunk_overlap_tokens: 0 } },
      { type: 'static', static: { max_chunk_size_tokens: 400, chunk_overlap_tokens: 300 } }
    ]) {
      const res = await post('/v1/vector_stores', { chunking_strategy })
      assertStatusAndError(res, 400, 'invalid_chunking_strategy')
    }
  })

  it('attach rejects an invalid chunking strategy before resolving the file', async () => {
    const id = await createStore()
    const res = await post(`/v1/vector_stores/${id}/files`, {
      file_id: 'file-doesnotexist',
      chunking_strategy: { type: 'static', static: { max_chunk_size_tokens: 5000 } }
    })
    assertStatusAndError(res, 400, 'invalid_chunking_strategy')
  })

  it('lists no files for a store that holds none', async () => {
    const id = await createStore()
    const res = await get(`/v1/vector_stores/${id}/files`)
    assert.equal(res.statusCode, 200, res.payload)
    assert.deepEqual(res.json(), {
      object: 'list',
      data: [],
      first_id: null,
      last_id: null,
      has_more: false
    })
  })

  it('rejects bad list parameters', async () => {
    const id = await createStore()
    assertStatusAndError(await get(`/v1/vector_stores/${id}/files?limit=0`), 400, 'invalid_limit')
    assertStatusAndError(await get(`/v1/vector_stores/${id}/files?order=up`), 400, 'invalid_order')
    assertStatusAndError(
      await get(`/v1/vector_stores/${id}/files?filter=done`),
      400,
      'invalid_filter'
    )
    assertStatusAndError(
      await get(`/v1/vector_stores/${id}/files?after=file-nope`),
      400,
      'invalid_cursor'
    )
  })

  it('returns file_not_found for a file the store does not have', async () => {
    const id = await createStore()
    assertStatusAndError(
      await get(`/v1/vector_stores/${id}/files/file-nope`),
      404,
      'file_not_found'
    )
    assertStatusAndError(
      await server().inject({ method: 'DELETE', url: `/v1/vector_stores/${id}/files/file-nope` }),
      404,
      'file_not_found'
    )
  })

  it('returns vector_store_not_found for an unknown store', async () => {
    const missing = 'vs_doesnotexist'
    assertStatusAndError(
      await get(`/v1/vector_stores/${missing}/files`),
      404,
      'vector_store_not_found'
    )
    assertStatusAndError(
      await get(`/v1/vector_stores/${missing}/files/file-1`),
      404,
      'vector_store_not_found'
    )
    assertStatusAndError(
      await server().inject({ method: 'DELETE', url: `/v1/vector_stores/${missing}/files/file-1` }),
      404,
      'vector_store_not_found'
    )
  })
})

// The store was ingested under another alias; the configured one points at a
// model that cannot load. Listing and reading files still work from the record.
describe('serve: vector store files after the embedding alias changed', () => {
  const root = mkdtempSync(join(tmpdir(), 'qvac-cli-vs-alias-'))
  const cacheDirectory = join(root, 'models')
  after(() => rmSync(root, { recursive: true, force: true }))
  const server = useServer({
    config: {
      cacheDirectory,
      serve: {
        models: {
          'new-embed': {
            type: 'llamacpp-embedding',
            src: 'hyper://example.invalid/model',
            preload: false
          }
        }
      }
    }
  })

  it('lists and reads files without loading the embedding model', async () => {
    const seed = createRagBackend({
      dir: vectorStoreDirFor(cacheDirectory),
      embedTexts: (_id, texts) => Promise.resolve(texts.map(() => [1, 0.5]))
    })
    await seed.attach(
      'vs_old',
      { alias: 'old-embed', sdkModelId: 'old', model: 'old.gguf', revision: '', config: '{}' },
      { fileId: 'file-1', fileName: 'moon.txt', text: 'The moon orbits.' }
    )
    await seed.close()

    const list = await server().inject({ method: 'GET', url: '/v1/vector_stores/vs_old/files' })
    assert.equal(list.statusCode, 200, list.payload)
    assert.deepEqual(
      (list.json() as { data: { id: string }[] }).data.map((f) => f.id),
      ['file-1']
    )
    const one = await server().inject({
      method: 'GET',
      url: '/v1/vector_stores/vs_old/files/file-1'
    })
    assert.equal(one.statusCode, 200, one.payload)
    assert.equal((one.json() as { id: string }).id, 'file-1')
  })

  it('fails the file routes when the store record cannot be read', async () => {
    const storeDir = join(vectorStoreDirFor(cacheDirectory), 'stores', 'vs_broken')
    mkdirSync(storeDir, { recursive: true })
    writeFileSync(join(storeDir, 'store.json'), '{ not json')

    assertStatusAndError(
      await server().inject({ method: 'GET', url: '/v1/vector_stores/vs_broken/files' }),
      500,
      'vector_store_files_failed'
    )
    assertStatusAndError(
      await server().inject({ method: 'GET', url: '/v1/vector_stores/vs_broken/files/file-1' }),
      500,
      'vector_store_files_failed'
    )
    assertStatusAndError(
      await server().inject({ method: 'DELETE', url: '/v1/vector_stores/vs_broken/files/file-1' }),
      500,
      'vector_store_files_failed'
    )
  })
})

const crashed = Object.assign(new Error('worker crashed'), {
  code: SDK_CLIENT_ERROR_CODES.WORKER_CRASHED
})

function embedServer(prefix: string, loadModelOverride: () => Promise<string>) {
  const root = mkdtempSync(join(tmpdir(), prefix))
  after(() => rmSync(root, { recursive: true, force: true }))
  return useServer({
    config: {
      cacheDirectory: join(root, 'models'),
      serve: {
        models: {
          embed: { type: 'llamacpp-embedding', src: 'hyper://example.invalid/model', preload: false }
        }
      }
    },
    loadModelOverride
  })
}

describe('serve: vector store search after a worker loss', () => {
  const server = embedServer('qvac-cli-vs-loss-', () => Promise.reject(crashed))

  it('keeps Retry-After on the 503 when the embedding model loses its worker', async () => {
    const created = await server().inject({ method: 'POST', url: '/v1/vector_stores', payload: {} })
    assert.equal(created.statusCode, 200, created.payload)
    const { id } = created.json() as { id: string }
    const res = await server().inject({
      method: 'POST',
      url: `/v1/vector_stores/${id}/search`,
      payload: { query: 'hello' }
    })
    assertStatusAndError(res, 503, 'model_load_failed')
    assert.equal(res.headers['retry-after'], '1')
  })
})

describe('serve: vector store operations interrupted by a worker crash', () => {
  const server = embedServer('qvac-cli-vs-crash-', () => Promise.resolve('embed-id'))

  it('keeps the uploaded file available for retry when ingest loses the worker', async () => {
    const app = server()
    const created = await app.inject({ method: 'POST', url: '/v1/vector_stores', payload: {} })
    assert.equal(created.statusCode, 200, created.payload)
    const { id } = created.json() as { id: string }
    const data = Buffer.from('The moon orbits.')
    const fileId = app.qvac.files.put({ data, fileName: 'moon.txt', purpose: 'assistants' })
    const state = openaiState(app.qvac)
    state.embedBatchOverride = () =>
      Object.assign(Promise.resolve({ embedding: [[0]] }), { requestId: 'probe' })
    let ingested = false
    state.ragBackend.attach = () => {
      ingested = true
      return Promise.reject(new Error('embedding failed', { cause: crashed }))
    }

    const res = await app.inject({
      method: 'POST',
      url: `/v1/vector_stores/${id}/files`,
      payload: { file_id: fileId }
    })
    assert.equal(ingested, true)
    assertStatusAndError(res, 503, 'worker_restarting')
    assert.equal(res.headers['retry-after'], '1')
    assert.deepEqual(app.qvac.files.get(fileId)?.data, data)
  })

  it('answers 503 worker_restarting, not 500', async () => {
    const created = await server().inject({ method: 'POST', url: '/v1/vector_stores', payload: {} })
    assert.equal(created.statusCode, 200, created.payload)
    const { id } = created.json() as { id: string }
    // The rag library wraps a failed embedding and keeps the SDK error as its cause.
    openaiState(server().qvac).ragBackend.search = () =>
      Promise.reject(new Error('embedding failed', { cause: crashed }))
    const res = await server().inject({
      method: 'POST',
      url: `/v1/vector_stores/${id}/search`,
      payload: { query: 'hello' }
    })
    assertStatusAndError(res, 503, 'worker_restarting')
    assert.equal(res.headers['retry-after'], '1')
  })
})
