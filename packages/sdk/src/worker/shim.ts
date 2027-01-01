import { attach } from 'bare-stow-runtime/process'
import { pathToFileURL } from 'bare-url'
import type { Duplex } from 'bare-stream'
import { stopBeforeExit } from '@/worker/stop-before-exit'

/** bare-stow's process runtime over `medium`, around the entry at `entryPath`. */
export function runEntry(medium: Duplex, entryPath: string): Promise<void> {
  const ipc = attach(medium)
  const load = async () => {
    const { default: start } = await import(pathToFileURL(entryPath).href)
    return async (...args: unknown[]) => stopBeforeExit(await start(...args))
  }
  return ipc.run(load, { ipc })
}
