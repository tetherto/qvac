import { Readable, Writable } from 'bare-stream'
import Buffer from 'bare-buffer'
import { getEngineLogger } from '@/logging/index'
import { browser, type FileHandle, type WebStreamReader } from './globals'
import {
  INLINE_LIMIT,
  FsError,
  Stats,
  changeMark,
  hasMountedFile,
  changedSince,
  syncChangedSince,
  markRemoved,
  removedSince,
  children,
  concatBytes,
  decode,
  encodingOf,
  entries,
  listDirectory,
  hasOpenWrite,
  lookup,
  makeDirectory,
  markChanged,
  mountedFiles,
  normalize,
  opfsDirectory,
  opfsFile,
  opfsRemove,
  opfsWrite,
  parentOf,
  persist,
  persistInBackground,
  readableFile,
  readEntry,
  removeTree,
  requireParentDirectory,
  segments,
  setFile,
  settleOpenWrites,
  settlePersistence,
  throwFailedPersist,
  toBytes,
  trackOpenWrite
} from './fs-state'

export { hydrate, mountFile } from './fs-state'

const logger = getEngineLogger()

function getStreamReader(stream: unknown): WebStreamReader {
  if (
    !stream ||
    typeof stream !== 'object' ||
    !('getReader' in stream) ||
    typeof stream.getReader !== 'function'
  ) {
    throw new TypeError('Mounted browser files must provide a readable stream')
  }
  return (stream.getReader as () => WebStreamReader)()
}

export function existsSync(path: string | URL): boolean {
  return entries.has(normalize(path))
}

export function statSync(path: string | URL): Stats {
  return new Stats(lookup(normalize(path), 'stat'))
}

export function accessSync(path: string | URL): void {
  lookup(normalize(path), 'access')
}

export function mkdirSync(path: string | URL, options?: { recursive?: boolean }): void {
  const created = makeDirectory(normalize(path), !!options?.recursive)
  for (const dir of created) markChanged(dir, true)
  const last = created[created.length - 1]
  if (last) persistInBackground(last, () => opfsDirectory(last, true).then(() => {}))
}

export function readdirSync(path: string | URL, options?: unknown): string[] | unknown[] {
  return listDirectory(normalize(path), options)
}

export function readFileSync(path: string | URL, options?: unknown): Buffer | string {
  const target = normalize(path)
  const entry = lookup(target, 'open')
  if (entry.kind !== 'file') throw new FsError('EISDIR', 'read', target)
  if (!entry.data) {
    throw new Error(
      `readFileSync of a file over ${INLINE_LIMIT} bytes is not supported in the browser: ${target}`
    )
  }
  return decode(entry.data, encodingOf(options))
}

export function writeFileSync(path: string | URL, data: unknown, options?: unknown): void {
  const target = normalize(path)
  const bytes = toBytes(data, encodingOf(options))
  mountedFiles.delete(target)
  setFile(target, bytes)
  markChanged(target, true)
  persistInBackground(target, () => opfsWrite(target, bytes.slice()))
}

export function unlinkSync(path: string | URL): void {
  const target = normalize(path)
  const entry = lookup(target, 'unlink')
  if (entry.kind === 'directory') throw new FsError('EISDIR', 'unlink', target)
  entries.delete(target)
  markChanged(target, true)
  markRemoved(target)
  if (mountedFiles.delete(target)) return
  // Already gone, by another worker's removal for instance, is removed.
  persistInBackground(target, () =>
    opfsRemove(target, false).catch((error: unknown) => {
      if (!(error instanceof Error) || error.name !== 'NotFoundError') throw error
    })
  )
}

