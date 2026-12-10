'use strict'

const { CHECKPOINT_COMPLETE_FILE } = require('../../browser/checkpoint-files.js')

let fakeClock = 0

const tick = () => ++fakeClock

function fileBytes(name, bytes, lastModified = tick()) {
  return {
    name,
    lastModified,
    size: bytes.byteLength,
    slice(start, end) {
      const part = bytes.slice(start, end)
      return {
        arrayBuffer: () =>
          Promise.resolve(part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength))
      }
    },
    arrayBuffer() {
      return Promise.resolve(
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
      )
    },
    stream() {
      let offset = 0
      return {
        getReader() {
          return {
            read() {
              if (offset === bytes.byteLength) return Promise.resolve({ done: true })
              const end = Math.min(offset + 3, bytes.byteLength)
              const value = bytes.slice(offset, end)
              offset = end
              return Promise.resolve({ done: false, value })
            },
            releaseLock() {}
          }
        }
      }
    }
  }
}

function fsError(name) {
  const error = new Error(name)
  error.name = name
  return error
}

function deferred() {
  let resolve
  const promise = new Promise((done) => {
    resolve = done
  })
  return { promise, resolve }
}

async function eventually(predicate, attempts = 100) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  throw new Error('condition was not reached')
}

class FileHandle {
  constructor(name, bytes = new Uint8Array()) {
    this.kind = 'file'
    this.name = name
    this.bytes = bytes
    this.lastModified = tick()
    this.abortCount = 0
    this.activeWritables = 0
    this.maxActiveWritables = 0
    this.createWritableCount = 0
    this.failWrite = null
    this.failCreateWritable = null
    this.failClose = null
    this.writeGate = null
  }

  getFile() {
    return Promise.resolve(fileBytes(this.name, this.bytes, this.lastModified))
  }

  createWritable() {
    this.createWritableCount++
    if (this.failCreateWritable) throw this.failCreateWritable
    const chunks = []
    this.activeWritables++
    this.maxActiveWritables = Math.max(this.maxActiveWritables, this.activeWritables)
    let settled = false
    const settle = () => {
      if (settled) return
      settled = true
      this.activeWritables--
    }
    return Promise.resolve({
      write: async (chunk) => {
        if (this.failWrite) throw this.failWrite
        if (this.writeGate) await this.writeGate
        chunks.push(new Uint8Array(chunk))
      },
      close: () => {
        if (this.failClose) throw this.failClose
        const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0)
        this.bytes = new Uint8Array(size)
        let offset = 0
        for (const chunk of chunks) {
          this.bytes.set(chunk, offset)
          offset += chunk.byteLength
        }
        this.lastModified = tick()
        settle()
        return Promise.resolve()
      },
      abort: () => {
        this.abortCount++
        settle()
        return Promise.resolve()
      }
    })
  }
}

class DirectoryHandle {
  constructor(name = '') {
    this.kind = 'directory'
    this.name = name
    this.children = new Map()
    this.failRemove = null
    this.failDescendantFile = null
  }

  getDirectoryHandle(name, options = {}) {
    const current = this.children.get(name)
    if (current?.kind === 'file') throw fsError('TypeMismatchError')
    if (current) return Promise.resolve(current)
    if (!options.create) throw fsError('NotFoundError')
    const directory = new DirectoryHandle(name)
    directory.failDescendantFile = this.failDescendantFile
    this.children.set(name, directory)
    return Promise.resolve(directory)
  }

  getFileHandle(name, options = {}) {
    const current = this.children.get(name)
    if (current?.kind === 'directory') throw fsError('TypeMismatchError')
    if (current) return Promise.resolve(current)
    if (!options.create) throw fsError('NotFoundError')
    const file = new FileHandle(name)
    if (this.failDescendantFile?.enabled) {
      file.failWrite = this.failDescendantFile.error
      this.failDescendantFile.enabled = false
    }
    this.children.set(name, file)
    return Promise.resolve(file)
  }

  removeEntry(name) {
    if (this.failRemove) throw this.failRemove
    if (!this.children.delete(name)) throw fsError('NotFoundError')
    return Promise.resolve()
  }

  async *entries() {
    yield* this.children.entries()
  }
}

async function opfsDirectory(root, path, create = true) {
  let directory = root
  for (const name of path.split('/').filter(Boolean)) {
    directory = await directory.getDirectoryHandle(name, { create })
  }
  return directory
}

// A private snapshot folder name, as mkdtemp(`qvac_llamacpp_XXXXXX`) makes it.
// mkdtemp in the browser engine draws from A-P and a-p.
function snapshotStoreName(iteration) {
  const letter = (value) => String.fromCharCode(65 + (value % 16))
  return `qvac_llamacpp_pane${letter(iteration >> 4)}${letter(iteration)}`
}

function opfsHasName(directory, prefix) {
  for (const [name, entry] of directory.children) {
    if (name.startsWith(prefix)) return true
    if (entry.children && opfsHasName(entry, prefix)) return true
  }
  return false
}

