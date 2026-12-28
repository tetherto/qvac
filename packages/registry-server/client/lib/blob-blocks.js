'use strict'

const { readTimeout, removeAbortListener } = require('./download-options')
const { blocksMissingError } = require('./seeding')

// One attempt at fetching a blob's blocks into the corestore, with no file written.
async function fetchBlobBlocks(client, core, rangeDownload, blobBinding, options, storage) {
  const start = blobBinding.blockOffset
  const end = start + blobBinding.blockLength
  const signal = options.signal
  function cancelled() {
    return Boolean(signal && signal.aborted)
  }
  // Before the signal check: a cancel clears the range, and a blob that is
  // already complete has nothing to cancel.
  if (await core.has(start, end)) return
  if (cancelled()) throw new Error('Download cancelled')
  if (storage.error) throw storage.error

  const progress = await client._checkBlobProgress(core, blobBinding)
  // The range fetches during the scan above, before anything waits on a full disk.
  if (storage.error && !cancelled()) throw storage.error
  await waitForRange(client, core, rangeDownload, blobBinding, options, storage, progress)
  if (storage.error && !cancelled()) throw storage.error

  // A closing core settles the range without its blocks.
  client._assertOpen()
  if (!(await core.has(start, end))) throw blocksMissingError(start, end)
}

async function waitForRange(client, core, rangeDownload, blobBinding, options, storage, progress) {
  const start = blobBinding.blockOffset
  const end = start + blobBinding.blockLength
  const signal = options.signal
  const { cachedBlocks, totalBlocks } = progress
  const totalBytes = blobBinding.byteLength || 0
  const timeoutMs = readTimeout(options)
  let downloadedBytes = Math.floor((cachedBlocks * totalBytes) / totalBlocks)
  let timer = null
  let onBlock = null
  let onAbort = null

  if (cachedBlocks > 0) {
    client._reportProgress(options, {
      downloaded: downloadedBytes,
      total: totalBytes,
      cachedBlocks,
      totalBlocks
    })
  }

  try {
    await new Promise((resolve, reject) => {
      // A block that fails to store leaves the range waiting; a full disk ends it here.
      storage.onFull = reject
      // Hypercore puts no deadline on a range, so a stall is detected here.
      function stalled() {
        const err = new Error('REQUEST_TIMEOUT: No blob block received in time')
        err.code = 'REQUEST_TIMEOUT'
        reject(err)
      }
      timer = setTimeout(stalled, timeoutMs)

      onBlock = function onBlock(index, bytes) {
        if (index < start || index >= end) return
        clearTimeout(timer)
        timer = setTimeout(stalled, timeoutMs)
        downloadedBytes += bytes
        client._reportProgress(options, {
          downloaded: totalBytes ? Math.min(downloadedBytes, totalBytes) : downloadedBytes,
          total: totalBytes,
          cachedBlocks,
          totalBlocks
        })
      }
      core.on('download', onBlock)

      if (signal) {
        if (signal.aborted) return reject(new Error('Download cancelled'))
        onAbort = function onAbort() {
          reject(new Error('Download cancelled'))
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }

      rangeDownload.done().then(resolve, reject)
    })
  } finally {
    clearTimeout(timer)
    if (onBlock) core.off('download', onBlock)
    if (onAbort) removeAbortListener(signal, onAbort)
    storage.onFull = null
  }
}

module.exports = { fetchBlobBlocks }
