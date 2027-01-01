'use strict'

const fs = require('#fs')
const IdEnc = require('hypercore-id-encoding')
const { QvacErrorRegistryClient, ERR_CODES } = require('../utils/error')
const { withRetry } = require('../utils/retry')
const { parseBlobRange } = require('./blob-range')
const { readTimeout, trackProgress, validateSignal } = require('./download-options')
const { storageFullError } = require('./storage-full')

const DEFAULT_DOWNLOAD_MAX_RETRIES = 3
const RETRIABLE_DOWNLOAD_CODES = ['REQUEST_TIMEOUT']

function noop() {}

// The steps every download of a blob shares. `download` holds what a step
// opened, so a failure part-way still releases it.

async function startDownload(client, download, blobBinding, options, registrySha256) {
  await openDownloadCore(client, download, blobBinding)
  await findBlobPeers(client, download, blobBinding, options.signal)

  const { core } = download
  const sha256 = blobBinding.sha256 || registrySha256
  download.file = await client._openPartialFile(core, blobBinding, sha256, options)
  // A partial file requests its own blocks, in order.
  download.rangeDownload = download.file || requestRange(core, blobBinding)
  // Hashing a partial file takes long enough for close() to run.
  client._assertNotClosing()
}

async function openDownloadCore(client, download, blobBinding) {
  await client._awaitPendingRelease(blobBinding.coreKey, blobBinding.blockOffset)
  // close() can run during any wait above; the store and the swarm are then gone.
  client._assertNotClosing()
  const { core, blobs } = await client._getBlobsCore(blobBinding.coreKey)
  download.core = core
  download.blobs = blobs
  client._assertNotClosing()
}

async function findBlobPeers(client, download, blobBinding, signal) {
  const { core } = download
  client.logger.debug('Joining swarm for blobs core', {
    discoveryKey: IdEnc.normalize(core.discoveryKey)
  })

  const foundBlobPeers = core.findingPeers()
  client.hyperswarm.join(core.discoveryKey, { client: true, server: false })
  download.seedLookup = client._lookupSeeders(core, blobBinding)
  client._releaseAfterFlush(foundBlobPeers)

  // Before the sync, so a cancel during it still clears blocks.
  download.blockStart = blobBinding.blockOffset
  download.blockEnd = download.blockStart + blobBinding.blockLength

  download.storage = client._watchStorageFull(core)
  await client._updateCore(core, download.storage, signal)
  client._assertNotClosing()
  client.logger.debug('Blobs core updated')
}

function requestRange(core, { blockOffset, blockLength }) {
  return core.download({ start: blockOffset, length: blockLength })
}

// Before a retry, waits for the swarm to resume and for peers to reconnect,
// so the retry does not time out again against a dead swarm (e.g. after the
// app backgrounded). Stored blocks stay until success, so a retry is cheap.
async function retryDownload(client, download, blobPointer, options, attempt) {
  const { core, storage, seedLookup } = download
  const lift = { release: null, received: 0, checked: 0, stopCounting: null }
  try {
    const result = await withRetry(
      () => client._widenOnTimeout(core, blobPointer, options, lift, storage, attempt),
      {
        maxRetries: options.maxRetries ?? DEFAULT_DOWNLOAD_MAX_RETRIES,
        retryCodes: RETRIABLE_DOWNLOAD_CODES,
        beforeRetry: () =>
          client._reconnectBeforeRetry(core, storage, options.signal, lift, seedLookup),
        logger: client.logger
      }
    )
    storage.stop()
    return result
  } finally {
    if (lift.stopCounting) lift.stopCounting()
    if (lift.release) lift.release()
  }
}

