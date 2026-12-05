'use strict'

// Checkpoint directories in OPFS: a completed tree is committed as a new
// generation and marked complete, and only complete pause checkpoints are
// restored into MEMFS.
const {
  canonicalMemfsPath,
  copyMemfsFile,
  hasOpfs,
  hydrateSource,
  parentDirectory,
  removeMemfsMatchingDirectories,
  serializePath
} = require('./persistent-files.js')

const CHECKPOINT_COMPLETE_FILE = '.qvac-complete'
const CHECKPOINT_COMPLETE_BYTES = Uint8Array.of(81, 86, 65, 67, 1)
const CHECKPOINT_GENERATION_PREFIX = '.qvac-data-'
const CHECKPOINT_GENERATION_VERSION = Uint8Array.of(81, 86, 65, 67, 2)
let nextCheckpointGeneration = 1

async function hydrateDirectory(module, directory, root, skipInternal = false) {
  module.FS.mkdirTree(root)
  for await (const [name, entry] of directory.entries()) {
    if (
      skipInternal &&
      (name === CHECKPOINT_COMPLETE_FILE || name.startsWith(CHECKPOINT_GENERATION_PREFIX))
    ) {
      continue
    }
    const child = `${root}/${name}`
    if (entry.kind === 'directory') await hydrateDirectory(module, entry, child)
    else await hydrateSource(module, child, await entry.getFile())
  }
}

async function writeCompletionFile(path, bytes = CHECKPOINT_COMPLETE_BYTES) {
  const { directory, name } = await parentDirectory(path, true)
  let destination
  let destinationExisted = true
  try {
    destination = await directory.getFileHandle(name)
  } catch (error) {
    if (error?.name !== 'NotFoundError') throw error
    destinationExisted = false
    destination = await directory.getFileHandle(name, { create: true })
  }
  let writable = null
  try {
    writable = await destination.createWritable({ keepExistingData: false })
    await writable.write(bytes)
    await writable.close()
    writable = null
  } catch (error) {
    if (writable) {
      try {
        await writable.abort()
      } catch {}
    }
    if (!destinationExisted) {
      try {
        await directory.removeEntry(name)
      } catch {}
    }
    throw error
  }
}