async function opfsWrite(root, path, bytes) {
  const parts = path.split('/').filter(Boolean)
  const name = parts.pop()
  const directory = await opfsDirectory(root, parts.join('/'))
  directory.children.set(name, new FileHandle(name, bytes))
}

// A completion marker: QVAC, version 2, then the generation folder's name.
function checkpointMarkerBytes(generation) {
  return Uint8Array.from([81, 86, 65, 67, 2, ...Array.from(generation, (c) => c.charCodeAt(0))])
}

// Writes a committed checkpoint as persistCompletedTree leaves it: the files
// under <step>/.qvac-data-<name>/ and a <step>/.qvac-complete naming them.
async function writeCommittedCheckpoint(root, stepPath, files, generation = '.qvac-data-fixture') {
  for (const [name, bytes] of Object.entries(files)) {
    await opfsWrite(root, `${stepPath}/${generation}/${name}`, bytes)
  }
  await opfsWrite(
    root,
    `${stepPath}/${CHECKPOINT_COMPLETE_FILE}`,
    checkpointMarkerBytes(generation)
  )
  return generation
}

// The generation a checkpoint directory's marker names, or null.
function committedDirectory(directory) {
  const marker = directory?.children.get(CHECKPOINT_COMPLETE_FILE)
  if (!marker) return null
  const bytes = marker.bytes
  if (bytes.byteLength <= 5 || ![81, 86, 65, 67, 2].every((value, i) => value === bytes[i])) {
    return null
  }
  const generation = String.fromCharCode(...bytes.subarray(5))
  return directory.children.get(generation) ?? null
}

function memoryFs() {
  const entries = new Map([['/', { kind: 'directory' }]])
  let nextIno = 1
  const fileEntry = (bytes) => ({ kind: 'file', bytes, ino: nextIno++, mtime: tick() })
  function mkdirTree(path) {
    let current = ''
    for (const part of path.split('/').filter(Boolean)) {
      current += `/${part}`
      if (!entries.has(current)) entries.set(current, { kind: 'directory' })
    }
  }
  return {
    mkdirTree,
    open(path, mode) {
      if (mode === 'w') entries.set(path, fileEntry(new Uint8Array()))
      if (!entries.has(path)) throw Object.assign(new Error('missing'), { errno: 44 })
      return { path }
    },
    close() {},
    write(handle, source, offset, length, position) {
      const entry = entries.get(handle.path)
      const next = new Uint8Array(Math.max(entry.bytes.byteLength, position + length))
      next.set(entry.bytes)
      next.set(source.subarray(offset, offset + length), position)
      entry.bytes = next
      entry.mtime = tick()
      return length
    },
    read(handle, target, offset, length, position) {
      const source = entries.get(handle.path).bytes
      const count = Math.min(length, Math.max(0, source.byteLength - position))
      target.set(source.subarray(position, position + count), offset)
      return count
    },
    stat(path) {
      const entry = entries.get(path)
      if (!entry) throw Object.assign(new Error('missing'), { errno: 44 })
      return {
        mode: entry.kind === 'file' ? 1 : 2,
        size: entry.bytes?.byteLength ?? 0,
        ino: entry.ino,
        mtime: entry.mtime
      }
    },
    isFile: (mode) => mode === 1,
    isDir: (mode) => mode === 2,
    readdir(path) {
      const prefix = path === '/' ? '/' : `${path}/`
      const names = new Set(['.', '..'])
      for (const candidate of entries.keys()) {
        if (candidate.startsWith(prefix)) {
          const name = candidate.slice(prefix.length).split('/')[0]
          if (name) names.add(name)
        }
      }
      return [...names]
    },
    unlink: (path) => entries.delete(path),
    rmdir(path) {
      const prefix = `${path}/`
      for (const candidate of entries.keys()) {
        if (candidate.startsWith(prefix)) throw new Error(`directory not empty: ${path}`)
      }
      entries.delete(path)
    },
    bytes: (path) => entries.get(path)?.bytes,
    exists: (path) => entries.has(path),
    set(path, bytes) {
      const slash = path.lastIndexOf('/')
      if (slash > 0) mkdirTree(path.slice(0, slash))
      entries.set(path, fileEntry(new Uint8Array(bytes)))
    }
  }
}

// Replaces globalThis.navigator (removes it for undefined) until restore().
function installNavigator(value) {
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  if (value === undefined) delete globalThis.navigator
  else Object.defineProperty(globalThis, 'navigator', { configurable: true, value })
  return {
    restore() {
      if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor)
      else delete globalThis.navigator
    }
  }
}

function installOpfsRoot() {
  const root = new DirectoryHandle()
  const environment = installNavigator({
    storage: { getDirectory: () => Promise.resolve(root) }
  })
  return { root, restore: environment.restore }
}

module.exports = {
  DirectoryHandle,
  FileHandle,
  checkpointMarkerBytes,
  committedDirectory,
  deferred,
  eventually,
  fileBytes,
  fsError,
  installNavigator,
  installOpfsRoot,
  memoryFs,
  opfsDirectory,
  opfsHasName,
  opfsWrite,
  snapshotStoreName,
  writeCommittedCheckpoint
}