// Writes the blob to `outputFile`, or hands back a stream of it.
async function deliverBlob(client, download, blobPointer, options) {
  const { core, blobs, rangeDownload, blockStart, blockEnd, storage, file } = download
  const totalSize = blobPointer.byteLength
  const release = {
    clearBlocks: !options.keepBlocks,
    seedLookup: download.seedLookup,
    // Without a file of its own, a download leaves an earlier one's to be continued.
    forgetFile: Boolean(options.outputFile)
  }

  if (options.outputFile) {
    const progress = trackProgress(options)
    const sha256 = await retryDownload(client, download, blobPointer, options, () =>
      client._streamBlobToFile(
        blobs,
        core,
        blobPointer,
        options.outputFile,
        progress.options,
        storage,
        file
      )
    )
    progress.finish(client, blobPointer)
    const released = client._releaseDownload(core, blobs, rangeDownload, blockStart, blockEnd, {
      ...release,
      finished: true
    })
    // Compacting the store can take tens of seconds on a phone. `close()` and the next
    // download of this blob wait for it.
    if (!file) await released
    return { path: options.outputFile, totalSize, ...(sha256 && { sha256 }) }
  }

  const timeout = readTimeout(options)
  if (options.signal?.aborted) throw new Error('Download cancelled')
  const stream = blobs.createReadStream(blobPointer, { wait: true, timeout })

  client._failStreamOnStorageFull(stream, storage)
  client._widenWhenStreamStalls(stream, core, blobPointer, timeout)
  client._releaseOnStreamEnd(stream, core, blobs, rangeDownload, blockStart, blockEnd, release)
  return { stream, totalSize }
}

// A cancel still reports as a cancel when the closing client failed a wait first.
function cancelError(client, err) {
  if (!client.closing || err?.message === 'Download cancelled') return err
  return new Error('Download cancelled', { cause: err })
}

// Releases what a failed download opened and returns the error to throw.
async function failDownload(client, download, err, options, message) {
  const { core, blobs, rangeDownload, blockStart, blockEnd, storage, seedLookup, file } = download
  const cancelled = Boolean(options.signal?.aborted)
  // Opening or updating the core on a full disk fails outside the watched blocks.
  const error = cancelled
    ? cancelError(client, err)
    : client._closedOr(storageFullError(err) || err)
  client.logger.error(message, error)
  if (storage) storage.stop()
  const clearBlocks = client._shouldClearBlocksAfterError(options)
  // Only a file with a digest to compare can be continued.
  if (!file?.expectedSha256) await client._removePartialOnStorageFull(error, options, storage)

  await client._releaseDownload(core, blobs, rangeDownload, blockStart, blockEnd, {
    clearBlocks,
    seedLookup,
    forgetFile: Boolean(options.outputFile)
  })
  if (file?.owned && clearBlocks) await fs.promises.unlink(file.path).catch(noop)
  return error
}

function invalidOptions(adds, cause) {
  return new QvacErrorRegistryClient({ code: ERR_CODES.INVALID_OPTIONS, adds, cause })
}

function blobBlocksOptions(options) {
  if (options && typeof options !== 'object') {
    throw invalidOptions(`options must be an object, got ${typeof options}`)
  }
  options ??= {}
  try {
    validateSignal(options)
  } catch (err) {
    throw invalidOptions('signal must be an AbortSignal', err)
  }
  return options
}

// Fetches a blob's blocks into the corestore and keeps them, without writing a file.
async function downloadBlobBlocks(client, blobBinding, options) {
  const { start, end } = parseBlobRange(blobBinding)
  options = blobBlocksOptions(options)
  const progress = trackProgress(options)
  const download = {}

  try {
    await client.ready()
    client._assertOpen()
    await openDownloadCore(client, download, blobBinding)

    // A stored blob needs no peer, and the lookups hold an offline call for seconds.
    if (!(await download.core.has(start, end))) {
      await findBlobPeers(client, download, blobBinding, options.signal)
      download.rangeDownload = requestRange(download.core, blobBinding)
      await retryDownload(client, download, blobBinding, options, () =>
        client._fetchBlobBlocks(
          download.core,
          download.rangeDownload,
          blobBinding,
          progress.options,
          download.storage
        )
      )
    }
    progress.finish(client, blobBinding)

    const { core, blobs, rangeDownload, seedLookup } = download
    await client._releaseDownload(core, blobs, rangeDownload, start, end, {
      clearBlocks: false,
      seedLookup
    })
  } catch (err) {
    throw await failDownload(client, download, err, options, 'Error downloading blob blocks')
  }
}

module.exports = {
  RETRIABLE_DOWNLOAD_CODES,
  startDownload,
  deliverBlob,
  failDownload,
  downloadBlobBlocks
}
