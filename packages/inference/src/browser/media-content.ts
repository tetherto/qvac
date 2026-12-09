// Browser replacement for plugins/builtin/llamacpp-completion/ops/media-content.ts.
// The browser engine takes media as bytes and cannot open a path, so each
// media path, a mounted file or a file the SDK wrote under /.qvac, is read
// here. Completion checks that the path exists first, and in the browser that
// check sees only those files.
import { RequestValidationFailedError } from '@/errors/index'
import { normalize, readableFile } from './fs-state'

/** The largest media file read into the worker's memory: a bigger one is a wrong pick. */
export const MAX_MEDIA_BYTES = 512 * 1024 * 1024

interface MediaCarrier {
  type?: unknown
  content?: unknown
}

async function readBytes(path: string): Promise<Uint8Array> {
  const file = await readableFile(normalize(path))
  if (file.size > MAX_MEDIA_BYTES) {
    throw new RequestValidationFailedError(
      `Media file ${path} is ${file.size} bytes; the browser reads media up to ${MAX_MEDIA_BYTES} bytes`
    )
  }
  return new Uint8Array(await file.arrayBuffer())
}

// Files are read one at a time, and each file once however often it is
// referenced in the prompts that share `reads`, such as one batch.
export async function resolveMediaContent<T>(
  prompt: T,
  reads = new Map<string, Uint8Array>()
): Promise<T> {
  async function withBytes<M extends MediaCarrier>(item: M): Promise<M> {
    if (item.type !== 'media' || typeof item.content !== 'string') return item
    const path = normalize(item.content)
    let bytes = reads.get(path)
    if (!bytes) {
      bytes = await readBytes(path)
      reads.set(path, bytes)
    }
    return { ...item, content: bytes }
  }

  const resolved: MediaCarrier[] = []
  for (const message of prompt as MediaCarrier[]) {
    if (!Array.isArray(message.content)) {
      resolved.push(await withBytes(message))
      continue
    }
    const content: MediaCarrier[] = []
    for (const part of message.content as MediaCarrier[]) content.push(await withBytes(part))
    resolved.push({ ...message, content })
  }
  return resolved as T
}

/** A batch's prompts, one after another, reading each file once for the whole batch. */
export async function resolveBatchMediaContent<T extends { prompt: unknown }>(
  prompts: T[]
): Promise<T[]> {
  const reads = new Map<string, Uint8Array>()
  const resolved: T[] = []
  for (const prompt of prompts) {
    resolved.push({ ...prompt, prompt: await resolveMediaContent(prompt.prompt, reads) })
  }
  return resolved
}
