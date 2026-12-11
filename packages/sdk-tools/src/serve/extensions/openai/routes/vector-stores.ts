import type { FastifyReply } from 'fastify'
import { embedBatch } from '@qvac/sdk'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { HttpError } from '@/serve/lib/http-error'
import {
  vectorStoreIdParams,
  vectorStoreFileParams,
  vectorStoreFilesListQuery,
  vectorStoreCreateBody,
  vectorStoreUpdateBody,
  vectorStoreSearchBody,
  vectorStoreAttachBody,
  parseExpiresAfter,
  parseMetadata,
  chunkingFromStrategy,
  InvalidExpiresAfterError,
  InvalidMetadataError
} from '@/serve/extensions/openai/schemas/vector-stores'
import {
  idToWorkspace,
  InvalidVectorStoreIdError,
  type CreateVectorStoreInput,
  type UpdateVectorStoreInput,
  type VectorStoreMeta
} from '@/serve/core/stores/vector-stores'
import {
  ChunkTooLargeError,
  EmbeddingModelChangedError,
  VectorStoreInUseError,
  type AttachOptions,
  type EmbeddingModelRef,
  type ModelSource,
  type VectorStoreFileInfo
} from '@/serve/extensions/openai/adapters/rag-backend'
import {
  vectorStoreToOpenAI,
  vectorStoreFileToOpenAI,
  vectorStoreFilesPage,
  searchResultsToOpenAI,
  UnknownCursorError,
  type VectorStoreRagInfo
} from '@/serve/extensions/openai/adapters/vector-stores-shape'
import type { ResolvedModelEntry, ServeConfig } from '@/serve/core/config/types'
import type { QvacContext } from '@/serve/core/context'
import { isWorkerLoss } from '@/serve/core/worker-errors'
import { ensureReady } from '@/serve/core/plugins/require-model'
import { openaiState } from '@/serve/extensions/openai/state'

const SYNTHETIC_TIMESTAMP = 0
const DEFAULT_SEARCH_RESULTS = 5
const DEFAULT_FILES_PAGE = 20

