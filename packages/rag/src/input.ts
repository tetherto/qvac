import { z } from 'zod'

import { QvacErrorRAG, ERR_CODES } from './errors.js'
import { fromZodError } from './validation.js'
import { hasProtoKey, metadataProblem, name, optionalJson, rowSizeProblem, text } from './limits.js'
import type {
  DeleteDocumentsParams,
  ImportOptions,
  IngestOptions,
  VectorEncoding
} from './types.js'

export interface ValidChunk {
  id: string
  content: string
  metadataJson?: string
  embedding: Float32Array
  spaceId: string
}

export interface ValidDocument {
  id: string
  metadata?: Record<string, unknown>
  // The space a document without chunks was written for, when known.
  spaceId?: string
  chunks: ValidChunk[]
}

export interface ValidTextChunk {
  id: string
  content: string
  metadataJson?: string
}

// Input the port still has to embed: `chunks` is set for pre-chunked documents.
export interface PendingDocument {
  id: string
  metadata?: Record<string, unknown>
  text?: string
  chunks?: ValidTextChunk[]
}

export type ParsedDocument =
  | { kind: 'embedded'; document: ValidDocument }
  | { kind: 'text'; document: PendingDocument & { text: string } }
  | { kind: 'chunked'; document: PendingDocument & { chunks: ValidTextChunk[] } }

const vectorSchema = z.union([z.instanceof(Float32Array), z.array(z.number())])

const chunkSchema = z
  .object({
    id: name.optional(),
    content: text,
    // The encoding stores '' as absent, so it could not be read back.
    metadataJson: optionalJson,
    embedding: vectorSchema,
    spaceId: z.string().min(1).optional()
  })
  .strict()

const metadataSchema = z.record(z.string(), z.unknown()).optional()

const documentSchema = z
  .object({
    id: name,
    metadata: metadataSchema,
    spaceId: z.string().min(1).optional(),
    chunks: z.array(chunkSchema)
  })
  .strict()

const textDocumentSchema = z
  .object({
    id: name,
    text,
    metadata: metadataSchema
  })
  .strict()

const textChunkSchema = z
  .object({
    id: name.optional(),
    content: text,
    metadataJson: optionalJson,
    // Carried by `rag-extract` chunks; not stored.
    tokenCount: z.number().optional()
  })
  .strict()

const chunkedDocumentSchema = z
  .object({
    id: name,
    metadata: metadataSchema,
    chunks: z.array(textChunkSchema)
  })
  .strict()

const ingestSchema = z
  .object({
    namespace: name,
    documents: z.array(z.unknown()).min(1)
  })
  .strict()

const signalSchema = z.custom<AbortSignal>((value) => {
  const signal = value as Partial<AbortSignal> | null
  return (
    typeof signal?.aborted === 'boolean' &&
    typeof signal.addEventListener === 'function' &&
    typeof signal.removeEventListener === 'function'
  )
}, 'signal must be an AbortSignal')

const ingestOptionsSchema = z
  .object({
    signal: signalSchema.optional(),
    onProgress: z.custom<NonNullable<IngestOptions['onProgress']>>(
      (value) => typeof value === 'function',
      'onProgress must be a function'
    )
  })
  .partial()
  .strict()
  .optional()

const deleteSchema = z
  .object({
    namespace: name,
    documentIds: z.array(name)
  })
  .strict()

const searchSchema = z
  .object({
    scope: z.unknown(),
    vector: vectorSchema,
    spaceId: z.string().min(1),
    k: z.number().int().positive(),
    perDocument: z.number().int().positive().optional(),
    minScore: z.number().finite().optional(),
    signal: signalSchema.optional()
  })
  .strict()

const textSearchSchema = z
  .object({
    scope: z.unknown(),
    query: z.string().min(1),
    k: z.number().int().positive(),
    perDocument: z.number().int().positive().optional(),
    minScore: z.number().finite().optional(),
    signal: signalSchema.optional()
  })
  .strict()

function invalidInput(error: z.ZodError): QvacErrorRAG {
  return fromZodError(ERR_CODES.INVALID_INPUT, error)
}

// Always copies, so a caller reusing its buffer can't change a pending call.
export function toVector(value: ArrayLike<number>, label: string): Float32Array {
  const vector = Float32Array.from(value)
  if (vector.length === 0) {
    throw new QvacErrorRAG({ code: ERR_CODES.INVALID_INPUT, adds: `${label} is empty` })
  }
  for (let i = 0; i < vector.length; i++) {
    if (!Number.isFinite(vector[i])) {
      throw new QvacErrorRAG({
        code: ERR_CODES.INVALID_INPUT,
        adds: `${label} has a non-finite value at ${i}`
      })
    }
  }
  return vector
}