// Entries this worker changes while the refresh reads OPFS keep the change.
async function refreshDirectory(path: string): Promise<void> {
  const mark = changeMark()
  await settlePersistence()
  // The directory and each folder above it.
  const lineage: string[] = []
  let ancestor = ''
  for (const part of segments(path)) {
    ancestor += `/${part}`
    lineage.push(ancestor)
  }
  // The directory, or a folder above it, removed meanwhile: what the refresh
  // read in it is gone.
  const removed = () =>
    lineage.some((dir) => removedSince(dir, mark) || (changedSince(dir, mark) && !entries.has(dir)))
  const keep = (child: string) =>
    hasMountedFile(child) || hasOpenWrite(child) || changedSince(child, mark) || removed()
  let directory
  try {
    directory = await opfsDirectory(path, false)
  } catch (error) {
    if (!(error instanceof Error) || error.name !== 'NotFoundError') throw error
    if (!keep(path)) {
      removeTree(path)
      return
    }
    for (const name of children(path)) {
      const child = path === '/' ? `/${name}` : `${path}/${name}`
      if (!keep(child)) removeTree(child)
    }
    return
  }
  if (removed()) return
  for (const dir of lineage) {
    if (!entries.has(dir)) entries.set(dir, { kind: 'directory', mtimeMs: Date.now() })
  }
  const seen = new Set<string>()
  for await (const [name, handle] of directory) {
    const child = path === '/' ? `/${name}` : `${path}/${name}`
    seen.add(child)
    if (mountedFiles.has(child) || hasOpenWrite(child)) continue
    try {
      if (handle.kind === 'directory') {
        if (!keep(child)) entries.set(child, { kind: 'directory', mtimeMs: Date.now() })
      } else if (!keep(child)) {
        const entry = await readEntry(await handle.getFile(), entries.get(child))
        if (!keep(child)) entries.set(child, entry)
      }
    } catch (error) {
      logger.warn(`Skipping unreadable OPFS entry ${child}: ${String(error)}`)
    }
  }
  for (const name of children(path)) {
    const child = path === '/' ? `/${name}` : `${path}/${name}`
    if (!seen.has(child) && !keep(child)) removeTree(child)
  }
}

async function stat(path: string | URL): Promise<Stats> {
  const target = normalize(path)
  await refreshDirectory(parentOf(target))
  throwFailedPersist(target)
  return statSync(target)
}

async function access(path: string | URL): Promise<void> {
  const target = normalize(path)
  await refreshDirectory(parentOf(target))
  throwFailedPersist(target)
  accessSync(target)
}

async function mkdir(path: string | URL, options?: { recursive?: boolean }): Promise<void> {
  const target = normalize(path)
  await refreshDirectory(parentOf(target))
  const created = makeDirectory(target, !!options?.recursive)
  for (const dir of created) markChanged(dir)
  const last = created[created.length - 1]
  if (!last) return
  try {
    await persist(() => opfsDirectory(last, true).then(() => {}))
  } catch (error) {
    for (const entry of created.reverse()) entries.delete(entry)
    throw error
  }
}

async function readdir(path: string | URL, options?: unknown): Promise<string[] | unknown[]> {
  const target = normalize(path)
  await refreshDirectory(target)
  return listDirectory(target, options)
}

async function readFile(path: string | URL, options?: unknown): Promise<Buffer | string> {
  const target = normalize(path)
  await settleOpenWrites(target)
  await refreshDirectory(parentOf(target))
  throwFailedPersist(target)
  const entry = lookup(target, 'open')
  if (entry.kind !== 'file') throw new FsError('EISDIR', 'read', target)
  if (entry.data) return decode(entry.data, encodingOf(options))
  const file = await readableFile(target)
  return decode(new Uint8Array(await file.arrayBuffer()), encodingOf(options))
}

async function writeFile(path: string | URL, data: unknown, options?: unknown): Promise<void> {
  const target = normalize(path)
  const bytes = toBytes(data, encodingOf(options))
  await settleOpenWrites(target)
  await refreshDirectory(parentOf(target))
  requireParentDirectory(target, 'open')
  const mark = changeMark()
  await persist(() => opfsWrite(target, bytes.slice()))
  // A synchronous change made meanwhile reaches OPFS after this write, so it wins.
  if (syncChangedSince(target, mark)) return
  mountedFiles.delete(target)
  setFile(target, bytes)
  markChanged(target)
}

async function unlink(path: string | URL): Promise<void> {
  const target = normalize(path)
  await settleOpenWrites(target)
  await refreshDirectory(parentOf(target))
  const entry = lookup(target, 'unlink')
  if (entry.kind === 'directory') throw new FsError('EISDIR', 'unlink', target)
  const mark = changeMark()
  if (!mountedFiles.has(target)) await persist(() => opfsRemove(target, false))
  // A synchronous change made meanwhile reaches OPFS after this removal, so it wins.
  if (syncChangedSince(target, mark)) return
  entries.delete(target)
  markChanged(target)
  markRemoved(target)
  mountedFiles.delete(target)
}