const descriptions = {
  list: 'Merge of in-memory metadata records and the stores that hold ingested files on disk. Stores with no local metadata appear as synthetics (`createdAt: 0`).',
  create: `
Create an in-memory metadata record for a new vector store. Its on-disk data
is created on the first \`POST /v1/vector_stores/{id}/files\`.

**\`file_ids\`** on create is logged as ignored — attach files separately via
\`POST /v1/vector_stores/{id}/files\` after uploading them through
\`POST /v1/files\`.

**\`chunking_strategy\`** becomes the default for files attached to the store
without their own. \`auto\` uses the \`@qvac/rag\` defaults (256 tokens, 50
overlap); \`static\` takes \`max_chunk_size_tokens\` (100-4096) and
\`chunk_overlap_tokens\` (at most half the chunk size). Chunks must also fit
the embedding model's input, which attach checks. The store keeps it
once its first file is attached. An invalid strategy fails with
\`invalid_chunking_strategy\` (400).

\`expires_after\` accepts only \`{ anchor: 'last_active_at', days: <positive int> }\`.
`.trim(),
  getById:
    'Returns the merged view (local metadata + on-disk store). If only the on-disk store exists, a synthetic record is returned with `createdAt: 0`.',
  updateById:
    'Patch `name` / `expires_after` / `metadata` on the in-memory metadata record. If the store exists only on disk, a local metadata record is materialized first.',
  deleteById:
    'Delete both the in-memory metadata record AND the ingested files. Rejected with `vector_store_in_use` (409) while another server on the same data directory has the store open. If removing the files from disk fails, the request fails but the store is already gone; the leftover data is removed on a later request.',
  search: `
Vector search over the store's files with \`@qvac/rag\`.

**Requires an embedding model** configured under \`serve.models\`. Exactly one
default embedding (or a single embedding alias) must resolve, or the request
fails with \`no_embedding_model_configured\` / \`ambiguous_embedding_model\`.

**Embedding-model mismatch**: if the store was ingested with other weights or
another load config (such as pooling), requests are rejected with
\`embedding_model_mismatch\` to prevent silent precision loss.

**In use**: a store is open in one server at a time. While another server on
the same data directory holds it, requests fail with \`vector_store_in_use\` (409).

**Ignored params** (logged, not rejected): \`filters\`, \`ranking_options\`,
\`rewrite_query\`. Only \`max_num_results\` (default 5) is forwarded.

Each hit carries the \`file_id\` and \`filename\` of the upload it came from.
`.trim(),
  attachFile: `
Ingest a previously-uploaded ephemeral file (\`POST /v1/files\`) into the
vector store. Attaching the same \`file_id\` again replaces its chunks.

**UTF-8 text only.** Binary uploads are rejected with
\`unsupported_file_type\` via a NUL-byte sniff over the first 8 KB
(catches PDF/PNG/DOCX/etc.). Empty-after-trim text is rejected with
\`empty_file\`.

**\`chunking_strategy\`** applies to this file only; without it the file gets
the store's strategy. Same rules as on store create, and an invalid one fails
with \`invalid_chunking_strategy\` (400). A chunk size the embedding model
cannot take in one input (the smaller of its context and \`batchSize\`), or an
ingest whose chunk comes out too long for it, fails with
\`chunk_size_too_large\` (400). \`attributes\` is logged as ignored.

**Side effects**: on success the file is removed from the ephemeral-files
store and the store's \`embeddingAlias\` is recorded.

Same embedding-model resolution + mismatch rules as
\`POST /v1/vector_stores/{id}/search\`.

**Errors**: \`vector_store_not_found\` (404), \`file_not_found\` (404),
\`unsupported_file_type\` (400), \`empty_file\` (400),
\`invalid_chunking_strategy\` (400), \`chunk_size_too_large\` (400),
\`no_embedding_model_configured\` (400), \`ambiguous_embedding_model\` (400),
\`embedding_model_mismatch\` (400), \`vector_store_in_use\` (409),
\`vector_store_ingest_failed\` (500).
`.trim(),
  listFiles: `
List the files attached to the vector store, newest first by default. Cursor
pagination via \`limit\` (1-100, default 20), \`order\` (\`asc\` / \`desc\`),
and \`after\` / \`before\` (file ids). Order follows ingest order; attaching a
file again moves it to the end. Every listed file is \`completed\`, so a
\`filter\` other than \`completed\` returns an empty page.

Listing reads the store's record and does not load the embedding model. Only
a store written before attach order was recorded needs it once, with the same
resolution + mismatch rules as \`POST /v1/vector_stores/{id}/search\`.

**Errors**: \`vector_store_not_found\` (404), \`invalid_limit\` /
\`invalid_order\` / \`invalid_filter\` (400), \`invalid_cursor\` (400, the cursor
names a file the store does not have), \`no_embedding_model_configured\` (400),
\`ambiguous_embedding_model\` (400), \`embedding_model_mismatch\` (400),
\`vector_store_in_use\` (409), \`vector_store_files_failed\` (500).
`.trim(),
  getFile: `
Get one file attached to the vector store. \`chunking_strategy\` reports the
chunk size and overlap the file was chunked with, as a \`static\` strategy.

**Errors**: \`vector_store_not_found\` (404), \`file_not_found\` (404), plus
the embedding-model and \`vector_store_in_use\` errors of
\`GET /v1/vector_stores/{id}/files\`, and \`vector_store_files_failed\` (500).
`.trim(),
  deleteFile: `
Remove a file's chunks from the vector store. The store itself stays, even when
it holds no files afterwards. The uploaded bytes are already gone: they leave
\`/v1/files\` when the file is attached.

**Errors**: \`vector_store_not_found\` (404), \`file_not_found\` (404), plus
the embedding-model and \`vector_store_in_use\` errors of
\`GET /v1/vector_stores/{id}/files\`, and \`vector_store_file_delete_failed\` (500).
`.trim()
}

