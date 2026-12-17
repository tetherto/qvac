import type { ModelProgressUpdate } from '@/schemas/index'
import type { QVACBlobBinding } from '@qvac/registry-client'
import { promises as fsPromises } from 'bare-fs'
import path from 'bare-path'
import type { AbortSignal } from 'bare-abort-controller'
import { SHA256_HEX, calculatePercentage, measureChecksum } from '@/utils/index'
import { getRegistryClient } from '@/runtime/registry-client'
import { getConfig } from '@/runtime/state'
import { findContentAddressRecord } from '@/handlers/load-model/registry-metadata'
import { buildRegistryClientOptions } from '@/handlers/load-model/registry-client-options'
import {
  ChecksumUnavailableError,
  ChecksumValidationFailedError,
  DownloadCancelledError,
  ModelNotFoundError
} from '@/errors/index'
import { getEngineLogger } from '@/logging/index'
import type { DownloadHooks } from '@/handlers/load-model/types'
import { partialDownloadPath, publishDownload } from '@/handlers/load-model/download-lock'
import {
  LOAD_ACCEPT,
  LOAD_NOTHING_TO_CHECK,
  LOAD_WRONG_ADDRESS,
  contentAddressOf,
  judgeLoad,
  type LoadFacts
} from '@/handlers/load-model/accept-rule'

const logger = getEngineLogger()

export {
  DEFAULT_REGISTRY_STREAM_TIMEOUT_MS,
  buildRegistryClientOptions
} from '@/handlers/load-model/registry-client-options'
export type { RegistryClientDownloadOptions } from '@/handlers/load-model/registry-client-options'

export function buildBlobBinding(meta: {
  blobCoreKey: string
  blobBlockOffset: number
  blobBlockLength: number
  blobByteOffset: number
  expectedSize: number
  sha256Checksum: string
}): QVACBlobBinding {
  return {
    coreKey: meta.blobCoreKey,
    blockOffset: meta.blobBlockOffset,
    blockLength: meta.blobBlockLength,
    byteOffset: meta.blobByteOffset,
    byteLength: meta.expectedSize,
    sha256: meta.sha256Checksum
  }
}

/**
 * Download a single file from the registry to filesystem.
 * When blobBinding is provided, uses direct blob download (skips metadata sync).
 * Otherwise falls back to metadata-based downloadModel.
 * Publishes to `modelPath` only after `judgeLoad` accepts the file: a content
 * address in the path, an expected checksum or the record's own checksum has
 * to match. A download with nothing to check against is refused. Callers hold
 * the lock. Returns the record's checksum, for callers that join the download.
 */
