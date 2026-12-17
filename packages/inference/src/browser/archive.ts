// Browser replacement for utils/archive.ts. The browser build does not extract
// model archives yet, so an archive source is refused before anything downloads.
import { ModelLoadFailedError } from '@/errors/index'
import { SUPPORTED_ARCHIVE_EXTENSIONS } from '@/schemas/model-file'

function archiveRefused(source: string) {
  return new ModelLoadFailedError(
    `${source} is a model archive, which the browser runtime cannot extract yet. Load the GGUF files it contains instead.`
  )
}

export function assertArchiveSupported(source: string): never {
  throw archiveRefused(source)
}

export function isArchiveUrl(url: string) {
  const filename = url.split('/').pop()?.split('?')[0]?.toLowerCase() || ''
  return SUPPORTED_ARCHIVE_EXTENSIONS.some((ext) => filename.endsWith(ext))
}

export async function extractTarStream(archivePath: string): Promise<void> {
  throw archiveRefused(archivePath)
}

export async function isShardedExtractionComplete(): Promise<boolean> {
  return false
}

export async function extractAndValidateShardedArchive(archivePath: string): Promise<string> {
  throw archiveRefused(archivePath)
}