// lunte-disable-next-line require-await
const plugin: FastifyPluginAsyncZod = async (app) => {
  const openai = openaiState(app.qvac)
  app.addHook('onClose', () => openai.ragBackend.close())

  app.get(
    '/v1/vector_stores',
    {
      schema: {
        tags: ['Vector Stores'],
        summary: 'List vector stores',
        description: descriptions.list
      }
    },
    async () => {
      const ctx = app.qvac
      const ragInfo = await safeListStores(ctx)
      const local = openai.vectorStores.list()
      const merged = mergeStoresAndWorkspaces(local, ragInfo.workspaces)
      return {
        object: 'list' as const,
        data: merged.map((e) => vectorStoreToOpenAI(e.meta, e.ragInfo)),
        first_id: merged[0]?.meta.id ?? null,
        last_id: merged[merged.length - 1]?.meta.id ?? null,
        has_more: false
      }
    }
  )

  app.post(
    '/v1/vector_stores',
    {
      schema: {
        body: vectorStoreCreateBody,
        tags: ['Vector Stores'],
        summary: 'Create a vector store',
        description: descriptions.create
      }
    },
    // lunte-disable-next-line require-await
    async (req) => {
      const ctx = app.qvac
      const body = req.body
      let input: CreateVectorStoreInput
      try {
        input = parseCreateInput(body as Record<string, unknown>)
      } catch (err) {
        throwInputError(err)
      }

      if (Array.isArray(body.file_ids) && body.file_ids.length > 0) {
        ctx.logger.warn(
          'Ignoring "file_ids" on create: upload with POST /v1/files, then attach with POST /v1/vector_stores/{id}/files.'
        )
      }
      if (body.chunking_strategy !== undefined) {
        input.chunking = chunkingFromStrategy(body.chunking_strategy)
      }

      let meta: VectorStoreMeta
      try {
        meta = openai.vectorStores.create(input)
      } catch (err) {
        if (err instanceof InvalidVectorStoreIdError) throwInputError(err)
        throw err
      }
      ctx.logger.info(`  vector_store create id=${meta.id} name=${meta.name ?? '(none)'}`)
      return vectorStoreToOpenAI(meta, { exists: false })
    }
  )

  app.get(
    '/v1/vector_stores/:id',
    {
      schema: {
        params: vectorStoreIdParams,
        tags: ['Vector Stores'],
        summary: 'Get a vector store',
        description: descriptions.getById
      }
    },
    async (req) => {
      const ctx = app.qvac
      const id = decodeId(req.params.id)
      const ragInfo = await safeListStores(ctx)
      const meta = openai.vectorStores.get(id) ?? syntheticFromWorkspace(id, ragInfo.workspaces)
      if (!meta) {
        throw new HttpError(404, 'vector_store_not_found', `Vector store "${id}" not found.`)
      }
      return vectorStoreToOpenAI(meta, workspaceInfoFor(id, ragInfo.workspaces))
    }
  )

  app.post(
    '/v1/vector_stores/:id',
    {
      schema: {
        params: vectorStoreIdParams,
        body: vectorStoreUpdateBody,
        tags: ['Vector Stores'],
        summary: 'Update a vector store',
        description: descriptions.updateById
      }
    },
    async (req) => {
      const ctx = app.qvac
      const id = decodeId(req.params.id)
      let update: UpdateVectorStoreInput
      try {
        update = parseUpdateInput(req.body as Record<string, unknown>)
      } catch (err) {
        throwInputError(err)
      }

      const ragInfo = await safeListStores(ctx)
      let meta = openai.vectorStores.get(id)
      if (!meta) {
        const synthetic = syntheticFromWorkspace(id, ragInfo.workspaces)
        if (!synthetic) {
          throw new HttpError(404, 'vector_store_not_found', `Vector store "${id}" not found.`)
        }
        try {
          meta = openai.vectorStores.create({ id: synthetic.id, name: synthetic.name })
        } catch (err) {
          if (err instanceof InvalidVectorStoreIdError && err.kind === 'duplicate') {
            const existing = openai.vectorStores.get(id)
            if (!existing) {
              throw new HttpError(404, 'vector_store_not_found', `Vector store "${id}" not found.`)
            }
            meta = existing
          } else {
            throw err
          }
        }
      }

      const updated = openai.vectorStores.update(meta.id, update)
      if (!updated) {
        throw new HttpError(404, 'vector_store_not_found', `Vector store "${id}" not found.`)
      }
      ctx.logger.info(`  vector_store update id=${updated.id}`)
      return vectorStoreToOpenAI(updated, workspaceInfoFor(id, ragInfo.workspaces))
    }
  )

  app.delete(
    '/v1/vector_stores/:id',
    {
      schema: {
        params: vectorStoreIdParams,
        tags: ['Vector Stores'],
        summary: 'Delete a vector store',
        description: descriptions.deleteById
      }
    },
    async (req) => {
      const ctx = app.qvac
      const id = decodeId(req.params.id)
      const ragInfo = await safeListStores(ctx)
      const hadMeta = openai.vectorStores.get(id) !== null
      const workspaceExists = ragInfo.workspaces.some((w) => w.name === id)
      if (!hadMeta && !workspaceExists) {
        throw new HttpError(404, 'vector_store_not_found', `Vector store "${id}" not found.`)
      }
      if (workspaceExists) {
        try {
          await openai.ragBackend.delete(id)
        } catch (err) {
          if (err instanceof VectorStoreInUseError) {
            throw new HttpError(409, 'vector_store_in_use', err.message)
          }
          const message = err instanceof Error ? err.message : String(err)
          ctx.logger.error(`Failed to delete the files of vector store "${id}": ${message}`)
          throw new HttpError(
            500,
            'vector_store_delete_failed',
            'Failed to delete the vector store files.'
          )
        }
      }
      openai.vectorStores.delete(id)
      ctx.logger.info(
        `  vector_store delete id=${id} files=${workspaceExists ? 'deleted' : 'none'}`
      )
      return { id, object: 'vector_store.deleted' as const, deleted: true }
    }
  )

  app.post(
    '/v1/vector_stores/:id/search',
    {
      schema: {
        params: vectorStoreIdParams,
        body: vectorStoreSearchBody,
        tags: ['Vector Stores'],
        summary: 'Search a vector store',
        description: descriptions.search
      }
    },
    async (req, reply) => {
      const ctx = app.qvac
      const id = decodeId(req.params.id)
      const body = req.body
      for (const param of ['filters', 'ranking_options', 'rewrite_query'] as const) {
        if (body[param] !== undefined) {
          ctx.logger.warn(`Ignoring unsupported vector_store search param: ${param}`)
        }
      }
      const topK = body.max_num_results ?? DEFAULT_SEARCH_RESULTS

      const ragInfo = await safeListStores(ctx)
      const meta = openai.vectorStores.get(id) ?? syntheticFromWorkspace(id, ragInfo.workspaces)
      if (!meta) {
        throw new HttpError(404, 'vector_store_not_found', `Vector store "${id}" not found.`)
      }

      const embedding = await resolveEmbeddingModel(ctx, reply)
      if (!embedding.ok) throw new HttpError(embedding.status, embedding.code, embedding.message)
      await assertSameEmbedding(openai, id, meta.embeddingAlias, embedding.entry.alias)

      openai.vectorStores.touch(id)
      ctx.logger.info(
        `  vector_store search id=${id} model=${embedding.entry.alias} q.len=${body.query.length} topK=${topK}`
      )

      try {
        const results = await openai.ragBackend.search(
          id,
          embeddingModelRef(embedding),
          body.query,
          topK
        )
        return searchResultsToOpenAI(results, body.query)
      } catch (err) {
        if (err instanceof EmbeddingModelChangedError) throwModelChanged(err)
        if (err instanceof VectorStoreInUseError) {
          throw new HttpError(409, 'vector_store_in_use', err.message)
        }
        if (isWorkerLoss(err)) throw err
        const message = err instanceof Error ? err.message : String(err)
        ctx.logger.error(`Vector store search error for "${id}": ${message}`)
        throw new HttpError(
          500,
          'vector_store_search_failed',
          'An internal error occurred during vector store search.'
        )
      }
    }
  )

  app.post(
    '/v1/vector_stores/:id/files',
    {
      schema: {
        params: vectorStoreIdParams,
        body: vectorStoreAttachBody,
        tags: ['Vector Stores'],
        summary: 'Attach a file to a vector store',
        description: descriptions.attachFile
      }
    },
    async (req, reply) => {
      const ctx = app.qvac
      const id = decodeId(req.params.id)
      const fileId = req.body.file_id
      if (req.body.attributes !== undefined) {
        ctx.logger.warn('Ignoring unsupported vector_store file param: attributes')
      }

      const ragInfo = await safeListStores(ctx)
      let meta = openai.vectorStores.get(id)
      if (!meta) {
        const synthetic = syntheticFromWorkspace(id, ragInfo.workspaces)
        if (!synthetic) {
          throw new HttpError(404, 'vector_store_not_found', `Vector store "${id}" not found.`)
        }
        try {
          meta = openai.vectorStores.create({ id: synthetic.id, name: synthetic.name })
        } catch (err) {
          if (err instanceof InvalidVectorStoreIdError && err.kind === 'duplicate') {
            const existing = openai.vectorStores.get(id)
            if (!existing) {
              throw new HttpError(404, 'vector_store_not_found', `Vector store "${id}" not found.`)
            }
            meta = existing
          } else {
            throw err
          }
        }
      }

      const embedding = await resolveEmbeddingModel(ctx, reply)
      if (!embedding.ok) throw new HttpError(embedding.status, embedding.code, embedding.message)
      await assertSameEmbedding(openai, id, meta.embeddingAlias, embedding.entry.alias)

      const record = ctx.files.get(fileId)
      if (record === null) {
        throw new HttpError(
          404,
          'file_not_found',
          `File "${fileId}" not found. Upload bytes with POST /v1/files (multipart) first; files are kept in memory only until attached.`
        )
      }
      if (looksBinary(record.data)) {
        throw new HttpError(
          400,
          'unsupported_file_type',
          'File appears to be binary. This minimal ingest path expects UTF-8 text content (e.g. .txt, .md, .json).'
        )
      }

      const text = record.data.toString('utf8').trim()
      if (text.length === 0) {
        throw new HttpError(
          400,
          'empty_file',
          'File has no UTF-8 text after trim. This minimal ingest path expects text-like content (e.g. .txt, .md, .json).'
        )
      }

      openai.vectorStores.touch(id)
      ctx.logger.info(
        `  vector_store files attach id=${id} file_id=${fileId} bytes=${record.data.length} embed=${embedding.entry.alias}`
      )

      const options: AttachOptions = { storeChunking: meta.chunking }
      if (req.body.chunking_strategy !== undefined) {
        options.chunking = chunkingFromStrategy(req.body.chunking_strategy)
      }
      const model: EmbeddingModelRef = {
        ...embeddingModelRef(embedding),
        maxInputTokens: await embedInputLimit(embedding, openai.embedBatchOverride ?? embedBatch)
      }
      let attached: VectorStoreFileInfo
      try {
        attached = await openai.ragBackend.attach(
          id,
          model,
          { fileId, fileName: record.fileName, text, usageBytes: record.data.length },
          options
        )
      } catch (err) {
        if (err instanceof EmbeddingModelChangedError) throwModelChanged(err)
        if (err instanceof ChunkTooLargeError) {
          throw new HttpError(400, 'chunk_size_too_large', err.message)
        }
        if (err instanceof VectorStoreInUseError) {
          throw new HttpError(409, 'vector_store_in_use', err.message)
        }
        if (isWorkerLoss(err)) throw err
        const message = err instanceof Error ? err.message : String(err)
        ctx.logger.error(`Vector store ingest error for "${id}": ${message}`)
        throw new HttpError(
          500,
          'vector_store_ingest_failed',
          'An internal error occurred while ingesting file content into the vector store.'
        )
      }

      openai.vectorStores.setEmbedding(id, embedding.entry.alias)
      ctx.files.remove(fileId)

      return vectorStoreFileToOpenAI(attached, meta.id)
    }
  )

  // Unlike the store listing, a record that cannot be read fails the file
  // routes rather than reading as a store with no files.
  async function storeForFiles(id: string): Promise<{ meta: VectorStoreMeta; onDisk: boolean }> {
    let onDisk: boolean
    try {
      onDisk = await openai.ragBackend.exists(id)
    } catch (err) {
      throwBackendError(app.qvac, err, id, 'vector_store_files_failed', 'reading')
    }
    const meta =
      openai.vectorStores.get(id) ?? syntheticFromWorkspace(id, onDisk ? [{ name: id }] : [])
    if (!meta) {
      throw new HttpError(404, 'vector_store_not_found', `Vector store "${id}" not found.`)
    }
    return { meta, onDisk }
  }

  // Listing and reading files only needs the model for a record that has to
  // be migrated, so `model` resolves it on demand. It is null when the store
  // has nothing on disk.
  async function storeWithFiles(
    id: string,
    reply: FastifyReply
  ): Promise<{ meta: VectorStoreMeta; model: ModelSource | null }> {
    const ctx = app.qvac
    const { meta, onDisk } = await storeForFiles(id)
    if (!onDisk) return { meta, model: null }

    const recorded = meta.embeddingAlias
    async function model(): Promise<EmbeddingModelRef> {
      const embedding = await resolveEmbeddingModel(ctx, reply)
      if (!embedding.ok) throw new HttpError(embedding.status, embedding.code, embedding.message)
      await assertSameEmbedding(openai, id, recorded, embedding.entry.alias)
      return embeddingModelRef(embedding)
    }
    return { meta, model }
  }

  async function listStoreFiles(
    id: string,
    reply: FastifyReply
  ): Promise<{ meta: VectorStoreMeta; files: VectorStoreFileInfo[] }> {
    const { meta, model } = await storeWithFiles(id, reply)
    if (!model) return { meta, files: [] }
    try {
      return { meta, files: await openai.ragBackend.listFiles(id, model) }
    } catch (err) {
      throwBackendError(app.qvac, err, id, 'vector_store_files_failed', 'listing the files of')
    }
  }

  app.get(
    '/v1/vector_stores/:id/files',
    {
      // Migrating an old store's record loads the embedding model.
      config: { checkOrigin: true },
      schema: {
        params: vectorStoreIdParams,
        querystring: vectorStoreFilesListQuery,
        tags: ['Vector Stores'],
        summary: 'List vector store files',
        description: descriptions.listFiles
      }
    },
    async (req, reply) => {
      const id = decodeId(req.params.id)
      const q = req.query
      const { meta, files } = await listStoreFiles(id, reply)
      try {
        return vectorStoreFilesPage(files, meta.id, {
          limit: q.limit ?? DEFAULT_FILES_PAGE,
          order: q.order ?? 'desc',
          ...(q.filter !== undefined ? { filter: q.filter } : {}),
          ...(q.after !== undefined ? { after: q.after } : {}),
          ...(q.before !== undefined ? { before: q.before } : {})
        })
      } catch (err) {
        if (err instanceof UnknownCursorError) {
          throw new HttpError(400, 'invalid_cursor', err.message)
        }
        throw err
      }
    }
  )

  app.get(
    '/v1/vector_stores/:id/files/:file_id',
    {
      config: { checkOrigin: true },
      schema: {
        params: vectorStoreFileParams,
        tags: ['Vector Stores'],
        summary: 'Get a vector store file',
        description: descriptions.getFile
      }
    },
    async (req, reply) => {
      const id = decodeId(req.params.id)
      const fileId = req.params.file_id
      const { meta, model } = await storeWithFiles(id, reply)
      let file: VectorStoreFileInfo | null = null
      if (model) {
        try {
          file = await openai.ragBackend.getFile(id, model, fileId)
        } catch (err) {
          throwBackendError(app.qvac, err, id, 'vector_store_files_failed', 'reading a file of')
        }
      }
      if (!file) throw fileNotInStore(id, fileId)
      return vectorStoreFileToOpenAI(file, meta.id)
    }
  )

  app.delete(
    '/v1/vector_stores/:id/files/:file_id',
    {
      schema: {
        params: vectorStoreFileParams,
        tags: ['Vector Stores'],
        summary: 'Delete a vector store file',
        description: descriptions.deleteFile
      }
    },
    async (req, reply) => {
      const ctx = app.qvac
      const id = decodeId(req.params.id)
      const fileId = req.params.file_id
      const { meta, onDisk } = await storeForFiles(id)
      if (!onDisk) throw fileNotInStore(id, fileId)

      const embedding = await resolveEmbeddingModel(ctx, reply)
      if (!embedding.ok) throw new HttpError(embedding.status, embedding.code, embedding.message)
      await assertSameEmbedding(openai, id, meta.embeddingAlias, embedding.entry.alias)

      let deleted: boolean
      try {
        deleted = await openai.ragBackend.deleteFile(id, embeddingModelRef(embedding), fileId)
      } catch (err) {
        throwBackendError(ctx, err, id, 'vector_store_file_delete_failed', 'deleting a file of')
      }
      if (!deleted) throw fileNotInStore(id, fileId)
      openai.vectorStores.touch(id)
      ctx.logger.info(`  vector_store files delete id=${id} file_id=${fileId}`)
      return { id: fileId, object: 'vector_store.file.deleted' as const, deleted: true }
    }
  )
}