// Metadata is stored as JSON, so anything JSON can't encode is rejected before
// the first write rather than failing midway through the batch.
function toJsonMetadata(
  id: string,
  metadata: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  if (metadata === undefined) return undefined
  let json: Record<string, unknown>
  try {
    json = JSON.parse(JSON.stringify(metadata)) as Record<string, unknown>
  } catch (error) {
    throw new QvacErrorRAG({
      code: ERR_CODES.INVALID_INPUT,
      adds: `document '${id}' metadata is not JSON-serializable: ${error instanceof Error ? error.message : String(error)}`
    })
  }
  const problem = metadataProblem(json)
  if (problem) {
    throw new QvacErrorRAG({ code: ERR_CODES.INVALID_INPUT, adds: `document '${id}' ${problem}` })
  }
  return json
}

// Text documents' chunks are checked once chunked.
function checkParsedRows(namespace: string, parsed: ParsedDocument): void {
  const { id, metadata } = parsed.document
  const chunks = parsed.kind === 'text' ? [] : parsed.document.chunks
  const dimensions =
    parsed.kind === 'embedded' ? (parsed.document.chunks[0]?.embedding.length ?? 0) : 0
  checkRows(namespace, id, metadata, chunks, dimensions)
}

export function checkRows(
  namespace: string,
  documentId: string,
  metadata: Record<string, unknown> | undefined,
  chunks: ValidTextChunk[],
  dimensions: number
): void {
  const problem = rowSizeProblem(namespace, documentId, metadata, chunks, dimensions)
  if (problem) throw new QvacErrorRAG({ code: ERR_CODES.INVALID_INPUT, adds: problem })
}

export function parseIngest(params: unknown): {
  namespace: string
  documents: ParsedDocument[]
} {
  const parsed = ingestSchema.safeParse(params)
  if (!parsed.success) throw invalidInput(parsed.error)

  const seen = new Set<string>()
  const documents = parsed.data.documents.map((input, index) => {
    const document = parseDocument(input, `documents.${index}`)
    checkParsedRows(parsed.data.namespace, document)
    if (seen.has(document.document.id)) {
      throw new QvacErrorRAG({ code: ERR_CODES.DUPLICATE_DOCUMENT_ID, adds: document.document.id })
    }
    seen.add(document.document.id)
    return document
  })
  return { namespace: parsed.data.namespace, documents }
}

// The shape picks the kind: `text` is a text document, chunks that all carry
// an `embedding` are precomputed, and chunks with none are pre-chunked.
function parseDocument(input: unknown, path: string): ParsedDocument {
  const record = (typeof input === 'object' && input !== null ? input : {}) as {
    text?: unknown
    chunks?: unknown
    metadata?: unknown
  }
  if (hasProtoKey(record.metadata)) {
    throw new QvacErrorRAG({
      code: ERR_CODES.INVALID_INPUT,
      adds: `${path}.metadata has a '__proto__' key`
    })
  }
  if ('text' in record) {
    const doc = parseWith(textDocumentSchema, input, path)
    return {
      kind: 'text',
      document: { id: doc.id, metadata: toJsonMetadata(doc.id, doc.metadata), text: doc.text }
    }
  }

  const chunks = Array.isArray(record.chunks) ? (record.chunks as unknown[]) : []
  const embedded = chunks.filter((chunk) => hasKey(chunk, 'embedding')).length
  if (embedded > 0 && embedded < chunks.length) {
    throw new QvacErrorRAG({
      code: ERR_CODES.INVALID_INPUT,
      adds: `${path}.chunks: either every chunk has an embedding or none does`
    })
  }

  if (embedded === 0 && chunks.length > 0) {
    const doc = parseWith(chunkedDocumentSchema, input, path)
    const ids = chunkIds(
      doc.id,
      doc.chunks.map((chunk) => chunk.id)
    )
    return {
      kind: 'chunked',
      document: {
        id: doc.id,
        metadata: toJsonMetadata(doc.id, doc.metadata),
        chunks: doc.chunks.map((chunk, ordinal) => ({
          id: ids[ordinal],
          content: chunk.content,
          metadataJson: chunk.metadataJson
        }))
      }
    }
  }

  const doc = parseWith(documentSchema, input, path)
  const ids = chunkIds(
    doc.id,
    doc.chunks.map((chunk) => chunk.id)
  )
  return {
    kind: 'embedded',
    document: {
      id: doc.id,
      metadata: toJsonMetadata(doc.id, doc.metadata),
      spaceId: doc.spaceId,
      chunks: doc.chunks.map((chunk, ordinal) => {
        const spaceId = chunk.spaceId ?? doc.spaceId
        if (spaceId === undefined) {
          throw new QvacErrorRAG({
            code: ERR_CODES.INVALID_INPUT,
            adds: `${path}.chunks.${ordinal}: spaceId is required on the chunk or the document`
          })
        }
        return {
          id: ids[ordinal],
          content: chunk.content,
          metadataJson: chunk.metadataJson,
          embedding: toVector(chunk.embedding, `document '${doc.id}' chunk ${ordinal} embedding`),
          spaceId
        }
      })
    }
  }
}

