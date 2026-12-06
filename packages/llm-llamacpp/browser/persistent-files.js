'use strict'

const { ensureParentDirectory } = require('./cache-files.js')
const { MOUNTED_FILES_KEY } = require('./model-files.js')

const COPY_CHUNK_BYTES = 1024 * 1024
const pathWrites = new Map()
// Per engine module: what each OPFS path last received, so a copy whose MEMFS
// source and OPFS destination are both unchanged is skipped.
const persistedCopies = new WeakMap()

function isFatalWasmError(error) {
  return error instanceof WebAssembly.RuntimeError || error?.name === 'RuntimeError'
}

function hasOpfs() {
  return typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function'
}

function pathParts(path) {
  if (typeof path !== 'string' || path.length === 0 || path.includes('\0')) {
    throw new TypeError(`Invalid OPFS path: ${path}`)
  }
  const parts = path.split('/').filter(Boolean)
  if (parts.length === 0 || parts.some((part) => part === '.' || part === '..')) {
    throw new TypeError(`Invalid OPFS path: ${path}`)
  }
  return parts
}

function canonicalMemfsPath(path) {
  const canonical = pathParts(path).join('/')
  return path.startsWith('/') ? `/${canonical}` : canonical
}

function serializePath(path, task) {
  const lockKey = pathParts(path).join('/')
  if (typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function') {
    return navigator.locks.request(`qvac-opfs:${lockKey}`, task)
  }
  const previous = pathWrites.get(lockKey) ?? Promise.resolve()
  const result = previous.catch(() => {}).then(task)
  const settled = result
    .catch(() => {})
    .finally(() => {
      if (pathWrites.get(lockKey) === settled) pathWrites.delete(lockKey)
    })
  pathWrites.set(lockKey, settled)
  return result
}

async function parentDirectory(path, create) {
  const parts = pathParts(path)
  const name = parts.pop()
  let directory = await navigator.storage.getDirectory()
  for (const part of parts) {
    directory = await directory.getDirectoryHandle(part, { create })
  }
  return { directory, name }
}

// Whether OPFS can hold a file at path: no directory is there and no folder on
// the way is a file.
async function opfsCanHoldFile(path) {
  if (!hasOpfs()) return true
  const parts = pathParts(path)
  const name = parts.pop()
  let directory = await navigator.storage.getDirectory()
  try {
    for (const part of parts) directory = await directory.getDirectoryHandle(part)
  } catch (error) {
    if (error?.name === 'NotFoundError') return true
    if (error?.name === 'TypeMismatchError') return false
    throw error
  }
  try {
    await directory.getDirectoryHandle(name)
    return false
  } catch (error) {
    if (error?.name === 'NotFoundError' || error?.name === 'TypeMismatchError') return true
    throw error
  }
}

async function opfsFile(path) {
  pathParts(path)
  const mounted = globalThis[MOUNTED_FILES_KEY]?.get(path)
  if (mounted) return mounted
  if (!hasOpfs()) return null
  try {
    const { directory, name } = await parentDirectory(path, false)
    return await (await directory.getFileHandle(name)).getFile()
  } catch (error) {
    if (error?.name === 'NotFoundError' || error?.name === 'TypeMismatchError') return null
    throw error
  }
}

async function hydrateSource(module, path, source) {
  ensureParentDirectory(module, path)
  const stream = source.stream().getReader()
  let target = null
  let failure = null
  let position = 0
  try {
    target = module.FS.open(path, 'w')
    while (true) {
      const { done, value } = await stream.read()
      if (done) break
      module.FS.write(target, value, 0, value.byteLength, position)
      position += value.byteLength
    }
  } catch (error) {
    failure = error
    if (target) {
      try {
        module.FS.unlink(path)
      } catch (cleanup) {
        // A dead engine outranks the failure that started the cleanup.
        if (isFatalWasmError(cleanup)) failure = cleanup
      }
    }
    try {
      await stream.cancel(error)
    } catch {}
  } finally {
    try {
      if (target) module.FS.close(target)
    } catch (error) {
      if (!failure || isFatalWasmError(error)) failure = error
    } finally {
      try {
        stream.releaseLock()
      } catch (error) {
        if (!failure) failure = error
      }
    }
  }
  if (failure) throw failure
  return true
}