function fileNotInStore(id: string, fileId: string): HttpError {
  return new HttpError(404, 'file_not_found', `File "${fileId}" is not in vector store "${id}".`)
}

function throwBackendError(
  ctx: QvacContext,
  err: unknown,
  id: string,
  code: string,
  doing: string
): never {
  if (err instanceof HttpError) throw err
  if (err instanceof EmbeddingModelChangedError) throwModelChanged(err)
  if (err instanceof VectorStoreInUseError) {
    throw new HttpError(409, 'vector_store_in_use', err.message)
  }
  if (isWorkerLoss(err)) throw err
  const message = err instanceof Error ? err.message : String(err)
  ctx.logger.error(`Failed ${doing} vector store "${id}": ${message}`)
  throw new HttpError(500, code, `An internal error occurred while ${doing} the vector store.`)
}

function decodeId(raw: string): string {
  try {
    const id = idToWorkspace(decodeURIComponent(raw))
    return id
  } catch {
    throw new HttpError(400, 'invalid_vector_store_id', 'Vector store id is invalid.')
  }
}

function parseCreateInput(body: Record<string, unknown>): CreateVectorStoreInput {
  const input: CreateVectorStoreInput = {}
  if (body['name'] !== undefined && body['name'] !== null) {
    if (typeof body['name'] !== 'string') throw new InvalidMetadataError('"name" must be a string.')
    input.name = body['name']
  } else if (body['name'] === null) {
    input.name = null
  }
  const expires = parseExpiresAfter(body['expires_after'])
  if (expires !== undefined) input.expiresAfter = expires
  const metadata = parseMetadata(body['metadata'])
  if (metadata !== undefined) input.metadata = metadata ?? {}
  return input
}

