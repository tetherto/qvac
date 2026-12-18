'use strict'

const { QvacErrorBase, addCodes } = require('@qvac/error')
const { name, version } = require('../package.json')

class QvacErrorRegistryClient extends QvacErrorBase {}

// This library has error code range from 19,001 to 20,000
const ERR_CODES = Object.freeze({
  FAILED_TO_CONNECT: 19001,
  FAILED_TO_CLOSE: 19002,
  MODEL_NOT_FOUND: 19003,
  INVALID_BLOB_BINDING: 19004,
  BLOB_BLOCKS_MISSING: 19005,
  BLOB_SEEDED: 19006,
  CLIENT_CLOSED: 19007,
  INVALID_OPTIONS: 19008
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
    [ERR_CODES.CLIENT_CLOSED]: {
      name: 'CLIENT_CLOSED',
      message: () => 'Registry client is closed'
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
