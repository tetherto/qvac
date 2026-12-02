import type { VectorStoreExpiresAfter, VectorStoreMeta } from '@/serve/core/stores/vector-stores'
import type {
  Chunking,
  VectorStoreFileInfo,
  VectorStoreHit
} from '@/serve/extensions/openai/adapters/rag-backend'

interface OpenAIVectorStoreObject {
  id: string
  object: 'vector_store'
  created_at: number
  name: string | null
  usage_bytes: number
  file_counts: {
    in_progress: number
    completed: number
    failed: number
    cancelled: number
    total: number
  }
  status: 'completed' | 'in_progress' | 'expired'
  expires_after: VectorStoreExpiresAfter | null
  expires_at: number | null
  last_active_at: number
  metadata: Record<string, string>
}

export interface VectorStoreRagInfo {
  exists: boolean
}

export function vectorStoreToOpenAI(
  meta: VectorStoreMeta,
  ragInfo?: VectorStoreRagInfo
): OpenAIVectorStoreObject {
  const exists = ragInfo?.exists === true
  const status: 'completed' | 'in_progress' = exists ? 'completed' : 'in_progress'
  return {
    id: meta.id,
    object: 'vector_store',
    created_at: Math.floor(meta.createdAt / 1000),
    name: meta.name,
    usage_bytes: 0,
    file_counts: {
      in_progress: 0,
      completed: 0,
      failed: 0,
      cancelled: 0,
      total: 0
    },
    status,
    expires_after: meta.expiresAfter,
    expires_at: meta.expiresAt === null ? null : Math.floor(meta.expiresAt / 1000),
    last_active_at: Math.floor(meta.lastActiveAt / 1000),
    metadata: { ...meta.metadata }
  }
}

interface OpenAISearchResultItem {
  file_id: string
  filename: string
  score: number
  attributes: Record<string, string>
  content: Array<{ type: 'text'; text: string }>
}

interface OpenAISearchResultsPage {
  object: 'vector_store.search_results.page'
  search_query: string
  data: OpenAISearchResultItem[]
  has_more: false
  next_page: null
}

export function searchResultsToOpenAI(
  results: VectorStoreHit[],
  query: string
): OpenAISearchResultsPage {
  return {
    object: 'vector_store.search_results.page',
    search_query: query,
    data: results.map((r) => ({
      file_id: r.fileId,
      filename: r.fileName,
      score: r.score,
      attributes: {},
      content: [{ type: 'text', text: r.content }]
    })),
    has_more: false,
    next_page: null
  }
}

interface OpenAIStaticChunkingStrategy {
  type: 'static'
  static: { max_chunk_size_tokens: number; chunk_overlap_tokens: number }
}

export interface OpenAIVectorStoreFileObject {
  id: string
  object: 'vector_store.file'
  created_at: number
  vector_store_id: string
  status: 'completed'
  last_error: null
  usage_bytes: number
  chunking_strategy: OpenAIStaticChunkingStrategy
  attributes: Record<string, string>
}

function chunkingToOpenAI(chunking: Chunking): OpenAIStaticChunkingStrategy {
  return {
    type: 'static',
    static: {
      max_chunk_size_tokens: chunking.chunkSize,
      chunk_overlap_tokens: chunking.chunkOverlap
    }
  }
}

export function vectorStoreFileToOpenAI(
  file: VectorStoreFileInfo,
  vectorStoreId: string
): OpenAIVectorStoreFileObject {
  return {
    id: file.fileId,
    object: 'vector_store.file',
    created_at: Math.floor(file.createdAt / 1000),
    vector_store_id: vectorStoreId,
    status: 'completed',
    last_error: null,
    usage_bytes: file.usageBytes,
    chunking_strategy: chunkingToOpenAI(file.chunking),
    attributes: {}
  }
}

export interface VectorStoreFilesPageOptions {
  limit: number
  order: 'asc' | 'desc'
  after?: string
  before?: string
  /** Every file is completed, so any other status lists nothing. */
  filter?: 'in_progress' | 'completed' | 'failed' | 'cancelled'
}

export interface OpenAIVectorStoreFilesPage {
  object: 'list'
  data: OpenAIVectorStoreFileObject[]
  first_id: string | null
  last_id: string | null
  has_more: boolean
}

export class UnknownCursorError extends Error {
  constructor(
    readonly param: 'after' | 'before',
    readonly fileId: string
  ) {
    super(`"${param}" names file "${fileId}", which is not in this vector store.`)
    this.name = 'UnknownCursorError'
  }
}

/** `files` in ingest order, oldest first; the cursors are file ids. */
export function vectorStoreFilesPage(
  files: VectorStoreFileInfo[],
  vectorStoreId: string,
  options: VectorStoreFilesPageOptions
): OpenAIVectorStoreFilesPage {
  const ordered = options.order === 'asc' ? files : [...files].reverse()
  let start = 0
  let end = ordered.length
  if (options.after !== undefined) {
    const index = ordered.findIndex((f) => f.fileId === options.after)
    if (index < 0) throw new UnknownCursorError('after', options.after)
    start = index + 1
  }
  if (options.before !== undefined) {
    const index = ordered.findIndex((f) => f.fileId === options.before)
    if (index < 0) throw new UnknownCursorError('before', options.before)
    end = index
  }
  const window =
    start < end && (options.filter === undefined || options.filter === 'completed')
      ? ordered.slice(start, end)
      : []
  // With only `before`, the page is the files just before the cursor.
  const page =
    options.before !== undefined && options.after === undefined
      ? window.slice(Math.max(0, window.length - options.limit))
      : window.slice(0, options.limit)
  const data = page.map((f) => vectorStoreFileToOpenAI(f, vectorStoreId))
  return {
    object: 'list',
    data,
    first_id: data[0]?.id ?? null,
    last_id: data[data.length - 1]?.id ?? null,
    has_more: page.length < window.length
  }
}