function parseUpdateInput(body: Record<string, unknown>): UpdateVectorStoreInput {
  const update: UpdateVectorStoreInput = {}
  if (Object.prototype.hasOwnProperty.call(body, 'name')) {
    const name = body['name']
    if (name === null) update.name = null
    else if (typeof name === 'string') update.name = name
    else throw new InvalidMetadataError('"name" must be a string or null.')
  }
  if (Object.prototype.hasOwnProperty.call(body, 'expires_after')) {
    const expires = parseExpiresAfter(body['expires_after'])
    if (expires !== undefined) update.expiresAfter = expires
  }
  if (Object.prototype.hasOwnProperty.call(body, 'metadata')) {
    const metadata = parseMetadata(body['metadata'])
    if (metadata !== undefined) update.metadata = metadata
  }
  return update
}

function throwInputError(err: unknown): never {
  if (err instanceof InvalidExpiresAfterError) {
    throw new HttpError(400, 'invalid_expires_after', err.message)
  }
  if (err instanceof InvalidMetadataError) throw new HttpError(400, 'invalid_metadata', err.message)
  if (err instanceof InvalidVectorStoreIdError) {
    if (err.kind === 'duplicate') {
      throw new HttpError(409, 'vector_store_already_exists', err.message)
    }
    throw new HttpError(400, 'invalid_vector_store_id', err.message)
  }
  throw err
}

