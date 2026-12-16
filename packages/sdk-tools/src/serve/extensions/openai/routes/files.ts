import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { FastifyReply } from 'fastify'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { HttpError } from '@/serve/lib/http-error'
import { multipartToBody } from '@/serve/lib/multipart'
import { filesUploadBody, fileIdParams } from '@/serve/extensions/openai/schemas/files'
import type { FileEntry } from '@/serve/core/stores/ephemeral-files'

// Uploads keep the content type the client sent, so an HTML or SVG upload
// would otherwise run its scripts as this server's own origin and pass the
// origin guard's same-origin rule. The sandbox gives the document an opaque
// origin instead; images and media still display.
function untrustedContent(reply: FastifyReply, contentType: string): FastifyReply {
  return reply
    .type(contentType)
    .header('Content-Security-Policy', 'sandbox')
    .header('X-Content-Type-Options', 'nosniff')
}

function toOpenAIFile(id: string, record: FileEntry): Record<string, unknown> {
  return {
    object: 'file',
    id,
    bytes: record.bytes,
    created_at: Math.floor(record.createdAtMs / 1000),
    filename: record.fileName,
    purpose: record.purpose,
    status: 'uploaded'
  }
}

const descriptions = {
  upload: `
Upload bytes into an **ephemeral in-memory store**. The returned file id can
be used immediately with \`POST /v1/vector_stores/{id}/files\` to attach the
content into a RAG workspace, at which point the file is removed from the
store. Files not attached within the configured TTL are evicted automatically.

**Not durable**: contents do not survive process restarts. There is no quota
beyond the request's body limit.

**\`purpose\`** is recorded verbatim from the multipart field; defaults to
\`"assistants"\` if omitted.
`.trim(),
  list: `
List current files: ephemeral uploads and generated outputs, plus fine-tuning
results (\`purpose: "fine-tune-results"\`). Files removed by a vector-store
attach, by TTL eviction or by \`DELETE\` do not appear.
`.trim(),
  getById: `
Fetch metadata for a single file. 404 \`file_not_found\` if the file has been
attached, evicted or deleted, or never existed.
`.trim(),
  getByIdContent: `
Stream the raw bytes of a file with the stored \`Content-Type\`. Backs the
download URLs of \`/v1/images/generations\` with \`response_format=url\`,
and the LoRA adapter (GGUF) a succeeded fine-tuning job lists in
\`result_files\`.

**\`Cache-Control\`** is set to \`private, max-age=<remaining-ttl-seconds>\`
when the file has a TTL, otherwise \`private, no-store\`. Downstream proxies
will not serve stale bytes after the store has evicted the entry.
`.trim(),
  delete: `
Delete a file. Deleting a fine-tuning result also deletes the adapter from
the server's disk.
`.trim()
}

// lunte-disable-next-line require-await
const plugin: FastifyPluginAsyncZod = async (app) => {
  app.post(
    '/v1/files',
    {
      schema: {
        body: filesUploadBody,
        tags: ['Files'],
        summary: 'Upload an ephemeral file',
        description: descriptions.upload,
        consumes: ['multipart/form-data']
      },
      preValidation: multipartToBody
    },
    // lunte-disable-next-line require-await
    async (req) => {
      const ctx = app.qvac
      const body = req.body
      const fileBuf = body.file as Buffer
      const fileMeta = req.multipartFiles?.find((f) => f.fieldname === 'file')
      if (!fileMeta) {
        throw new HttpError(400, 'missing_file', '"file" field is required.')
      }
      const purpose =
        typeof body.purpose === 'string' && body.purpose.length > 0 ? body.purpose : 'assistants'
      const id = ctx.files.put({
        data: fileBuf,
        fileName: fileMeta.filename.length > 0 ? fileMeta.filename : 'upload.bin',
        purpose,
        contentType: fileMeta.mimetype
      })
      ctx.logger.info(`  files upload id=${id} bytes=${fileBuf.length} purpose=${purpose}`)
      const rec = ctx.files.entry(id)
      if (rec === null) {
        throw new HttpError(500, 'internal_error', 'File was uploaded but could not be retrieved.')
      }
      return toOpenAIFile(id, rec)
    }
  )

  app.get(
    '/v1/files',
    {
      schema: { tags: ['Files'], summary: 'List files', description: descriptions.list }
    },
    // lunte-disable-next-line require-await
    async () => ({
      object: 'list' as const,
      data: app.qvac.files.list().map(({ id, entry }) => toOpenAIFile(id, entry)),
      has_more: false
    })
  )

  app.get(
    '/v1/files/:id',
    {
      schema: {
        params: fileIdParams,
        tags: ['Files'],
        summary: 'Get a file',
        description: descriptions.getById
      }
    },
    // lunte-disable-next-line require-await
    async (req) => {
      const id = decodeURIComponent(req.params.id)
      const record = app.qvac.files.entry(id)
      if (record === null) throw new HttpError(404, 'file_not_found', `File "${id}" not found.`)
      return toOpenAIFile(id, record)
    }
  )

  app.get(
    '/v1/files/:id/content',
    {
      schema: {
        params: fileIdParams,
        tags: ['Files'],
        summary: 'Get raw bytes of a file',
        description: descriptions.getByIdContent
      }
    },
    async (req, reply) => {
      const id = decodeURIComponent(req.params.id)
      const record = app.qvac.files.entry(id)
      if (record === null) throw new HttpError(404, 'file_not_found', `File "${id}" not found.`)
      if (record.kind === 'disk') {
        const size = await stat(record.path).then(
          (s) => (s.isFile() ? s.size : null),
          () => null
        )
        if (size === null) {
          app.qvac.files.remove(id)
          throw new HttpError(404, 'file_not_found', `File "${id}" not found.`)
        }
        return untrustedContent(reply, record.contentType)
          .header('Content-Length', size.toString())
          .header('Cache-Control', 'private, no-store')
          .send(createReadStream(record.path))
      }
      let cacheControl = 'private, no-store'
      if (record.expiresAtMs !== null) {
        const remainingSec = Math.max(0, Math.floor((record.expiresAtMs - Date.now()) / 1000))
        cacheControl = `private, max-age=${remainingSec}`
      }
      return untrustedContent(reply, record.contentType)
        .header('Content-Length', record.data.length.toString())
        .header('Cache-Control', cacheControl)
        .send(record.data)
    }
  )

  app.delete(
    '/v1/files/:id',
    {
      schema: {
        params: fileIdParams,
        tags: ['Files'],
        summary: 'Delete a file',
        description: descriptions.delete
      }
    },
    // lunte-disable-next-line require-await
    async (req) => {
      const id = decodeURIComponent(req.params.id)
      if (!app.qvac.files.remove(id)) {
        throw new HttpError(404, 'file_not_found', `File "${id}" not found.`)
      }
      app.qvac.logger.info(`  files delete id=${id}`)
      return { id, object: 'file' as const, deleted: true }
    }
  )
}

export default plugin
