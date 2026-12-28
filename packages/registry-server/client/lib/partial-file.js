'use strict'

const crypto = require('#crypto')
const fs = require('#fs')
const path = require('#path')
const OrderedDownload = require('./ordered-download')

const SAVE_STEP_BYTES = 64 * 1024 * 1024
const READ_CHUNK_BYTES = 1024 * 1024
const KEPT_BLOCKS = 128

/**
 * A file that is written in order while its blocks download, and that a later download
 * can continue.
 *
 * Every `stepBytes` it flushes the file, records in the blob core how many blocks the
 * file holds, and only then deletes those blocks from the corestore. A stop at any point
 * therefore leaves each block in the file, in the corestore, or in both.
 *
 * Without a `sha256` a file is never continued, so all blocks stay in the corestore.
 */
class PartialFile {
  constructor(core, pointer, filePath, opts = {}) {
    this.core = core
    this.pointer = pointer
    this.path = filePath
    this.expectedSha256 = opts.sha256 || null
    this.stepBytes = opts.stepBytes || SAVE_STEP_BYTES
    this.mayDeleteBlocks = opts.mayDeleteBlocks || (() => true)
    this.logger = opts.logger

    this.blocks = 0
    this.bytes = 0
    this.hash = crypto.createHash('sha256')
    this.resumed = false
    // Whether the file at `path` is this download's, not one the caller already had.
    this.owned = false

    this._savedBlocks = 0
    this._deletedBlocks = 0
    this._nextSaveAt = this.stepBytes
    this._saving = null
    this._compacting = null
    this._range = null
  }

  static recordKey(blockOffset) {
    return `partial-file:${blockOffset}`
  }

  get saved() {
    return this._savedBlocks > 0
  }

  /** The part of the blob the file does not hold yet. */
  get rest() {
    const { blockOffset, blockLength, byteOffset, byteLength } = this.pointer
    return {
      blockOffset: blockOffset + this.blocks,
      blockLength: blockLength - this.blocks,
      byteOffset: (byteOffset || 0) + this.bytes,
      byteLength: byteLength - this.bytes
    }
  }

  /**
   * Continues from the file an earlier download left, if it is intact, and starts the
   * download. `onHashed` gets the number of its bytes read so far.
   */
  async open(signal, onHashed) {
    const record = await this._findRecord()
    if (record) {
      this.owned = true
      const hash = await this._hashFile(record.bytes, signal, onHashed)
      if (hash) {
        this.hash = hash
        this.blocks = this._savedBlocks = record.blocks
        this.bytes = record.bytes
        this._nextSaveAt = record.bytes + this.stepBytes
        this.resumed = true
        this.logger.info('Continuing a partial file', { bytes: this.bytes, blocks: this.blocks })
      }
    }
    this._startRange()
  }

  _startRange() {
    const { blockOffset, blockLength } = this.rest
    this._range = new OrderedDownload(this.core, {
      start: blockOffset,
      length: blockLength,
      bounded: true
    })
  }

  async _findRecord() {
    // Without a digest to compare at the end, a changed file would go unnoticed.
    if (!this.expectedSha256) return null
    const record = await this._readRecord()
    if (!record || record.blocks > this.pointer.blockLength) return null
    const stat = await fs.promises.stat(this.path).catch(() => null)
    return stat && stat.size >= record.bytes ? record : null
  }

  // The name only: on iOS the folders above it change when the app is updated.
  async _readRecord() {
    const value = await this.core.getUserData(PartialFile.recordKey(this.pointer.blockOffset))
    if (!value) return null
    const record = JSON.parse(value.toString())
    return record.name === path.basename(this.path) ? record : null
  }

