import type { ModelProgressUpdate } from '@/schemas/index'
import type { QVACBlobBinding, QVACRegistryClient } from '@qvac/registry-client'
import { promises as fsPromises } from 'bare-fs'
import path from 'bare-path'
import type { AbortSignal } from 'bare-abort-controller'
import { verifyFile, calculatePercentage } from '@/utils/index'
import { rememberChecksum } from '@/utils/checksum'
import { acquireRegistryClient } from '@/runtime/registry-client'
import { getConfig } from '@/runtime/state'
import { buildRegistryClientOptions } from '@/handlers/load-model/registry-client-options'
import { ChecksumValidationFailedError, DownloadCancelledError } from '@/errors/index'
import { getEngineLogger } from '@/logging/index'
import type { DownloadHooks } from '@/handlers/load-model/types'
import { partialDownloadPath, publishDownload } from '@/handlers/load-model/download-lock'

const logger = getEngineLogger()

interface RegistryDownloadResult {
  // `sha256` is absent for a client older than the digest.
  artifact: { path?: string; stream?: unknown; sha256?: string }
}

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
 * Publishes to `modelPath` only after the checks pass. Callers hold the lock.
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
): Promise<void> {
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

  async function download(client: QVACRegistryClient): Promise<RegistryDownloadResult> {
    if (blobBinding) {
      logger.info(`📥 Downloading blob directly: ${modelFileName}`)
      return await client.downloadBlob(blobBinding, clientOptions)
    }
    logger.info(`📥 Downloading from registry: ${registryPath}`)
    return await client.downloadModel(registryPath, registrySource, clientOptions)
  }

  let result: RegistryDownloadResult
  const seedClient = await hooks?.seedRegistryClient?.()
  if (seedClient) {
    clientOptions.keepBlocks = true
    result = await download(seedClient)
  } else {
    await using lease = await acquireRegistryClient({ signal })
    result = await download(lease.client)
  }

  const stats = await fsPromises.stat(partialPath)
  if (expectedSize && stats.size !== expectedSize) {
    await fsPromises.unlink(partialPath).catch(() => {})
    throw new ChecksumValidationFailedError(modelFileName, {
      expected: `${expectedSize} bytes`,
      actual: `${stats.size} bytes`
    })
  }

  // The client hashes the bytes as it writes them, so `verifyFile` finds the digest
  // cached. It reads the file only when the client returned none.
  const { sha256 } = result.artifact
  if (sha256) await rememberChecksum(partialPath, sha256)

  if (expectedChecksum) {
    try {
      await verifyFile(partialPath, expectedChecksum, modelFileName, hooks)
    } catch (error) {
      await fsPromises.unlink(partialPath).catch(() => {})
      throw error
    }
    logger.info(`✅ Checksum validated for ${modelFileName}`)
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
}