function checkpointGenerationName() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${CHECKPOINT_GENERATION_PREFIX}${globalThis.crypto.randomUUID()}`
  }
  const sequence = nextCheckpointGeneration++
  const random = Math.random().toString(36).slice(2)
  return `${CHECKPOINT_GENERATION_PREFIX}${Date.now().toString(36)}-${sequence.toString(36)}-${random}`
}

function checkpointMarkerBytes(generation) {
  const name = Uint8Array.from(generation, (character) => character.charCodeAt(0))
  const bytes = new Uint8Array(CHECKPOINT_GENERATION_VERSION.byteLength + name.byteLength)
  bytes.set(CHECKPOINT_GENERATION_VERSION)
  bytes.set(name, CHECKPOINT_GENERATION_VERSION.byteLength)
  return bytes
}

async function persistFileToDirectory(module, sourcePath, directory, name) {
  const stat = module.FS.stat(sourcePath)
  if (!module.FS.isFile(stat.mode)) throw new Error(`Expected a file at ${sourcePath}`)
  await copyMemfsFile(module, sourcePath, stat.size, () =>
    directory.getFileHandle(name, { create: true })
  )
}

async function persistTreeToDirectory(module, sourceRoot, destination, skip) {
  for (const name of module.FS.readdir(sourceRoot)) {
    if (name === '.' || name === '..') continue
    const sourcePath = `${sourceRoot}/${name}`
    if (skip?.(sourcePath)) continue
    const stat = module.FS.stat(sourcePath)
    if (module.FS.isDir(stat.mode)) {
      const child = await destination.getDirectoryHandle(name, { create: true })
      await persistTreeToDirectory(module, sourcePath, child, skip)
    } else if (module.FS.isFile(stat.mode)) {
      await persistFileToDirectory(module, sourcePath, destination, name)
    } else {
      throw new Error(`Unsupported file type at ${sourcePath}`)
    }
  }
}

// `skip` names paths that stay out of OPFS.
function persistCompletedTree(module, root, skip) {
  if (!hasOpfs()) return Promise.resolve(false)
  return serializePath(root, async () => {
    let stat
    try {
      stat = module.FS.stat(root)
    } catch (error) {
      if (error?.errno === 44) return false
      throw error
    }
    if (!module.FS.isDir(stat.mode)) throw new Error(`Expected a directory at ${root}`)
    const { directory: parent, name } = await parentDirectory(root, true)
    const directory = await parent.getDirectoryHandle(name, { create: true })
    const generation = checkpointGenerationName()
    const staged = await directory.getDirectoryHandle(generation, { create: true })
    try {
      await persistTreeToDirectory(module, root, staged, skip)
      await writeCompletionFile(
        `${root}/${CHECKPOINT_COMPLETE_FILE}`,
        checkpointMarkerBytes(generation)
      )
    } catch (error) {
      try {
        await directory.removeEntry(generation, { recursive: true })
      } catch {}
      throw error
    }
    for await (const [entryName, entry] of directory.entries()) {
      if (
        entry.kind === 'directory' &&
        entryName.startsWith(CHECKPOINT_GENERATION_PREFIX) &&
        entryName !== generation
      ) {
        try {
          await directory.removeEntry(entryName, { recursive: true })
        } catch {}
      }
    }
    return true
  })
}

async function completionGeneration(directory) {
  try {
    const handle = await directory.getFileHandle(CHECKPOINT_COMPLETE_FILE)
    const file = await handle.getFile()
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (
      bytes.byteLength === CHECKPOINT_COMPLETE_BYTES.byteLength &&
      bytes.every((value, index) => value === CHECKPOINT_COMPLETE_BYTES[index])
    ) {
      return ''
    }
    if (
      bytes.byteLength <= CHECKPOINT_GENERATION_VERSION.byteLength ||
      !CHECKPOINT_GENERATION_VERSION.every((value, index) => value === bytes[index])
    ) {
      return null
    }
    let generation = ''
    for (const byte of bytes.subarray(CHECKPOINT_GENERATION_VERSION.byteLength)) {
      if (byte > 0x7f) return null
      generation += String.fromCharCode(byte)
    }
    if (
      !generation.startsWith(CHECKPOINT_GENERATION_PREFIX) ||
      generation.includes('/') ||
      generation.includes('\0')
    ) {
      return null
    }
    await directory.getDirectoryHandle(generation)
    return generation
  } catch (error) {
    if (error?.name === 'NotFoundError' || error?.name === 'TypeMismatchError') return null
    throw error
  }
}

const PAUSE_CHECKPOINT_PREFIX = 'pause_checkpoint_step_'

// Restores the pause checkpoints, the only ones native finetuning reads back.
// Everything else under root, periodic checkpoints included, stays as it is.
async function hydrateCheckpointTree(module, root) {
  root = canonicalMemfsPath(root)
  if (!hasOpfs()) return false
  let directory
  try {
    const parent = await parentDirectory(root, false)
    directory = await parent.directory.getDirectoryHandle(parent.name)
  } catch (error) {
    if (error?.name === 'NotFoundError' || error?.name === 'TypeMismatchError') return false
    throw error
  }
  const completed = []
  for await (const [name, entry] of directory.entries()) {
    if (entry.kind !== 'directory' || !name.startsWith(PAUSE_CHECKPOINT_PREFIX)) continue
    const generation = await completionGeneration(entry)
    if (generation !== null) completed.push({ name, entry, generation })
  }
  if (completed.length === 0) return true
  removeMemfsMatchingDirectories(module, root, PAUSE_CHECKPOINT_PREFIX)
  module.FS.mkdirTree(root)
  for (const { name, entry, generation } of completed) {
    const source = generation === '' ? entry : await entry.getDirectoryHandle(generation)
    await hydrateDirectory(module, source, `${root}/${name}`, generation === '')
  }
  return true
}

module.exports = {
  CHECKPOINT_COMPLETE_BYTES,
  CHECKPOINT_COMPLETE_FILE,
  hydrateCheckpointTree,
  persistCompletedTree
}