async function rm(
  path: string | URL,
  options?: { recursive?: boolean; force?: boolean }
): Promise<void> {
  const target = normalize(path)
  await settleOpenWrites(target)
  await refreshDirectory(parentOf(target))
  const entry = entries.get(target)
  if (!entry) {
    if (options?.force) return
    throw new FsError('ENOENT', 'rm', target)
  }
  if (entry.kind === 'directory' && !options?.recursive) {
    await refreshDirectory(target)
    if (children(target).length > 0) throw new FsError('ENOTEMPTY', 'rm', target)
  }
  try {
    await persist(() => opfsRemove(target, true))
  } catch (error) {
    if (!(error instanceof Error) || error.name !== 'NotFoundError' || !hasMountedFile(target)) {
      throw error
    }
  }
  removeTree(target)
  markChanged(target)
  markRemoved(target)
  for (const mounted of [...mountedFiles.keys()]) {
    if (mounted === target || mounted.startsWith(`${target}/`)) mountedFiles.delete(mounted)
  }
}

async function rmdir(path: string | URL): Promise<void> {
  const target = normalize(path)
  await settleOpenWrites(target)
  await refreshDirectory(parentOf(target))
  const entry = lookup(target, 'rmdir')
  if (entry.kind !== 'directory') throw new FsError('ENOTDIR', 'rmdir', target)
  await refreshDirectory(target)
  if (children(target).length > 0) throw new FsError('ENOTEMPTY', 'rmdir', target)
  await persist(() => opfsRemove(target, false))
  entries.delete(target)
  markChanged(target)
  markRemoved(target)
}

async function rename(from: string | URL, to: string | URL): Promise<void> {
  const source = normalize(from)
  const target = normalize(to)
  await Promise.all([settleOpenWrites(source), settleOpenWrites(target)])
  await refreshDirectory(parentOf(source))
  if (parentOf(target) !== parentOf(source)) await refreshDirectory(parentOf(target))
  const entry = lookup(source, 'rename')
  if (source === target) return
  if (entry.kind !== 'file') throw new Error('Renaming directories is not supported in the browser')
  if (mountedFiles.has(source)) throw new Error('Renaming a mounted browser file is not supported')
  requireParentDirectory(target, 'rename')
  const renameMark = changeMark()
  await persist(async () => {
    const handle = await opfsFile(source)
    if (handle.move) {
      const name = segments(target).at(-1)!
      await handle.move(await opfsDirectory(parentOf(target), false), name)
      return
    }
    // Without move(), the file is copied, which needs its size again in storage.
    const file = await handle.getFile()
    const writable = await (await opfsFile(target, true)).createWritable()
    await file.stream().pipeTo(writable)
    await opfsRemove(source, false)
  })
  // A synchronous change of either path made meanwhile reaches OPFS after the move.
  if (!syncChangedSince(source, renameMark)) entries.delete(source)
  if (!syncChangedSince(target, renameMark)) {
    mountedFiles.delete(target)
    entries.set(target, { ...entry, mtimeMs: Date.now() })
  }
  markChanged(source)
  markRemoved(source)
  markChanged(target)
}

async function copyFile(from: string | URL, to: string | URL): Promise<void> {
  const source = normalize(from)
  const target = normalize(to)
  await Promise.all([settleOpenWrites(source), settleOpenWrites(target)])
  await refreshDirectory(parentOf(source))
  if (parentOf(target) !== parentOf(source)) await refreshDirectory(parentOf(target))
  const entry = lookup(source, 'copyfile')
  if (entry.kind !== 'file') throw new FsError('EISDIR', 'copyfile', source)
  requireParentDirectory(target, 'copyfile')
  // A synchronous change of the target made meanwhile reaches OPFS after the copy.
  const copyMark = changeMark()
  await persist(async () => {
    const writable = await (await opfsFile(target, true)).createWritable()
    const mounted = mountedFiles.get(source)
    if (!mounted) {
      await (await (await opfsFile(source)).getFile()).stream().pipeTo(writable)
      return
    }
    try {
      for await (const chunk of readChunks(getStreamReader(mounted.stream()))) {
        await writable.write(chunk)
      }
      await writable.close()
    } catch (error) {
      await writable.abort?.(error).catch(() => {})
      throw error
    }
  })
  if (syncChangedSince(target, copyMark)) return
  mountedFiles.delete(target)
  entries.set(target, { ...entry, mtimeMs: Date.now() })
  markChanged(target)
}

async function mkdtemp(prefix: string): Promise<string> {
  const path = `${normalize(prefix)}${browser.crypto.randomUUID().slice(0, 6)}`
  await mkdir(path)
  return path
}

const descriptors = new Map<number, Awaited<ReturnType<typeof readableFile>>>()
let nextDescriptor = 3