export async function downloadSingleFileFromRegistry(
  registryPath: string,
  registrySource: string,
  modelPath: string,
  modelFileName: string,
  downloadKey: string,
  expectedSize: number,
  expectedChecksum: string,
  progressCallback?: (progress: ModelProgressUpdate) => void,
  signal?: AbortSignal,
  blobBinding?: QVACBlobBinding,
  hooks?: DownloadHooks,
  shouldClearCache?: () => boolean
): Promise<string | undefined> {
  if (signal?.aborted) {
    throw new DownloadCancelledError()
  }

  const dir = path.dirname(modelPath)
  await fsPromises.mkdir(dir, { recursive: true })

  const onProgress = progressCallback
    ? (progress: { downloaded: number; total: number }) => {
        const total = progress.total || expectedSize || progress.downloaded
        progressCallback({
          type: 'modelProgress',
          downloaded: progress.downloaded,
          total,
          percentage: total > 0 ? calculatePercentage(progress.downloaded, total) : 0,
          downloadKey
        })
      }
    : undefined

  const partialPath = partialDownloadPath(modelPath)
  const clientOptions = buildRegistryClientOptions({
    config: getConfig(),
    outputFile: partialPath,
    onProgress,
    signal,
    shouldClearCache
  })

  const client = await getRegistryClient({ signal })
  const address = contentAddressOf(registryPath)
  if (!blobBinding && address !== undefined) {
    // A checksum path names no record of its own: find the record that holds these bytes.
    const holder = await findContentAddressRecord(client, address, registrySource)
    if (!holder) throw new ModelNotFoundError(`${registrySource}/${registryPath}`)
    blobBinding = holder.blobBinding
  }
  let record = blobBinding
  if (blobBinding) {
    logger.info(`📥 Downloading blob directly: ${modelFileName}`)
    await client.downloadBlob(blobBinding, clientOptions)
  } else {
    logger.info(`📥 Downloading from registry: ${registryPath}`)
    const downloaded = await client.downloadModel(registryPath, registrySource, clientOptions)
    record = downloaded?.model?.blobBinding
  }

  const stats = await fsPromises.stat(partialPath)
  try {
    // The record's size is used only when the record's checksum is what the file
    // is judged by: a pinned load and a checksum path are judged by their own hash.
    const judgedByRecord = !expectedChecksum && address === undefined
    const sizeToMatch = expectedSize || (judgedByRecord ? record?.byteLength : undefined)
    if (sizeToMatch && stats.size !== sizeToMatch) {
      throw new ChecksumValidationFailedError(modelFileName, {
        expected: `${sizeToMatch} bytes`,
        actual: `${stats.size} bytes`,
        byRecord: !expectedSize
      })
    }
    await acceptDownload(partialPath, registryPath, modelFileName, expectedChecksum, record, hooks)
  } catch (error) {
    await fsPromises.unlink(partialPath).catch(() => {})
    throw error
  }

  await publishDownload(modelPath)
  logger.info(`✅ Downloaded to ${modelPath}`)

  if (progressCallback) {
    progressCallback({
      type: 'modelProgress',
      downloaded: stats.size,
      total: stats.size,
      percentage: 100,
      downloadKey
    })
  }
  return checksumOf(record)
}

function checksumOf(record: QVACBlobBinding | undefined): string | undefined {
  return record?.sha256 && SHA256_HEX.test(record.sha256) ? record.sha256.toLowerCase() : undefined
}

/**
 * Gathers the facts `judgeLoad` reads, hashing the file only for the facts the
 * rule will look at, and throws unless the answer is accept.
 */
async function acceptDownload(
  filePath: string,
  registryPath: string,
  modelFileName: string,
  expectedChecksum: string,
  record: QVACBlobBinding | undefined,
  hooks: DownloadHooks | undefined
): Promise<void> {
  const address = contentAddressOf(registryPath)
  const recordChecksum = checksumOf(record)

  const facts: LoadFacts = {
    addressPath: address !== undefined,
    addressMatches: false,
    hasExpected: Boolean(expectedChecksum),
    expectedMatches: false,
    recordHasDigest: recordChecksum !== undefined,
    recordMatches: false
  }
  let expected = ''
  let actual = ''

  if (address !== undefined) {
    expected = address
    actual = await measureChecksum(filePath, hooks)
    facts.addressMatches = actual === expected
  }
  if (address === undefined || facts.addressMatches) {
    const checksum = facts.hasExpected
      ? expectedChecksum
      : address === undefined
        ? recordChecksum
        : undefined
    if (checksum !== undefined) {
      expected = checksum
      actual = await measureChecksum(filePath, hooks)
      facts.expectedMatches = facts.hasExpected && actual === expected
      facts.recordMatches = !facts.hasExpected && actual === expected
    }
  }

  const answer = judgeLoad(facts)
  if (answer === LOAD_ACCEPT) {
    logger.info(`✅ Verified ${modelFileName}${expected ? ` against ${expected}` : ''}`)
    return
  }
  if (answer === LOAD_NOTHING_TO_CHECK) {
    throw new ChecksumUnavailableError(registryPath, 'registry')
  }
  logger.warn(
    `${modelFileName}: ${answer === LOAD_WRONG_ADDRESS ? 'content address' : 'checksum'} mismatch`
  )
  throw new ChecksumValidationFailedError(modelFileName, {
    expected,
    actual,
    byRecord: address === undefined && !facts.hasExpected
  })
}
