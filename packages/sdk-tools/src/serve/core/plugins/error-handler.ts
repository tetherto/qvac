import fp from 'fastify-plugin'
import type { FastifyError, FastifyPluginAsync } from 'fastify'
import { ContextOverflowError, RequestRejectedByPolicyError } from '@qvac/sdk'
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError
} from 'fastify-type-provider-zod'
import { HttpError, errorType } from '@/serve/lib/http-error'
import { isLifecycleBlockedError, runtimeSuspendedError } from '@/serve/core/lifecycle'
import { sendSSE, endSSE } from '@/serve/lib/sse'

export interface ErrorHandlerOptions {
  /**
   * Request field to error code, contributed by the mounted extensions. A key
   * may name the validation failure too — `field:<zod issue code>` wins over
   * the bare `field` when that is how the body failed.
   */
  fieldCodes?: Record<string, string>
}

// `model` is core's: every route resolves it through `requireModel`. Paging is
// core's too, so its codes don't depend on which extensions are mounted. Each
// extension contributes the fields of its own request bodies.
const CORE_FIELD_CODES: Record<string, string> = {
  model: 'missing_model',
  limit: 'invalid_limit',
  offset: 'invalid_offset',
  order: 'invalid_order'
}

// lunte-disable-next-line require-await
const plugin: FastifyPluginAsync<ErrorHandlerOptions> = async (app, opts) => {
  const fieldCodes = { ...CORE_FIELD_CODES, ...opts.fieldCodes }

  app.setErrorHandler((err: FastifyError, req, reply) => {
    // Disconnect cancellation can reject after the client has gone. There is
    // no response left to send, and this is not a server failure to log.
    if (reply.raw.destroyed || reply.raw.writableEnded) return

    const sseSentinel = req.routeOptions?.config?.sseSentinel ?? true
    const sdkHttpError = sdkErrorAsHttp(err)
    const httpError = sdkHttpError ?? (err instanceof HttpError ? err : undefined)
    const message = httpError?.message ?? err.message ?? 'An internal error occurred.'

    if (reply.raw.headersSent) {
      if (!sdkHttpError) {
        app.qvac.logger.error(formatServerError('streaming_error', req.method, req.url, err))
      }
      sendSSE(reply.raw, {
        error: {
          message: httpError?.message ?? 'An internal error occurred.',
          type: sdkHttpError ? errorType(sdkHttpError.status) : 'server_error',
          code: httpError?.code ?? 'internal_error'
        }
      })
      endSSE(reply.raw, { sentinel: sseSentinel })
      return
    }

    if (httpError) {
      reply.code(httpError.status).send({
        error: { message, type: errorType(httpError.status), code: httpError.code }
      })
      return
    }

    if (err instanceof RequestRejectedByPolicyError) {
      reply.code(429).send({
        error: { message, type: 'rate_limit_error', code: 'request_rejected_by_policy' }
      })
      return
    }

    if (hasZodFastifySchemaValidationErrors(err)) {
      const issue = err.validation[0] as
        { instancePath?: string; message?: string; keyword?: string } | undefined
      const head = headFromInstancePath(issue?.instancePath)
      const code = fieldCode(fieldCodes, head, issue?.keyword)
      const detail = issue?.message ?? 'Request body failed validation.'
      reply.code(400).send({
        error: {
          message: head ? `${head}: ${detail}` : detail,
          type: 'invalid_request_error',
          code
        }
      })
      return
    }

    if (
      err.code === 'FST_ERR_CTP_INVALID_JSON_BODY' ||
      err.code === 'FST_ERR_CTP_EMPTY_JSON_BODY'
    ) {
      reply.code(400).send({
        error: {
          message: 'Request body must be valid JSON.',
          type: 'invalid_request_error',
          code: 'invalid_json'
        }
      })
      return
    }

    if (isResponseSerializationError(err)) {
      app.qvac.logger.error(
        formatServerError('response_serialization_error', req.method, req.url, err)
      )
      reply.code(500).send({
        error: {
          message: 'Response serialization failed.',
          type: 'server_error',
          code: 'internal_error'
        }
      })
      return
    }

    if (Array.isArray(err.validation)) {
      reply.code(err.statusCode ?? 400).send({
        error: { message, type: 'invalid_request_error', code: 'invalid_request' }
      })
      return
    }

    if (err.statusCode === 413) {
      reply.code(413).send({
        error: { message, type: 'invalid_request_error', code: 'request_too_large' }
      })
      return
    }

    app.qvac.logger.error(formatServerError('unhandled', req.method, req.url, err))
    reply.code(500).send({
      error: {
        message: 'An internal error occurred.',
        type: 'server_error',
        code: 'internal_error'
      }
    })
  })

  app.setNotFoundHandler((req, reply) => {
    // Bare OPTIONS (no `--cors`, so @fastify/cors didn't claim it) must still
    // return 204 to match the legacy node:http server's behavior — browsers
    // and HTTP clients rely on it as a preflight no-op even when CORS is off.
    if (req.method === 'OPTIONS') {
      reply.code(204).send()
      return
    }
    reply.code(404).send({
      error: {
        message: `Unknown endpoint: ${req.method} ${req.url}`,
        type: 'invalid_request_error',
        code: 'not_found'
      }
    })
  })
}