async function open(path: string | URL): Promise<number> {
  const target = normalize(path)
  await refreshDirectory(parentOf(target))
  lookup(target, 'open')
  const file = await readableFile(target)
  const fd = nextDescriptor++
  descriptors.set(fd, file)
  return fd
}

async function read(
  fd: number,
  buffer: Uint8Array,
  offset: number,
  length: number,
  position: number
): Promise<number> {
  const file = descriptors.get(fd)
  if (!file) throw new FsError('EBADF', 'read', String(fd))
  const bytes = new Uint8Array(await file.slice(position, position + length).arrayBuffer())
  buffer.set(bytes, offset)
  return bytes.byteLength
}

async function close(fd: number): Promise<void> {
  descriptors.delete(fd)
}

export const promises = {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
  writeFile
}

export function createWriteStream(path: string | URL, options?: { flags?: string }): Writable {
  const target = normalize(path)
  const append = options?.flags === 'a'
  let position = 0
  let writer: Awaited<ReturnType<FileHandle['createWritable']>> | null = null
  let closing: Promise<void> | null = null
  let complete!: () => void
  const completed = new Promise<void>((resolve) => {
    complete = resolve
  })
  const refreshed = settleOpenWrites(target).then(() => refreshDirectory(parentOf(target)))
  const opened = refreshed.then(async () => {
    requireParentDirectory(target, 'open')
    const file = await opfsFile(target, true)
    let inline: Uint8Array | null = new Uint8Array(0)
    if (append) {
      const existing = await file.getFile()
      position = existing.size
      inline = position <= INLINE_LIMIT ? new Uint8Array(await existing.arrayBuffer()) : null
    }
    writer = await file.createWritable({ keepExistingData: append })
    if (append) await writer.seek(position)
    mountedFiles.delete(target)
    entries.set(target, { kind: 'file', size: position, mtimeMs: Date.now(), data: inline })
    return inline
  })
  trackOpenWrite(
    target,
    opened.then(
      () => completed,
      () => {}
    )
  )

  const release = async () => {
    if (closing) return closing
    closing = (async () => {
      try {
        if (writer) await writer.close()
      } catch (error) {
        // A commit that fails, a full quota for instance, releases the file if still held.
        await writer?.abort?.().catch(() => {})
        throw error
      } finally {
        writer = null
        markChanged(target)
        complete()
      }
    })()
    return closing
  }

  let inline: Uint8Array | null = null

  function whenOpen(step: () => Promise<void>, callback: (error?: Error | null) => void): void {
    opened.then(
      (initialInline) => {
        inline ??= initialInline
        step().then(() => callback(null), callback)
      },
      (error: Error) => callback(error)
    )
  }

  return new Writable({
    write(chunk: Uint8Array, _encoding: string, callback: (error?: Error | null) => void) {
      whenOpen(async () => {
        const bytes = toBytes(chunk)
        if (!writer) throw new Error(`${target} is closed`)
        await writer.write(bytes)
        position += bytes.byteLength
        inline = inline && position <= INLINE_LIMIT ? concatBytes(inline, bytes) : null
        entries.set(target, { kind: 'file', size: position, mtimeMs: Date.now(), data: inline })
      }, callback)
    },
    final(callback: (error?: Error | null) => void) {
      whenOpen(release, callback)
    },
    destroy(error: Error | null, callback: (error?: Error | null) => void) {
      opened
        .then(release, () => complete())
        .then(
          () => callback(error),
          (closeError: Error) => callback(error ?? closeError)
        )
    }
  } as never)
}

export function createReadStream(
  path: string | URL,
  options?: { start?: number; end?: number }
): Readable {
  const target = normalize(path)
  async function* chunks(): AsyncGenerator<Buffer> {
    await refreshDirectory(parentOf(target))
    lookup(target, 'open')
    const file = await readableFile(target)
    const start = options?.start ?? 0
    const end = options?.end === undefined ? file.size : options.end + 1
    yield* readChunks(getStreamReader(file.slice(start, end).stream()))
  }
  return Readable.from(chunks())
}

export async function* readChunks(reader: WebStreamReader): AsyncGenerator<Buffer> {
  try {
    for (;;) {
      const result = await reader.read()
      if (result.done) return
      yield Buffer.from(result.value.buffer, result.value.byteOffset, result.value.byteLength)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export default {
  accessSync,
  close,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  open,
  promises,
  read,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync
}
