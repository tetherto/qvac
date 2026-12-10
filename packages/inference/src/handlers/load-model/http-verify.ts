import { promises as fsPromises } from 'bare-fs'
import { isHuggingFaceHost, verifyFile } from '@/utils/index'
import { ChecksumUnavailableError } from '@/errors/index'
import { getEngineLogger } from '@/logging/index'
import type { DownloadHooks } from '@/handlers/load-model/types'

const logger = getEngineLogger()

export function isHuggingFaceUrl(url: string): boolean {
  try {
    return isHuggingFaceHost(new URL(url).hostname)
  } catch {
    return false
  }
}

/**
 * Whether an HTTP download's transport must be secure (plaintext / HTTPS→HTTP
 * downgrades refused, loopback exempt). Hugging Face is always enforced so a
 * downgrade can't sidestep its Hub SHA-256 attestation; `requireSecureTransport`
 * extends the same enforcement to every HTTP source.
 */
export function shouldEnforceSecureTransport(
  url: string,
  requireSecureTransport: boolean
): boolean {
  return requireSecureTransport || isHuggingFaceUrl(url)
}

/**
 * Enforce the download integrity policy for a freshly downloaded HTTP file.
 *
 * A Hugging Face download carries the Hub's SHA-256 (captured from the resolve
 * hop), and the app may give a `sha256Checksum`; the file is verified against
 * each one present, and a mismatch deletes it and fails. When neither is
 * available, the behavior depends on `requireChecksum`: a source that should be
 * verifiable (Hugging Face without a usable hash) is rejected under the flag; a
 * source with no checksum source at all (non-Hugging-Face) always downloads,
 * with a warning that it was unverified.
 */
export async function verifyHttpModelFile(
  url: string,
  filePath: string,
  hubSha256: string | undefined,
  requireChecksum: boolean,
  hooks?: DownloadHooks,
  appChecksum?: string
): Promise<void> {
  if (hubSha256 || appChecksum) {
    try {
      if (hubSha256) await verifyFile(filePath, hubSha256, url, hooks)
      if (appChecksum) await verifyFile(filePath, appChecksum, url, hooks)
    } catch (error) {
      await fsPromises.unlink(filePath).catch(() => {})
      throw error
    }
    const against = [hubSha256 && 'Hugging Face Hub SHA-256', appChecksum && 'sha256Checksum']
    logger.info(`✅ Verified ${url} against ${against.filter(Boolean).join(' and ')}`)
    return
  }

  if (isHuggingFaceUrl(url)) {
    if (requireChecksum) {
      await fsPromises.unlink(filePath).catch(() => {})
      throw new ChecksumUnavailableError(url)
    }
    logger.warn(
      `⚠️ Integrity not verified: Hugging Face download exposes no Hub SHA-256 for ${url}`
    )
    return
  }

  // No trusted checksum to verify against. Allowed, but surfaced so it is never silent.
  logger.warn(`⚠️ Integrity not verified: no checksum available for ${url}`)
}
