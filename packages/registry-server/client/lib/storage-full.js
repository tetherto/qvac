'use strict'

const { QvacErrorRegistryClient, ERR_CODES } = require('../utils/error')

// Hypercore reports a block it could not store as a 'verification-error' whose
// cause is the storage error, and leaves the block request waiting until it
// times out. Without this check a full disk looks like a dropped connection.
const STORAGE_FULL_CODES = ['ENOSPC', 'EDQUOT']
// The rocksdb status text, for a storage error whose code is not the errno;
// macOS spells it "Disc quota" and Windows reports "not enough space on the disk".
const STORAGE_FULL_MESSAGE =
  /No space left on device|Dis[ck] quota exceeded|not enough space on the disk/i

function findStorageFullError(err, depth = 0) {
  if (!err || depth > 8) return null
  if (STORAGE_FULL_CODES.includes(err.code)) return err
  if (typeof err.message === 'string' && STORAGE_FULL_MESSAGE.test(err.message)) return err
  if (Array.isArray(err.errors)) {
    for (const inner of err.errors) {
      const found = findStorageFullError(inner, depth + 1)
      if (found) return found
    }
  }
  return findStorageFullError(err.cause, depth + 1)
}

function storageFullError(err) {
  if (err && err.code === ERR_CODES.STORAGE_FULL) return err
  const full = findStorageFullError(err)
  if (!full) return null
  return new QvacErrorRegistryClient({
    code: ERR_CODES.STORAGE_FULL,
    adds: full.message,
    cause: err
  })
}

module.exports = { storageFullError }
