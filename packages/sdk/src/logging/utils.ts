import { LEVEL_PRIORITIES, LOG_LEVELS } from '@qvac/logging/constants'
import type { LogLevel } from '@qvac/logging'
import stringify from 'fast-safe-stringify'
import type { Request } from '@qvac/inference/surface'

export function isLevelEnabled(messageLevel: LogLevel, currentLevel: LogLevel) {
  // "off" suppresses every emission (console, streams, and transports alike),
  // even though its priority sits above the real levels.
  if (currentLevel === LOG_LEVELS.OFF || messageLevel === LOG_LEVELS.OFF) {
    return false
  }

  const messagePriority = LEVEL_PRIORITIES[messageLevel]
  const currentPriority = LEVEL_PRIORITIES[currentLevel]

  if (messagePriority === undefined || currentPriority === undefined) {
    return false
  }

  return messagePriority <= currentPriority
}

export function formatArg(arg: unknown) {
  // Primitives
  if (
    arg === null ||
    arg === undefined ||
    typeof arg === 'string' ||
    typeof arg === 'number' ||
    typeof arg === 'boolean' ||
    typeof arg === 'symbol'
  ) {
    return String(arg)
  }

  // Functions - avoid printing source code
  if (typeof arg === 'function') {
    return '[function]'
  }

  // Errors - preserve message and stack
  if (arg instanceof Error) {
    return `${arg.name || 'Error'}: ${arg.message}${arg.stack ? `\n${arg.stack}` : ''}`
  }

  // All other objects with a custom replacer
  try {
    const replacer = (_key: string, value: unknown): unknown => {
      if (value instanceof Set) return Array.from(value) as unknown[]
      if (value instanceof Map) return Object.fromEntries(value) as Record<string, unknown>
      if (value instanceof RegExp) return String(value)
      if (typeof value === 'bigint') return value.toString()
      return value
    }

    return stringify(arg, replacer)
  } catch {
    return '[object]'
  }
}

export function summarizeRequest(request: Request): Record<string, unknown> {
  const summary: Record<string, unknown> = { type: request.type }
  if ('modelId' in request) summary['modelId'] = request['modelId']

  if (request.type === 'setHuggingFaceToken') {
    summary['token'] = typeof request.token === 'string' ? '[redacted]' : null
    return summary
  }

  // It repeats requests that can hold the token and private URLs.
  if (request.type === 'restore') {
    summary['models'] = request.models.map(({ modelId }) => modelId)
    summary['sessions'] = request.sessions.length
    summary['servers'] = request.servers.length
    return summary
  }

  // Only summarize requests with large payloads
  if (request.type === 'transcribe') {
    const chunk = request['audioChunk']
    summary['audioChunk'] = `[${chunk.type}: ${chunk.value.length} bytes]`
    return summary
  }

  if (request.type === 'ocrStream') {
    const img = request['image']
    summary['image'] = `[${img.type}: ${img.value.length} bytes]`
    return summary
  }

  if (request.type === 'estimateObjectPose') {
    summary['category'] = request.category
    if (request.image !== undefined) summary['image'] = `[${request.image.length} base64 chars]`
    if (request.rgb !== undefined) summary['rgb'] = `[${request.rgb.length} base64 chars]`
    summary['points'] = `[${request.points.length} base64 chars]`
    summary['pixels'] = `[${request.pixels.length} base64 chars]`
    return summary
  }

  if (request.type === 'estimateDisparity') {
    summary['left'] = `[${request.left.length} base64 chars]`
    summary['right'] = `[${request.right.length} base64 chars]`
    if (request.width !== undefined) summary['width'] = request.width
    if (request.height !== undefined) summary['height'] = request.height
    return summary
  }

  if (request.type === 'segmentImage') {
    summary['image'] = `[${request.image.length} base64 chars]`
    if (request.width !== undefined) summary['width'] = request.width
    if (request.height !== undefined) summary['height'] = request.height
    return summary
  }

  if (request.type === 'embed' || request.type === 'embedBatch') {
    if (request.input !== undefined) {
      summary['input'] = '[1 embedding input]'
      return summary
    }
    if (request.inputs !== undefined) {
      summary['inputs'] = `[${request.inputs.length} embedding inputs]`
      return summary
    }
    const text = request['text']
    if (Array.isArray(text)) {
      const totalLen = text.reduce((sum, t) => sum + t.length, 0)
      summary['text'] = `[${text.length} items, ${totalLen} chars]`
    } else if (text !== undefined && text.length > 200) {
      summary['text'] = `[${text.length} chars]`
    } else {
      summary['text'] = text
    }
    return summary
  }

  if (request.type === 'decide' && request.files !== undefined) {
    const chars = request.files.reduce((sum, file) => sum + file.length, 0)
    return { ...request, files: `[${request.files.length} files, ${chars} chars]` }
  }

  // All other requests - return full request (no large payloads)
  return request
}