function memfsVersion(stat) {
  const mtime = Number(stat.mtime)
  if (!Number.isFinite(stat.ino) || !Number.isFinite(mtime)) return null
  return `${stat.ino}:${mtime}:${stat.size}`
}

function copiesFor(module) {
  let copies = persistedCopies.get(module)
  if (!copies) persistedCopies.set(module, (copies = new Map()))
  return copies
}

function rememberCopy(module, path, stat, file) {
  const source = memfsVersion(stat)
  const copies = copiesFor(module)
  const key = pathParts(path).join('/')
  // A source written in this millisecond could be rewritten at the same size
  // and mtime, so it is not recorded and the next persist copies it again.
  if (source && Number.isFinite(file.lastModified) && Number(stat.mtime) < Date.now()) {
    copies.set(key, { source, size: file.size, lastModified: file.lastModified })
  } else {
    copies.delete(key)
  }
}

async function copyIsCurrent(module, path, stat) {
  const copy = persistedCopies.get(module)?.get(pathParts(path).join('/'))
  if (!copy || copy.source !== memfsVersion(stat)) return false
  let file
  try {
    const { directory, name } = await parentDirectory(path, false)
    file = await (await directory.getFileHandle(name)).getFile()
  } catch (error) {
    if (error?.name === 'NotFoundError' || error?.name === 'TypeMismatchError') return false
    throw error
  }
  return file.size === copy.size && file.lastModified === copy.lastModified
}

async function hydrateFile(module, path) {
  const mounted = globalThis[MOUNTED_FILES_KEY]?.has(path)
  const source = await opfsFile(path)
  if (!source) return false
  await hydrateSource(module, path, source)
  if (!mounted) rememberCopy(module, path, module.FS.stat(path), source)
  return true
}

// Copies a MEMFS file into the OPFS file openDestination() returns, in bounded
// chunks. A failed copy aborts the write and calls onCopyFailure(); a failed
// close of the MEMFS source is reported after either.
async function copyMemfsFile(module, sourcePath, size, openDestination, onCopyFailure) {
  const source = module.FS.open(sourcePath, 'r')
  let destination = null
  let writable = null
  let failure = null
  try {
    destination = await openDestination()
    writable = await destination.createWritable({ keepExistingData: false })
    const chunk = new Uint8Array(Math.min(COPY_CHUNK_BYTES, Math.max(1, size)))
    let position = 0
    while (position < size) {
      const length = Math.min(chunk.byteLength, size - position)
      const read = module.FS.read(source, chunk, 0, length, position)
      if (read <= 0) throw new Error(`Unable to read ${sourcePath} at byte ${position}`)
      await writable.write(chunk.subarray(0, read))
      position += read
    }
    await writable.close()
    writable = null
  } catch (error) {
    failure = error
    if (writable) {
      try {
        await writable.abort()
      } catch {}
    }
    await onCopyFailure?.()
  } finally {
    try {
      module.FS.close(source)
    } catch (error) {
      if (!failure || isFatalWasmError(error)) failure = error
    }
  }
  if (failure) throw failure
  return destination
}

