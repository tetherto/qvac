'use strict'

const crypto = require('#crypto')
const fs = require('#fs')
const path = require('#path')
const OrderedDownload = require('./ordered-download')

const SAVE_STEP_BYTES = 64 * 1024 * 1024
const READ_CHUNK_BYTES = 1024 * 1024
const KEPT_BLOCKS = 128

/**
 * A file that is written and hashed in order while its blocks download.
 *
 * With a `sha256` to compare in the end, a later download can continue the file. Every
 * `stepBytes` it is flushed, the number of blocks it holds is recorded in the blob core,
 * and only then are those blocks deleted from the corestore. A stop at any point leaves
 * each block in the file, in the corestore, or in both.
 */
class PartialFile {
  constructor(core, pointer, filePath, opts) {
    const { sha256, stepBytes, mayDeleteBlocks, deleteBlocks, logger } = opts
    this.core = core
    this.pointer = pointer
    this.path = filePath
    this.expectedSha256 = sha256 ? sha256.toLowerCase() : null
    this.stepBytes = stepBytes || SAVE_STEP_BYTES
    this.mayDeleteBlocks = mayDeleteBlocks
    this.deleteBlocks = deleteBlocks
    this.logger = logger

    // Whether the file at `path` is this download's, not one the caller already had.
    this.owned = false
    this.saving = null
    this.compacting = null
    this._range = null
    this._deletedBlocks = 0
    this._startAt({ blocks: 0, bytes: 0 }, crypto.createHash('sha256'))
  }

  _startAt({ blocks, bytes }, hash) {
    this.blocks = blocks
    this.bytes = bytes
    this.hash = hash
    this.resumed = blocks > 0
    this._nextSaveAt = bytes + this.stepBytes
  }

  /** The part of the blob the file does not hold yet. */
  get rest() {
    const { blockOffset, blockLength, byteOffset, byteLength } = this.pointer
    return {
      blockOffset: blockOffset + this.blocks,
      blockLength: blockLength - this.blocks,
      byteOffset: byteOffset + this.bytes,
      byteLength: byteLength - this.bytes
    }
  }

  static recordKey(blockOffset) {
    return `partial-file:${blockOffset}`
  }

  get _recordKey() {
    return PartialFile.recordKey(this.pointer.blockOffset)
  }

  /** Continues the file an earlier download left, if there is one. */
  async open(signal) {
    const value = await this.core.getUserData(this._recordKey)
    const record = value && JSON.parse(value.toString())
    // Compares the name only: on iOS the folders above it change when the app is updated.
    if (!record || record.name !== path.basename(this.path)) return
    this.owned = true
    if (!this.expectedSha256) return
    const hash = await this._hashFile(record.bytes, signal)
    if (hash) this._startAt(record, hash)
  }

  // Null when the file is missing or too short. Reads through a file handle: under Bare a
  // read stream returns 64 KB at a time, many times slower on a phone.
  async _hashFile(bytes, signal) {
    const hash = crypto.createHash('sha256')
    const buffer = Buffer.allocUnsafe(READ_CHUNK_BYTES)
    let handle = null
    try {
      handle = await fs.promises.open(this.path, 'r')
      for (let read = 0; read < bytes;) {
        if (signal?.aborted) return null
        const length = Math.min(buffer.length, bytes - read)
        const { bytesRead } = await handle.read(buffer, 0, length, read)
        if (bytesRead === 0) return null
        hash.update(buffer.subarray(0, bytesRead))
        read += bytesRead
      }
      return hash
    } catch (err) {
      this.logger.warn('Could not read the partial file; starting over', { error: err.message })
      return null
    } finally {
      if (handle) await handle.close()
    }
  }

  /** Requests the missing blocks and opens the file to append them. */
  async start() {
    // A write that failed may have left bytes past the ones counted.
    if (this.bytes > 0) await fs.promises.truncate(this.path, this.bytes)
    this.owned = true
    this._range = new OrderedDownload(this.core, this.rest.blockOffset, this.rest.blockLength)
    return fs.createWriteStream(this.path, { flags: this.bytes > 0 ? 'a' : 'w' })
  }

  /** Like `stream.pipe(writeStream)`, and counts each block once it is written. */
  pipe(stream, writeStream) {
    stream.on('data', (block) => {
      const ready = writeStream.write(block, (err) => {
        // Bare calls this without an error for a write that failed.
        if (!err && !writeStream.destroying && !writeStream.destroyed) this._written(block)
      })
      if (!ready) stream.pause()
    })
    writeStream.on('drain', () => stream.resume())
    stream.on('end', () => writeStream.end())
  }

  _written(block) {
    this.hash.update(block)
    this.blocks++
    this.bytes += block.length
    this._range.advance()
    if (!this.expectedSha256 || this.saving || this.bytes < this._nextSaveAt) return
    this._nextSaveAt = this.bytes + this.stepBytes
    this.saving = this._save()
      .catch((err) => this.logger.warn('Could not save a partial file', { error: err.message }))
      .finally(() => (this.saving = null))
  }

  async _save() {
    const { blocks, bytes, core } = this
    const handle = await fs.promises.open(this.path, 'r+')
    try {
      await handle.sync()
      // Bare's file stream does not notice a write that stored only part of its data.
      const { size } = await handle.stat()
      if (size < bytes) throw new Error(`The file holds ${size} of ${bytes} bytes`)
    } finally {
      await handle.close()
    }
    const record = { name: path.basename(this.path), blocks, bytes }
    await core.setUserData(this._recordKey, Buffer.from(JSON.stringify(record)))

    // Hypercore may not have noted yet that the newest blocks arrived, and would request
    // them again once they are deleted.
    const end = blocks - KEPT_BLOCKS
    if (end <= this._deletedBlocks || !this.mayDeleteBlocks()) return
    const { blockOffset } = this.pointer
    await this.deleteBlocks(blockOffset + this._deletedBlocks, blockOffset + end)
    this._deletedBlocks = end

    // Can take seconds on a phone, so later blocks are deleted meanwhile.
    this.compacting ??= core
      .compact()
      .catch((err) => this.logger.warn('Could not compact the corestore', { error: err.message }))
      .finally(() => (this.compacting = null))
  }

  /** The SHA-256 of the file. Null for a continued file that was damaged: it starts over. */
  async finish() {
    const digest = this.hash.digest('hex')
    if (!this.resumed || digest === this.expectedSha256) return digest
    this.logger.warn('The partial file was damaged; downloading it again')
    await this.saving
    this._deletedBlocks = 0
    this._startAt({ blocks: 0, bytes: 0 }, crypto.createHash('sha256'))
    return null
  }

  destroy() {
    if (this._range) this._range.destroy()
  }
}

module.exports = PartialFile