function parseWith<T>(schema: z.ZodType<T>, input: unknown, path: string): T {
  const parsed = schema.safeParse(input)
  if (!parsed.success) throw fromZodError(ERR_CODES.INVALID_INPUT, parsed.error, path)
  return parsed.data
}

function hasKey(value: unknown, key: string): boolean {
  return typeof value === 'object' && value !== null && key in value
}

function chunkIds(documentId: string, ids: Array<string | undefined>): string[] {
  const unique = new Set<string>()
  return ids.map((given, ordinal) => {
    const id = given ?? `${documentId}:${ordinal}`
    if (unique.has(id)) {
      throw new QvacErrorRAG({
        code: ERR_CODES.INVALID_INPUT,
        adds: `document '${documentId}' has duplicate chunk id '${id}'`
      })
    }
    unique.add(id)
    return id
  })
}

export function parseIngestOptions(options: unknown): IngestOptions {
  const parsed = ingestOptionsSchema.safeParse(options)
  if (!parsed.success) throw invalidInput(parsed.error)
  return { signal: parsed.data?.signal, onProgress: parsed.data?.onProgress }
}

export function parseDelete(params: unknown): DeleteDocumentsParams {
  const parsed = deleteSchema.safeParse(params)
  if (!parsed.success) throw invalidInput(parsed.error)
  return {
    namespace: parsed.data.namespace,
    documentIds: Array.from(new Set(parsed.data.documentIds))
  }
}

export type ValidSearch = {
  scope: unknown
  k: number
  perDocument?: number
  minScore?: number
  signal?: AbortSignal
} & ({ vector: Float32Array; spaceId: string; query?: undefined } | { query: string })

export function parseSearch(params: unknown): ValidSearch {
  if (hasKey(params, 'query')) {
    const parsed = textSearchSchema.safeParse(params)
    if (!parsed.success) throw invalidInput(parsed.error)
    const { scope, query, k, perDocument, minScore, signal } = parsed.data
    return { scope, query, k, perDocument, minScore, signal }
  }
  const parsed = searchSchema.safeParse(params)
  if (!parsed.success) throw invalidInput(parsed.error)
  return {
    scope: parsed.data.scope,
    vector: toVector(parsed.data.vector, 'vector'),
    spaceId: parsed.data.spaceId,
    k: parsed.data.k,
    perDocument: parsed.data.perDocument,
    minScore: parsed.data.minScore,
    signal: parsed.data.signal
  }
}

const MAX_PAGE = 1024

const readFields = {
  documentId: name,
  generation: z.number().int().positive().optional(),
  fromOrdinal: z.number().int().nonnegative().optional(),
  limit: z.number().int().positive().max(MAX_PAGE).optional()
}
const readSchema = z.object({ namespace: name, ...readFields }).strict()
const scopedReadSchema = z.object(readFields).strict()

const listFields = {
  after: name.optional(),
  limit: z.number().int().positive().max(MAX_PAGE).optional()
}
const listSchema = z.object({ namespace: name, ...listFields }).strict()
const scopedListSchema = z.object(listFields).strict().optional()

export interface ValidRead {
  documentId: string
  generation?: number
  fromOrdinal: number
  limit: number
}

export interface ValidList {
  after?: string
  limit: number
}

export function parseReadDocument(params: unknown): ValidRead & { namespace: string } {
  const parsed = readSchema.safeParse(params)
  if (!parsed.success) throw invalidInput(parsed.error)
  return { namespace: parsed.data.namespace, ...toValidRead(parsed.data) }
}

