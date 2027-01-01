'use strict'

const { QvacErrorBase, addCodes } = require('@qvac/error')
const { name, version } = require('../package.json')

class QvacErrorRegistryClient extends QvacErrorBase {}

// This library has error code range from 19,001 to 20,000
const ERR_CODES = Object.freeze({
  FAILED_TO_CONNECT: 19001,
  FAILED_TO_CLOSE: 19002,
  MODEL_NOT_FOUND: 19003,
  INVALID_SWARM_OPTIONS: 19004,
  STORAGE_FULL: 19005,
  INVALID_BLOB_BINDING: 19006,
  BLOB_BLOCKS_MISSING: 19007,
  BLOB_SEEDED: 19008,
  INVALID_OPTIONS: 19009
})

addCodes(
  {
    [ERR_CODES.FAILED_TO_CONNECT]: {
      name: 'FAILED_TO_CONNECT',
      message: (message) => `Failed to connect to registry, error: ${message}`
    },
    [ERR_CODES.FAILED_TO_CLOSE]: {
      name: 'FAILED_TO_CLOSE',
      message: (message) => `Failed to close registry, error: ${message}`
    },
    [ERR_CODES.MODEL_NOT_FOUND]: {
      name: 'MODEL_NOT_FOUND',
      message: (message) => `Model not found, error: ${message}`
    },
    [ERR_CODES.INVALID_SWARM_OPTIONS]: {
      name: 'INVALID_SWARM_OPTIONS',
      message: (message) => `Invalid swarm options: ${message}`
    },
    [ERR_CODES.STORAGE_FULL]: {
      name: 'STORAGE_FULL',
      message: (message) => `Not enough disk space to download, error: ${message}`
    },
    [ERR_CODES.INVALID_BLOB_BINDING]: {
      name: 'INVALID_BLOB_BINDING',
      message: (message) => `Invalid blob binding: ${message}`
    },
    [ERR_CODES.BLOB_BLOCKS_MISSING]: {
      name: 'BLOB_BLOCKS_MISSING',
      message: (message) => `Blob blocks are not all stored locally: ${message}`
    },
    [ERR_CODES.BLOB_SEEDED]: {
      name: 'BLOB_SEEDED',
      message: (message) => `Blob is being seeded. ${message}`
    },
    [ERR_CODES.INVALID_OPTIONS]: {
      name: 'INVALID_OPTIONS',
      message: (message) => `Invalid options: ${message}`
    }
  },
  {
    name,
    version
  }
)

module.exports = {
  ERR_CODES,
  QvacErrorRegistryClient
}
