'use strict'

const IdEnc = require('hypercore-id-encoding')
const { QvacErrorRegistryClient, ERR_CODES } = require('../utils/error')

function decodeCoreKey(coreKey) {
  if (Buffer.isBuffer(coreKey)) return coreKey
  if (typeof coreKey === 'object' && coreKey.data) {
    return Buffer.from(coreKey.data)
  }
  return IdEnc.decode(coreKey)
}

function releaseId(coreKey, blockStart) {
  return `${IdEnc.normalize(coreKey)}:${blockStart}`
}

// An empty range holds no block: an empty blob shares its offset with the blob stored after it.
function rangesOverlap(startA, endA, startB, endB) {
  return startA < endA && startB < endB && startA < endB && startB < endA
}

function invalidBinding(adds, cause) {
  return new QvacErrorRegistryClient({ code: ERR_CODES.INVALID_BLOB_BINDING, adds, cause })
}

function parseBlobRange(blobBinding) {
  if (!blobBinding || !blobBinding.coreKey) throw invalidBinding('coreKey is required')

  const { blockOffset, blockLength } = blobBinding
  if (!Number.isSafeInteger(blockOffset) || blockOffset < 0) {
    throw invalidBinding('blockOffset must be a non-negative integer')
  }
  if (!Number.isSafeInteger(blockLength) || blockLength <= 0) {
    throw invalidBinding('blockLength must be a positive integer')
  }
  // Past the safe integers a block index no longer increments, so a scan of the range never ends.
  if (!Number.isSafeInteger(blockOffset + blockLength)) {
    throw invalidBinding('blockOffset plus blockLength must be a safe integer')
  }

  let key, id
  try {
    key = decodeCoreKey(blobBinding.coreKey)
    // Normalising is what rejects a buffer of the wrong length.
    id = releaseId(key, blockOffset)
  } catch (err) {
    throw invalidBinding('coreKey is not a valid core key', err)
  }

  return { key, id, start: blockOffset, end: blockOffset + blockLength }
}

module.exports = { decodeCoreKey, releaseId, rangesOverlap, parseBlobRange }