interface StoredWorkspace {
  name: string
}

interface RagInfo {
  workspaces: StoredWorkspace[]
}

async function safeListStores(ctx: QvacContext): Promise<RagInfo> {
  try {
    const ids = await openaiState(ctx).ragBackend.list()
    return { workspaces: ids.map((name) => ({ name })) }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    ctx.logger.warn(`Listing vector stores on disk failed; assuming none: ${message}`)
    return { workspaces: [] }
  }
}

async function assertSameEmbedding(
  openai: ReturnType<typeof openaiState>,
  id: string,
  recorded: string | null,
  requested: string
): Promise<void> {
  const previous = recorded ?? (await openai.ragBackend.embeddingAlias(id))
  if (previous === null || previous === requested) return
  throw new HttpError(
    400,
    'embedding_model_mismatch',
    `Vector store "${id}" was previously ingested with embedding "${previous}"; ` +
      `current request resolves to "${requested}". Mark "${previous}" as the default ` +
      'embedding under serve.models, or create a new vector store.'
  )
}

function workspaceInfoFor(id: string, workspaces: StoredWorkspace[]): VectorStoreRagInfo {
  return { exists: workspaces.some((w) => w.name === id) }
}

export function syntheticFromWorkspace(
  id: string,
  workspaces: StoredWorkspace[]
): VectorStoreMeta | null {
  const found = workspaces.find((w) => w.name === id)
  if (!found) return null
  return {
    id,
    createdAt: SYNTHETIC_TIMESTAMP,
    name: id,
    metadata: {},
    expiresAfter: null,
    expiresAt: null,
    lastActiveAt: SYNTHETIC_TIMESTAMP,
    embeddingAlias: null,
    chunking: null
  }
}