async function persistFileUnlocked(module, path) {
  if (!hasOpfs()) return false
  const stat = module.FS.stat(path)
  if (!module.FS.isFile(stat.mode)) throw new Error(`Expected a file at ${path}`)
  if (await copyIsCurrent(module, path, stat)) return true
  copiesFor(module).delete(pathParts(path).join('/'))
  let destinationExisted = null
  const committed = await copyMemfsFile(
    module,
    path,
    stat.size,
    async () => {
      const { directory, name } = await parentDirectory(path, true)
      try {
        const destination = await directory.getFileHandle(name)
        destinationExisted = true
        return destination
      } catch (error) {
        if (error?.name !== 'NotFoundError') throw error
        destinationExisted = false
        return directory.getFileHandle(name, { create: true })
      }
    },
    async () => {
      if (destinationExisted !== false) return
      try {
        const { directory, name } = await parentDirectory(path, false)
        await directory.removeEntry(name)
      } catch {}
    }
  )
  try {
    rememberCopy(module, path, stat, await committed.getFile())
  } catch {
    copiesFor(module).delete(pathParts(path).join('/'))
  }
  return true
}

function persistFile(module, path) {
  return serializePath(path, () => persistFileUnlocked(module, path))
}

// `skip` names paths that stay out of OPFS.
async function persistTree(module, root, skip) {
  if (!hasOpfs()) return false
  if (skip?.(root)) return true
  let stat
  try {
    stat = module.FS.stat(root)
  } catch (error) {
    if (error?.errno === 44) return false
    throw error
  }
  if (module.FS.isFile(stat.mode)) {
    await persistFile(module, root)
    return true
  }
  if (!module.FS.isDir(stat.mode)) throw new Error(`Unsupported file type at ${root}`)
  for (const name of module.FS.readdir(root)) {
    if (name === '.' || name === '..') continue
    await persistTree(module, `${root}/${name}`, skip)
  }
  return true
}

function removeMemoryFile(module, path) {
  path = canonicalMemfsPath(path)
  try {
    const stat = module.FS.stat(path)
    if (!module.FS.isFile(stat.mode)) throw new Error(`Expected a file at ${path}`)
    module.FS.unlink(path)
  } catch (error) {
    if (error?.errno !== 44) throw error
  }
}

function removeMemfsTree(module, path) {
  let stat
  try {
    stat = module.FS.stat(path)
  } catch (error) {
    if (error?.errno === 44) return
    throw error
  }
  if (!module.FS.isDir(stat.mode)) {
    module.FS.unlink(path)
    return
  }
  for (const name of module.FS.readdir(path)) {
    if (name === '.' || name === '..') continue
    removeMemfsTree(module, `${path}/${name}`)
  }
  module.FS.rmdir(path)
}

function removeMemfsMatchingDirectories(module, path, prefix) {
  if (!module) return
  let names
  try {
    names = module.FS.readdir(path)
  } catch (error) {
    if (error?.errno === 44) return
    throw error
  }
  for (const name of names) {
    if (name === '.' || name === '..' || !name.startsWith(prefix)) continue
    const child = `${path}/${name}`
    const stat = module.FS.stat(child)
    if (module.FS.isDir(stat.mode)) removeMemfsTree(module, child)
  }
}

async function removeMatchingDirectories(module, path, prefix) {
  path = canonicalMemfsPath(path)
  removeMemfsMatchingDirectories(module, path, prefix)
  if (!hasOpfs()) return
  const parts = pathParts(path)
  let directory = await navigator.storage.getDirectory()
  try {
    for (const part of parts) directory = await directory.getDirectoryHandle(part)
    for await (const [name, entry] of directory.entries()) {
      if (entry.kind === 'directory' && name.startsWith(prefix)) {
        await directory.removeEntry(name, { recursive: true })
      }
    }
  } catch (error) {
    if (error?.name !== 'NotFoundError') throw error
  }
}

module.exports = {
  canonicalMemfsPath,
  copyMemfsFile,
  hasOpfs,
  hydrateFile,
  hydrateSource,
  isFatalWasmError,
  opfsCanHoldFile,
  parentDirectory,
  pathParts,
  persistFile,
  persistTree,
  removeMatchingDirectories,
  removeMemfsMatchingDirectories,
  removeMemoryFile,
  serializePath
}
