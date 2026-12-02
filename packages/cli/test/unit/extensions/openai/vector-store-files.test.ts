import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  chunkingStrategy,
  chunkingFromStrategy,
  vectorStoreAttachBody,
  vectorStoreCreateBody,
  vectorStoreFilesListQuery
} from '@/serve/extensions/openai/schemas/vector-stores'
import {
  vectorStoreFileToOpenAI,
  vectorStoreFilesPage,
  UnknownCursorError
} from '@/serve/extensions/openai/adapters/vector-stores-shape'
import type { VectorStoreFileInfo } from '@/serve/extensions/openai/adapters/rag-backend'
import { OPENAI_FIELD_CODES } from '@/serve/extensions/openai/errors'

function staticStrategy(max: number, overlap: number) {
  return { type: 'static', static: { max_chunk_size_tokens: max, chunk_overlap_tokens: overlap } }
}

describe('chunkingStrategy', () => {
  it('accepts auto and static strategies within OpenAI limits', () => {
    for (const ok of [
      { type: 'auto' },
      staticStrategy(100, 0),
      staticStrategy(800, 400),
      staticStrategy(4096, 2048)
    ]) {
      assert.ok(chunkingStrategy.safeParse(ok).success, JSON.stringify(ok))
    }
  })

  it('rejects unknown types, out-of-range sizes and overlaps over half the chunk', () => {
    for (const bad of [
      { type: 'other' },
      { type: 'static' },
      { type: 'auto', static: {} },
      staticStrategy(99, 0),
      staticStrategy(4097, 0),
      staticStrategy(800, 401),
      staticStrategy(800, -1),
      staticStrategy(800.5, 0),
      { type: 'static', static: { max_chunk_size_tokens: 800, chunk_overlap_tokens: 0, x: 1 } }
    ]) {
      assert.equal(chunkingStrategy.safeParse(bad).success, false, JSON.stringify(bad))
    }
  })

  it('maps auto to the rag defaults and static to chunk size and overlap', () => {
    assert.equal(chunkingFromStrategy({ type: 'auto' }), null)
    assert.deepEqual(
      chunkingFromStrategy({
        type: 'static',
        static: { max_chunk_size_tokens: 512, chunk_overlap_tokens: 64 }
      }),
      { chunkSize: 512, chunkOverlap: 64 }
    )
  })

  it('is validated on store create and file attach', () => {
    const bad = staticStrategy(10, 0)
    assert.equal(vectorStoreCreateBody.safeParse({ chunking_strategy: bad }).success, false)
    assert.equal(
      vectorStoreAttachBody.safeParse({ file_id: 'file-1', chunking_strategy: bad }).success,
      false
    )
    assert.ok(
      vectorStoreAttachBody.safeParse({ file_id: 'file-1', chunking_strategy: { type: 'auto' } })
        .success
    )
  })

  it('reports invalid_chunking_strategy, invalid_order and invalid_filter', () => {
    assert.equal(OPENAI_FIELD_CODES['chunking_strategy'], 'invalid_chunking_strategy')
    assert.equal(OPENAI_FIELD_CODES['order'], 'invalid_order')
    assert.equal(OPENAI_FIELD_CODES['filter'], 'invalid_filter')
  })
})

describe('vectorStoreFilesListQuery', () => {
  it('coerces limit and bounds it to 1-100', () => {
    assert.equal(vectorStoreFilesListQuery.parse({ limit: '5' }).limit, 5)
    for (const limit of ['0', '101', 'x']) {
      assert.equal(vectorStoreFilesListQuery.safeParse({ limit }).success, false, limit)
    }
  })

  it('rejects an unknown order or filter', () => {
    assert.equal(vectorStoreFilesListQuery.safeParse({ order: 'newest' }).success, false)
    assert.equal(vectorStoreFilesListQuery.safeParse({ filter: 'done' }).success, false)
  })
})

