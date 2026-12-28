'use strict'

const WINDOW_BLOCKS = 2048
// Opens the next window while this many blocks of the last one are missing, so that
// peers always have a block to send.
const OVERLAP_BLOCKS = 512

/**
 * Downloads a range of blocks from its start to its end.
 *
 * Hypercore requests a list of blocks in the order of the list. It does not do that for
 * a `linear` range, whose last section it requests first, or for several ranges, among
 * which it picks at random. The list is split into windows because Hypercore goes through
 * all of it for a peer that has none of its blocks.
 */
class OrderedDownload {
  constructor(core, { start, length }) {
    this.core = core
    this.next = start
    this.end = start + length
    this.windows = new Set()
    this.destroyed = false
    this._onDownload = (index) => this._arrived(index)
    core.on('download', this._onDownload)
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
      if (window.missing <= OVERLAP_BLOCKS && window.end === this.next) this._open()
      return
    }
  }

  _finished(window) {
    this.windows.delete(window)
    if (window.end === this.next) this._open()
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