interface MergedEntry {
  meta: VectorStoreMeta
  ragInfo: VectorStoreRagInfo
}

function mergeStoresAndWorkspaces(
  local: VectorStoreMeta[],
  workspaces: StoredWorkspace[]
): MergedEntry[] {
  const seen = new Set<string>()
  const merged: MergedEntry[] = []
  for (const meta of local) {
    seen.add(meta.id)
    merged.push({ meta, ragInfo: workspaceInfoFor(meta.id, workspaces) })
  }
  for (const ws of workspaces) {
    if (seen.has(ws.name)) continue
    const synthetic = syntheticFromWorkspace(ws.name, workspaces)
    if (synthetic) merged.push({ meta: synthetic, ragInfo: { exists: true } })
  }
  merged.sort((a, b) => b.meta.createdAt - a.meta.createdAt)
  return merged
}

export function looksBinary(data: Buffer): boolean {
  const window = data.length > 8192 ? data.subarray(0, 8192) : data
  return window.includes(0)
}

// Load options that change the vectors themselves. The rest (device, GPU
// layers, batch size, threads, logging) only change how they are computed, so
// changing them keeps existing stores usable.
const VECTOR_CONFIG_KEYS = ['pooling', 'attention', 'embdNormalize']

export function vectorConfigJson(config: Record<string, unknown>): string {
  return stableJson(Object.fromEntries(VECTOR_CONFIG_KEYS.map((key) => [key, config[key]])))
}

