'use strict'

// setTimeout stores its delay as a signed 32-bit integer; a longer delay, or
// Infinity, fires after 1 ms instead. Hypercore's block requests use setTimeout,
// so an unclamped `timeout: Infinity` read times out at once.
const TIMER_MAX_DELAY_MS = 2 ** 31 - 1 // about 24.8 days

function readTimeout(options) {
  const timeout = options.timeout || 30000
  return typeof timeout === 'number' ? Math.min(timeout, TIMER_MAX_DELAY_MS) : timeout
}

function removeAbortListener(signal, listener) {
  signal.removeEventListener('abort', listener)
}

function validateSignal(options) {
  const signal = options && options.signal
  if (signal === undefined || signal === null) return
  if (
    typeof signal !== 'object' ||
    typeof signal.addEventListener !== 'function' ||
    typeof signal.removeEventListener !== 'function'
  ) {
    throw new Error('Invalid signal: expected an AbortSignal')
  }
}

// The stored part of a resumed download is counted at the average block size, so
// its last report can fall short of the total. `finish` reports the total then.
function trackProgress(options) {
  if (!options.onProgress) return { options, finish() {} }
  let last = null
  function onProgress(progress) {
    last = progress
    options.onProgress(progress)
  }
  function finish(client, { blockLength, byteLength }) {
    const total = byteLength || 0
    if (last && (total === 0 || last.downloaded === total)) return
    client._reportProgress(options, {
      downloaded: total,
      total,
      cachedBlocks: last ? last.cachedBlocks : blockLength,
      totalBlocks: blockLength
    })
  }
  return { options: { ...options, onProgress }, finish }
}

module.exports = {
  TIMER_MAX_DELAY_MS,
  readTimeout,
  removeAbortListener,
  trackProgress,
  validateSignal
}
