import { attach } from 'bare-stow-runtime/process'
import { pathToFileURL } from 'bare-url'
import type { Duplex } from 'bare-stream'

// bare-stow sends only the message and stack. Keep the missing library's name
// from the loader cause without copying the paths dyld tried on the host.
function missingLibrary(message: string): string | undefined {
  const dylib = /Library not loaded: ([^\r\n]+)/.exec(message)?.[1]
  if (dylib) return `Library not loaded: ${dylib.split('/').pop()}`

  const so = /^([^:\r\n]+): cannot open shared object file\b/.exec(message)?.[1]
  return so ? `${so.split('/').pop()}: cannot open shared object file` : undefined
}

async function loadEntry(entryPath: string) {
  try {
    return await import(pathToFileURL(entryPath).href)
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'CANNOT_LOAD' &&
      error.cause instanceof Error
    ) {
      const detail = missingLibrary(error.cause.message)
      if (detail) error.message += `: ${detail}`
    }
    throw error
  }
}

/** bare-stow's process runtime over `medium`, around the entry at `entryPath`. */
export function runEntry(medium: Duplex, entryPath: string): Promise<void> {
  const ipc = attach(medium)
  return ipc.run(() => loadEntry(entryPath), { ipc })
}
