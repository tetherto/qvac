// Browser replacement for model-fit/run/liveness.ts. Each worker holds a Web
// Lock named after its pid while it runs (see `pid` in ./os), so a marker's
// worker is alive while its lock is held or requested.
import fs from './fs'
import { browser } from './globals'
import { pid, processLockName } from './os'

export async function processLiveness(stateDir: string): Promise<(pid: number) => boolean> {
  const own = pid()
  // Listing the folder brings the synchronous view of its markers up to date.
  // The locks are read after it, so every marker it lists has its worker's lock.
  await fs.promises.readdir(stateDir).catch(() => {})
  const snapshot = await browser.navigator.locks?.query().catch(() => undefined)
  const live = new Set(
    [...(snapshot?.held ?? []), ...(snapshot?.pending ?? [])].map((lock) => lock.name)
  )
  return (other) => other !== own && live.has(processLockName(other))
}
