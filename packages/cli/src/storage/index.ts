import { cleanupStorage, close, type CleanupStorageParams } from '@qvac/sdk'
import { formatApps, formatOutcome } from '@/storage/format'

export type CleanupStorageResult = Awaited<ReturnType<typeof cleanupStorage>>

export interface RunStorageOptions {
  params: CleanupStorageParams
  json?: boolean | undefined
}

/** Runs one cleanup action and prints its result. The SDK worker is closed before it returns. */
export async function runStorage(options: RunStorageOptions): Promise<void> {
  try {
    const result = await cleanupStorage(options.params)
    if (options.json) {
      console.log(JSON.stringify(result, null, 2))
      return
    }
    const listing = formatApps(result.apps, result.unlinked)
    const isList = options.params.action === undefined || options.params.action === 'list'
    console.log(isList ? listing : `${formatOutcome(result, options.params.action)}\n\n${listing}`)
  } finally {
    await close()
  }
}
