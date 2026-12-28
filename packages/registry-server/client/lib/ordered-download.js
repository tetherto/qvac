'use strict'

const AHEAD_BLOCKS = 1024
const STEP_BLOCKS = 128

/**
 * Downloads a range of blocks close to its start, at most `AHEAD_BLOCKS` past the last
 * block the caller reported through `advance()`.
 *
 * Hypercore asks a second peer for a late block only when it has few others to request.
 * The limit makes that happen soon, so a slow or silent peer holds the caller up briefly.
 */
class OrderedDownload {
  constructor(core, start, length) {
    this.core = core
    this.done = start
    this.next = start
    this.end = start + length
    this.ranges = new Set()
    this._request()
  }

  advance() {
    this.done++
    this._request()
  }

  _request() {
    while (this.next < this.end && this.next + STEP_BLOCKS <= this.done + AHEAD_BLOCKS) {
      const start = this.next
      this.next = Math.min(start + STEP_BLOCKS, this.end)
      // Hypercore requests a list of blocks in the order of the list.
      const blocks = Array.from({ length: this.next - start }, (_, i) => start + i)
      const range = this.core.download({ blocks })
      const forget = () => this.ranges.delete(range)
      this.ranges.add(range)
      range.done().then(forget, forget)
    }
  }

  destroy() {
    this.next = this.end
    for (const range of this.ranges) range.destroy()
  }
}

module.exports = OrderedDownload