function embeddingModelRef(embedding: EmbeddingResolutionOk): EmbeddingModelRef {
  const src = embedding.entry.modelSrc
  return {
    alias: embedding.entry.alias,
    sdkModelId: embedding.sdkModelId,
    model: typeof src === 'string' ? src : src.src,
    revision: typeof src === 'string' ? '' : src.sha256Checksum,
    config: vectorConfigJson(embedding.entry.config)
  }
}

// The SDK's embedding batch size when the config sets none.
const DEFAULT_EMBED_BATCH_SIZE = 1024
const inputLimits = new Map<string, number>()

/**
 * Most tokens one embedding input takes: the loaded context (the embed stats
 * report it), and the batch size, which bounds each input too.
 */
export function embedInputTokenLimit(
  config: Record<string, unknown>,
  ctxSize: number | undefined
): number {
  const configured = config['batchSize'] ?? config['batch_size']
  const batch = typeof configured === 'number' ? configured : DEFAULT_EMBED_BATCH_SIZE
  return ctxSize === undefined ? batch : Math.min(ctxSize, batch)
}

async function embedInputLimit(
  embedding: EmbeddingResolutionOk,
  embed: typeof embedBatch
): Promise<number> {
  const cached = inputLimits.get(embedding.sdkModelId)
  if (cached !== undefined) return cached
  let ctxSize: number | undefined
  try {
    const { stats } = await embed({ modelId: embedding.sdkModelId, inputs: ['probe'] })
    ctxSize = stats?.ctxSize
  } catch {
    // The attach itself reports a model that cannot embed.
  }
  const limit = embedInputTokenLimit(embedding.entry.config, ctxSize)
  if (ctxSize !== undefined) inputLimits.set(embedding.sdkModelId, limit)
  return limit
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

function throwModelChanged(err: EmbeddingModelChangedError): never {
  throw new HttpError(
    400,
    'embedding_model_mismatch',
    `${err.message} Point the alias back at that model, or create a new vector store.`
  )
}

interface EmbeddingResolutionOk {
  ok: true
  entry: ResolvedModelEntry
  sdkModelId: string
}
interface EmbeddingResolutionErr {
  ok: false
  status: number
  code: string
  message: string
}

async function resolveEmbeddingModel(
  ctx: QvacContext,
  reply: FastifyReply
): Promise<EmbeddingResolutionOk | EmbeddingResolutionErr> {
  const picked = pickDefaultEmbedding(ctx.serveConfig)
  if (picked.kind === 'none') {
    return {
      ok: false,
      status: 400,
      code: 'no_embedding_model_configured',
      message:
        'No embedding model configured. Add an embedding model under serve.models, optionally with default: true.'
    }
  }
  if (picked.kind === 'ambiguous') {
    return {
      ok: false,
      status: 400,
      code: 'ambiguous_embedding_model',
      message: `Multiple embedding models configured (${picked.aliases.join(', ')}); none flagged as default. Mark exactly one with default: true.`
    }
  }
  const entry = picked.entry
  const registryEntry = await ensureReady(ctx, entry.alias, entry, entry.alias, reply)
  const sdkModelId = registryEntry.sdkModelId ?? registryEntry.id
  return { ok: true, entry, sdkModelId }
}

type PickEmbeddingResult =
  | { kind: 'found'; entry: ResolvedModelEntry }
  | { kind: 'none' }
  | { kind: 'ambiguous'; aliases: string[] }

function pickDefaultEmbedding(serveConfig: ServeConfig): PickEmbeddingResult {
  const embeddings: ResolvedModelEntry[] = []
  let explicitDefault: ResolvedModelEntry | null = null
  for (const [, entry] of serveConfig.models) {
    if (entry.endpointCategory !== 'embedding') continue
    embeddings.push(entry)
    if (entry.isDefault) explicitDefault = entry
  }
  if (explicitDefault) return { kind: 'found', entry: explicitDefault }
  if (embeddings.length === 1) return { kind: 'found', entry: embeddings[0]! }
  if (embeddings.length === 0) return { kind: 'none' }
  return { kind: 'ambiguous', aliases: embeddings.map((e) => e.alias) }
}

export default plugin
