import type { SourceType } from '@/schemas/index'
import type { RuntimePermissionOperation } from '@/schemas/session-grants'
import type { AbortSignal } from 'bare-abort-controller'
import type { DisposableScope } from '@/runtime/disposable-scope'
import type { ModelFilesHold } from '@/utils/cache/model-links'

/**
 * Per-call overrides for HTTP download security. Each field, when set, takes
 * precedence over the engine config; when unset it falls back to the config
 * value (default false).
 */
export interface DownloadSecurityOptions {
  requireHttpChecksum?: boolean | undefined
  requireSecureTransport?: boolean | undefined
}

export interface DownloadStats {
  downloadTimeMs?: number
  totalBytesDownloaded?: number
  downloadSpeedBps?: number
  checksumValidationTimeMs?: number
  cacheHit?: boolean
  sharedTransfer?: boolean
}

export interface ResolveResult {
  path: string
  sourceType: SourceType
  downloadStats?: DownloadStats
  /** A path the caller gave: loaded where it is, as its companion files sit beside it. */
  inPlace?: boolean
  /** The app's sha256Checksum, checked on the path the loader receives once it is linked. */
  pin?: { checksum: string; source: string }
}

export interface DownloadResult {
  path: string
  stats?: DownloadStats
}

/**
 * Internal request binding threaded through `DownloadHooks` so the
 * download manager's `startOrJoinDownload` can register a per-subscriber
 * cancel hook against the caller's `RequestContext`. The binding's
 * fields mirror the registry context's surface area: `signal` is wired
 * to a subscriber-removing listener, `scope` registers the idempotent
 * cleanup, and `requestId` lets `cancelTransfer` (legacy entry point)
 * route cancels through `registry.cancel(...)` rather than reaching
 * into the transfer directly.
 */
export interface DownloadRequestBinding {
  signal: AbortSignal
  scope: DisposableScope
  requestId: string
  /** Session the request runs as; the registry resolves `requestId` within it. */
  sessionId: string
  /** The operation asking for the file, named in the error when it is refused. */
  operation: string
  /** The runtime permission a session with a grant needs before a remote source is fetched. */
  permission: Extract<RuntimePermissionOperation, 'loadModel' | 'downloadAsset'>
}

export interface DownloadHooks {
  onDownloadKey?: (key: string) => void
  markCacheHit?: () => void
  markCacheMiss?: () => void
  markSharedTransfer?: () => void
  /** Called when the caller joins a download another caller started. */
  onJoinedDownload?: () => void
  addChecksumValidationTimeMs?: (durationMs: number) => void
  /**
   * When set, `startOrJoinDownload` attaches a per-subscriber cancel
   * listener bound to this request. `registry.cancel({ requestId })`
   * aborts only this subscriber; the transfer keeps running for siblings
   * joined on the same `downloadKey` until the last subscriber leaves.
   */
  requestBinding?: DownloadRequestBinding
  /**
   * Takes the in-use mark on a resolved model's files, to release once the
   * model is unloaded. Without it the mark is released as soon as the model is
   * linked.
   */
  onModelFilesHeld?: (hold: ModelFilesHold) => void
  /** Other shared files the resolved model is loaded beside, such as a legacy flat companion set. */
  onColocatedFiles?: (files: string[]) => void
}

export interface LoadModelProfilingMeta {
  sourceType?: string
  downloadStats?: DownloadStats
  modelInitializationTimeMs?: number
  totalLoadTimeMs?: number
}

export function buildDownloadProfilingFields(
  downloadStats: DownloadStats | undefined,
  sourceType?: string
): { gauges: Record<string, number>; tags: Record<string, string> } {
  const gauges: Record<string, number> = {}
  const tags: Record<string, string> = {}

  if (downloadStats) {
    if (downloadStats.downloadTimeMs !== undefined) {
      gauges['downloadTime'] = downloadStats.downloadTimeMs
    }
    if (downloadStats.totalBytesDownloaded !== undefined) {
      gauges['totalBytesDownloaded'] = downloadStats.totalBytesDownloaded
    }
    if (downloadStats.downloadSpeedBps !== undefined) {
      gauges['downloadSpeedBps'] = downloadStats.downloadSpeedBps
    }
    if (downloadStats.checksumValidationTimeMs !== undefined) {
      gauges['checksumValidationTime'] = downloadStats.checksumValidationTimeMs
    }
    if (downloadStats.cacheHit !== undefined) {
      tags['cacheHit'] = downloadStats.cacheHit ? 'true' : 'false'
    }
    if (downloadStats.sharedTransfer) {
      tags['sharedTransfer'] = 'true'
    }
  }

  if (sourceType) {
    tags['sourceType'] = sourceType
  }

  return { gauges, tags }
}