function file(fileId: string, overrides: Partial<VectorStoreFileInfo> = {}): VectorStoreFileInfo {
  return {
    fileId,
    fileName: `${fileId}.txt`,
    createdAt: 1_700_000_000_500,
    usageBytes: 42,
    chunking: { chunkSize: 256, chunkOverlap: 50 },
    chunkCount: 3,
    ...overrides
  }
}

describe('vectorStoreFileToOpenAI', () => {
  it('produces the OpenAI vector_store.file shape with a static chunking strategy', () => {
    assert.deepEqual(vectorStoreFileToOpenAI(file('file-1'), 'vs_1'), {
      id: 'file-1',
      object: 'vector_store.file',
      created_at: 1_700_000_000,
      vector_store_id: 'vs_1',
      status: 'completed',
      last_error: null,
      usage_bytes: 42,
      chunking_strategy: {
        type: 'static',
        static: { max_chunk_size_tokens: 256, chunk_overlap_tokens: 50 }
      },
      attributes: {}
    })
  })
})

describe('vectorStoreFilesPage', () => {
  const files = ['f1', 'f2', 'f3', 'f4', 'f5'].map((id) => file(id))
  const ids = (page: { data: Array<{ id: string }> }) => page.data.map((f) => f.id)

  it('lists newest first by default order desc, oldest first with asc', () => {
    const desc = vectorStoreFilesPage(files, 'vs', { limit: 2, order: 'desc' })
    assert.deepEqual(ids(desc), ['f5', 'f4'])
    assert.equal(desc.first_id, 'f5')
    assert.equal(desc.last_id, 'f4')
    assert.equal(desc.has_more, true)
    assert.deepEqual(ids(vectorStoreFilesPage(files, 'vs', { limit: 2, order: 'asc' })), [
      'f1',
      'f2'
    ])
  })

  it('pages forward with after and backward with before', () => {
    const next = vectorStoreFilesPage(files, 'vs', { limit: 2, order: 'desc', after: 'f4' })
    assert.deepEqual(ids(next), ['f3', 'f2'])
    assert.equal(next.has_more, true)
    const last = vectorStoreFilesPage(files, 'vs', { limit: 2, order: 'desc', after: 'f2' })
    assert.deepEqual(ids(last), ['f1'])
    assert.equal(last.has_more, false)
    const back = vectorStoreFilesPage(files, 'vs', { limit: 2, order: 'desc', before: 'f2' })
    assert.deepEqual(ids(back), ['f4', 'f3'])
    assert.equal(back.has_more, true)
    const between = vectorStoreFilesPage(files, 'vs', {
      limit: 10,
      order: 'asc',
      after: 'f1',
      before: 'f4'
    })
    assert.deepEqual(ids(between), ['f2', 'f3'])
  })

  it('returns an empty page with null ids when nothing matches', () => {
    const empty = vectorStoreFilesPage([], 'vs', { limit: 20, order: 'desc' })
    assert.deepEqual(empty, {
      object: 'list',
      data: [],
      first_id: null,
      last_id: null,
      has_more: false
    })
  })

  it('lists nothing for a status other than completed, but still checks cursors', () => {
    const failed = vectorStoreFilesPage(files, 'vs', {
      limit: 2,
      order: 'desc',
      filter: 'failed',
      after: 'f3'
    })
    assert.deepEqual(ids(failed), [])
    assert.equal(failed.has_more, false)
    assert.deepEqual(
      ids(vectorStoreFilesPage(files, 'vs', { limit: 2, order: 'desc', filter: 'completed' })),
      ['f5', 'f4']
    )
    assert.throws(
      () =>
        vectorStoreFilesPage(files, 'vs', {
          limit: 2,
          order: 'desc',
          filter: 'in_progress',
          before: 'nope'
        }),
      UnknownCursorError
    )
  })

  it('throws UnknownCursorError for a cursor the store does not have', () => {
    assert.throws(
      () => vectorStoreFilesPage(files, 'vs', { limit: 2, order: 'desc', after: 'nope' }),
      UnknownCursorError
    )
    assert.throws(
      () => vectorStoreFilesPage(files, 'vs', { limit: 2, order: 'desc', before: 'nope' }),
      UnknownCursorError
    )
  })
})