// Reasoning effort errors from the SDK have no error code, so these prefixes
// identify them. Messages with this prefix tell the client what to fix and
// pass through unchanged.
const REASONING_EFFORT_REJECTED = 'generationParams.reasoning_effort'
// Messages with this prefix carry raw template output, so the client gets a
// short generic message instead.
const REASONING_EFFORT_RENDER_FAILED =
  'the chat template could not render the request with reasoning_effort:'
// The add-on refuses scores on a model that cannot give them, such as one
// loaded for speculative decoding. The message says why and passes through.
const TOP_LOGPROBS_REJECTED = 'generationParams.top_logprobs'
// The add-on refuses an image over the model's imageMaxMegapixels limit. The
// message gives the size and the limit, and passes through.
const IMAGE_TOO_LARGE = /^\[ImagePixelLimit\] Image \d+ x \d+ exceeds the /
// The add-on cannot read the image: its dimensions are unknown, or decoding
// the pixels failed. The message says which, and passes through.
const IMAGE_UNREADABLE = [
  '[ImagePixelLimit] Unsupported or corrupt image',
  '[MtmdLlm] Failed to load media'
]

// SDK errors a client can act on, rather than a server fault.
export function sdkErrorAsHttp(err: unknown): HttpError | undefined {
  if (err instanceof ContextOverflowError) {
    return new HttpError(
      400,
      'context_length_exceeded',
      'The request exceeds the context window of this model. Shorten the input, start a new conversation, or increase ctxSize.'
    )
  }
  if (isLifecycleBlockedError(err)) return runtimeSuspendedError()
  if (err instanceof Error && err.name === 'RPCError') {
    if (err.message.startsWith(REASONING_EFFORT_REJECTED)) {
      return new HttpError(400, 'invalid_reasoning_effort', err.message)
    }
    if (err.message.startsWith(REASONING_EFFORT_RENDER_FAILED)) {
      return new HttpError(
        400,
        'invalid_reasoning_effort',
        'The model template could not apply the requested reasoning_effort.'
      )
    }
    if (err.message.startsWith(TOP_LOGPROBS_REJECTED)) {
      return new HttpError(400, 'invalid_logprobs', err.message)
    }
    if (IMAGE_TOO_LARGE.test(err.message)) {
      return new HttpError(400, 'image_too_large', err.message.trim())
    }
    if (IMAGE_UNREADABLE.some((prefix) => err.message.startsWith(prefix))) {
      return new HttpError(400, 'invalid_image', err.message.trim())
    }
  }
  return undefined
}

function formatServerError(label: string, method: string, url: string, err: FastifyError): string {
  const stack = err.stack ?? `${err.name}: ${err.message}`
  return `${label} ${method} ${url}\n${stack}`
}

function fieldCode(
  fieldCodes: Record<string, string>,
  head: string,
  keyword: string | undefined
): string {
  if (keyword !== undefined) {
    const specific = fieldCodes[`${head}:${keyword}`]
    if (specific !== undefined) return specific
  }
  return fieldCodes[head] ?? 'invalid_request'
}

function headFromInstancePath(instancePath: string | undefined): string {
  if (!instancePath) return ''
  const trimmed = instancePath.replace(/^\/+/, '')
  const slash = trimmed.indexOf('/')
  return slash >= 0 ? trimmed.slice(0, slash) : trimmed
}

export default fp(plugin, { name: 'qvac-error-handler' })