export function parseScopedReadDocument(params: unknown): ValidRead {
  const parsed = scopedReadSchema.safeParse(params)
  if (!parsed.success) throw invalidInput(parsed.error)
  return toValidRead(parsed.data)
}

function toValidRead(data: {
  documentId: string
  generation?: number
  fromOrdinal?: number
  limit?: number
}): ValidRead {
  return {
    documentId: data.documentId,
    generation: data.generation,
    fromOrdinal: data.fromOrdinal ?? 0,
    limit: data.limit ?? 64
  }
}

export function parseListDocuments(params: unknown): ValidList & { namespace: string } {
  const parsed = listSchema.safeParse(params)
  if (!parsed.success) throw invalidInput(parsed.error)
  const { namespace, after, limit } = parsed.data
  return { namespace, after, limit: limit ?? 100 }
}

export function parseScopedListDocuments(params: unknown): ValidList {
  const parsed = scopedListSchema.safeParse(params)
  if (!parsed.success) throw invalidInput(parsed.error)
  return { after: parsed.data?.after, limit: parsed.data?.limit ?? 100 }
}

const exportSchema = z
  .object({
    namespace: name,
    documentIds: z.array(name).optional()
  })
  .strict()

const exportOptionsSchema = z.object({ signal: signalSchema.optional() }).strict().optional()

const importSchema = z
  .object({
    namespace: name,
    source: z.custom<AsyncIterable<Uint8Array>>(
      (value) =>
        typeof (value as { [Symbol.asyncIterator]?: unknown } | null)?.[Symbol.asyncIterator] ===
        'function',
      'source must be an AsyncIterable of Uint8Array'
    ),
    index: z.unknown().optional()
  })
  .strict()

const importOptionsSchema = z
  .object({
    signal: signalSchema.optional(),
    onProgress: z.custom<NonNullable<ImportOptions['onProgress']>>(
      (value) => typeof value === 'function',
      'onProgress must be a function'
    )
  })
  .partial()
  .strict()
  .optional()

const dropSchema = z.object({ name }).strict()

export function parseExport(
  params: unknown,
  options: unknown
): { namespace: string; documentIds?: string[]; signal?: AbortSignal } {
  const parsed = exportSchema.safeParse(params)
  if (!parsed.success) throw invalidInput(parsed.error)
  const parsedOptions = exportOptionsSchema.safeParse(options)
  if (!parsedOptions.success) throw invalidInput(parsedOptions.error)
  const { namespace, documentIds } = parsed.data
  return {
    namespace,
    documentIds: documentIds && Array.from(new Set(documentIds)),
    signal: parsedOptions.data?.signal
  }
}

export function parseImport(
  params: unknown,
  options: unknown
): {
  namespace: string
  source: AsyncIterable<Uint8Array>
  index: unknown
  options: ImportOptions
} {
  const parsed = importSchema.safeParse(params)
  if (!parsed.success) throw invalidInput(parsed.error)
  const parsedOptions = importOptionsSchema.safeParse(options)
  if (!parsedOptions.success) throw invalidInput(parsedOptions.error)
  return {
    namespace: parsed.data.namespace,
    source: parsed.data.source,
    index: parsed.data.index,
    options: { signal: parsedOptions.data?.signal, onProgress: parsedOptions.data?.onProgress }
  }
}

const indexStatusSchema = z.object({ namespace: name }).strict()

export function parseIndexStatus(params: unknown): string {
  const parsed = indexStatusSchema.safeParse(params)
  if (!parsed.success) throw invalidInput(parsed.error)
  return parsed.data.namespace
}

const compactSchema = z.object({ storage: z.boolean().optional() }).strict().optional()

export function parseCompact(params: unknown): boolean {
  const parsed = compactSchema.safeParse(params)
  if (!parsed.success) throw invalidInput(parsed.error)
  return parsed.data?.storage === true
}

export function parseDropNamespace(params: unknown): string {
  const parsed = dropSchema.safeParse(params)
  if (!parsed.success) throw invalidInput(parsed.error)
  return parsed.data.name
}

export function parseNamespaceName(value: unknown): string {
  const parsed = name.safeParse(value)
  if (!parsed.success) throw invalidInput(parsed.error)
  return parsed.data
}

export function parseVectorEncoding(value: unknown): VectorEncoding | undefined {
  const parsed = z.enum(['f32', 'f16']).optional().safeParse(value)
  if (!parsed.success) throw fromZodError(ERR_CODES.INVALID_INPUT, parsed.error, 'vectorEncoding')
  return parsed.data
}
