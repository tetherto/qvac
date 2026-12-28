'use strict'

const WINDOW_BLOCKS = 2048
// Opens the next window while this many blocks of the last one are missing, so that
// peers always have a block to send.
const OVERLAP_BLOCKS = 512
// While an early block is late, or the file is written slowly, at most this many blocks
// before the next window may be missing from the file.
const MAX_UNWRITTEN_BLOCKS = WINDOW_BLOCKS

/**
 * Downloads a range of blocks from its start to its end.
 *
 * Hypercore requests a list of blocks in the order of the list. It does not do that for
 * a `linear` range, whose last section it requests first, or for several ranges, among
 * which it picks at random. The list is split into windows because Hypercore goes through
 * all of it for a peer that has none of its blocks.
 *
 * With `bounded`, the caller reports each block it wrote through `advance()`, and the
 * download stays within two windows of it.
 */
class OrderedDownload {
  constructor(core, { start, length, bounded = false }) {
    this.core = core
    this.next = start
    this.end = start + length
    this.written = bounded ? start : null
    this.windows = new Set()
    this.last = null
    this.destroyed = false
    this._onDownload = (index) => this._arrived(index)
    core.on('download', this._onDownload)
    this._open()
  }

  /** One more block, in order, no longer needs to stay in the corestore. */
  advance() {
    if (this.written === null) return
    this.written++
    this._openNext()
  }

  _openNext() {
    if (!this.last || this.last.missing > OVERLAP_BLOCKS) return
    for (const window of this.windows) if (window !== this.last) return
    if (this.written !== null && this.next - this.written > MAX_UNWRITTEN_BLOCKS) return
    this._open()
  }

  _open() {
    if (this.destroyed || this.next >= this.end) return
    const start = this.next
    const length = Math.min(WINDOW_BLOCKS, this.end - start)
    this.next += length
    const blocks = Array.from({ length }, (_, i) => start + i)
    const range = this.core.download({ blocks })
    const window = { start, end: start + length, missing: length, range }
    this.windows.add(window)
    this.last = window
    // Blocks that were already stored send no 'download' event.
    range.done().then(
      () => this._finished(window),
      () => this.windows.delete(window)
    )
  }

  _arrived(index) {
    for (const window of this.windows) {
      if (index < window.start || index >= window.end) continue
      window.missing--
      this._openNext()
      return
    }
  }

  _finished(window) {
    this.windows.delete(window)
    window.missing = 0
    this._openNext()
  }

  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    this.core.off('download', this._onDownload)
    for (const { range } of this.windows) range.destroy()
    this.windows.clear()
  }
}

module.exports = OrderedDownload