  // Null when the file cannot be read, so the download starts over. Reads through a file
  // handle: under Bare a read stream returns 64 KB at a time, many times slower on a phone.
  async _hashFile(bytes, signal, onHashed) {
    const hash = crypto.createHash('sha256')
    const buffer = Buffer.allocUnsafe(READ_CHUNK_BYTES)
    let read = 0
    let handle = null
    try {
      handle = await fs.promises.open(this.path, 'r')
      while (read < bytes && !(signal && signal.aborted)) {
        const length = Math.min(buffer.length, bytes - read)
        const { bytesRead } = await handle.read(buffer, 0, length, read)
        if (bytesRead === 0) break
        hash.update(buffer.subarray(0, bytesRead))
        read += bytesRead
        if (onHashed) onHashed(read)
      }
    } catch (err) {
      this.logger.warn('Could not read the partial file; starting over', { error: err.message })
      return null
    } finally {
      if (handle) await handle.close()
    }
    if (signal && signal.aborted) throw new Error('Download cancelled')
    return read === bytes ? hash : null
  }

  /** Opens the file for appending. A write that failed may have left bytes past `bytes`. */
  async createWriteStream() {
    if (this.bytes > 0) await fs.promises.truncate(this.path, this.bytes)
    this.owned = true
    return fs.createWriteStream(this.path, { flags: this.bytes > 0 ? 'a' : 'w' })
  }

  /** Counts one block that was written to the file. */
  add(block) {
    this.hash.update(block)
    this.blocks++
    this.bytes += block.length
    if (this._range) this._range.advance()
    if (!this.expectedSha256 || this.bytes < this._nextSaveAt) return
    if (this._saving || !this.mayDeleteBlocks()) return
    this._nextSaveAt = this.bytes + this.stepBytes
    this._saving = this._save()
      .catch((err) => {
        this.logger.warn('Could not delete blocks already in the file', { error: err.message })
      })
      .finally(() => {
        this._saving = null
      })
  }

  async _save() {
    const { blocks, bytes, core } = this
    const { blockOffset } = this.pointer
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
    await core.setUserData(PartialFile.recordKey(blockOffset), Buffer.from(JSON.stringify(record)))
    this._savedBlocks = blocks

    // Hypercore may not have noted yet that the newest blocks arrived, and would request
    // them again once they are deleted.
    const end = blocks - KEPT_BLOCKS
    // Another download of the blob may have started since the save began.
    if (end <= this._deletedBlocks || !this.mayDeleteBlocks()) return
    await core.clear(blockOffset + this._deletedBlocks, blockOffset + end)
    this._deletedBlocks = end

    if (this._compacting) return
    this._compacting = core
      .compact()
      .catch((err) => {
        this.logger.warn('Could not compact the corestore', { error: err.message })
      })
      .finally(() => {
        this._compacting = null
      })
  }

  /** The SHA-256 of the file, or null when it continued a damaged one and must start over. */
  finish() {
    const digest = this.hash.digest('hex')
    if (!this.resumed || digest === this.expectedSha256.toLowerCase()) return digest
    this.logger.warn('The partial file was damaged; downloading it again')
    return null
  }

  async restart() {
    this.destroy()
    await this.settled()
    await this.forget()
    this.blocks = this.bytes = 0
    this._savedBlocks = this._deletedBlocks = 0
    this._nextSaveAt = this.stepBytes
    this.hash = crypto.createHash('sha256')
    this.resumed = false
    this._startRange()
  }

  /** Waits until no block is being deleted. Compaction may go on. */
  async settled() {
    if (this._saving) await this._saving
  }

  /** The compaction in progress, or null. */
  get compacting() {
    return this._compacting
  }

  /** Makes the next download start over. Another file's record of the same blob stays. */
  async forget() {
    if (!(await this._readRecord())) return
    await this.core.setUserData(PartialFile.recordKey(this.pointer.blockOffset), null)
  }

  async remove() {
    if (this.owned) await fs.promises.unlink(this.path).catch(() => {})
  }

  destroy() {
    if (this._range) this._range.destroy()
  }
}

module.exports = PartialFile
